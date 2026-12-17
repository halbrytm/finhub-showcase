-- CZĘŚCI, step 1.3 (.ai/specs/2026-11-09-czesci-card-in-details.md §4.3, §4.5, §6 "Every path that removes a part
-- folds its comment", "The fold helper"; AC51 legacy half, AC52, AC53, AC55, AC56, AC57, AC58, AC59):
-- one private fold helper, and the three existing writers that can remove a split part call it.
-- Depends only on step 1.1's table (`transaction_part_comments`); independent of every other step's migration.
--
-- THE THREE WRITERS, latest bodies copied and changed only where marked "CZĘŚCI":
--   apply_split_save_request  from 20261024120000_budget_pin_carries.sql:47-233
--   drop_split_on_amount_change from 20261024120000_budget_pin_carries.sql:237-279
--   pair_hold                 from 20261025100000_pairs_pending_holds.sql:374-720 (its `v_room := 500` becomes 2000,
--                             §6 "The whole comment goes to 2000": step 1.2 left that line for this rewrite)
-- Each keeps its signature, owner, revoke and grant. Nothing else in them moves.
--
-- LOCK ORDER (§6): the transaction row (every writer already holds it), then the whole comment `for update`, then
-- the part comments `for update`. Each writer takes the two comment locks itself, before it reads the lines it folds.
--
-- THE AUTHOR RULE (§4.3). `p_actor` is the member whose session made the change (`auth.uid()` for the legacy save and
-- for a member's cash edit of the amount) or NULL (the bank sync, `pair_hold`). With NULL the whole comment's author
-- is the author of the most recently saved folded part comment. The time is always now(). The job-2 triggers keyed on
-- `current_user = 'authenticated'` do nothing inside a definer function, so the helper sets both itself.

-- ---------------------------------------------------------------------------
-- 1. The fold helper
-- ---------------------------------------------------------------------------

-- The 2000 rule, in one place (§4.3, AC53). `p_existing` NULL = no whole comment yet. The separator is one line break
-- and exists only with existing text. Room = 2000 - length(existing) - length(separator); fewer than 2 characters of
-- room adds nothing and returns the existing text unchanged; added text longer than the room is cut to room - 1
-- characters and ends with "…" (the rule `pair_hold` has always used for its carry).
create function private.comment_with_appended(p_existing text, p_added text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_existing is null then
      case when char_length(p_added) <= 2000 then p_added else left(p_added, 1999) || chr(8230) end
    when 2000 - char_length(p_existing) - 1 < 2 then p_existing
    when char_length(p_added) <= 2000 - char_length(p_existing) - 1 then p_existing || E'\n' || p_added
    else p_existing || E'\n' || left(p_added, 2000 - char_length(p_existing) - 2) || chr(8230)
  end;
$$;

revoke all on function private.comment_with_appended(text, text) from public, anon, authenticated, service_role;

-- Input, all captured by the caller before it deletes any part or part comment:
--   p_lines      jsonb array of {id (the part comment row's id), category (uuid; for the remainder the remainder's
--                category), remainder (boolean), body, updatedBy, updatedAt}
--   p_snapshot   jsonb array of {categoryId, amountMinor}: every part as stored before the change
--   p_remainder_amount  the remainder's amount before the change
--   p_actor      see the header
-- Order of the added lines: the card's (`orderPartsForDisplay`): amount before the change, largest first, then the
-- category name in the Polish ICU collation, then the comment row's id. A line whose category is not in the snapshot
-- (not reachable from this step's callers) sorts after every real amount.
-- The caller deletes the folded part-comment rows itself. A call with no lines does nothing.
create function private.fold_part_comments(
  p_transaction_id uuid,
  p_lines jsonb,
  p_snapshot jsonb,
  p_remainder_amount bigint,
  p_actor uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_added text;
  v_author uuid;
begin
  if p_lines is null or jsonb_typeof(p_lines) is distinct from 'array' then
    return;
  end if;
  if jsonb_array_length(p_lines) = 0 then
    return;
  end if;

  v_author := coalesce(
    p_actor,
    (select (e.value ->> 'updatedBy')::uuid
       from jsonb_array_elements(p_lines) as e
      order by (e.value ->> 'updatedAt')::timestamptz desc, e.value ->> 'id' desc
      limit 1)
  );

  select string_agg(
           coalesce(cat.name, '') || ': ' || l.body,
           E'\n'
           order by l.amount desc, cat.name collate "pl-x-icu", l.id)
    into v_added
    from (
      select (e.value ->> 'id')::uuid as id,
             nullif(e.value ->> 'category', '')::uuid as category_id,
             e.value ->> 'body' as body,
             case
               when coalesce((e.value ->> 'remainder')::boolean, false) then p_remainder_amount
               else coalesce(
                 (select (s.value ->> 'amountMinor')::bigint
                    from jsonb_array_elements(coalesce(p_snapshot, '[]'::jsonb)) as s
                   where (s.value ->> 'categoryId')::uuid = (e.value ->> 'category')::uuid
                   limit 1),
                 -1)
             end as amount
        from jsonb_array_elements(p_lines) as e
    ) as l
    left join public.categories as cat on cat.id = l.category_id;

  -- Insert-or-update, the whole comment's primary key being non-deferrable: a member may insert a whole comment
  -- directly, so a plain insert could collide. The update branch recomputes from the row it finds, and does not
  -- touch it when nothing fits (author and time stay).
  insert into public.transaction_comments as c (transaction_id, body, updated_by, updated_at)
  values (p_transaction_id, private.comment_with_appended(null, v_added), v_author, now())
  on conflict (transaction_id) do update
     set body = private.comment_with_appended(c.body, v_added),
         updated_by = v_author,
         updated_at = now()
   where private.comment_with_appended(c.body, v_added) is distinct from c.body;

  -- A member's own act leaves the transaction off that member's "new" list (as the legacy save does); the sync
  -- and `pair_hold` (no actor) clear nothing.
  if p_actor is not null then
    insert into public.transaction_cleared (user_id, transaction_id)
    values (p_actor, p_transaction_id)
    on conflict do nothing;
  end if;
end;
$$;

revoke all on function private.fold_part_comments(uuid, jsonb, jsonb, bigint, uuid)
  from public, anon, authenticated, service_role;

-- 2. Legacy split save: a vanished part's comment is folded (AC51)

create or replace function public.apply_split_save_request()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  p_transaction_id uuid := new.transaction_id;
  p_remainder_category_id uuid := new.remainder_category_id;
  p_parts jsonb := new.parts;
  v_item jsonb;
  v_part_category_ids uuid[] := '{}';
  v_part_amounts numeric[] := '{}';
  v_amount numeric;
  v_sum numeric := 0;
  v_transaction public.transactions;
  v_rows integer;
  v_before jsonb;
  v_previous_marker text;
  v_previous_before text;
  -- CZĘŚCI: the part comments this save folds into the whole comment.
  v_fold_lines jsonb;
begin
  if not public.is_household_member() then
    raise exception 'save_split: caller is not a household member with a TOTP session'
      using errcode = '42501';
  end if;

  -- ---- shape --------------------------------------------------------------
  if p_transaction_id is null then
    raise exception 'SP001: unknown transaction' using errcode = 'SP001';
  end if;
  if p_parts is null or jsonb_typeof(p_parts) is distinct from 'array' then
    raise exception 'SP006: the parts must be a JSON array' using errcode = 'SP006';
  end if;
  for v_item in select e.value from jsonb_array_elements(p_parts) as e loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or (select array_agg(k order by k collate "C") from jsonb_object_keys(v_item) as k)
            is distinct from array['amountMinor', 'categoryId']::text[]
       or jsonb_typeof(v_item -> 'categoryId') is distinct from 'string'
       or (v_item ->> 'categoryId') !~ c_uuid
       or jsonb_typeof(v_item -> 'amountMinor') is distinct from 'number'
       or (v_item ->> 'amountMinor') !~ '^-?[0-9]+$' then
      raise exception 'SP006: a part has exactly a uuid categoryId and an integer amountMinor'
        using errcode = 'SP006';
    end if;
    v_amount := (v_item ->> 'amountMinor')::numeric;
    if v_amount <= 0 then
      raise exception 'SP007: a part''s amount must be more than zero' using errcode = 'SP007';
    end if;
    v_part_category_ids := v_part_category_ids || (v_item ->> 'categoryId')::uuid;
    v_part_amounts := v_part_amounts || v_amount;
    v_sum := v_sum + v_amount;
  end loop;
  if p_remainder_category_id is null then
    raise exception 'SP009: the remainder needs a category' using errcode = 'SP009';
  end if;
  if cardinality(v_part_category_ids) <> (select count(distinct x) from unnest(v_part_category_ids) as x)
     or p_remainder_category_id = any (v_part_category_ids) then
    raise exception 'SP010: a category is named twice in the split' using errcode = 'SP010';
  end if;

  -- ---- locks: pairing first, then the row, then the categories ----------
  perform pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0));

  select * into v_transaction
    from public.transactions as t
   where t.id = p_transaction_id
     for update;
  if not found then
    raise exception 'SP001: unknown transaction' using errcode = 'SP001';
  end if;

  perform 1
    from public.categories as c
   where c.id = any (v_part_category_ids || p_remainder_category_id)
   order by c.id
     for share;

  -- CZĘŚCI (§6 lock order): the transaction row is held; now the whole comment, then the part comments.
  perform 1 from public.transaction_comments as c where c.transaction_id = p_transaction_id for update;
  perform 1 from public.transaction_part_comments as c where c.transaction_id = p_transaction_id for update;

  -- ---- the transaction (AC2) ---------------------------------------------
  -- A booked row or a pending hold (S3 superseded 2026-10-09). A hold that is `paired` or
  -- `expired` is hidden and no longer the member's row. Read after the row lock and the pairing
  -- lock, so a hold that `pair_hold` booked meanwhile is seen `paired` here (pair_hold takes the
  -- same two locks in the same order).
  if not (v_transaction.status = 'BOOK'
          or (v_transaction.status = 'HOLD' and v_transaction.hold_state = 'pending')) then
    raise exception 'SP002: only a booked transaction or a pending hold can be split' using errcode = 'SP002';
  end if;
  if exists (select 1 from public.transaction_pair_members as m where m.transaction_id = p_transaction_id) then
    raise exception 'SP003: a side of an own-transfer pair cannot be split' using errcode = 'SP003';
  end if;
  if exists (
    select 1 from public.categories as c
     where c.id in (v_transaction.category_id, p_remainder_category_id) and c.is_own_transfer
  ) then
    raise exception 'SP004: an own-transfer transaction cannot be split' using errcode = 'SP004';
  end if;
  if v_transaction.amount_minor < 2 then
    raise exception 'SP005: a transaction under 0,02 zł cannot be split' using errcode = 'SP005';
  end if;

  -- ---- the parts (AC14) --------------------------------------------------
  if v_sum >= v_transaction.amount_minor then
    raise exception 'SP008: the parts must leave a remainder above zero' using errcode = 'SP008';
  end if;
  if (select count(*) from public.categories as c where c.id = any (v_part_category_ids || p_remainder_category_id))
       <> cardinality(v_part_category_ids) + 1 then
    raise exception 'SP012: a category does not exist' using errcode = 'SP012';
  end if;
  if exists (select 1 from public.categories as c where c.id = any (v_part_category_ids) and c.is_own_transfer) then
    raise exception 'SP011: a part cannot be an own-transfer category' using errcode = 'SP011';
  end if;
  if p_remainder_category_id is distinct from v_transaction.category_id
     and not exists (select 1 from public.categories as c where c.id = p_remainder_category_id and c.active) then
    raise exception 'SP012: the remainder''s category is no longer active' using errcode = 'SP012';
  end if;
  if exists (
    select 1
      from unnest(v_part_category_ids) as x(id)
      join public.categories as c on c.id = x.id
     where not c.active
       and not exists (
         select 1 from public.transaction_split_parts as p
          where p.transaction_id = p_transaction_id and p.category_id = x.id
       )
  ) then
    raise exception 'SP012: a new part''s category is no longer active' using errcode = 'SP012';
  end if;

  -- ---- write, as the owner ------------------------------------------------
  select coalesce(jsonb_agg(
           jsonb_build_object('categoryId', p.category_id, 'amountMinor', p.amount_minor)
           order by p.category_id), '[]'::jsonb)
    into v_before
    from public.transaction_split_parts as p
   where p.transaction_id = p_transaction_id;

  -- CZĘŚCI (§6, AC51): a part the save removes counts as one the saver never saw, so its comment is folded;
  -- when no extra part survives, the remainder's comment is folded too. Captured before any part is deleted.
  -- The remainder's label is its category after the save (the remainder's category, as §6 step 6 reads it).
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'id', c.id,
             'category', case when c.part is null then p_remainder_category_id else c.part end,
             'remainder', c.part is null,
             'body', c.body,
             'updatedBy', c.updated_by,
             'updatedAt', c.updated_at)
           order by c.id), '[]'::jsonb)
    into v_fold_lines
    from public.transaction_part_comments as c
   where c.transaction_id = p_transaction_id
     and ((c.part is not null and c.part <> all (v_part_category_ids))
          or (c.part is null and cardinality(v_part_category_ids) = 0));

  v_previous_marker := current_setting('finhub.split_save', true);
  v_previous_before := current_setting('finhub.split_before', true);
  perform set_config('finhub.split_save', p_transaction_id::text, true);
  perform set_config('finhub.split_before', v_before::text, true);

  -- The whole set, replaced: the parts first, then the transaction.
  delete from public.transaction_split_parts as p where p.transaction_id = p_transaction_id;
  insert into public.transaction_split_parts (transaction_id, category_id, amount_minor, currency, updated_by)
  select p_transaction_id, x.category_id, x.amount_minor::bigint, v_transaction.currency, auth.uid()
    from unnest(v_part_category_ids, v_part_amounts) as x(category_id, amount_minor);

  -- B3b: a save replaces the parts, not their piece keys. Keep surviving categories and
  -- the remainder's marks; only vanished extra parts lose their pins/flags (AC14/AC15).
  delete from public.budget_pins as p
   where p.transaction_id = p_transaction_id and p.part is not null
     and not exists (
       select 1 from public.transaction_split_parts as s
        where s.transaction_id = p_transaction_id and s.category_id = p.part
     );
  delete from public.budget_one_offs as f
   where f.transaction_id = p_transaction_id and f.part is not null
     and not exists (
       select 1 from public.transaction_split_parts as s
        where s.transaction_id = p_transaction_id and s.category_id = f.part
     );

  -- CZĘŚCI: the folded part comments leave, their text goes to the whole comment in one call (the order of the
  -- lines holds across the save). The saving member is the whole comment's author (§4.3). The guard on
  -- `transaction_part_comments` is deferred, so the order of these deletes and the part re-insert does not matter.
  if jsonb_array_length(v_fold_lines) > 0 then
    delete from public.transaction_part_comments as c
     where c.transaction_id = p_transaction_id
       and ((c.part is not null and c.part <> all (v_part_category_ids))
            or (c.part is null and cardinality(v_part_category_ids) = 0));
    perform private.fold_part_comments(
      p_transaction_id,
      v_fold_lines,
      v_before,
      (v_transaction.amount_minor
        - (select coalesce(sum((e.value ->> 'amountMinor')::bigint), 0)
             from jsonb_array_elements(v_before) as e))::bigint,
      auth.uid()
    );
  end if;

  -- Always issued: the `split` log entry hangs on it.
  update public.transactions as t
     set category_id = p_remainder_category_id,
         category_source = 'manual'
   where t.id = p_transaction_id;
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then
    raise exception 'SP001: unknown transaction' using errcode = 'SP001';
  end if;

  perform set_config('finhub.split_before', coalesce(v_previous_before, ''), true);
  perform set_config('finhub.split_save', coalesce(v_previous_marker, ''), true);

  -- AC25: off the saving member's "new" list. The job-2 trigger keys on `current_user =
  -- 'authenticated'` and does not fire for an owner-run update, so this is the only clear.
  insert into public.transaction_cleared (user_id, transaction_id)
  values (auth.uid(), p_transaction_id)
  on conflict do nothing;

  -- No request row is ever stored.
  return null;
end;
$$;

revoke all on function public.apply_split_save_request() from public, anon, authenticated, service_role;

-- 3. Amount change on the bank path

create or replace function public.drop_split_on_amount_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sum numeric;
  v_before jsonb;
  v_previous_marker text;
  v_previous_source text;
  -- CZĘŚCI: every part comment, the remainder's included, is folded into the whole comment (§4.3, AC55).
  v_fold_lines jsonb;
begin
  select sum(p.amount_minor),
         jsonb_agg(jsonb_build_object('categoryId', p.category_id, 'amountMinor', p.amount_minor)
                   order by p.category_id)
    into v_sum, v_before
    from public.transaction_split_parts as p
   where p.transaction_id = new.id;
  if v_sum is null or v_sum < new.amount_minor then
    return null;
  end if;

  -- CZĘŚCI (§6 lock order): the UPDATE that fired this trigger holds the transaction row; now the whole
  -- comment, then the part comments. The lines are captured before any part or part comment is deleted. The
  -- remainder's label is the transaction's category, its amount the old amount minus the parts' sum (§6).
  perform 1 from public.transaction_comments as c where c.transaction_id = new.id for update;
  perform 1 from public.transaction_part_comments as c where c.transaction_id = new.id for update;
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'id', c.id,
             'category', case when c.part is null then new.category_id else c.part end,
             'remainder', c.part is null,
             'body', c.body,
             'updatedBy', c.updated_by,
             'updatedAt', c.updated_at)
           order by c.id), '[]'::jsonb)
    into v_fold_lines
    from public.transaction_part_comments as c
   where c.transaction_id = new.id;

  v_previous_marker := current_setting('finhub.split_save', true);
  perform set_config('finhub.split_save', new.id::text, true);
  delete from public.transaction_split_parts as p where p.transaction_id = new.id;
  perform set_config('finhub.split_save', coalesce(v_previous_marker, ''), true);

  -- B3b: all extra pieces disappeared. The remainder's mark survives. Use the same
  -- source as the split entry below: app for sync, manual for a member's cash edit.
  v_previous_source := current_setting('finhub.source', true);
  perform set_config('finhub.source', public.activity_log_source('app'), true);
  delete from public.budget_pins as p where p.transaction_id = new.id and p.part is not null;
  delete from public.budget_one_offs as f where f.transaction_id = new.id and f.part is not null;

  -- CZĘŚCI: the part comments leave and their text is appended, under the same source as the split entry (app for
  -- the sync, manual for a member's cash edit). A member's session makes that member the whole comment's author
  -- (`auth.uid()`); the sync has none, so the author of the most recently saved part comment is (AC56).
  if jsonb_array_length(v_fold_lines) > 0 then
    delete from public.transaction_part_comments as c where c.transaction_id = new.id;
    perform private.fold_part_comments(new.id, v_fold_lines, v_before, (old.amount_minor - v_sum)::bigint, auth.uid());
  end if;
  perform set_config('finhub.source', coalesce(v_previous_source, ''), true);

  insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
  values (auth.uid(), 'transaction', new.id::text, 'update', 'split', v_before, '[]'::jsonb,
          public.activity_log_source('app'));
  return null;
end;
$$;

revoke all on function public.drop_split_on_amount_change() from public, anon, authenticated, service_role;

-- 4. Hold pairing

create or replace function public.pair_hold(hold_id uuid, booked_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hold public.transactions;
  v_booked public.transactions;
  v_previous_source text;
  v_previous_marker text;
  v_carry boolean;
  v_category uuid;
  v_category_source text;
  v_excluded boolean;
  v_date date;
  v_hold_comment public.transaction_comments;
  v_booked_comment public.transaction_comments;
  v_room integer;
  v_appended text;
  -- The split (Podział 5).
  v_hold_parts_sum numeric;
  v_booked_split boolean;
  v_booked_paired boolean;
  v_move_parts boolean;
  -- CZĘŚCI: the hold's parts as stored before they are deleted, and the part comments folded into the booked row.
  v_hold_parts_snapshot jsonb;
  v_fold_lines jsonb;
  -- B3b: one mark at a time; nondeferrable piece keys and cross-table exclusion.
  v_mark record;
  v_target_part uuid;
  v_target_marked boolean;
  -- #141: the own-transfer pair (H the hold, R its partner, B the booked row).
  v_pair public.transaction_pairs;
  v_partner public.transactions;
  v_booked_now public.transactions;
  v_pair_rows integer;
  v_previous_removal text;
  -- LF, U+2014, " z blokady:", LF (spec section 4.1).
  v_marker constant text := E'\n' || chr(8212) || ' z blokady:' || E'\n';
begin
  if hold_id is null or booked_id is null or hold_id = booked_id then
    raise exception 'pair_hold: two different transaction ids are required'
      using errcode = '22023';
  end if;

  -- The pairing lock before the row locks, the order `save_split` (apply_split_save_request) and
  -- both pairing writers use: a split save racing this call either commits first (its parts are
  -- read below and carried) or waits and then finds the hold `paired` (SP002). The reverse order
  -- would deadlock against the save. Split spec §6a.4: a row never ends paired and split.
  perform pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0));

  perform 1
    from public.transactions as t
   where t.id in (hold_id, booked_id)
   order by t.id
     for update;

  select * into v_hold from public.transactions as t where t.id = hold_id;
  select * into v_booked from public.transactions as t where t.id = booked_id;

  if v_hold.id is null or v_hold.status <> 'HOLD' then
    raise exception 'pair_hold: % is not a hold', hold_id using errcode = '22023';
  end if;
  if v_booked.id is null or v_booked.status <> 'BOOK' or v_booked.origin <> 'bank' then
    raise exception 'pair_hold: % is not a booked bank row', booked_id using errcode = '22023';
  end if;
  if v_hold.account_id is distinct from v_booked.account_id then
    raise exception 'pair_hold: the hold and the booked row are on different accounts'
      using errcode = '22023';
  end if;

  if v_hold.hold_state = 'paired' then
    if v_hold.paired_with = booked_id then
      return;
    end if;
    raise exception 'pair_hold: % is already paired with another row', hold_id
      using errcode = '22023';
  end if;

  v_previous_source := current_setting('finhub.source', true);
  v_previous_marker := current_setting('finhub.pair_hold', true);
  perform set_config('finhub.source', 'hold', true);
  perform set_config('finhub.pair_hold', hold_id::text, true);

  update public.transactions as t
     set hold_state = 'paired',
         paired_with = booked_id
   where t.id = hold_id;

  -- The carries (steps 2.2 and 2.4, and the split), only while the switch is on. The booked
  -- row is written under the same `finhub.source = 'hold'`, with the marker now
  -- naming the booked row so the date pin lets this one write through.
  select s.carry into v_carry from private.carry_settings as s;
  if coalesce(v_carry, false) then
    -- The split (Podział 5). Read under both locks, so no save can add or remove a part on
    -- either row until this transaction ends.
    select sum(p.amount_minor),
           coalesce(jsonb_agg(jsonb_build_object('categoryId', p.category_id, 'amountMinor', p.amount_minor)
                              order by p.category_id), '[]'::jsonb)
      into v_hold_parts_sum, v_hold_parts_snapshot
      from public.transaction_split_parts as p
     where p.transaction_id = hold_id;
    v_booked_split := exists (
      select 1 from public.transaction_split_parts as p where p.transaction_id = booked_id
    );
    v_booked_paired := exists (
      select 1 from public.transaction_pair_members as m where m.transaction_id = booked_id
    );
    -- The split moves only onto a booked row that has no category of a member's own (manual) and
    -- no split of its own (AC35), is not a side of an own-transfer pair (a row never ends paired
    -- and split, §6a.4), and is in the hold's currency (a part's amount is in its transaction's
    -- currency). Anything else: the parts stay on the hidden hold and nothing here raises.
    v_move_parts := v_hold_parts_sum is not null
                    and v_hold.category_id is not null
                    and v_booked.category_source is distinct from 'manual'
                    and not v_booked_split
                    and not v_booked_paired
                    and v_hold.currency = v_booked.currency;

    -- A human category (category_source = 'manual', the only value a pick
    -- writes; sync AC14) is never replaced; an uncategorised hold carries
    -- no category at all. A booked row with its own split keeps its category
    -- whatever its source (AC28: SP013 would refuse the change, and the carry
    -- must never raise).
    if v_hold.category_id is not null
       and v_booked.category_source is distinct from 'manual'
       and not v_booked_split then
      v_category := v_hold.category_id;
      -- A moved split is a member's split: the source a saved split writes.
      v_category_source := case when v_move_parts then 'manual' else v_hold.category_source end;
    else
      v_category := v_booked.category_id;
      v_category_source := v_booked.category_source;
    end if;
    -- Exclusion is passed on only when the hold has it.
    v_excluded := v_booked.excluded_from_totals or v_hold.excluded_from_totals;
    v_date := v_hold.transaction_date_resolved;

    -- Written before any part is: the booked row has no part yet, so the
    -- category guard (SP013) has nothing to refuse.
    if v_category is distinct from v_booked.category_id
       or v_category_source is distinct from v_booked.category_source
       or v_excluded is distinct from v_booked.excluded_from_totals
       or v_date is distinct from v_booked.transaction_date_resolved
       or v_hold.inserted_at is distinct from v_booked.inserted_at then
      perform set_config('finhub.pair_hold', booked_id::text, true);
      update public.transactions as t
         set category_id = v_category,
             category_source = v_category_source,
             excluded_from_totals = v_excluded,
             transaction_date_resolved = v_date,
             inserted_at = v_hold.inserted_at
       where t.id = booked_id;
    end if;

    -- The split moves (AC33, AC34). The remainder is never stored: it is the booked amount minus
    -- the parts, so it absorbs a difference between the two amounts by construction. When the
    -- parts would leave 0,00 or less, none is copied and the booked row stays plain in the
    -- remainder's category (AC27's rule). Either way the hold's parts are deleted. Written as the
    -- owner, so the parts guard lets it through; `finhub.pair_hold` names the booked row, so the
    -- stamp keeps the hold's `updated_by`/`updated_at` (the carried-stamp trigger) and sets the
    -- booked row's currency. `finhub.split_save` is never set here: a carry is not a member's
    -- save and writes no `split` log entry.
    if v_move_parts then
      perform set_config('finhub.pair_hold', booked_id::text, true);
      if v_hold_parts_sum < v_booked.amount_minor then
        insert into public.transaction_split_parts
               (transaction_id, category_id, amount_minor, currency, updated_by, updated_at)
        select booked_id, p.category_id, p.amount_minor, v_booked.currency, p.updated_by, p.updated_at
          from public.transaction_split_parts as p
         where p.transaction_id = hold_id
         order by p.category_id;
      end if;
      delete from public.transaction_split_parts as p where p.transaction_id = hold_id;
    end if;

    -- Step 2.4: cleared state. Each member's cleared row on the hold is copied
    -- to the booked row (AC14), same member and time; an existing row wins.
    insert into public.transaction_cleared (user_id, transaction_id, cleared_at)
    select c.user_id, booked_id, c.cleared_at
      from public.transaction_cleared as c
     where c.transaction_id = hold_id
    on conflict (user_id, transaction_id) do nothing;

    -- Step 2.4: the comment. Both rows are locked first, so a member saving
    -- over the same comment waits for this transaction.
    select * into v_hold_comment
      from public.transaction_comments as c
     where c.transaction_id = hold_id
       for update;

    if found then
      select * into v_booked_comment
        from public.transaction_comments as c
       where c.transaction_id = booked_id
         for update;

      if not found then
        update public.transaction_comments as c
           set transaction_id = booked_id
         where c.transaction_id = hold_id;
      else
        v_room := 2000
                  - char_length(v_booked_comment.body)
                  - char_length(v_marker);
        if v_room >= 2 then
          v_appended := case
            when char_length(v_hold_comment.body) <= v_room then v_hold_comment.body
            else left(v_hold_comment.body, v_room - 1) || chr(8230)
          end;
          update public.transaction_comments as c
             set body = v_booked_comment.body || v_marker || v_appended
           where c.transaction_id = booked_id;
        end if;
      end if;
    end if;

    -- CZĘŚCI (§4.5, §6): the hold's part comments, after the whole-comment carry, still inside the carry switch.
    -- Lock order: the booked row's whole comment (the hold's was locked above, or moved onto the booked row), then
    -- the hold's part comments.
    perform 1 from public.transaction_comments as c where c.transaction_id = booked_id for update;
    perform 1 from public.transaction_part_comments as c where c.transaction_id = hold_id for update;
    if exists (select 1 from public.transaction_part_comments as c where c.transaction_id = hold_id) then
      if coalesce(v_move_parts, false) and v_hold_parts_sum < v_booked.amount_minor then
        -- The parts were copied: each comment moves to the same part of the booked row (the remainder's to the
        -- remainder), keeping its author and time. The deferred guard sees the copied parts at commit.
        update public.transaction_part_comments as c
           set transaction_id = booked_id
         where c.transaction_id = hold_id;
      else
        -- The parts did not move (or would leave no remainder): every part comment is appended to the booked
        -- row's whole comment, below the "z blokady" block. The snapshot was read before the parts were deleted;
        -- the remainder's label is the hold's category, its amount the hold's amount minus the parts' sum. No
        -- actor: the author is the most recently saved part comment's.
        select coalesce(jsonb_agg(
                 jsonb_build_object(
                   'id', c.id,
                   'category', case when c.part is null then v_hold.category_id else c.part end,
                   'remainder', c.part is null,
                   'body', c.body,
                   'updatedBy', c.updated_by,
                   'updatedAt', c.updated_at)
                 order by c.id), '[]'::jsonb)
          into v_fold_lines
          from public.transaction_part_comments as c
         where c.transaction_id = hold_id;
        delete from public.transaction_part_comments as c where c.transaction_id = hold_id;
        perform private.fold_part_comments(
          booked_id, v_fold_lines, v_hold_parts_snapshot, (v_hold.amount_minor - v_hold_parts_sum)::bigint, null);
      end if;
    end if;
  end if;

  -- #141 (sosna spec §4.5 „A pair with a pending side", AC45, AC46, AC48): the own-transfer pair
  -- follows the money whatever the carry switch says. After the carry-switch block (B's carried
  -- category and date are in place), before the budget-mark block. The pairing advisory lock was
  -- taken first, above, before H and B were locked `for update`; every other pair writer takes it
  -- too, so no pair can form on B, H or R meanwhile. Nothing here may raise.
  select p.* into v_pair
    from public.transaction_pair_members as m
    join public.transaction_pairs as p on p.id = m.pair_id
   where m.transaction_id = hold_id;
  if v_pair.id is not null then
    select * into v_partner
      from public.transactions as t
     where t.id = case when v_pair.debit_id = hold_id then v_pair.credit_id else v_pair.debit_id end;
    -- B as it is now, after the carries.
    select * into v_booked_now from public.transactions as t where t.id = booked_id;

    if v_partner.id is not null
       and v_booked_now.direction = v_hold.direction
       and v_booked_now.amount_minor = v_partner.amount_minor
       and v_booked_now.currency = v_partner.currency
       and not exists (select 1 from public.transaction_pair_members as m where m.transaction_id = booked_id)
       and not exists (select 1 from public.transaction_split_parts as s where s.transaction_id = booked_id) then
      -- AC45: the pair moves to B, keeping its id, evidence, formed_by and formed_at. The window is
      -- not re-checked (see the header). A member's direct delete does not take the advisory lock:
      -- a pair deleted meanwhile updates no row, and the move is skipped whole.
      update public.transaction_pairs as p
         set debit_id = case when p.debit_id = hold_id then booked_id else p.debit_id end,
             credit_id = case when p.credit_id = hold_id then booked_id else p.credit_id end
       where p.id = v_pair.id
         and hold_id in (p.debit_id, p.credit_id);
      get diagnostics v_pair_rows = row_count;
      if v_pair_rows = 1 then
        update public.transaction_pair_members as m
           set transaction_id = booked_id
         where m.transaction_id = hold_id
           and m.pair_id = v_pair.id;

        -- No trigger logs an UPDATE of the pair tables: the two entries are written here.
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values
          (null, 'transaction', booked_id::text, 'update', 'pair', null, to_jsonb(v_partner.id), 'hold'),
          (null, 'transaction', v_partner.id::text, 'update', 'pair', to_jsonb(hold_id), to_jsonb(booked_id), 'hold');

        -- AC29 between B and R: exactly one categorised side gives its category to the other, never
        -- overwriting. Neither is split (B checked above; R is a pair side, and a split row never
        -- is), so the split guard has nothing to refuse.
        perform set_config('finhub.source', 'pair', true);
        update public.transactions as t
           set category_id = o.category_id, category_source = 'pair'
          from public.transactions as o
         where t.id in (booked_id, v_partner.id)
           and o.id in (booked_id, v_partner.id)
           and o.id <> t.id
           and t.category_id is null
           and o.category_id is not null;
        perform set_config('finhub.source', 'hold', true);
      end if;
    else
      -- AC46 (and B already paired, B split, a direction mismatch): the pair is removed by the
      -- system path (section 3): no break mark, no category cleared, logged `hold`.
      v_previous_removal := current_setting('finhub.pair_removal', true);
      perform set_config('finhub.pair_removal', v_pair.id::text, true);
      delete from public.transaction_pairs as p where p.id = v_pair.id;
      perform set_config('finhub.pair_removal', coalesce(v_previous_removal, ''), true);
    end if;
  end if;

  -- AC48: an "unpaired by a member" mark on H moves to B; dropped when B already has one.
  insert into public.transaction_pair_breaks (transaction_id, broken_at, broken_by)
  select booked_id, b.broken_at, b.broken_by
    from public.transaction_pair_breaks as b
   where b.transaction_id = hold_id
  on conflict (transaction_id) do nothing;
  delete from public.transaction_pair_breaks as b where b.transaction_id = hold_id;

  -- B3b: marks follow the money even with the carry switch off. A paired hold never
  -- expires, so leaving a mark on it would hide that intent forever (§11 amendment).
  -- Nothing here may raise: choose an existing piece, then check BOTH tables under the
  -- transaction locks before every single-row write. Existing target marks always win.
  perform set_config('finhub.pair_hold', booked_id::text, true);
  for v_mark in
    select p.id, p.part, true as is_pin
      from public.budget_pins as p where p.transaction_id = hold_id
    union all
    select f.id, f.part, false as is_pin
      from public.budget_one_offs as f where f.transaction_id = hold_id
    order by part nulls first
  loop
    v_target_part := null;
    -- A booked row's own part of the same category is not a copied hold part. Also,
    -- v_move_parts can be true when the parts were deleted without being copied.
    if v_mark.part is not null
       and coalesce(v_move_parts, false)
       and v_hold_parts_sum < v_booked.amount_minor
       and exists (
         select 1 from public.transaction_split_parts as p
          where p.transaction_id = booked_id and p.category_id = v_mark.part
       ) then
      v_target_part := v_mark.part;
    end if;

    v_target_marked := exists (
      select 1 from public.budget_pins as p
       where p.transaction_id = booked_id and p.part is not distinct from v_target_part
    ) or exists (
      select 1 from public.budget_one_offs as f
       where f.transaction_id = booked_id and f.part is not distinct from v_target_part
    );
    if v_mark.is_pin then
      if v_target_marked then
        delete from public.budget_pins as p where p.id = v_mark.id;
      else
        update public.budget_pins as p
           set transaction_id = booked_id, part = v_target_part
         where p.id = v_mark.id;
      end if;
    else
      if v_target_marked then
        delete from public.budget_one_offs as f where f.id = v_mark.id;
      else
        update public.budget_one_offs as f
           set transaction_id = booked_id, part = v_target_part
         where f.id = v_mark.id;
      end if;
    end if;
  end loop;

  perform set_config('finhub.pair_hold', coalesce(v_previous_marker, ''), true);
  perform set_config('finhub.source', coalesce(v_previous_source, ''), true);
end;
$$;

revoke all on function public.pair_hold(uuid, uuid) from public, anon, authenticated;
grant execute on function public.pair_hold(uuid, uuid) to service_role;
