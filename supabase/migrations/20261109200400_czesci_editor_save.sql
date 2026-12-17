-- CZĘŚCI, step 1.4b (.ai/specs/2026-11-09-czesci-card-in-details.md §6 "Marks of a re-categorised row" and "The editor
-- save's processing order and keys", §7 "The editor's save"; AC33 and AC35 database halves, AC45, AC46 database halves,
-- AC50, AC51, AC54, AC60, AC61, AC62, AC63, AC72 write half for the editor's save):
--
--   1. `private.split_parse_shape`, `private.split_check_status`, `private.split_check_state` — the split validation that
--      was inline in `apply_split_save_request` (20261109200200_part_comment_folds.sql, itself from
--      20261024120000_budget_pin_carries.sql:47-233), moved into one set of private functions both writers call. The
--      key-set check takes `p_allow_from` so the editor's parts may also carry `from`. Same codes, same messages, same
--      order of checks (shape before the locks; status, then the rest after them).
--   2. `apply_split_save_request` rewritten onto them. Nothing else in it moves: the 1.3 fold of vanished part
--      comments, the marker, the log stash, the cleared row.
--   3. `public.save_czesci(p_transaction_id, p_save jsonb)` — the editor's one-transaction save: structure, part
--      comments, budget places, folds. Security definer, empty `search_path`, `is_household_member()` first, granted
--      to `authenticated` only. §6's processing order, steps 1-9, is followed line by line; the comments mark the steps.
--
-- Depends on step 1.1's table (`transaction_part_comments`) and step 1.3's `private.fold_part_comments`. It touches
-- nothing of 1.4a (`save_part_comment`) or 1.5 (search).
--
-- WHY THE MARKS ARE HANDLED BY HAND (§6). Run as the owner, `guard_budget_piece` (security invoker,
-- 20261030190000_budget_piece_counts_in_totals.sql:24-136) does its full BU010-BU019 checks (the hold-carry bypass needs
-- `finhub.pair_hold` naming this transaction, which this function never sets), but its by/at stamp is for
-- `current_user = 'authenticated'` only, so this function writes `pinned_by`/`pinned_at`/`flagged_by`/`flagged_at`
-- itself. The piece keys are not deferrable (20261024100000_budget_pins.sql:88,100), so a re-categorised row's mark
-- is read and deleted first (M1) and re-inserted under its new category at the end (M3).
--
-- LOCK ORDER (§6, as `pair_hold`): the pairing advisory lock, the transaction `for update`, the categories
-- `for share`, the whole comment `for update`, the part comments `for update`.

-- ---------------------------------------------------------------------------
-- 1. The shared split validator
-- ---------------------------------------------------------------------------

-- Shape: no table is read. Returns the part categories, amounts and (editor only) `from` values in the payload's
-- order, and the sum of the amounts. Moved verbatim from the head of `apply_split_save_request`, with `p_allow_from`.
create function private.split_parse_shape(
  p_transaction_id uuid,
  p_remainder_category_id uuid,
  p_parts jsonb,
  p_allow_from boolean,
  out o_category_ids uuid[],
  out o_amounts numeric[],
  out o_froms uuid[],
  out o_amount_sum numeric
)
language plpgsql
set search_path = ''
as $$
declare
  c_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_item jsonb;
  v_keys text[];
  v_from jsonb;
  v_amount numeric;
begin
  o_category_ids := '{}';
  o_amounts := '{}';
  o_froms := '{}';
  o_amount_sum := 0;

  if p_transaction_id is null then
    raise exception 'SP001: unknown transaction' using errcode = 'SP001';
  end if;
  if p_parts is null or jsonb_typeof(p_parts) is distinct from 'array' then
    raise exception 'SP006: the parts must be a JSON array' using errcode = 'SP006';
  end if;
  for v_item in select e.value from jsonb_array_elements(p_parts) as e loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      raise exception 'SP006: a part has exactly a uuid categoryId and an integer amountMinor'
        using errcode = 'SP006';
    end if;
    v_keys := (select array_agg(k order by k collate "C") from jsonb_object_keys(v_item) as k);
    if v_keys is distinct from array['amountMinor', 'categoryId']::text[]
       and not (p_allow_from and v_keys is not distinct from array['amountMinor', 'categoryId', 'from']::text[]) then
      raise exception 'SP006: a part has exactly a uuid categoryId and an integer amountMinor'
        using errcode = 'SP006';
    end if;
    if jsonb_typeof(v_item -> 'categoryId') is distinct from 'string'
       or (v_item ->> 'categoryId') !~ c_uuid
       or jsonb_typeof(v_item -> 'amountMinor') is distinct from 'number'
       or (v_item ->> 'amountMinor') !~ '^-?[0-9]+$' then
      raise exception 'SP006: a part has exactly a uuid categoryId and an integer amountMinor'
        using errcode = 'SP006';
    end if;
    v_from := v_item -> 'from';
    if v_from is null or jsonb_typeof(v_from) = 'null' then
      o_froms := array_append(o_froms, null::uuid);
    elsif jsonb_typeof(v_from) = 'string' and (v_from #>> '{}') ~ c_uuid then
      o_froms := array_append(o_froms, (v_from #>> '{}')::uuid);
    else
      raise exception 'SP006: a part''s from is null or a uuid' using errcode = 'SP006';
    end if;
    v_amount := (v_item ->> 'amountMinor')::numeric;
    if v_amount <= 0 then
      raise exception 'SP007: a part''s amount must be more than zero' using errcode = 'SP007';
    end if;
    o_category_ids := o_category_ids || (v_item ->> 'categoryId')::uuid;
    o_amounts := o_amounts || v_amount;
    o_amount_sum := o_amount_sum + v_amount;
  end loop;
  if p_remainder_category_id is null then
    raise exception 'SP009: the remainder needs a category' using errcode = 'SP009';
  end if;
  if cardinality(o_category_ids) <> (select count(distinct x) from unnest(o_category_ids) as x)
     or p_remainder_category_id = any (o_category_ids) then
    raise exception 'SP010: a category is named twice in the split' using errcode = 'SP010';
  end if;
end;
$$;

revoke all on function private.split_parse_shape(uuid, uuid, jsonb, boolean) from public, anon, authenticated, service_role;

-- SP002 (AC2). Read from the row as locked by the caller. A hold that is `paired` or `expired` is hidden.
create function private.split_check_status(p_transaction public.transactions)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if not (p_transaction.status = 'BOOK'
          or (p_transaction.status = 'HOLD' and p_transaction.hold_state = 'pending')) then
    raise exception 'SP002: only a booked transaction or a pending hold can be split' using errcode = 'SP002';
  end if;
end;
$$;

revoke all on function private.split_check_status(public.transactions) from public, anon, authenticated, service_role;

-- SP003-SP005, SP008, SP011, SP012 (AC2, AC14), after the caller's locks. Moved verbatim from
-- `apply_split_save_request`, in the same order.
create function private.split_check_state(
  p_transaction public.transactions,
  p_remainder_category_id uuid,
  p_part_category_ids uuid[],
  p_sum numeric
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from public.transaction_pair_members as m where m.transaction_id = p_transaction.id) then
    raise exception 'SP003: a side of an own-transfer pair cannot be split' using errcode = 'SP003';
  end if;
  if exists (
    select 1 from public.categories as c
     where c.id in (p_transaction.category_id, p_remainder_category_id) and c.is_own_transfer
  ) then
    raise exception 'SP004: an own-transfer transaction cannot be split' using errcode = 'SP004';
  end if;
  if p_transaction.amount_minor < 2 then
    raise exception 'SP005: a transaction under 0,02 zł cannot be split' using errcode = 'SP005';
  end if;

  if p_sum >= p_transaction.amount_minor then
    raise exception 'SP008: the parts must leave a remainder above zero' using errcode = 'SP008';
  end if;
  if (select count(*) from public.categories as c where c.id = any (p_part_category_ids || p_remainder_category_id))
       <> cardinality(p_part_category_ids) + 1 then
    raise exception 'SP012: a category does not exist' using errcode = 'SP012';
  end if;
  if exists (select 1 from public.categories as c where c.id = any (p_part_category_ids) and c.is_own_transfer) then
    raise exception 'SP011: a part cannot be an own-transfer category' using errcode = 'SP011';
  end if;
  if p_remainder_category_id is distinct from p_transaction.category_id
     and not exists (select 1 from public.categories as c where c.id = p_remainder_category_id and c.active) then
    raise exception 'SP012: the remainder''s category is no longer active' using errcode = 'SP012';
  end if;
  if exists (
    select 1
      from unnest(p_part_category_ids) as x(id)
      join public.categories as c on c.id = x.id
     where not c.active
       and not exists (
         select 1 from public.transaction_split_parts as p
          where p.transaction_id = p_transaction.id and p.category_id = x.id
       )
  ) then
    raise exception 'SP012: a new part''s category is no longer active' using errcode = 'SP012';
  end if;
end;
$$;

revoke all on function private.split_check_state(public.transactions, uuid, uuid[], numeric)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Small payload helpers for the editor's save (shape only; SP006 on a malformed payload)
-- ---------------------------------------------------------------------------

-- A JSON value that must be null or a uuid string.
create function private.czesci_key(p_value jsonb)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_value is null or jsonb_typeof(p_value) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_value) = 'string'
     and (p_value #>> '{}') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return (p_value #>> '{}')::uuid;
  end if;
  raise exception 'SP006: expected null or a uuid' using errcode = 'SP006';
end;
$$;

-- A JSON array, or absent/null (= empty).
create function private.czesci_array(p_value jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_value is null or jsonb_typeof(p_value) = 'null' then
    return '[]'::jsonb;
  end if;
  if jsonb_typeof(p_value) = 'array' then
    return p_value;
  end if;
  raise exception 'SP006: expected a JSON array' using errcode = 'SP006';
end;
$$;

-- An object whose keys are all named, and in which every required key is present. False for anything but an object.
create function private.czesci_keys_ok(p_obj jsonb, p_required text[], p_optional text[])
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_obj is null or jsonb_typeof(p_obj) is distinct from 'object' then
    return false;
  end if;
  return not exists (select 1 from jsonb_object_keys(p_obj) as k where k <> all (p_required || p_optional))
     and not exists (select 1 from unnest(p_required) as r where not jsonb_exists(p_obj, r));
end;
$$;

create function private.czesci_timestamp(p_value jsonb)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_value is null or jsonb_typeof(p_value) is distinct from 'string' then
    raise exception 'SP006: expected a timestamp' using errcode = 'SP006';
  end if;
  return (p_value #>> '{}')::timestamptz;
exception
  when sqlstate '22007' or sqlstate '22008' then
    raise exception 'SP006: expected a timestamp' using errcode = 'SP006';
end;
$$;

-- One line of the fold set, the shape `private.fold_part_comments` reads (20261109200200:46-55).
create function private.czesci_line(
  p_id uuid, p_category uuid, p_remainder boolean, p_body text, p_by uuid, p_at timestamptz
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_id, 'category', p_category, 'remainder', p_remainder,
    'body', p_body, 'updatedBy', p_by, 'updatedAt', p_at);
$$;

revoke all on function private.czesci_key(jsonb) from public, anon, authenticated, service_role;
revoke all on function private.czesci_array(jsonb) from public, anon, authenticated, service_role;
revoke all on function private.czesci_keys_ok(jsonb, text[], text[]) from public, anon, authenticated, service_role;
revoke all on function private.czesci_timestamp(jsonb) from public, anon, authenticated, service_role;
revoke all on function private.czesci_line(uuid, uuid, boolean, text, uuid, timestamptz)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. The legacy split save, onto the shared validator
-- ---------------------------------------------------------------------------

-- Latest body: 20261109200200_part_comment_folds.sql:135-362. Signature, owner, revoke unchanged. Only the shape block
-- and the checks after the locks are replaced by the calls to the shared validator (CZĘŚCI 1.4b).
create or replace function public.apply_split_save_request()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  p_transaction_id uuid := new.transaction_id;
  p_remainder_category_id uuid := new.remainder_category_id;
  p_parts jsonb := new.parts;
  v_part_category_ids uuid[] := '{}';
  v_part_amounts numeric[] := '{}';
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

  -- ---- shape (the shared validator; the legacy parts carry no `from`) -----
  select s.o_category_ids, s.o_amounts, s.o_amount_sum
    into v_part_category_ids, v_part_amounts, v_sum
    from private.split_parse_shape(p_transaction_id, p_remainder_category_id, p_parts, false) as s;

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

  -- ---- the transaction (AC2) and the parts (AC14), the shared validator ---
  -- A booked row or a pending hold (S3 superseded 2026-10-09). A hold that is `paired` or
  -- `expired` is hidden and no longer the member's row. Read after the row lock and the pairing
  -- lock, so a hold that `pair_hold` booked meanwhile is seen `paired` here (pair_hold takes the
  -- same two locks in the same order).
  perform private.split_check_status(v_transaction);
  perform private.split_check_state(v_transaction, p_remainder_category_id, v_part_category_ids, v_sum);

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

-- ---------------------------------------------------------------------------
-- 4. The editor's save
-- ---------------------------------------------------------------------------

-- p_save (§7):
--   { structure: null | { expectedAmountMinor, remainderCategoryId, parts: [{ categoryId, from, amountMinor }] },
--     comments: [{ part, body }], budget: [{ part, place, itemId }], removed: [{ part, comment, seenUpdatedAt }] }
-- Keys: `from` and `removed[].part` name pre-save categories; `comments[].part` and `budget[].part` name post-save
-- categories; NULL is the remainder in both. A malformed payload raises SP006 (no code of §7 names it: the same code the
-- legacy save raises for a malformed `parts`). Other refusals: 42501 not a member; SP001/SP002 the transaction; SP008 the
-- amount changed (AC35) or the parts leave no remainder; SP003-SP012 as `save_split`; BU010-BU019 from the marks' guard
-- (a `budget` entry, or a moved mark's re-insert that is not an eligibility refusal); 23514 a part comment over 500.
create function public.save_czesci(p_transaction_id uuid, p_save jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_structure jsonb;
  v_comments jsonb;
  v_budget jsonb;
  v_removed jsonb;
  v_has_structure boolean;
  v_transaction public.transactions;
  v_expected bigint;
  v_remainder_category_id uuid;
  v_cats uuid[] := '{}';
  v_amounts numeric[] := '{}';
  v_froms uuid[] := '{}';
  v_froms_nn uuid[];
  v_sum numeric := 0;
  v_removed_parts uuid[] := '{}';
  v_budget_parts uuid[] := '{}';
  v_seen uuid[];
  v_entry jsonb;
  v_key uuid;
  v_text text;
  v_place text;
  v_item uuid;
  v_exists boolean;
  v_row public.transaction_part_comments;
  v_x uuid;
  v_idx integer;
  -- The stored state before any write (the fold helper's snapshot, and the structure comparison).
  v_before jsonb;
  v_stored_cats uuid[];
  v_stored_sum numeric;
  v_remainder_amount bigint;
  -- After the save: the extra parts, and the remainder's category (its label in a fold).
  v_after_cats uuid[];
  v_remainder_after uuid;
  v_new_parts jsonb;
  v_previous_marker text;
  v_previous_before text;
  v_rows integer;
  v_fold jsonb := '[]'::jsonb;
  v_null_joined boolean := false;
  v_fold_it boolean;
  -- M1/M3: the marks of re-categorised rows.
  v_moved jsonb := '[]'::jsonb;
  v_mark_item uuid;
  v_mark_by uuid;
  v_mark_at timestamptz;
begin
  if not public.is_household_member() then
    raise exception 'save_czesci: caller is not a household member with a TOTP session'
      using errcode = '42501';
  end if;

  -- A caller can pre-set any transaction-local `finhub.*` setting before calling; the guards and triggers below honour them
  -- while this function writes as its owner (known-traps #1). This function owns none of them at this point: clear every
  -- one before any write. (`finhub.split_save` / `finhub.split_before` are set by this function itself, further down.)
  perform set_config('finhub.pair_hold', '', true);
  perform set_config('finhub.pair_removal', '', true);
  perform set_config('finhub.pair_undo', '', true);
  perform set_config('finhub.split_save', '', true);
  perform set_config('finhub.split_before', '', true);
  perform set_config('finhub.source', '', true);
  if p_transaction_id is null then
    raise exception 'SP001: unknown transaction' using errcode = 'SP001';
  end if;

  -- ---- step 1. Locks, then checks ---------------------------------------
  -- The pairing lock, then the transaction `for update`, then its status (SP001/SP002): always, whether or not
  -- `structure` is present, so a hold booked meanwhile gives SP002 (AC36).
  perform pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0));

  select * into v_transaction
    from public.transactions as t
   where t.id = p_transaction_id
     for update;
  if not found then
    raise exception 'SP001: unknown transaction' using errcode = 'SP001';
  end if;
  perform private.split_check_status(v_transaction);

  -- The payload's shape (reads no table). Needed here: the categories to lock come from `structure`.
  if not private.czesci_keys_ok(p_save, array[]::text[], array['structure', 'comments', 'budget', 'removed']::text[]) then
    raise exception 'SP006: the save is an object of structure, comments, budget and removed'
      using errcode = 'SP006';
  end if;
  v_structure := p_save -> 'structure';
  if v_structure is not null and jsonb_typeof(v_structure) = 'null' then
    v_structure := null;
  end if;
  v_has_structure := v_structure is not null;
  v_comments := private.czesci_array(p_save -> 'comments');
  v_budget := private.czesci_array(p_save -> 'budget');
  v_removed := private.czesci_array(p_save -> 'removed');

  if v_has_structure then
    if not private.czesci_keys_ok(v_structure, array['expectedAmountMinor', 'remainderCategoryId', 'parts']::text[],
                                  array[]::text[])
       or jsonb_typeof(v_structure -> 'expectedAmountMinor') is distinct from 'number'
       or (v_structure ->> 'expectedAmountMinor') !~ '^-?[0-9]+$' then
      raise exception 'SP006: structure has expectedAmountMinor, remainderCategoryId and parts'
        using errcode = 'SP006';
    end if;
    v_expected := (v_structure ->> 'expectedAmountMinor')::bigint;
    v_remainder_category_id := private.czesci_key(v_structure -> 'remainderCategoryId');
    select s.o_category_ids, s.o_amounts, s.o_froms, s.o_amount_sum
      into v_cats, v_amounts, v_froms, v_sum
      from private.split_parse_shape(p_transaction_id, v_remainder_category_id, v_structure -> 'parts', true) as s;
  end if;

  for v_entry in select e.value from jsonb_array_elements(v_comments) as e loop
    if not private.czesci_keys_ok(v_entry, array['part', 'body']::text[], array[]::text[])
       or jsonb_typeof(v_entry -> 'body') is distinct from 'string' then
      raise exception 'SP006: a comment entry is a part and a body' using errcode = 'SP006';
    end if;
    perform private.czesci_key(v_entry -> 'part');
    -- Every entry obeys the part comment's length rule (1..500 after trimming, in characters), including one whose
    -- key has vanished and whose text would only be folded (§8: a client bug raises 23514 and rolls back).
    if char_length(btrim(v_entry ->> 'body', E' \t\r\n')) > 500 then
      raise exception 'a part comment is at most 500 characters' using errcode = '23514';
    end if;
  end loop;

  for v_entry in select e.value from jsonb_array_elements(v_budget) as e loop
    if not private.czesci_keys_ok(v_entry, array['part', 'place']::text[], array['itemId']::text[])
       or (v_entry ->> 'place') is null
       or (v_entry ->> 'place') <> all (array['line', 'pin', 'one_off']::text[]) then
      raise exception 'SP006: a budget entry is a part, a place (line, pin or one_off) and an itemId'
        using errcode = 'SP006';
    end if;
    v_key := private.czesci_key(v_entry -> 'part');
    if v_key is not null then
      v_budget_parts := array_append(v_budget_parts, v_key);
    end if;
    if (v_entry ->> 'place') = 'pin' and private.czesci_key(v_entry -> 'itemId') is null then
      raise exception 'SP006: a pin needs an itemId' using errcode = 'SP006';
    end if;
  end loop;

  for v_entry in select e.value from jsonb_array_elements(v_removed) as e loop
    if not private.czesci_keys_ok(v_entry, array['part', 'comment']::text[], array['seenUpdatedAt']::text[])
       or (v_entry ->> 'comment') is null
       or (v_entry ->> 'comment') <> all (array['append', 'delete']::text[]) then
      raise exception 'SP006: a removed entry is a part, a comment (append or delete) and a seenUpdatedAt'
        using errcode = 'SP006';
    end if;
    v_key := private.czesci_key(v_entry -> 'part');
    if v_key is null then
      raise exception 'SP006: a removed part is a category' using errcode = 'SP006';
    end if;
    if (v_entry ->> 'comment') = 'delete' then
      perform private.czesci_timestamp(v_entry -> 'seenUpdatedAt');
    end if;
    v_removed_parts := array_append(v_removed_parts, v_key);
  end loop;

  -- Then the categories `for share` (in id order), the whole comment and the part comments `for update`.
  if v_has_structure then
    perform 1
      from public.categories as c
     where c.id = any (v_cats || v_remainder_category_id)
     order by c.id
       for share;
  end if;
  perform 1 from public.transaction_comments as c where c.transaction_id = p_transaction_id for update;
  perform 1 from public.transaction_part_comments as c
   where c.transaction_id = p_transaction_id order by c.id for update;

  -- With `structure`: the amount check (AC35), the validation (SP001-SP012 as `save_split`), the `from` validation.
  if v_has_structure then
    if v_transaction.amount_minor <> v_expected then
      raise exception 'SP008: the transaction''s amount changed' using errcode = 'SP008';
    end if;
    perform private.split_check_state(v_transaction, v_remainder_category_id, v_cats, v_sum);

    v_froms_nn := array(select f from unnest(v_froms) as f where f is not null);
    if cardinality(v_froms_nn) <> (select count(distinct f) from unnest(v_froms_nn) as f)
       or v_froms_nn && v_removed_parts then
      raise exception 'SP006: a from is named twice, or is also removed' using errcode = 'SP006';
    end if;
  else
    v_froms_nn := '{}';
  end if;

  -- ---- the state before any write ---------------------------------------
  select coalesce(jsonb_agg(
           jsonb_build_object('categoryId', p.category_id, 'amountMinor', p.amount_minor)
           order by p.category_id), '[]'::jsonb),
         coalesce(array_agg(p.category_id order by p.category_id), '{}'::uuid[]),
         coalesce(sum(p.amount_minor), 0)
    into v_before, v_stored_cats, v_stored_sum
    from public.transaction_split_parts as p
   where p.transaction_id = p_transaction_id;
  v_remainder_amount := (v_transaction.amount_minor - v_stored_sum)::bigint;
  v_after_cats := case when v_has_structure then v_cats else v_stored_cats end;
  v_remainder_after := case when v_has_structure then v_remainder_category_id else v_transaction.category_id end;

  -- ---- step 2. Fold set and deletes (only with `structure`) -------------
  if v_has_structure then
    for v_entry in select e.value from jsonb_array_elements(v_removed) as e loop
      v_key := private.czesci_key(v_entry -> 'part');
      select c.* into v_row
        from public.transaction_part_comments as c
       where c.transaction_id = p_transaction_id and c.part = v_key;
      if found then
        -- `append`: the comment moves to the whole comment. `delete`: only if it is the version the editor saw;
        -- text another member wrote meanwhile is never deleted unseen.
        -- (A CASE cannot sit inside an IF condition: plpgsql ends the condition at the first THEN.)
        v_fold_it := case
          when (v_entry ->> 'comment') = 'append' then true
          else v_row.updated_at is distinct from private.czesci_timestamp(v_entry -> 'seenUpdatedAt')
        end;
        if v_fold_it then
          v_fold := v_fold || jsonb_build_array(
            private.czesci_line(v_row.id, v_key, false, v_row.body, v_row.updated_by, v_row.updated_at));
        end if;
        delete from public.transaction_part_comments as c where c.id = v_row.id;
      end if;
    end loop;

    -- Every other stored part the editor never saw (not a row's `from`, not removed): its comment is folded.
    v_seen := v_froms_nn || v_removed_parts;
    for v_row in
      select c.*
        from public.transaction_part_comments as c
       where c.transaction_id = p_transaction_id
         and c.part is not null
         and c.part <> all (v_seen)
       order by c.id
    loop
      v_fold := v_fold || jsonb_build_array(
        private.czesci_line(v_row.id, v_row.part, false, v_row.body, v_row.updated_by, v_row.updated_at));
      delete from public.transaction_part_comments as c where c.id = v_row.id;
    end loop;

    -- ---- step 3. Marks M1 ----------------------------------------------
    -- Every stored part that is not an unchanged row (a row whose `from` and category are the same) is moved,
    -- removed or unseen: its marks are read and deleted; a moved row's mark is remembered for M3.
    for v_x in
      select p.category_id from public.transaction_split_parts as p
       where p.transaction_id = p_transaction_id order by p.category_id
    loop
      v_idx := array_position(v_froms, v_x);
      if v_idx is not null and v_cats[v_idx] = v_x then
        continue;
      end if;
      delete from public.budget_pins as p
       where p.transaction_id = p_transaction_id and p.part = v_x
      returning p.item_id, p.pinned_by, p.pinned_at into v_mark_item, v_mark_by, v_mark_at;
      if found and v_idx is not null then
        v_moved := v_moved || jsonb_build_array(jsonb_build_object(
          'part', v_cats[v_idx], 'kind', 'pin', 'itemId', v_mark_item, 'by', v_mark_by, 'at', v_mark_at));
      end if;
      delete from public.budget_one_offs as f
       where f.transaction_id = p_transaction_id and f.part = v_x
      returning f.flagged_by, f.flagged_at into v_mark_by, v_mark_at;
      if found and v_idx is not null then
        v_moved := v_moved || jsonb_build_array(jsonb_build_object(
          'part', v_cats[v_idx], 'kind', 'one_off', 'by', v_mark_by, 'at', v_mark_at));
      end if;
    end loop;

    -- ---- step 4. The structure write, then the part comments' moves -----
    -- A structure equal to what is stored writes nothing, so the stamp stays (AC50). Written as `apply_split_save_request`
    -- writes: the markers, the parts replaced, the transaction updated (the `split` log entry hangs on it).
    select coalesce(jsonb_agg(
             jsonb_build_object('categoryId', x.c, 'amountMinor', x.a::bigint) order by x.c), '[]'::jsonb)
      into v_new_parts
      from unnest(v_cats, v_amounts) as x(c, a);

    if v_remainder_category_id is distinct from v_transaction.category_id or v_new_parts is distinct from v_before then
      v_previous_marker := current_setting('finhub.split_save', true);
      v_previous_before := current_setting('finhub.split_before', true);
      perform set_config('finhub.split_save', p_transaction_id::text, true);
      perform set_config('finhub.split_before', v_before::text, true);

      delete from public.transaction_split_parts as p where p.transaction_id = p_transaction_id;
      insert into public.transaction_split_parts (transaction_id, category_id, amount_minor, currency, updated_by)
      select p_transaction_id, x.c, x.a::bigint, v_transaction.currency, auth.uid()
        from unnest(v_cats, v_amounts) as x(c, a);

      update public.transactions as t
         set category_id = v_remainder_category_id,
             category_source = 'manual'
       where t.id = p_transaction_id;
      get diagnostics v_rows = row_count;
      if v_rows <> 1 then
        raise exception 'SP001: unknown transaction' using errcode = 'SP001';
      end if;

      perform set_config('finhub.split_before', coalesce(v_previous_before, ''), true);
      perform set_config('finhub.split_save', coalesce(v_previous_marker, ''), true);
    end if;

    -- A surviving part comment follows its row when the row's category changed. One statement, by the old key: a
    -- swap works under the deferred unique key. The comment keeps its author and time.
    update public.transaction_part_comments as c
       set part = m.new_part
      from (
        select f.old_part, f.new_part
          from unnest(v_froms, v_cats) as f(old_part, new_part)
         where f.old_part is not null and f.old_part <> f.new_part
      ) as m
     where c.transaction_id = p_transaction_id and c.part = m.old_part;
  end if;

  -- ---- steps 5 and 6. The `comments` entries ----------------------------
  for v_entry in select e.value from jsonb_array_elements(v_comments) as e loop
    v_key := private.czesci_key(v_entry -> 'part');
    v_text := btrim(v_entry ->> 'body', E' \t\r\n');
    -- A key exists when it names an extra part after the save; NULL exists when at least one extra part survives.
    v_exists := case when v_key is null then cardinality(v_after_cats) > 0 else v_key = any (v_after_cats) end;
    if v_exists then
      -- Step 5: update, insert or delete the row at that key (no ON CONFLICT: the key is deferrable).
      select c.* into v_row
        from public.transaction_part_comments as c
       where c.transaction_id = p_transaction_id and c.part is not distinct from v_key;
      if v_text = '' then
        if found then
          delete from public.transaction_part_comments as c where c.id = v_row.id;
        end if;
      elsif found then
        update public.transaction_part_comments as c
           set body = v_text, updated_by = auth.uid(), updated_at = now()
         where c.id = v_row.id;
      else
        insert into public.transaction_part_comments (transaction_id, part, body, updated_by, updated_at)
        values (p_transaction_id, v_key, v_text, auth.uid(), now());
      end if;
    else
      -- Step 6: the key does not exist; non-empty text joins the fold set under the entry's category (NULL: the
      -- remainder's). Its budget entry is dropped at step 7.
      if v_text <> '' then
        v_fold := v_fold || jsonb_build_array(private.czesci_line(
          null, coalesce(v_key, v_remainder_after), v_key is null, v_text, auth.uid(), now()));
      end if;
      -- /cto ruling on 1.4b stop 2 (2026-11-09): a NULL entry counts as "joined at step 6" even when its text is
      -- empty. The member deliberately deleted the remainder comment (AC61's replace semantics), so step 8 deletes
      -- the stored remainder row without folding it.
      if v_key is null then
        v_null_joined := true;
      end if;
    end if;
  end loop;

  -- ---- step 7. Marks M2 and M3 ------------------------------------------
  -- M2: each `budget` entry whose key exists replaces whatever mark that piece has, in either table. An entry for a
  -- key that does not exist is dropped. A refusal of the marks' guard (BU010-BU019) fails the save.
  for v_entry in select e.value from jsonb_array_elements(v_budget) as e loop
    v_key := private.czesci_key(v_entry -> 'part');
    v_exists := case when v_key is null then cardinality(v_after_cats) > 0 else v_key = any (v_after_cats) end;
    if not v_exists then
      continue;
    end if;
    v_place := v_entry ->> 'place';
    if v_place = 'line' then
      delete from public.budget_pins as p
       where p.transaction_id = p_transaction_id and p.part is not distinct from v_key;
      delete from public.budget_one_offs as f
       where f.transaction_id = p_transaction_id and f.part is not distinct from v_key;
    elsif v_place = 'pin' then
      -- Always written, even when the piece already has this pin: the guard must revalidate an explicit entry (§7)
      -- and the entry stamps the saving member and now (§6 M2).
      v_item := private.czesci_key(v_entry -> 'itemId');
      delete from public.budget_pins as p
       where p.transaction_id = p_transaction_id and p.part is not distinct from v_key;
      delete from public.budget_one_offs as f
       where f.transaction_id = p_transaction_id and f.part is not distinct from v_key;
      insert into public.budget_pins (transaction_id, part, item_id, pinned_by, pinned_at)
      values (p_transaction_id, v_key, v_item, auth.uid(), now());
    else
      delete from public.budget_pins as p
       where p.transaction_id = p_transaction_id and p.part is not distinct from v_key;
      delete from public.budget_one_offs as f
       where f.transaction_id = p_transaction_id and f.part is not distinct from v_key;
      insert into public.budget_one_offs (transaction_id, part, flagged_by, flagged_at)
      values (p_transaction_id, v_key, auth.uid(), now());
    end if;
  end loop;

  -- M3: each remembered mark goes back under its row's new category, with its remembered by/at, unless the save
  -- carries a `budget` entry for that piece (a `line` entry counts: no mark). A re-insert the guard refuses as an
  -- eligibility problem (BU010-BU017) is dropped; anything else fails the save.
  for v_entry in select e.value from jsonb_array_elements(v_moved) as e loop
    v_key := (v_entry ->> 'part')::uuid;
    if v_key = any (v_budget_parts) then
      continue;
    end if;
    begin
      if (v_entry ->> 'kind') = 'pin' then
        insert into public.budget_pins (transaction_id, part, item_id, pinned_by, pinned_at)
        values (p_transaction_id, v_key, (v_entry ->> 'itemId')::uuid,
                (v_entry ->> 'by')::uuid, (v_entry ->> 'at')::timestamptz);
      else
        insert into public.budget_one_offs (transaction_id, part, flagged_by, flagged_at)
        values (p_transaction_id, v_key, (v_entry ->> 'by')::uuid, (v_entry ->> 'at')::timestamptz);
      end if;
    exception
      when sqlstate 'BU010' or sqlstate 'BU011' or sqlstate 'BU012' or sqlstate 'BU013'
        or sqlstate 'BU014' or sqlstate 'BU015' or sqlstate 'BU016' or sqlstate 'BU017' then
        null;
    end;
  end loop;

  -- ---- step 8. No extra part survives -----------------------------------
  -- The stored remainder comment joins the fold set and its row goes, unless a NULL entry joined the set at step 6:
  -- then the entry's text (possibly empty: /cto ruling, stop 2) stands in for it (AC61) and the stored row is
  -- deleted without being folded.
  if cardinality(v_after_cats) = 0 then
    select c.* into v_row
      from public.transaction_part_comments as c
     where c.transaction_id = p_transaction_id and c.part is null;
    if found then
      if not v_null_joined then
        v_fold := v_fold || jsonb_build_array(
          private.czesci_line(v_row.id, v_remainder_after, true, v_row.body, v_row.updated_by, v_row.updated_at));
      end if;
      delete from public.transaction_part_comments as c where c.id = v_row.id;
    end if;
  end if;

  -- ---- step 9. One fold-helper call --------------------------------------
  -- The whole fold set, the snapshot of the parts as stored before step 3, the saving member as the author (§4.3).
  if jsonb_array_length(v_fold) > 0 then
    perform private.fold_part_comments(p_transaction_id, v_fold, v_before, v_remainder_amount, auth.uid());
  end if;

  -- AC70 / AC25: a member's own act leaves the transaction off that member's "new" list. The job-2 trigger keys on
  -- `current_user = 'authenticated'` and does nothing inside a definer function.
  if v_has_structure or jsonb_array_length(v_comments) > 0 or jsonb_array_length(v_removed) > 0 then
    insert into public.transaction_cleared (user_id, transaction_id)
    values (auth.uid(), p_transaction_id)
    on conflict do nothing;
  end if;
end;
$$;

revoke all on function public.save_czesci(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.save_czesci(uuid, jsonb) to authenticated;
