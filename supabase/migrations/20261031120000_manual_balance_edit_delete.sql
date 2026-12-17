-- Manual balances: edit, delete and undo an entry (.ai/specs/2026-10-31-manual-balance-edit-delete-undo.md,
-- epic #218, task #220, step 1.1): the database side. Satisfies, at the database, ED3, ED4, ED5a-ED5c,
-- ED8-ED13, ED15-ED21a. The screen is later tasks.
--
-- WHAT THIS AMENDS. The header of 20261004120000_manual_balances.sql says "nothing deletes an item or
-- an entry". That stays true for ITEMS: an item can still be neither deleted nor un-archived, and
-- `item_id ... on delete restrict` stays. ENTRIES can now be deleted, and every delete is logged whole
-- (`activity_log`, one `delete` row whose old value is the entire entry, author included). Why: on
-- 2026-10-31 a wrong "Stan na" date made a save replace a real entry (AC11) and only a production SQL
-- script could bring the old value back.
--
-- Sections, in this order:
--   1. delete access on manual_balances: a grant and a policy;
--   2. the log gains a delete branch; the trigger fires on delete;
--   3. the guard gains a delete branch; the trigger fires on delete;
--   4. the RPCs: a state helper, `save_manual_balance` (re-created, now returns the change it made),
--      and three new `security invoker` RPCs: edit, delete, restore (Cofnij).
--
-- ACCESS. A member (`is_household_member()`, aal2) may delete an entry: `grant delete` plus a
-- `for delete` policy. Nothing changes on `manual_items` (no delete there). `anon` has nothing. The new
-- RPCs are `security invoker`, like the four of 20261004120000: they run as the member, so RLS and
-- every trigger apply to their writes, and they refuse a non-member up front (42501). No `security
-- definer` function is added (project invariant, tests/rls/household-access.test.ts).
--
-- ERROR CODES (MB001-MB008 are listed in 20261004120000; message begins with the code, raised with
-- `using errcode`):
--
--   MB009  the entry does not exist (edit: the `from` date has none; delete: none at that date)
--   MB010  Cofnij: a date the action touched changed since the action; nothing was changed
--   MB011  edit: the target date's entry differs from the one the member was shown (or a concurrent
--          insert took the date the member saw empty); nothing was changed
--
-- Also: 22023 for a malformed `p_changes` / `p_expected_target`; 40001 when `save_manual_balance`
-- cannot settle against concurrent writers after a few attempts.
--
-- STATES AND CHANGES. A state is JSON `null` (no entry) or {"amount_minor": <bigint>, "note": <text|null>}.
-- A change is {"as_of": "YYYY-MM-DD", "before": <state>, "after": <state>}. Every write RPC returns a
-- jsonb ARRAY of the changes it made, one per date it touched. `before` and `after` come from rows
-- locked FOR UPDATE or from the write's own RETURNING, never from an unlocked read taken before an
-- upsert. The client holds them for the length of the Cofnij toast; `restore_manual_balances` takes
-- them back. A member can forge them, but a member can already write these tables directly: every rule
-- is in the triggers, which apply to the restore's writes as to any other.
--
-- THE LOCK ORDER. Edit and restore lock every date they touch in ONE statement, `... where as_of =
-- any(...) order by as_of for update`, so two opposite moving edits (X -> Y, Y -> X) take the locks in
-- the same order and cannot deadlock.
--
-- THE AUTHOR. The guard sets `entered_by` to the caller on every insert and update, as it does for a
-- replacement today: an edit, a moving edit and every Cofnij write are authored by whoever made them.

-- ---------------------------------------------------------------------------
-- 1. Delete access
-- ---------------------------------------------------------------------------

create policy manual_balances_delete on public.manual_balances
  for delete to authenticated using (public.is_household_member());

grant delete on table public.manual_balances to authenticated;

-- ---------------------------------------------------------------------------
-- 2. The log: a delete is one whole-row entry
-- ---------------------------------------------------------------------------

-- Same as 20261004120000's, plus the delete branch: `new` is null on a delete, so the entity id is
-- `old.id`; the old value is the whole entry (item, date, amount, note, author).
create or replace function public.log_manual_balance_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['amount_minor', 'note'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (
      auth.uid(), 'manual_balance', new.id::text, 'insert', null, null, to_jsonb(new),
      public.activity_log_source('manual')
    );
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (
      auth.uid(), 'manual_balance', old.id::text, 'delete', null, to_jsonb(old), null,
      public.activity_log_source('manual')
    );
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (
          auth.uid(), 'manual_balance', new.id::text, 'update', v_field,
          nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb),
          public.activity_log_source('manual')
        );
      end if;
    end loop;
  end if;
  return null;
end;
$$;

revoke all on function public.log_manual_balance_changes() from public, anon, authenticated;

create or replace trigger manual_balances_activity_log
  after insert or update or delete on public.manual_balances
  for each row execute function public.log_manual_balance_changes();

-- ---------------------------------------------------------------------------
-- 3. The guard: a delete reads the old row
-- ---------------------------------------------------------------------------

-- The insert/update path is 20261004120000's, unchanged. The delete branch locks the item FOR SHARE
-- (an archive cannot slip between check and write), refuses an archived item (MB008, ED12) only for
-- `authenticated` -- `postgres` keeps repair access, and tests' cleanups and owner scripts delete an
-- archived item's entries as `postgres` -- skips the amount, date, note and author checks, and returns
-- `old`.
create or replace function public.guard_manual_balance()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_archived timestamptz;
begin
  if tg_op = 'DELETE' then
    select i.archived_at into v_archived from public.manual_items as i where i.id = old.item_id for share;
    if not found then
      raise exception 'MB007: the item does not exist' using errcode = 'MB007';
    end if;
    if v_archived is not null and current_user = 'authenticated' then
      raise exception 'MB008: the item is archived' using errcode = 'MB008';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' and current_user = 'authenticated'
     and (new.id is distinct from old.id or new.item_id is distinct from old.item_id
          or new.as_of is distinct from old.as_of) then
    raise exception 'manual_balances: id, item_id and as_of cannot be changed' using errcode = '42501';
  end if;

  -- The item row is locked FOR SHARE: an archive (an update of that row) cannot slip between
  -- this check and the write, while two savers do not block each other.
  select i.archived_at into v_archived from public.manual_items as i where i.id = new.item_id for share;
  if not found then
    raise exception 'MB007: the item does not exist' using errcode = 'MB007';
  end if;
  if v_archived is not null then
    raise exception 'MB008: the item is archived' using errcode = 'MB008';
  end if;

  if new.amount_minor is null or new.amount_minor < 0 or new.amount_minor > 999999999999999 then
    raise exception 'MB004: the amount must be between 0 and 999999999999999 grosze' using errcode = 'MB004';
  end if;
  if new.as_of is null
     or (tg_op = 'INSERT' and new.as_of > (now() at time zone 'Europe/Warsaw')::date) then
    raise exception 'MB005: the date is missing or in the future' using errcode = 'MB005';
  end if;

  new.note := nullif(regexp_replace(coalesce(new.note, ''), '^[[:space:] ]+|[[:space:] ]+$', '', 'g'), '');
  if char_length(new.note) > 80 then
    raise exception 'MB006: the note is longer than 80 characters' using errcode = 'MB006';
  end if;

  if current_user = 'authenticated' then
    -- A forged author is refused, not corrected. On an update, a value kept from the old row
    -- (another member's earlier entry, edited directly) is not a forgery.
    if new.entered_by is not null and new.entered_by is distinct from auth.uid()
       and (tg_op = 'INSERT' or new.entered_by is distinct from old.entered_by) then
      raise exception 'manual_balances.entered_by must be the caller' using errcode = '42501';
    end if;
    new.entered_by := auth.uid();
    new.saved_at := now();
  end if;
  return new;
end;
$$;

revoke all on function public.guard_manual_balance() from public, anon, authenticated;

create or replace trigger manual_balances_guard
  before insert or update or delete on public.manual_balances
  for each row execute function public.guard_manual_balance();

-- ---------------------------------------------------------------------------
-- 4. The RPCs
-- ---------------------------------------------------------------------------

-- A state, as the caller may send it, in one canonical form so that two states compare with `=`:
-- JSON `null` (which PostgREST may also deliver as SQL NULL) -> SQL NULL; otherwise an object with an
-- integer `amount_minor` and a `note` that is a string or null, the note trimmed and blank -> null as
-- the guard stores it. Anything else is 22023. Pure: it reads nothing. jsonb numbers compare
-- numerically, so 1000 and 1000.0 are equal.
create function public.manual_balance_state(p_state jsonb)
returns jsonb
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  v_state jsonb := nullif(p_state, 'null'::jsonb);
  v_amount numeric;
  v_note text;
begin
  if v_state is null then
    return null;
  end if;
  if jsonb_typeof(v_state) is distinct from 'object'
     or jsonb_typeof(v_state -> 'amount_minor') is distinct from 'number'
     or jsonb_typeof(coalesce(v_state -> 'note', 'null'::jsonb)) not in ('string', 'null') then
    raise exception 'a state is null or {amount_minor: integer, note: text|null}' using errcode = '22023';
  end if;
  v_amount := (v_state -> 'amount_minor')::numeric;
  if v_amount <> trunc(v_amount) or v_amount < 0 or v_amount > 999999999999999 then
    raise exception 'amount_minor must be an integer between 0 and 999999999999999' using errcode = '22023';
  end if;
  v_note := nullif(regexp_replace(coalesce(v_state ->> 'note', ''), '^[[:space:] ]+|[[:space:] ]+$', '', 'g'), '');
  return jsonb_build_object('amount_minor', v_amount, 'note', v_note);
end;
$$;

revoke all on function public.manual_balance_state(jsonb) from public, anon;
grant execute on function public.manual_balance_state(jsonb) to authenticated;

-- AC10/AC11 (+ ED16): adds the entry for (item, date), or replaces it; the later save wins and one row
-- remains. Returns its one change. Postgres 17's RETURNING gives only the new row, so `before` comes from
-- a row locked FOR UPDATE:
--   (1) lock the (item, date) row if there is one; found -> before = that row, UPDATE ... RETURNING = after;
--   (2) none -> INSERT ... ON CONFLICT DO NOTHING RETURNING: a returned row means before is null;
--   (3) nothing returned (a concurrent insert won the date) -> back to (1), which now sees that row
--       once the other transaction ends (each statement of a READ COMMITTED transaction takes a fresh
--       snapshot). A delete can empty the date again, so a few attempts, then 40001.
-- It takes no expected target: its warning (ED6) informs, it does not confirm.
drop function public.save_manual_balance(uuid, date, bigint, text);

create function public.save_manual_balance(
  p_item_id uuid, p_as_of date, p_amount_minor bigint, p_note text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_old public.manual_balances;
  v_new public.manual_balances;
  v_before jsonb;
  v_attempt int := 0;
begin
  if not public.is_household_member() then
    raise exception 'not a household member' using errcode = '42501';
  end if;
  loop
    v_attempt := v_attempt + 1;
    if v_attempt > 5 then
      raise exception 'could not settle against concurrent saves' using errcode = '40001';
    end if;

    select * into v_old from public.manual_balances as b
     where b.item_id = p_item_id and b.as_of = p_as_of for update;
    if found then
      v_before := jsonb_build_object('amount_minor', v_old.amount_minor, 'note', v_old.note);
      update public.manual_balances as b
         set amount_minor = p_amount_minor, note = p_note,
             entered_by = auth.uid(), saved_at = now()
       where b.id = v_old.id
      returning * into v_new;
      exit;
    end if;

    insert into public.manual_balances (item_id, as_of, amount_minor, note, entered_by)
    values (p_item_id, p_as_of, p_amount_minor, p_note, auth.uid())
    on conflict (item_id, as_of) do nothing
    returning * into v_new;
    if found then
      v_before := null;
      exit;
    end if;
  end loop;

  return jsonb_build_array(jsonb_build_object(
    'as_of', p_as_of,
    'before', v_before,
    'after', jsonb_build_object('amount_minor', v_new.amount_minor, 'note', v_new.note)
  ));
end;
$$;

-- ED3-ED5c: edit an entry. Same date: replace amount and note (the expected target is ignored). Another
-- date: lock the target row, raise MB011 when its state is not the one the member was shown, then delete
-- `from` and write `to` in this one transaction (ED5b): a plain insert when the target was expected
-- empty (23505 -> MB011), an update when it had an entry. Returns two changes for a move (from: before
-- -> null; to: before -> after) and exactly one for a same-date edit.
create function public.edit_manual_balance(
  p_item_id uuid, p_from_as_of date, p_to_as_of date,
  p_amount_minor bigint, p_note text, p_expected_target jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.manual_balances;
  v_from public.manual_balances;
  v_to public.manual_balances;
  v_deleted public.manual_balances;
  v_new public.manual_balances;
  v_expected jsonb;
  v_target jsonb;
begin
  if not public.is_household_member() then
    raise exception 'not a household member' using errcode = '42501';
  end if;

  -- Both dates in one statement, ordered: the lock order is the same for every caller.
  for v_row in
    select * from public.manual_balances as b
     where b.item_id = p_item_id and b.as_of = any (array[p_from_as_of, p_to_as_of])
     order by b.as_of for update
  loop
    if v_row.as_of = p_from_as_of then v_from := v_row; end if;
    if v_row.as_of = p_to_as_of then v_to := v_row; end if;
  end loop;

  if v_from.id is null then
    raise exception 'MB009: the entry does not exist' using errcode = 'MB009';
  end if;

  if p_from_as_of = p_to_as_of then
    update public.manual_balances as b
       set amount_minor = p_amount_minor, note = p_note,
           entered_by = auth.uid(), saved_at = now()
     where b.id = v_from.id
    returning * into v_new;
    return jsonb_build_array(jsonb_build_object(
      'as_of', p_from_as_of,
      'before', jsonb_build_object('amount_minor', v_from.amount_minor, 'note', v_from.note),
      'after', jsonb_build_object('amount_minor', v_new.amount_minor, 'note', v_new.note)
    ));
  end if;

  v_expected := public.manual_balance_state(p_expected_target);
  v_target := case when v_to.id is null then null
                   else jsonb_build_object('amount_minor', v_to.amount_minor, 'note', v_to.note) end;
  if v_target is distinct from v_expected then
    raise exception 'MB011: the target date''s entry is not the one shown' using errcode = 'MB011';
  end if;

  delete from public.manual_balances as b where b.id = v_from.id returning * into v_deleted;

  if v_to.id is null then
    begin
      insert into public.manual_balances (item_id, as_of, amount_minor, note, entered_by)
      values (p_item_id, p_to_as_of, p_amount_minor, p_note, auth.uid())
      returning * into v_new;
    exception when unique_violation then
      raise exception 'MB011: the target date''s entry is not the one shown' using errcode = 'MB011';
    end;
  else
    update public.manual_balances as b
       set amount_minor = p_amount_minor, note = p_note,
           entered_by = auth.uid(), saved_at = now()
     where b.id = v_to.id
    returning * into v_new;
  end if;

  return jsonb_build_array(
    jsonb_build_object(
      'as_of', p_from_as_of,
      'before', jsonb_build_object('amount_minor', v_deleted.amount_minor, 'note', v_deleted.note),
      'after', null
    ),
    jsonb_build_object(
      'as_of', p_to_as_of,
      'before', v_target,
      'after', jsonb_build_object('amount_minor', v_new.amount_minor, 'note', v_new.note)
    )
  );
end;
$$;

-- ED8: delete the entry; MB009 when there is none. The state is the deleted row's own RETURNING. An
-- archived item's entry is refused by the guard (MB008).
create function public.delete_manual_balance(p_item_id uuid, p_as_of date)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_deleted public.manual_balances;
begin
  if not public.is_household_member() then
    raise exception 'not a household member' using errcode = '42501';
  end if;
  delete from public.manual_balances as b
   where b.item_id = p_item_id and b.as_of = p_as_of
  returning * into v_deleted;
  if not found then
    raise exception 'MB009: the entry does not exist' using errcode = 'MB009';
  end if;
  return jsonb_build_array(jsonb_build_object(
    'as_of', p_as_of,
    'before', jsonb_build_object('amount_minor', v_deleted.amount_minor, 'note', v_deleted.note),
    'after', null
  ));
end;
$$;

-- ED15-ED21a, Cofnij: puts every touched date back to its `before`, but only when every touched date is
-- still in the state the action left (`after`); otherwise MB010 and nothing changes (ED19). The touched
-- dates that have a row are locked FOR UPDATE in one ordered statement; a date expected empty cannot be
-- locked, so an insert at it that a concurrent writer wins surfaces as 23505 -> MB010. Writes go through
-- the same triggers as any other (logged, ED20; MB008 for an archived item surfaces unchanged, ED21a).
-- Input: an array of changes, each an object with a date string 'YYYY-MM-DD' and the two states; no date
-- twice; an empty array is a no-op. Malformed input is 22023 and writes nothing.
create function public.restore_manual_balances(p_item_id uuid, p_changes jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_el jsonb;
  v_dates date[] := array[]::date[];
  v_date date;
  v_row public.manual_balances;
  v_found boolean;
  v_current jsonb;
  v_after jsonb;
  v_before jsonb;
begin
  if not public.is_household_member() then
    raise exception 'not a household member' using errcode = '42501';
  end if;

  if p_changes is null or jsonb_typeof(p_changes) is distinct from 'array' then
    raise exception 'changes must be an array' using errcode = '22023';
  end if;
  for v_el in select e.value from jsonb_array_elements(p_changes) as e loop
    if jsonb_typeof(v_el) is distinct from 'object'
       or not (jsonb_exists(v_el, 'as_of') and jsonb_exists(v_el, 'before') and jsonb_exists(v_el, 'after'))
       or jsonb_typeof(v_el -> 'as_of') is distinct from 'string'
       or (v_el ->> 'as_of') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'each change needs as_of (YYYY-MM-DD), before and after' using errcode = '22023';
    end if;
    begin
      v_date := (v_el ->> 'as_of')::date;
    exception when invalid_datetime_format or datetime_field_overflow then
      raise exception 'as_of is not a date' using errcode = '22023';
    end;
    if v_date = any (v_dates) then
      raise exception 'a date appears twice' using errcode = '22023';
    end if;
    v_dates := v_dates || v_date;
    -- Validates both states (raises 22023); the results are recomputed below.
    perform public.manual_balance_state(v_el -> 'before'), public.manual_balance_state(v_el -> 'after');
  end loop;

  -- All touched dates that have a row, one ordered statement.
  perform 1 from public.manual_balances as b
   where b.item_id = p_item_id and b.as_of = any (v_dates)
   order by b.as_of for update;

  -- Phase 1: every date must be exactly as the action left it.
  for v_el in
    select e.value from jsonb_array_elements(p_changes) as e order by (e.value ->> 'as_of')::date
  loop
    select * into v_row from public.manual_balances as b
     where b.item_id = p_item_id and b.as_of = (v_el ->> 'as_of')::date;
    v_found := found;
    v_current := case when v_found
                      then jsonb_build_object('amount_minor', v_row.amount_minor, 'note', v_row.note)
                      else null end;
    if v_current is distinct from public.manual_balance_state(v_el -> 'after') then
      raise exception 'MB010: an entry changed since the action' using errcode = 'MB010';
    end if;
  end loop;

  -- Phase 2: put every date back to its `before`.
  for v_el in
    select e.value from jsonb_array_elements(p_changes) as e order by (e.value ->> 'as_of')::date
  loop
    v_date := (v_el ->> 'as_of')::date;
    v_before := public.manual_balance_state(v_el -> 'before');
    v_after := public.manual_balance_state(v_el -> 'after');
    if v_before is null then
      delete from public.manual_balances as b where b.item_id = p_item_id and b.as_of = v_date;
    elsif v_after is null then
      -- No row now (phase 1 saw it empty): put the entry back.
      begin
        insert into public.manual_balances (item_id, as_of, amount_minor, note, entered_by)
        values (p_item_id, v_date, ((v_before -> 'amount_minor')::numeric)::bigint, v_before ->> 'note', auth.uid());
      exception when unique_violation then
        raise exception 'MB010: an entry changed since the action' using errcode = 'MB010';
      end;
    else
      update public.manual_balances as b
         set amount_minor = ((v_before -> 'amount_minor')::numeric)::bigint, note = v_before ->> 'note',
             entered_by = auth.uid(), saved_at = now()
       where b.item_id = p_item_id and b.as_of = v_date;
    end if;
  end loop;
end;
$$;

revoke all on function public.save_manual_balance(uuid, date, bigint, text) from public, anon;
revoke all on function public.edit_manual_balance(uuid, date, date, bigint, text, jsonb) from public, anon;
revoke all on function public.delete_manual_balance(uuid, date) from public, anon;
revoke all on function public.restore_manual_balances(uuid, jsonb) from public, anon;
grant execute on function public.save_manual_balance(uuid, date, bigint, text) to authenticated;
grant execute on function public.edit_manual_balance(uuid, date, date, bigint, text, jsonb) to authenticated;
grant execute on function public.delete_manual_balance(uuid, date) to authenticated;
grant execute on function public.restore_manual_balances(uuid, jsonb) to authenticated;
