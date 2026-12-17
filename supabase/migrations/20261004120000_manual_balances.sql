-- Manual balances 1 (.ai/specs/2026-10-03-manual-balances.md, board #70, epic #69): the
-- database side. Satisfies AC1, AC3, AC8-AC12, AC21 and AC22 at the database; the screens are
-- later tasks.
--
-- Some of the household's balances live outside any bank FinHub can read (the mortgage, a
-- savings account, a bond portfolio, cash at home). A member keeps a list of "manual items" and
-- types each one's balance with its date; every saved balance is kept as history.
--
-- Sections, in this order:
--   1. manual_items and manual_balances: tables, checks, indexes, RLS, grants;
--   2. the seed (AC1), BEFORE any trigger exists, so it is not logged (AC21);
--   3. the activity log: the entity check widens, two trigger functions, two triggers;
--   4. the BEFORE triggers that validate and pin fields, for every route (an RPC, PostgREST);
--   5. the write RPCs: four `security invoker` functions, one transaction each.
--
-- ACCESS (AC22). Both tables have row level security on. A member (`is_household_member()`,
-- which needs aal2) has select, insert and update policies and the matching table privileges;
-- there is no delete policy or privilege, and `item_id` is `on delete restrict` too: nothing
-- deletes an item or an entry. `anon` has nothing. The RPCs are `security invoker`, like job 4's
-- category RPCs (20261003110000, section 4): they run as the member, so RLS applies, and the
-- project invariant "no definer function executable by `authenticated` except the membership
-- predicate" (tests/rls/household-access.test.ts) holds. They also refuse a non-member up front
-- (42501). Because a member can write the tables directly (PostgREST), every validation lives
-- in constraints and BEFORE triggers (section 4), not in the RPCs; the RPCs only map the one
-- race the unique index catches to MB003.
--
-- THE SEED AND THE LOG (AC1, AC21). The three seeded items are inserted in section 2 and the
-- triggers are created in sections 3 and 4, so the seed fires nothing. The triggers are not
-- written to skip anything: after this migration every insert, from any role, is logged.
--
-- THE LOG'S SOURCE. Each trigger asks `activity_log_source('manual')`, whose first match is
-- `finhub.source`, then `auth.role() = 'authenticated'` -> its second argument (default
-- 'manual'). `auth.role()` reads the verified JWT claims of the request, not `current_user`,
-- so it still yields `authenticated` inside a `security definer` RPC, where `current_user` is
-- the function's owner. Measured on the local stack at implementation time (see the report).
-- `actor` is `auth.uid()`.
--
-- ERROR CODES, so that the screen can say which (AC3, AC9). Custom SQLSTATEs of class `MB`
-- ("manual balances", a prefix no other migration uses), raised with `using errcode`; the
-- message begins with the same code.
--
--   MB001  the name is empty (null, or only whitespace) after trimming
--   MB002  the name is longer than 40 characters after trimming
--   MB003  the name equals an ACTIVE item's, ignoring case (a trigger check; a race it cannot
--          see is caught by the unique index, 23505, which the RPCs map to MB003; a direct
--          write that loses such a race sees 23505)
--   MB004  the amount is null, below 0 or above 999999999999999 grosze (15 digits, as
--          parseAmountMinor allows; zero is valid: a paid-off mortgage)
--   MB005  "Stan na" is null or after today in Europe/Warsaw
--   MB006  the note is longer than 80 characters after trimming (blank becomes null)
--   MB007  the item does not exist
--   MB008  the item is archived: it takes no rename and no new balance
--
-- Other refusals keep PostgreSQL's own codes: 42501 for a caller who is not a household member
-- (RLS, or the RPCs' up-front check) and for a member who forges a pinned field (below); 23514
-- for an unknown group (`manual_items_group_check`) or a currency other than PLN. Archiving an
-- archived item is a no-op, not an error.
--
-- PINNED FIELDS (for `authenticated` only; `postgres` keeps repair access). Items: `id`,
-- `item_group`, `position` and `created_at` never change; `archived_at` is set by the database
-- (now()) when it goes from null to non-null and can never go back (an attempt raises 42501;
-- restoring is out of scope);
-- on insert `created_at` is now() and `archived_at` is null. Entries: `id`, `item_id`, `as_of`
-- never change (a different date is a different entry); `entered_by` is always the caller's
-- `auth.uid()` (a different value named by the caller is refused, 42501) and `saved_at` is now(), like `force_closed_month_closed_by` forces `closed_by`.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table public.manual_items (
  id uuid primary key default gen_random_uuid(),
  name text not null
    constraint manual_items_name_check
      check (
        name = regexp_replace(name, '^[[:space:] ]+|[[:space:] ]+$', '', 'g')
        and char_length(name) between 1 and 40
      ),
  item_group text not null
    constraint manual_items_group_check
      check (item_group in ('konta', 'oszczednosci', 'zobowiazania')),
  -- The creation order (AC17): a sequence, not a timestamp, so two items created in one
  -- transaction (the seed) still have a defined order.
  position bigint generated always as identity,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);

-- AC3: one ACTIVE item per name, ignoring case. An archived item frees its name.
create unique index manual_items_active_name_key
  on public.manual_items (lower(name)) where archived_at is null;

create table public.manual_balances (
  id uuid primary key default gen_random_uuid(),
  -- Nothing deletes an item or an entry.
  item_id uuid not null references public.manual_items (id) on delete restrict,
  as_of date not null,
  amount_minor bigint not null
    -- Upper bound 999999999999999 = 15 digits, `MAX_AMOUNT_DIGITS` of `parseAmountMinor`
    -- (_shared/cash/entry.ts), below Number.MAX_SAFE_INTEGER: a JS reader gets an exact integer.
    constraint manual_balances_amount_check check (amount_minor between 0 and 999999999999999),
  currency char(3) not null default 'PLN'
    constraint manual_balances_currency_check check (currency = 'PLN'),
  note text
    constraint manual_balances_note_check check (note is null or char_length(note) <= 80),
  -- No foreign key, like `closed_months.closed_by`: a removed user must not remove history.
  entered_by uuid not null,
  saved_at timestamptz not null default now(),
  -- AC11: one value per item per date.
  constraint manual_balances_item_as_of_key unique (item_id, as_of)
);

alter table public.manual_items enable row level security;
alter table public.manual_balances enable row level security;

create policy manual_items_select on public.manual_items
  for select to authenticated using (public.is_household_member());
create policy manual_items_insert on public.manual_items
  for insert to authenticated with check (public.is_household_member());
create policy manual_items_update on public.manual_items
  for update to authenticated
  using (public.is_household_member()) with check (public.is_household_member());
create policy manual_balances_select on public.manual_balances
  for select to authenticated using (public.is_household_member());
create policy manual_balances_insert on public.manual_balances
  for insert to authenticated with check (public.is_household_member());
create policy manual_balances_update on public.manual_balances
  for update to authenticated
  using (public.is_household_member()) with check (public.is_household_member());

revoke all on table public.manual_items from anon, authenticated, service_role;
revoke all on table public.manual_balances from anon, authenticated, service_role;
grant select, insert, update on table public.manual_items to authenticated;
grant select, insert, update on table public.manual_balances to authenticated;

-- ---------------------------------------------------------------------------
-- 2. The seed (AC1): in this creation order, no balances. Not logged: no trigger yet.
-- ---------------------------------------------------------------------------

insert into public.manual_items (name, item_group) values
  ('Kredyt hipoteczny', 'zobowiazania'),
  ('WrzosBank EKO', 'oszczednosci'),
  ('Obligacje skarbowe', 'oszczednosci');

-- ---------------------------------------------------------------------------
-- 3. The activity log (AC21)
-- ---------------------------------------------------------------------------

alter table public.activity_log drop constraint activity_log_entity_check;
alter table public.activity_log add constraint activity_log_entity_check
  check (entity in (
    'transaction', 'merchant_category', 'merchant_setting', 'month', 'comment', 'category',
    'manual_item', 'manual_balance'
  ));

-- An item: the insert is one whole-row entry; an update writes one field-level entry per changed
-- watched column (`name`, `archived_at`), old -> new; nothing is written when none changed.
create function public.log_manual_item_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['name', 'archived_at'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (
      auth.uid(), 'manual_item', new.id::text, 'insert', null, null, to_jsonb(new),
      public.activity_log_source('manual')
    );
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (
          auth.uid(), 'manual_item', new.id::text, 'update', v_field,
          nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb),
          public.activity_log_source('manual')
        );
      end if;
    end loop;
  end if;
  return null;
end;
$$;

revoke all on function public.log_manual_item_changes() from public, anon, authenticated;

create trigger manual_items_activity_log
  after insert or update on public.manual_items
  for each row execute function public.log_manual_item_changes();

-- A balance entry: the insert is one whole-row entry (it carries item_id, as_of, amount, note);
-- a replacement writes one field-level entry per changed watched column (`amount_minor`, `note`).
-- A replacement that changes neither writes nothing.
create function public.log_manual_balance_changes()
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

create trigger manual_balances_activity_log
  after insert or update on public.manual_balances
  for each row execute function public.log_manual_balance_changes();

-- ---------------------------------------------------------------------------
-- 4. BEFORE triggers: validation and pinned fields, for every route
-- ---------------------------------------------------------------------------

create function public.guard_manual_item()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_member boolean := current_user = 'authenticated';
begin
  -- Trim every edge whitespace, the no-break space an iPhone paste carries included.
  new.name := regexp_replace(coalesce(new.name, ''), '^[[:space:] ]+|[[:space:] ]+$', '', 'g');

  if tg_op = 'INSERT' then
    if v_member then
      new.created_at := now();
      new.archived_at := null;
    end if;
  else
    if v_member then
      if new.id is distinct from old.id or new.item_group is distinct from old.item_group
         or new.position is distinct from old.position or new.created_at is distinct from old.created_at then
        raise exception 'manual_items: id, item_group, position and created_at cannot be changed'
          using errcode = '42501';
      end if;
      if old.archived_at is not null then
        if new.archived_at is null then
          raise exception 'manual_items.archived_at cannot be cleared' using errcode = '42501';
        end if;
        new.archived_at := old.archived_at;  -- the archive time is not rewritten
      elsif new.archived_at is not null then
        new.archived_at := now();
      end if;
    end if;
    -- An archived item takes no rename.
    if old.archived_at is not null and new.name is distinct from old.name then
      raise exception 'MB008: the item is archived' using errcode = 'MB008';
    end if;
    if old.archived_at is not null and new.archived_at is null then
      raise exception 'manual_items.archived_at cannot be cleared' using errcode = '42501';
    end if;
  end if;

  if tg_op = 'INSERT' or new.name is distinct from old.name then
    if new.name = '' then
      raise exception 'MB001: the item name is empty' using errcode = 'MB001';
    end if;
    if char_length(new.name) > 40 then
      raise exception 'MB002: the item name is longer than 40 characters' using errcode = 'MB002';
    end if;
    if new.archived_at is null then
      perform 1 from public.manual_items as i
       where lower(i.name) = lower(new.name) and i.archived_at is null and i.id <> new.id;
      if found then
        raise exception 'MB003: an active item with this name already exists' using errcode = 'MB003';
      end if;
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.guard_manual_item() from public, anon, authenticated;

create trigger manual_items_guard
  before insert or update on public.manual_items
  for each row execute function public.guard_manual_item();

create function public.guard_manual_balance()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_archived timestamptz;
begin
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

  new.note := nullif(regexp_replace(coalesce(new.note, ''), '^[[:space:] ]+|[[:space:] ]+$', '', 'g'), '');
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

create trigger manual_balances_guard
  before insert or update on public.manual_balances
  for each row execute function public.guard_manual_balance();

-- ---------------------------------------------------------------------------
-- 5. The RPCs: security invoker, like job 4's. Validation is in section 4.
-- ---------------------------------------------------------------------------

-- AC2: the item and its first entry, or neither. Returns the item's id.
create function public.add_manual_item(
  p_name text, p_group text, p_amount_minor bigint, p_as_of date, p_note text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not public.is_household_member() then
    raise exception 'not a household member' using errcode = '42501';
  end if;
  begin
    insert into public.manual_items (name, item_group)
    values (p_name, p_group)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'MB003: an active item with this name already exists' using errcode = 'MB003';
  end;
  insert into public.manual_balances (item_id, as_of, amount_minor, note, entered_by)
  values (v_id, p_as_of, p_amount_minor, p_note, auth.uid());
  return v_id;
end;
$$;

create function public.rename_manual_item(p_id uuid, p_name text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not public.is_household_member() then
    raise exception 'not a household member' using errcode = '42501';
  end if;
  perform 1 from public.manual_items as i where i.id = p_id for update;
  if not found then
    raise exception 'MB007: the item does not exist' using errcode = 'MB007';
  end if;
  begin
    update public.manual_items as i set name = p_name where i.id = p_id;
  exception when unique_violation then
    raise exception 'MB003: an active item with this name already exists' using errcode = 'MB003';
  end;
end;
$$;

-- Archiving an archived item changes nothing (and so logs nothing).
create function public.archive_manual_item(p_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not public.is_household_member() then
    raise exception 'not a household member' using errcode = '42501';
  end if;
  perform 1 from public.manual_items as i where i.id = p_id for update;
  if not found then
    raise exception 'MB007: the item does not exist' using errcode = 'MB007';
  end if;
  update public.manual_items as i set archived_at = now()
   where i.id = p_id and i.archived_at is null;
end;
$$;

-- AC10/AC11: adds the entry for (item, date), or replaces it. Two savers: the unique key
-- serialises them and the later save wins (spec §8); one row remains.
create function public.save_manual_balance(
  p_item_id uuid, p_as_of date, p_amount_minor bigint, p_note text
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not public.is_household_member() then
    raise exception 'not a household member' using errcode = '42501';
  end if;
  insert into public.manual_balances (item_id, as_of, amount_minor, note, entered_by)
  values (p_item_id, p_as_of, p_amount_minor, p_note, auth.uid())
  on conflict (item_id, as_of) do update
    set amount_minor = excluded.amount_minor,
        note = excluded.note,
        entered_by = excluded.entered_by,
        saved_at = now();
end;
$$;

revoke all on function public.add_manual_item(text, text, bigint, date, text) from public, anon;
revoke all on function public.rename_manual_item(uuid, text) from public, anon;
revoke all on function public.archive_manual_item(uuid) from public, anon;
revoke all on function public.save_manual_balance(uuid, date, bigint, text) from public, anon;
grant execute on function public.add_manual_item(text, text, bigint, date, text) to authenticated;
grant execute on function public.rename_manual_item(uuid, text) to authenticated;
grant execute on function public.archive_manual_item(uuid) to authenticated;
grant execute on function public.save_manual_balance(uuid, date, bigint, text) to authenticated;
