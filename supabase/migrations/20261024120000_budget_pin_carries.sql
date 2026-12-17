-- Budżet B3b (.ai/specs/2026-10-19-budget-2027.md §4.3, §4.5 Holds, §8 rows 1-2,
-- §11; board #126, epic #122): pins and flags follow split saves, hold pairing and expiry.
-- Satisfies AC14, AC15, AC35 with §11's carry refinement, and the vanished-piece/expiry rules.
-- Follows B1, B3a and B2; no changes to those migrations, tables, guards or policies.
-- DEPLOY: B3a and B3b reach production together; apply the migrations BEFORE deploying sync.
--
-- NOT HERE: screens, server actions, figures, or any other carry. Category, exclusion, date,
-- cleared-state, comment and split carries stay exactly as in 20261009120000, switch included.
--
-- THE THREE WRITERS. Latest bodies copied verbatim with only the B3b additions below:
-- apply_split_save_request and pair_hold from 20261009120000_split_pending_holds.sql;
-- drop_split_on_amount_change from 20261009100000_split_transactions.sql. Every original
-- revoke/grant is restated. The split trigger functions remain revoked from service_role;
-- in particular no service-executable function sets finhub.split_save.
--
-- SPLITS. After re-insertion, save deletes only non-null marks whose category no longer has
-- a part; survivors and the remainder keep their marks. An amount change that drops all parts
-- drops every non-null mark. B3a's log triggers record each delete, actor auth.uid(); amount
-- changes scope finhub.source to activity_log_source('app') and restore it, matching the split
-- entry's app (sync) / manual (member cash edit) source. No new split log or stamp behaviour.
--
-- HOLD CARRY. After the existing split carry and outside the carry switch, unconditionally set
-- finhub.pair_hold to booked_id. As the owner, process hold pins UNION ALL flags in part order,
-- NULL first, one UPDATE/DELETE at a time. A remainder maps to the booked remainder; an extra
-- part maps to the same category ONLY when v_move_parts is true, its sum is below the booked
-- amount, and that booked part exists; otherwise it maps to the remainder. The first mark at
-- an empty target wins; a target mark in EITHER table drops the hold's mark instead. An UPDATE
-- keeps id, member and time; B3a logs changed fields with source hold. All hold marks leave.
-- No new exception: BOOK and part existence are established, both tables are rechecked before
-- every write, and both transaction rows are already locked FOR UPDATE. B3a's writers first
-- lock the same transaction row, so they cannot insert a conflicting target between checks.
-- Owner plus marker bypasses only the B3a checks the carry must bypass; a DO assertion below
-- requires pair_hold and both mark tables to share an owner. The existing marker/source restore
-- and the function's argument errors and same-pair idempotent return are unchanged.
--
-- EXPIRY. budget_drop_stale_hold_marks(date), definer with empty search_path, service_role only,
-- deletes marks on expired HOLD rows purchased strictly before its argument and returns the
-- combined delete count. No extra row locks: expired holds cannot receive new marks (BU010),
-- and a racing unpin is harmless. Logs use app, with the previous source restored. Sync passes
-- holdPairingWindows(now).expiredHoldsFrom after runSync in an isolated try/catch, only while
-- holdsEnabled; no new port and no TypeScript copy of the expiry rule.
--
-- ERROR CODES: none new. Existing split/pair validation and privilege refusals are unchanged.

-- 1. Split save: keep remainder and surviving part keys.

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

-- 2. Amount change: remove the vanished extra pieces.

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
  perform set_config('finhub.source', coalesce(v_previous_source, ''), true);

  insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
  values (auth.uid(), 'transaction', new.id::text, 'update', 'split', v_before, '[]'::jsonb,
          public.activity_log_source('app'));
  return null;
end;
$$;

revoke all on function public.drop_split_on_amount_change() from public, anon, authenticated, service_role;

-- 3. Hold pairing: marks move whatever the carry switch says.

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
  -- B3b: one mark at a time; nondeferrable piece keys and cross-table exclusion.
  v_mark record;
  v_target_part uuid;
  v_target_marked boolean;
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
    select sum(p.amount_minor) into v_hold_parts_sum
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
        v_room := 500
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
  end if;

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

do $$
declare
  v_owner oid := (select p.proowner from pg_catalog.pg_proc as p
                  where p.oid = 'public.pair_hold(uuid, uuid)'::regprocedure);
begin
  if v_owner is distinct from (select c.relowner from pg_catalog.pg_class as c
                               where c.oid = 'public.budget_pins'::regclass)
     or v_owner is distinct from (select c.relowner from pg_catalog.pg_class as c
                                  where c.oid = 'public.budget_one_offs'::regclass) then
    raise exception 'budget_pin_carries: pair_hold must be owned by the owner of budget_pins and budget_one_offs';
  end if;
end;
$$;

-- 4. Expired holds beyond the pairing window.

create function public.budget_drop_stale_hold_marks(p_expired_before date)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_previous_source text;
  v_pins integer;
  v_flags integer;
begin
  v_previous_source := current_setting('finhub.source', true);
  perform set_config('finhub.source', 'app', true);

  delete from public.budget_pins as p
   using public.transactions as t
   where p.transaction_id = t.id
     and t.status = 'HOLD' and t.hold_state = 'expired'
     and t.transaction_date_resolved < p_expired_before;
  get diagnostics v_pins = row_count;

  delete from public.budget_one_offs as f
   using public.transactions as t
   where f.transaction_id = t.id
     and t.status = 'HOLD' and t.hold_state = 'expired'
     and t.transaction_date_resolved < p_expired_before;
  get diagnostics v_flags = row_count;

  perform set_config('finhub.source', coalesce(v_previous_source, ''), true);
  return v_pins + v_flags;
end;
$$;

revoke all on function public.budget_drop_stale_hold_marks(date) from public, anon, authenticated;
grant execute on function public.budget_drop_stale_hold_marks(date) to service_role;
