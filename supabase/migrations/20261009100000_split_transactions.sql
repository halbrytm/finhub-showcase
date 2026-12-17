-- Podział 1 (.ai/specs/2026-10-08-split-transaction.md §6, §6a; board #90, epic #89): a transaction
-- split across categories, in the database. Satisfies, at the database: AC2 (the save refuses a
-- pending hold, a paired row, an own-transfer category, an amount under 0,02 zł), AC3 (the pair
-- guard refuses a split row from either pairing path; the readers that leave split rows out are
-- TypeScript, `_shared/pairs/run.ts` and `src/lib/pairs/`), AC11 (one database transaction per
-- save), AC13 (an empty set of parts makes the transaction plain), AC14, AC23, AC24 (the `split`
-- log entry), AC25, AC26 (the skip counted at the moment of the write), AC27, AC28, AC29.
-- NOT here: any figure, total, filter or list that reads the parts (S2, #91); any screen (S3 #92,
-- S4 #93); the parts in `ListRow`/`TransactionRecord` (S2).
--
-- No new authenticated-executable `security definer` function: `save_split` is `security invoker`
-- (the convention since 20261005100000; `tests/rls/household-access.test.ts` asserts it). Every
-- definer function here is a trigger function, revoked from every application role.
--
-- Sections: 1. the table; 2. the guard on the table; 3. the guard on `transactions.category_id`;
-- 4. `save_split`; 5. the `split` log entry of a save; 6. the amount rule (AC27); 7. pairing
-- excludes split rows; 8. `pick_category` and `undo_pick`.
--
-- THE MODEL. `transaction_split_parts` holds the EXTRA parts only; the remainder is the
-- transaction's own `category_id`, and its amount (the transaction's amount minus the extra parts)
-- is never stored. No parts = a plain transaction, exactly as before; no backfill. A part carries
-- `currency` beside `amount_minor` (AGENTS.md's money rule; `tests/rls/money-and-direction.test.ts`
-- requires a char(3) currency beside every money column): always the transaction's, set by the
-- guard.
--
-- THE MARKER. Every write of the parts table, and every change of a split row's `category_id`, is
-- refused unless the transaction-local setting `finhub.split_save` names the row's transaction —
-- the idiom of `finhub.pair_hold` (20261003140000): set before the write, put back after it. Only
-- two functions set it: `save_split` (invoker, the member's save) and the AC27 trigger function
-- (definer, revoked). An application role cannot set a setting through the Data API (PostgREST
-- exposes no `set_config`), so neither `authenticated` nor `service_role` can write a part, or a
-- split row's category, around them. One write passes the parts guard without the marker: the
-- cascade from a deleted transaction (spec §8: a cash entry deleted), recognised the way
-- `record_transaction_pair_break` recognises it (the transaction is no longer visible). Nothing
-- else does; the AC27 trigger's delete sets the marker itself.
--
-- `save_split(p_transaction_id uuid, p_remainder_category_id uuid, p_parts jsonb) returns void`
--   `p_parts`: a JSON array of `{"categoryId": uuid, "amountMinor": integer}`, the extra parts;
--   `[]` makes the transaction plain in the remainder's category (AC13). In this order: refuses a
--   non-member; checks the argument's shape; takes the pairing advisory lock (the key both pairing
--   writers use), then `for update` on the transaction row, then `for share` on every category the
--   save names, in id order (as `pick_category` does, against `deactivate_category`, D2); checks
--   AC2 and AC14; replaces the whole set of extra parts; sets `category_id` to the remainder's
--   category with `category_source = 'manual'` (always issued, even when nothing in it changes:
--   the `split` log entry hangs on it); writes `transaction_cleared (auth.uid(), id)` itself
--   (AC25). Writes no merchant pair, no merchant setting and no other transaction (AC23).
--
-- ERROR CODES (prefix SP). save_split: 42501 not a household member with a TOTP session;
--   SP001 unknown transaction (null id, no such row, or not visible to the caller);
--   SP002 the transaction is not booked (a card hold);
--   SP003 the transaction is one side of an own-transfer pair;
--   SP004 the transaction's current category, or the new remainder's, is an own-transfer category;
--   SP005 the transaction's amount is under 0,02 zł (`amount_minor < 2`);
--   SP006 the parts argument is malformed (not an array; an element not an object with exactly
--         `categoryId` and `amountMinor`; a `categoryId` not a uuid; an `amountMinor` not an
--         integer);
--   SP007 an extra part's amount is 0 or less;
--   SP008 the extra parts sum to the transaction's amount or more;
--   SP009 the remainder has no category;
--   SP010 a category is named twice (among the parts, or a part equal to the remainder);
--   SP011 an extra part names an own-transfer category;
--   SP012 a category does not exist, or is inactive where it must be active: a new extra part (a
--         part already saved in the same category may stay inactive), or a remainder category
--         other than the transaction's current one (the cash sheet's rule,
--         `src/lib/transakcje/cash.ts:75-92`).
--   Guards: SP013 a split row's `category_id` changed by any writer but `save_split`;
--   SP014 `undo_pick` names a transaction that is split now (the whole undo is refused);
--   SP015 a write of `transaction_split_parts` by anything but `save_split` or the AC27 trigger.
--   Pairing: PR015 (`link_own_transfer_pair`) a row is split.
--
-- THE `split` LOG ENTRY (AC24, §6a.6). One per save that changed the extra parts: entity
-- `transaction`, entity_id the id, field `split`, old and new value the extra parts before and
-- after as a JSON array of `{categoryId, amountMinor}` ordered by `categoryId` (`[]` for none),
-- actor `auth.uid()`, source `manual` (through `activity_log_source`). Written by a revoked
-- definer trigger on `transactions` that fires on the one UPDATE `save_split` issues: the save
-- stashes the before-set in the transaction-local setting `finhub.split_before`, the trigger
-- reads the after-set from the table, and writes nothing when the two are equal. One UPDATE of
-- one row per save, so one entry per save. The `category_id` entry of a changed remainder still
-- comes from the existing triggers. The AC27 trigger writes its own `split` entry (source `manual`
-- for a member's cash edit, `app` for the sync).
--
-- THE CLOSED MONTH. Soft close (20261004100000) dropped the only closed-month write guard
-- (`enforce_month_lock`); nothing in the schema refuses a write dated in a closed month, so a
-- split save there passes, and its log entries make it "Zmieniono po zamknięciu" (AC24, through
-- `COUNTED_FIELDS` in `src/lib/month-lock/changes.ts`).
--
-- THE RACE WITH PAIRING (§6a.4). Pairing serialises on the advisory lock
-- `hashtextextended('apply_own_transfer_pairs', 0)`. `save_split` takes it first, then checks the
-- row is unpaired; `own_transfer_pair_problem` now refuses a split row, and `guard_transaction_pair`
-- (the BEFORE INSERT trigger on `transaction_pairs`, reached by the two RPCs and by a direct insert
-- of `authenticated` or `service_role`) takes the same lock in its body before it asks. Whichever
-- commits first, the other one reads it after the lock: a row never ends paired and split.

-- ---------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------

create table public.transaction_split_parts (
  transaction_id uuid not null references public.transactions (id) on delete cascade,
  category_id uuid not null references public.categories (id),
  amount_minor bigint not null constraint transaction_split_parts_amount_minor_check check (amount_minor > 0),
  -- AGENTS.md: money is integer minor units plus an ISO-4217 code. Always the transaction's own
  -- currency: the guard below sets it from the transaction, whatever the writer sent.
  currency char(3) not null constraint transaction_split_parts_currency_check check (currency ~ '^[A-Z]{3}$'),
  -- The member who saved the split. No foreign key, like `merchant_categories.updated_by`: a
  -- removed user must not remove history.
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (transaction_id, category_id)
);

create index transaction_split_parts_category_idx on public.transaction_split_parts (category_id);

alter table public.transaction_split_parts enable row level security;

-- Insert and delete exist only because `save_split` runs with the caller's own rights; the guard
-- in section 2 refuses them outside the save. No update: a save replaces the set.
create policy transaction_split_parts_select on public.transaction_split_parts
  for select to authenticated using (public.is_household_member());
create policy transaction_split_parts_insert on public.transaction_split_parts
  for insert to authenticated with check (public.is_household_member());
create policy transaction_split_parts_delete on public.transaction_split_parts
  for delete to authenticated using (public.is_household_member());

revoke all on table public.transaction_split_parts from public, anon, authenticated, service_role;
grant select, insert, delete on table public.transaction_split_parts to authenticated;
-- The automatic pairing reader (`_shared/pairs/run.ts`) runs as the sync's `service_role`.
grant select on table public.transaction_split_parts to service_role;

-- ---------------------------------------------------------------------------
-- 2. No write around the save
-- ---------------------------------------------------------------------------

-- `security definer`, so the "is the transaction still there" look-up sees every row whatever the
-- caller's RLS. It writes nothing but the row it is handed.
create function public.guard_transaction_split_part()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_marker text := coalesce(current_setting('finhub.split_save', true), '');
begin
  if tg_op = 'DELETE' then
    -- The cascade from a deleted transaction (spec §8): the transaction is gone by now.
    if not exists (select 1 from public.transactions as t where t.id = old.transaction_id) then
      return old;
    end if;
    if v_marker <> old.transaction_id::text then
      raise exception 'SP015: the parts of a split are written only by save_split' using errcode = 'SP015';
    end if;
    return old;
  end if;

  if v_marker <> new.transaction_id::text
     or (tg_op = 'UPDATE' and v_marker <> old.transaction_id::text) then
    raise exception 'SP015: the parts of a split are written only by save_split' using errcode = 'SP015';
  end if;
  -- Who saved it, when, and the currency are the database's.
  new.updated_by := auth.uid();
  new.updated_at := now();
  new.currency := (select t.currency from public.transactions as t where t.id = new.transaction_id);
  return new;
end;
$$;

revoke all on function public.guard_transaction_split_part() from public, anon, authenticated, service_role;

create trigger transaction_split_parts_guard
  before insert or update or delete on public.transaction_split_parts
  for each row execute function public.guard_transaction_split_part();

-- ---------------------------------------------------------------------------
-- 3. A split row's category is written only by the save (AC29, §6a.3)
-- ---------------------------------------------------------------------------

-- Fires whenever `category_id` is in the SET list (the cash edit and the hold carry always list
-- it), so it compares OLD and NEW and refuses only a real change.
create function public.guard_split_transaction_category()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('finhub.split_save', true), '') <> new.id::text
     and exists (select 1 from public.transaction_split_parts as p where p.transaction_id = new.id) then
    raise exception 'SP013: the category of a split transaction is changed only by its split'
      using errcode = 'SP013';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_split_transaction_category() from public, anon, authenticated, service_role;

create trigger transactions_split_category_guard
  before update of category_id on public.transactions
  for each row
  when (new.category_id is distinct from old.category_id)
  execute function public.guard_split_transaction_category();

-- ---------------------------------------------------------------------------
-- 4. save_split
-- ---------------------------------------------------------------------------

create function public.save_split(p_transaction_id uuid, p_remainder_category_id uuid, p_parts jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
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
  if v_transaction.status is distinct from 'BOOK' then
    raise exception 'SP002: only a booked transaction can be split' using errcode = 'SP002';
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

  -- ---- write --------------------------------------------------------------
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

  -- AC25: off the saving member's "new" list, even when no column the job-2 trigger watches moved.
  insert into public.transaction_cleared (user_id, transaction_id)
  values (auth.uid(), p_transaction_id)
  on conflict do nothing;
end;
$$;

revoke all on function public.save_split(uuid, uuid, jsonb) from public, anon, service_role;
grant execute on function public.save_split(uuid, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. The `split` log entry of a save (AC24)
-- ---------------------------------------------------------------------------

create function public.log_split_save()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before jsonb;
  v_after jsonb;
begin
  if coalesce(current_setting('finhub.split_save', true), '') <> new.id::text then
    return null;
  end if;
  v_before := nullif(current_setting('finhub.split_before', true), '')::jsonb;
  if v_before is null then
    return null;
  end if;

  select coalesce(jsonb_agg(
           jsonb_build_object('categoryId', p.category_id, 'amountMinor', p.amount_minor)
           order by p.category_id), '[]'::jsonb)
    into v_after
    from public.transaction_split_parts as p
   where p.transaction_id = new.id;

  if v_after is distinct from v_before then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'transaction', new.id::text, 'update', 'split', v_before, v_after,
            public.activity_log_source('manual'));
  end if;
  return null;
end;
$$;

revoke all on function public.log_split_save() from public, anon, authenticated, service_role;

create trigger transactions_split_activity_log
  after update on public.transactions
  for each row execute function public.log_split_save();

-- ---------------------------------------------------------------------------
-- 6. The amount rule (AC27, §6a.3)
-- ---------------------------------------------------------------------------

-- The remainder absorbs a change of the amount; when it would be 0,00 or less, the extra parts are
-- deleted and the transaction keeps its category. Only on a real change: the sync re-upserts the
-- same amount on every delivery. Source of the entry: `manual` for a member (a cash edit), `app`
-- for the sync, through `activity_log_source`.
create function public.drop_split_on_amount_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sum numeric;
  v_before jsonb;
  v_previous_marker text;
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

  insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
  values (auth.uid(), 'transaction', new.id::text, 'update', 'split', v_before, '[]'::jsonb,
          public.activity_log_source('app'));
  return null;
end;
$$;

revoke all on function public.drop_split_on_amount_change() from public, anon, authenticated, service_role;

create trigger transactions_split_amount_change
  after update of amount_minor on public.transactions
  for each row
  when (new.amount_minor is distinct from old.amount_minor)
  execute function public.drop_split_on_amount_change();

-- ---------------------------------------------------------------------------
-- 7. Pairing excludes split rows (AC3, §6a.4)
-- ---------------------------------------------------------------------------

-- As in 20261004160000, with one new reason, 'a row is split', after 'already paired'.
-- THE EVIDENCE RULE HERE AND `_shared/pairs/match.ts` STILL MUST CHANGE TOGETHER.
create or replace function public.own_transfer_pair_problem(p_debit uuid, p_credit uuid, p_evidence text)
returns text
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  d public.transactions;
  c public.transactions;
  s public.pairing_settings;
  d_own text;
  c_own text;
  d_cp text;
  c_cp text;
  v_number boolean;
begin
  select * into d from public.transactions as t where t.id = p_debit;
  select * into c from public.transactions as t where t.id = p_credit;
  if d.id is null or c.id is null then return 'unknown transaction'; end if;
  if d.status <> 'BOOK' or c.status <> 'BOOK' then return 'both rows must be booked'; end if;
  if d.account_id is null or c.account_id is null then return 'both rows must be on an account'; end if;
  if d.account_id = c.account_id then return 'the rows are on the same account'; end if;
  if d.direction <> 'DBIT' or c.direction <> 'CRDT' then return 'opposite directions, debit first'; end if;
  if d.amount_minor <> c.amount_minor or d.currency <> c.currency then
    return 'amount or currency differ';
  end if;
  if exists (
    select 1 from public.transaction_pair_members as m where m.transaction_id in (p_debit, p_credit)
  ) then
    return 'already paired';
  end if;
  -- AC3: a split transaction is never a side of a pair (either side, any evidence).
  if exists (
    select 1 from public.transaction_split_parts as p where p.transaction_id in (p_debit, p_credit)
  ) then
    return 'a row is split';
  end if;
  select * into s from public.pairing_settings;
  if p_evidence <> 'manual' then
    if not coalesce(s.enabled, false) or s.window_days is null then return 'pairing is off'; end if;
    if exists (
      select 1 from public.transaction_pair_breaks as b where b.transaction_id in (p_debit, p_credit)
    ) then
      return 'broken by a member';
    end if;
  elsif s.window_days is null then
    -- A manual pair skips the switch but not the window; with no window there is nothing to hold it to.
    return 'PR003: the pairing window is not set';
  end if;
  if d.transaction_date_resolved < date '2026-01-01' or c.transaction_date_resolved < date '2026-01-01' then
    return 'resolved before 2026-01-01';
  end if;
  if abs(d.transaction_date_resolved - c.transaction_date_resolved) > s.window_days then
    return 'outside the pairing window';
  end if;

  if p_evidence <> 'manual' then
    -- The evidence rule of spec 4.5 (AC22, AC23), enforced here and planned in
    -- `_shared/pairs/match.ts`: THE TWO MUST CHANGE TOGETHER.
    select a.own_number into d_own from public.accounts as a where a.id = d.account_id;
    select a.own_number into c_own from public.accounts as a where a.id = c.account_id;
    d_cp := nullif(btrim(d.counterparty_number), '');
    c_cp := nullif(btrim(c.counterparty_number), '');
    -- A counterparty number restricts its row to the one account it names.
    if d_cp is not null and d_cp is distinct from c_own then return 'a counterparty number names another account'; end if;
    if c_cp is not null and c_cp is distinct from d_own then return 'a counterparty number names another account'; end if;
    v_number := d_cp is not null or c_cp is not null;
    if p_evidence = 'number' then
      if not v_number then return 'no counterparty number evidence'; end if;
    else
      -- `category`: no number on either side, an own-transfer category on both (S12). The label
      -- must be the evidence that holds, so a pair with a matching number is not labelled `category`.
      if v_number then return 'category evidence needs no counterparty number'; end if;
      if not exists (select 1 from public.categories as k where k.id = d.category_id and k.active and k.is_own_transfer)
         or not exists (select 1 from public.categories as k where k.id = c.category_id and k.active and k.is_own_transfer) then
        return 'category evidence needs an own-transfer category on both sides';
      end if;
    end if;
  end if;
  return null;
end;
$$;

revoke all on function public.own_transfer_pair_problem(uuid, uuid, text) from public, anon;
grant execute on function public.own_transfer_pair_problem(uuid, uuid, text) to authenticated, service_role;

-- As in 20261004160000, but the pairing lock is taken in the trigger body before the problem is
-- asked: `authenticated` and `service_role` may insert a pair directly, and that path must
-- serialise with `save_split` as the two RPCs do. (Re-taking it inside those RPCs is harmless:
-- a transaction-level advisory lock is re-entrant.)
create or replace function public.guard_transaction_pair()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_problem text;
begin
  perform pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0));
  v_problem := public.own_transfer_pair_problem(new.debit_id, new.credit_id, new.evidence);
  if v_problem is not null then
    if v_problem like 'PR003:%' then
      raise exception 'transaction_pairs: %', v_problem using errcode = 'PR003';
    end if;
    raise exception 'transaction_pairs: %', v_problem using errcode = '23514';
  end if;
  if current_user = 'authenticated' then
    new.formed_at := now();
    new.formed_by := case when new.evidence = 'manual' then auth.uid() end;
  end if;
  return new;
end;
$$;

revoke all on function public.guard_transaction_pair() from public, anon, authenticated;

-- As in 20261005100000, with PR015 for a split row (it was PR005 "unknown transaction").
create or replace function public.link_own_transfer_pair(p_transaction_id uuid, p_other_id uuid)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  a public.transactions;
  b public.transactions;
  v_debit uuid;
  v_credit uuid;
  v_problem text;
  v_pair uuid;
begin
  if not public.is_household_member() then
    raise exception 'not a household member' using errcode = '42501';
  end if;
  if p_transaction_id is null or p_other_id is null or p_transaction_id = p_other_id then
    raise exception 'PR004: two different transactions are needed' using errcode = 'PR004';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0));

  select * into a from public.transactions as t where t.id = p_transaction_id;
  select * into b from public.transactions as t where t.id = p_other_id;
  if a.id is null or b.id is null then
    raise exception 'PR005: unknown transaction' using errcode = 'PR005';
  end if;

  if a.direction = 'CRDT' and b.direction = 'DBIT' then
    v_debit := b.id; v_credit := a.id;
  else
    v_debit := a.id; v_credit := b.id;
  end if;

  v_problem := public.own_transfer_pair_problem(v_debit, v_credit, 'manual');
  if v_problem is not null then
    case
      when v_problem like 'PR003:%' then
        raise exception '%', v_problem using errcode = 'PR003';
      when v_problem = 'already paired' then
        raise exception 'PR006: a row is already paired' using errcode = 'PR006';
      when v_problem = 'a row is split' then
        raise exception 'PR015: a split transaction cannot be paired' using errcode = 'PR015';
      when v_problem = 'both rows must be booked' then
        raise exception 'PR007: both rows must be booked' using errcode = 'PR007';
      when v_problem = 'both rows must be on an account' then
        raise exception 'PR008: both rows must be on an account' using errcode = 'PR008';
      when v_problem = 'the rows are on the same account' then
        raise exception 'PR009: the rows are on the same account' using errcode = 'PR009';
      when v_problem = 'opposite directions, debit first' then
        raise exception 'PR010: the rows must have opposite directions' using errcode = 'PR010';
      when v_problem = 'amount or currency differ' then
        raise exception 'PR011: amount or currency differ' using errcode = 'PR011';
      when v_problem = 'resolved before 2026-01-01' then
        raise exception 'PR012: a row resolved before 2026-01-01' using errcode = 'PR012';
      when v_problem = 'outside the pairing window' then
        raise exception 'PR013: outside the pairing window' using errcode = 'PR013';
      else
        raise exception 'PR005: unknown transaction' using errcode = 'PR005';
    end case;
  end if;

  begin
    insert into public.transaction_pairs (debit_id, credit_id, evidence, formed_by)
    values (v_debit, v_credit, 'manual', auth.uid())
    returning id into v_pair;
    insert into public.transaction_pair_members (transaction_id, pair_id)
    select x.id, v_pair from (values (v_debit), (v_credit)) as x (id) order by x.id;
  exception when unique_violation then
    raise exception 'PR006: a row is already paired' using errcode = 'PR006';
  end;

  return v_pair;
end;
$$;

revoke all on function public.link_own_transfer_pair(uuid, uuid) from public, anon;
grant execute on function public.link_own_transfer_pair(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. pick_category and undo_pick (§6a.1, §6a.2)
-- ---------------------------------------------------------------------------

-- pick_category, as in 20261004200000, with three changes:
--   - every pair and mixed write names the plan transactions it was derived from, `sourceIds` (a
--     non-empty array of uuids, each a transaction of the plan); `planPick` fills them. SQL cannot
--     derive a title key (`deriveTitleKey` is TypeScript) nor replay `planPick`'s running state,
--     so the plan says it;
--   - after the `for update` lock, every split transaction is dropped from the plan, and with it
--     every pair and mixed write any of whose sources it is (a split never teaches memory). A plan
--     left with no transaction succeeds and writes nothing (it was 22023);
--   - it returns `{"prior": <the prior state, skipped rows left out>, "skipped": <int>,
--     "remembered": <bool>}`. `prior` is what `undo_pick` accepts, unchanged; the skipped count
--     never reaches it. `remembered` is true when a pair write for the category the plan's
--     transactions were set to was applied — the meaning the app gave it before
--     (`writes.pairs.some(pair => pair.categoryId === categoryId)`): an AC49 seed pair alone, which
--     stores the plain pair's category, is not "Zapamiętano".
create or replace function public.pick_category(p_plan jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_item jsonb;
  v_source jsonb;
  v_transactions jsonb;
  v_pairs jsonb;
  v_mixed jsonb;
  v_transaction_ids uuid[] := '{}';
  v_picked_category_ids uuid[] := '{}';
  v_pair_category_ids uuid[] := '{}';
  v_mixed_keys text[] := '{}';
  v_split_ids uuid[];
  v_skipped integer := 0;
  v_rows integer;
  v_prior_transactions jsonb;
  v_prior_pairs jsonb;
  v_prior_settings jsonb;
  v_remembered boolean;
begin
  -- ---- shape --------------------------------------------------------------
  if jsonb_typeof(p_plan) is distinct from 'object' then
    raise exception 'pick_category: the plan must be a JSON object' using errcode = '22023';
  end if;
  if (select array_agg(k order by k collate "C") from jsonb_object_keys(p_plan) as k)
       is distinct from array['mixed', 'pairs', 'transactions']::text[] then
    raise exception 'pick_category: the plan must have exactly the keys transactions, pairs and mixed'
      using errcode = '22023';
  end if;

  v_transactions := p_plan -> 'transactions';
  v_pairs := p_plan -> 'pairs';
  v_mixed := p_plan -> 'mixed';
  if jsonb_typeof(v_transactions) is distinct from 'array'
     or jsonb_typeof(v_pairs) is distinct from 'array'
     or jsonb_typeof(v_mixed) is distinct from 'array' then
    raise exception 'pick_category: transactions, pairs and mixed must each be an array'
      using errcode = '22023';
  end if;
  if jsonb_array_length(v_transactions) = 0 then
    raise exception 'pick_category: a pick sets the category of at least one transaction'
      using errcode = '22023';
  end if;

  for v_item in select e.value from jsonb_array_elements(v_transactions) as e loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      raise exception 'pick_category: a transaction write must be an object' using errcode = '22023';
    end if;
    if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_item) as k)
         is distinct from array['categoryId', 'categorySource', 'transactionId']::text[] then
      raise exception 'pick_category: a transaction write has exactly transactionId, categoryId and categorySource'
        using errcode = '22023';
    end if;
    if jsonb_typeof(v_item -> 'transactionId') is distinct from 'string'
       or jsonb_typeof(v_item -> 'categoryId') is distinct from 'string'
       or (v_item ->> 'transactionId') !~ c_uuid
       or (v_item ->> 'categoryId') !~ c_uuid
       or (v_item ->> 'categorySource') is distinct from 'manual' then
      raise exception 'pick_category: a transaction write needs uuid ids and categorySource "manual"'
        using errcode = '22023';
    end if;
    v_transaction_ids := v_transaction_ids || (v_item ->> 'transactionId')::uuid;
    v_picked_category_ids := v_picked_category_ids || (v_item ->> 'categoryId')::uuid;
  end loop;

  for v_item in select e.value from jsonb_array_elements(v_pairs) as e loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      raise exception 'pick_category: a pair write must be an object' using errcode = '22023';
    end if;
    if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_item) as k)
         is distinct from array['categoryId', 'merchantKey', 'origin', 'sourceIds', 'titleKey']::text[] then
      raise exception 'pick_category: a pair write has exactly merchantKey, titleKey, categoryId, origin and sourceIds'
        using errcode = '22023';
    end if;
    if jsonb_typeof(v_item -> 'merchantKey') is distinct from 'string'
       or (v_item ->> 'merchantKey') = ''
       or jsonb_typeof(v_item -> 'titleKey') is null
       or jsonb_typeof(v_item -> 'titleKey') not in ('null', 'string')
       or (jsonb_typeof(v_item -> 'titleKey') = 'string' and (v_item ->> 'titleKey') = '')
       or jsonb_typeof(v_item -> 'categoryId') is distinct from 'string'
       or (v_item ->> 'categoryId') !~ c_uuid
       or (v_item ->> 'origin') is distinct from 'user' then
      raise exception 'pick_category: a pair write needs a merchant key, a title key that is null or not empty, a uuid category and origin "user"'
        using errcode = '22023';
    end if;
    v_pair_category_ids := v_pair_category_ids || (v_item ->> 'categoryId')::uuid;
  end loop;

  for v_item in select e.value from jsonb_array_elements(v_mixed) as e loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      raise exception 'pick_category: a mixed write must be an object' using errcode = '22023';
    end if;
    if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_item) as k)
         is distinct from array['isMixed', 'merchantKey', 'mixedSource', 'sourceIds']::text[] then
      raise exception 'pick_category: a mixed write has exactly merchantKey, isMixed, mixedSource and sourceIds'
        using errcode = '22023';
    end if;
    if jsonb_typeof(v_item -> 'merchantKey') is distinct from 'string'
       or (v_item ->> 'merchantKey') = ''
       or (v_item -> 'isMixed') is distinct from 'true'::jsonb
       or (v_item ->> 'mixedSource') is distinct from 'automatic' then
      raise exception 'pick_category: a mixed write needs a merchant key, isMixed true and mixedSource "automatic"'
        using errcode = '22023';
    end if;
    v_mixed_keys := v_mixed_keys || (v_item ->> 'merchantKey');
  end loop;

  -- The sources of every pair and mixed write: a non-empty array of uuids, each a transaction of
  -- the plan.
  for v_item in
    select e.value from jsonb_array_elements(v_pairs) as e
    union all
    select e.value from jsonb_array_elements(v_mixed) as e
  loop
    if jsonb_typeof(v_item -> 'sourceIds') is distinct from 'array'
       or jsonb_array_length(v_item -> 'sourceIds') = 0 then
      raise exception 'pick_category: a pair or mixed write names at least one source transaction'
        using errcode = '22023';
    end if;
    for v_source in select s.value from jsonb_array_elements(v_item -> 'sourceIds') as s loop
      if jsonb_typeof(v_source) is distinct from 'string'
         or (v_source #>> '{}') !~ c_uuid
         or not ((v_source #>> '{}')::uuid = any (v_transaction_ids)) then
        raise exception 'pick_category: a source of a pair or mixed write must be a transaction of the plan'
          using errcode = '22023';
      end if;
    end loop;
  end loop;

  -- One write per key: two writes to one row would make "the state before"
  -- ambiguous and the later one silently win.
  if cardinality(v_transaction_ids) <> (select count(distinct t) from unnest(v_transaction_ids) as t) then
    raise exception 'pick_category: a transaction appears twice in the plan' using errcode = '22023';
  end if;
  if (select count(*) from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text))
       <> (select count(distinct array[w."merchantKey", coalesce(w."titleKey", '')])
             from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text)) then
    raise exception 'pick_category: a pair appears twice in the plan' using errcode = '22023';
  end if;
  if cardinality(v_mixed_keys) <> (select count(distinct m) from unnest(v_mixed_keys) as m) then
    raise exception 'pick_category: a merchant appears twice in the mixed writes' using errcode = '22023';
  end if;

  -- ---- categories ---------------------------------------------------------
  if (select count(*) from public.categories as c where c.id = any (v_pair_category_ids))
       <> (select count(distinct x) from unnest(v_pair_category_ids) as x) then
    raise exception 'pick_category: a pair names a category that does not exist' using errcode = '22023';
  end if;
  -- Every category the call will write, the transactions' and the pairs', must be
  -- active. Locked `for share` in one statement in id order, so a concurrent
  -- deactivate_category (which takes `for update` on the row) either finishes first,
  -- and the category then reads as inactive here, or waits for this pick to commit (D2).
  select count(*) into v_rows
    from (select 1 from public.categories as c
           where c.id = any (v_picked_category_ids || v_pair_category_ids) and c.active
           order by c.id for share) as locked;
  if v_rows <> (select count(distinct x) from unnest(v_picked_category_ids || v_pair_category_ids) as x) then
    raise exception 'pick_category: the category does not exist or is no longer active'
      using errcode = '22023';
  end if;

  -- ---- lock, then read what is about to be replaced -----------------------
  -- Ordered, so two picks that overlap cannot each hold what the other wants.
  select count(*) into v_rows
    from (select 1 from public.transactions as t where t.id = any (v_transaction_ids) and (t.status = 'BOOK' or t.hold_state = 'pending') order by t.id for update) as locked;
  if v_rows <> cardinality(v_transaction_ids) then
    raise exception 'pick_category: a transaction of the plan does not exist' using errcode = '22023';
  end if;

  -- ---- split rows are skipped (AC26, AC29), counted with the rows locked --
  -- A new statement after the lock, so a split committed by the other member while this pick
  -- waited is seen here; one that starts later waits for this pick (save_split locks the row).
  v_split_ids := array(
    select distinct p.transaction_id
      from public.transaction_split_parts as p
     where p.transaction_id = any (v_transaction_ids)
  );
  v_skipped := cardinality(v_split_ids);
  if v_skipped > 0 then
    v_transactions := coalesce((
      select jsonb_agg(e.value order by e.ordinality)
        from jsonb_array_elements(v_transactions) with ordinality as e
       where not ((e.value ->> 'transactionId')::uuid = any (v_split_ids))
    ), '[]'::jsonb);
    v_pairs := coalesce((
      select jsonb_agg(e.value order by e.ordinality)
        from jsonb_array_elements(v_pairs) with ordinality as e
       where not exists (
         select 1 from jsonb_array_elements_text(e.value -> 'sourceIds') as s(id)
          where s.id::uuid = any (v_split_ids)
       )
    ), '[]'::jsonb);
    v_mixed := coalesce((
      select jsonb_agg(e.value order by e.ordinality)
        from jsonb_array_elements(v_mixed) with ordinality as e
       where not exists (
         select 1 from jsonb_array_elements_text(e.value -> 'sourceIds') as s(id)
          where s.id::uuid = any (v_split_ids)
       )
    ), '[]'::jsonb);
    v_transaction_ids := array(
      select x from unnest(v_transaction_ids) as x where not (x = any (v_split_ids))
    );
    v_mixed_keys := array(
      select e.value ->> 'merchantKey' from jsonb_array_elements(v_mixed) as e
    );
  end if;

  if cardinality(v_transaction_ids) = 0 then
    return jsonb_build_object(
      'prior', jsonb_build_object('transactions', '[]'::jsonb, 'pairs', '[]'::jsonb, 'settings', '[]'::jsonb),
      'skipped', v_skipped,
      'remembered', false
    );
  end if;

  perform 1
    from public.merchant_categories as mc
    join jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text)
      on mc.merchant_key = w."merchantKey" and mc.title_key is not distinct from w."titleKey"
   order by mc.id
     for update of mc;
  perform 1
    from public.merchant_settings as ms
   where ms.merchant_key = any (v_mixed_keys)
   order by ms.merchant_key
     for update of ms;

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'transactionId', t.id,
             'categoryId', t.category_id,
             'categorySource', t.category_source
           ) order by t.id), '[]'::jsonb)
    into v_prior_transactions
    from public.transactions as t
   where t.id = any (v_transaction_ids)
     and (t.status = 'BOOK' or t.hold_state = 'pending');

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'merchantKey', w."merchantKey",
             'titleKey', w."titleKey",
             'pair', case when mc.id is null then null::jsonb
                          else jsonb_build_object('categoryId', mc.category_id, 'origin', mc.origin) end
           )), '[]'::jsonb)
    into v_prior_pairs
    from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text)
    left join public.merchant_categories as mc
      on mc.merchant_key = w."merchantKey" and mc.title_key is not distinct from w."titleKey";

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'merchantKey', m.key,
             'settings', case when ms.merchant_key is null then null::jsonb
                              else jsonb_build_object('isMixed', ms.is_mixed, 'mixedSource', ms.mixed_source) end
           )), '[]'::jsonb)
    into v_prior_settings
    from unnest(v_mixed_keys) as m(key)
    left join public.merchant_settings as ms on ms.merchant_key = m.key;

  -- ---- write --------------------------------------------------------------
  update public.transactions as t
     set category_id = w."categoryId",
         category_source = w."categorySource"
    from jsonb_to_recordset(v_transactions) as w("transactionId" uuid, "categoryId" uuid, "categorySource" text)
   where t.id = w."transactionId";
  get diagnostics v_rows = row_count;
  if v_rows <> cardinality(v_transaction_ids) then
    raise exception 'pick_category: not every transaction of the plan could be updated' using errcode = '22023';
  end if;

  insert into public.merchant_categories (merchant_key, title_key, category_id, origin)
  select w."merchantKey", w."titleKey", w."categoryId", w.origin
    from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text, "categoryId" uuid, origin text)
  on conflict on constraint merchant_categories_merchant_key_title_key_key
  do update set category_id = excluded.category_id,
                origin = excluded.origin,
                updated_at = now();

  insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
  select m.key, true, 'automatic'
    from unnest(v_mixed_keys) as m(key)
  on conflict (merchant_key)
  do update set is_mixed = true,
                mixed_source = 'automatic',
                updated_at = now()
  where not public.merchant_settings.is_mixed
    and public.merchant_settings.mixed_source is null;

  v_remembered := exists (
    select 1
      from jsonb_to_recordset(v_pairs) as w("categoryId" uuid)
      join jsonb_to_recordset(v_transactions) as x("categoryId" uuid) on x."categoryId" = w."categoryId"
  );

  return jsonb_build_object(
    'prior', jsonb_build_object(
      'transactions', v_prior_transactions,
      'pairs', v_prior_pairs,
      'settings', v_prior_settings
    ),
    'skipped', v_skipped,
    'remembered', v_remembered
  );
end;
$$;

revoke all on function public.pick_category(jsonb) from public, anon;
grant execute on function public.pick_category(jsonb) to authenticated;

-- undo_pick, as in 20261004200000, with one change: after the rows are locked, a prior state that
-- names a transaction split since the pick is refused whole with SP014, before anything is written
-- (spec §8; the copy „Nie da się cofnąć…” is S4's).
create or replace function public.undo_pick(p_prior jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_item jsonb;
  v_inner jsonb;
  v_transactions jsonb;
  v_pairs jsonb;
  v_settings jsonb;
  v_transaction_ids uuid[] := '{}';
  v_settings_keys text[] := '{}';
  v_rows integer;
  v_previous_source text;
  v_own_pairs jsonb;
begin
  -- ---- shape --------------------------------------------------------------
  if jsonb_typeof(p_prior) is distinct from 'object' then
    raise exception 'undo_pick: the prior state must be a JSON object' using errcode = '22023';
  end if;
  if (select array_agg(k order by k collate "C") from jsonb_object_keys(p_prior) as k)
       is distinct from array['pairs', 'settings', 'transactions']::text[] then
    raise exception 'undo_pick: the prior state must have exactly the keys transactions, pairs and settings'
      using errcode = '22023';
  end if;

  v_transactions := p_prior -> 'transactions';
  v_pairs := p_prior -> 'pairs';
  v_settings := p_prior -> 'settings';
  if jsonb_typeof(v_transactions) is distinct from 'array'
     or jsonb_typeof(v_pairs) is distinct from 'array'
     or jsonb_typeof(v_settings) is distinct from 'array' then
    raise exception 'undo_pick: transactions, pairs and settings must each be an array'
      using errcode = '22023';
  end if;
  if jsonb_array_length(v_transactions) = 0 then
    raise exception 'undo_pick: there is nothing to undo' using errcode = '22023';
  end if;

  for v_item in select e.value from jsonb_array_elements(v_transactions) as e loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      raise exception 'undo_pick: a transaction entry must be an object' using errcode = '22023';
    end if;
    if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_item) as k)
         is distinct from array['categoryId', 'categorySource', 'transactionId']::text[] then
      raise exception 'undo_pick: a transaction entry has exactly transactionId, categoryId and categorySource'
        using errcode = '22023';
    end if;
    if jsonb_typeof(v_item -> 'transactionId') is distinct from 'string'
       or (v_item ->> 'transactionId') !~ c_uuid
       or jsonb_typeof(v_item -> 'categoryId') is null
       or jsonb_typeof(v_item -> 'categoryId') not in ('null', 'string')
       or (jsonb_typeof(v_item -> 'categoryId') = 'string' and (v_item ->> 'categoryId') !~ c_uuid)
       or jsonb_typeof(v_item -> 'categorySource') is null
       or jsonb_typeof(v_item -> 'categorySource') not in ('null', 'string')
       or (jsonb_typeof(v_item -> 'categorySource') = 'string'
           and (v_item ->> 'categorySource') not in ('merchant', 'import', 'manual')) then
      raise exception 'undo_pick: a transaction entry needs a uuid id, a category that is null or a uuid, and a source that is null, merchant, import or manual'
        using errcode = '22023';
    end if;
    v_transaction_ids := v_transaction_ids || (v_item ->> 'transactionId')::uuid;
  end loop;

  for v_item in select e.value from jsonb_array_elements(v_pairs) as e loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      raise exception 'undo_pick: a pair entry must be an object' using errcode = '22023';
    end if;
    if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_item) as k)
         is distinct from array['merchantKey', 'pair', 'titleKey']::text[] then
      raise exception 'undo_pick: a pair entry has exactly merchantKey, titleKey and pair' using errcode = '22023';
    end if;
    if jsonb_typeof(v_item -> 'merchantKey') is distinct from 'string'
       or (v_item ->> 'merchantKey') = ''
       or jsonb_typeof(v_item -> 'titleKey') is null
       or jsonb_typeof(v_item -> 'titleKey') not in ('null', 'string')
       or (jsonb_typeof(v_item -> 'titleKey') = 'string' and (v_item ->> 'titleKey') = '')
       or jsonb_typeof(v_item -> 'pair') is null
       or jsonb_typeof(v_item -> 'pair') not in ('null', 'object') then
      raise exception 'undo_pick: a pair entry needs a merchant key, a title key that is null or not empty, and a pair that is null or an object'
        using errcode = '22023';
    end if;
    v_inner := v_item -> 'pair';
    if jsonb_typeof(v_inner) = 'object' then
      if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_inner) as k)
           is distinct from array['categoryId', 'origin']::text[]
         or jsonb_typeof(v_inner -> 'categoryId') is distinct from 'string'
         or (v_inner ->> 'categoryId') !~ c_uuid
         or (v_inner ->> 'origin') not in ('import', 'user') then
        raise exception 'undo_pick: a stored pair has exactly a uuid categoryId and an origin of import or user'
          using errcode = '22023';
      end if;
    end if;
  end loop;

  for v_item in select e.value from jsonb_array_elements(v_settings) as e loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      raise exception 'undo_pick: a settings entry must be an object' using errcode = '22023';
    end if;
    if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_item) as k)
         is distinct from array['merchantKey', 'settings']::text[] then
      raise exception 'undo_pick: a settings entry has exactly merchantKey and settings' using errcode = '22023';
    end if;
    if jsonb_typeof(v_item -> 'merchantKey') is distinct from 'string'
       or (v_item ->> 'merchantKey') = ''
       or jsonb_typeof(v_item -> 'settings') is null
       or jsonb_typeof(v_item -> 'settings') not in ('null', 'object') then
      raise exception 'undo_pick: a settings entry needs a merchant key and settings that are null or an object'
        using errcode = '22023';
    end if;
    v_inner := v_item -> 'settings';
    if jsonb_typeof(v_inner) = 'object' then
      if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_inner) as k)
           is distinct from array['isMixed', 'mixedSource']::text[]
         or jsonb_typeof(v_inner -> 'isMixed') is distinct from 'boolean'
         or jsonb_typeof(v_inner -> 'mixedSource') is null
         or jsonb_typeof(v_inner -> 'mixedSource') not in ('null', 'string')
         or (jsonb_typeof(v_inner -> 'mixedSource') = 'string'
             and (v_inner ->> 'mixedSource') not in ('import', 'automatic', 'user')) then
        raise exception 'undo_pick: stored settings have exactly a boolean isMixed and a mixedSource of null, import, automatic or user'
          using errcode = '22023';
      end if;
    end if;
    v_settings_keys := v_settings_keys || (v_item ->> 'merchantKey');
  end loop;

  if cardinality(v_transaction_ids) <> (select count(distinct t) from unnest(v_transaction_ids) as t) then
    raise exception 'undo_pick: a transaction appears twice' using errcode = '22023';
  end if;
  if (select count(*) from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text))
       <> (select count(distinct array[w."merchantKey", coalesce(w."titleKey", '')])
             from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text)) then
    raise exception 'undo_pick: a pair appears twice' using errcode = '22023';
  end if;
  if cardinality(v_settings_keys) <> (select count(distinct m) from unnest(v_settings_keys) as m) then
    raise exception 'undo_pick: a merchant appears twice in the settings' using errcode = '22023';
  end if;

  -- ---- visibility (job 5 steps 1.2 and 2.1) -------------------------------
  -- `p_prior` comes from the client, so a crafted one could name a paired or
  -- expired hold. The whole undo is refused if any named transaction is not
  -- a booked row or a pending hold, the way `pick_category` refuses a plan
  -- that names one; nothing is skipped.
  if (select count(*) from public.transactions as t
       where t.id = any (v_transaction_ids) and (t.status = 'BOOK' or t.hold_state = 'pending'))
       <> cardinality(v_transaction_ids) then
    raise exception 'undo_pick: a transaction of the prior state does not exist' using errcode = '22023';
  end if;

  -- ---- lock, then decide which pairs are still this pick's (D4) ----------
  -- Same order as pick_category: transactions, then pairs. Each statement of a
  -- READ COMMITTED function sees what the previous lock waited for.
  perform 1 from public.transactions as t
   where t.id = any (v_transaction_ids)
   order by t.id for update;

  -- A transaction split since the pick: the whole undo is refused, nothing is skipped.
  if exists (
    select 1 from public.transaction_split_parts as p where p.transaction_id = any (v_transaction_ids)
  ) then
    raise exception 'SP014: a transaction of the pick has been split since' using errcode = 'SP014';
  end if;

  perform 1
    from public.merchant_categories as mc
    join jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text)
      on mc.merchant_key = w."merchantKey" and mc.title_key is not distinct from w."titleKey"
   order by mc.id
     for update of mc;

  -- A pair is still this pick's only if it was last written by the caller
  -- (force_merchant_pair_identity stamps updated_by from the JWT). The prior state
  -- does not carry what the pick wrote, and a pick's pairs need not share the
  -- transactions' category, so the category cannot be compared; the author can.
  select coalesce(jsonb_agg(jsonb_build_object('merchantKey', mc.merchant_key, 'titleKey', mc.title_key)), '[]'::jsonb)
    into v_own_pairs
    from public.merchant_categories as mc
    join jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text)
      on mc.merchant_key = w."merchantKey" and mc.title_key is not distinct from w."titleKey"
   where mc.updated_by is not distinct from auth.uid();

  -- ---- write, logged as the member's own act (AC51) ----------------------
  v_previous_source := current_setting('finhub.source', true);
  perform set_config('finhub.source', 'manual', true);

  update public.transactions as t
     set category_id = w."categoryId",
         category_source = w."categorySource"
    from jsonb_to_recordset(v_transactions) as w("transactionId" uuid, "categoryId" uuid, "categorySource" text)
   where t.id = w."transactionId"
     and (t.status = 'BOOK' or t.hold_state = 'pending');
  get diagnostics v_rows = row_count;
  if v_rows <> cardinality(v_transaction_ids) then
    raise exception 'undo_pick: not every transaction could be restored' using errcode = '22023';
  end if;

  -- Only the pairs found above as still this pick's are reverted: deleted if the
  -- pick created them, rewritten to the prior state if it replaced one. A pair
  -- that is gone, or that someone else wrote, is left as it is.
  delete from public.merchant_categories as mc
   using jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text, pair jsonb),
         jsonb_to_recordset(v_own_pairs) as o("merchantKey" text, "titleKey" text)
   where jsonb_typeof(w.pair) is distinct from 'object'
     and mc.merchant_key = w."merchantKey"
     and mc.title_key is not distinct from w."titleKey"
     and o."merchantKey" = w."merchantKey"
     and o."titleKey" is not distinct from w."titleKey";

  update public.merchant_categories as mc
     set category_id = (w.pair ->> 'categoryId')::uuid,
         origin = w.pair ->> 'origin',
         updated_at = now()
    from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text, pair jsonb),
         jsonb_to_recordset(v_own_pairs) as o("merchantKey" text, "titleKey" text)
   where jsonb_typeof(w.pair) = 'object'
     and mc.merchant_key = w."merchantKey"
     and mc.title_key is not distinct from w."titleKey"
     and o."merchantKey" = w."merchantKey"
     and o."titleKey" is not distinct from w."titleKey";

  delete from public.merchant_settings as ms
   using jsonb_to_recordset(v_settings) as w("merchantKey" text, settings jsonb)
   where jsonb_typeof(w.settings) is distinct from 'object'
     and ms.merchant_key = w."merchantKey"
     and not ms.always_ask;

  update public.merchant_settings as ms
     set is_mixed = false,
         mixed_source = null,
         updated_at = now()
    from jsonb_to_recordset(v_settings) as w("merchantKey" text, settings jsonb)
   where jsonb_typeof(w.settings) is distinct from 'object'
     and ms.merchant_key = w."merchantKey"
     and ms.always_ask;

  insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
  select w."merchantKey", (w.settings ->> 'isMixed')::boolean, w.settings ->> 'mixedSource'
    from jsonb_to_recordset(v_settings) as w("merchantKey" text, settings jsonb)
   where jsonb_typeof(w.settings) = 'object'
  on conflict (merchant_key)
  do update set is_mixed = excluded.is_mixed,
                mixed_source = excluded.mixed_source,
                updated_at = now();

  perform set_config('finhub.source', coalesce(v_previous_source, ''), true);
end;
$$;

revoke all on function public.undo_pick(jsonb) from public, anon;
grant execute on function public.undo_pick(jsonb) to authenticated;
