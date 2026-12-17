-- Podział 1, round 2 (board #90; spec .ai/specs/2026-10-08-split-transaction.md §6a.5; verdict
-- .ai/review/split-s1.verdict.md, first section): the parts of a split are written by the table
-- owner, never on the strength of a setting.
--
-- WHY. Round 1 (20261009100000) let a write of `transaction_split_parts`, and a change of a split
-- row's `category_id`, through whenever the transaction-local setting `finhub.split_save` named the
-- row. PostgREST exposes no `set_config`, but an `authenticated` SQL session can call it, so the
-- verifier set the marker itself and (1) inserted a part equal to the whole amount (AC14), (2) split
-- a pending hold (AC2), (3) changed a split row's remainder category (AC29). A setting the caller
-- can set is not an authorisation boundary.
--
-- WHAT CHANGES.
--   1. `public.split_save_requests (transaction_id, remainder_category_id, parts)`: RLS on, an
--      INSERT policy for members, INSERT granted to `authenticated` only, nothing else to anyone.
--      Its BEFORE INSERT trigger `apply_split_save_request()` is `security definer` (runs as the
--      owner), revoked from every application role, and does everything round 1's `save_split`
--      did — membership (42501), shape, the pairing advisory lock, `for update` on the row, the
--      categories `for share` in id order, AC2/AC14 (SP001–SP012), the replace, the transaction
--      UPDATE, the `split` log stash, `transaction_cleared (auth.uid(), id)` — and returns NULL, so
--      no request row is ever stored. A member's direct PostgREST insert into this table is
--      therefore exactly a `save_split` call: the same checks, the same codes. That is accepted.
--   2. `save_split(p_transaction_id, p_remainder_category_id, p_parts) returns void` keeps its
--      signature, `security invoker`, grants and codes; its body is one insert into the request
--      table. It still sets `finhub.split_save` around that insert and puts it back: the setting
--      carries no authority any more (nothing below trusts it on its own), and is kept only because
--      `tests/split-s1/database.test.ts` ("no exposed marker setter except save_split") pins
--      `save_split` as the one exposed function that sets it. /cto may drop it with that test.
--   3. Parts guard: every insert, update or delete of `transaction_split_parts` by a role other
--      than the table owner is refused with SP015. The owner test is the trigger's WHEN clause
--      (`current_user`), which is evaluated in the writing statement's own context — inside a
--      `security definer` function the guard function itself could only ever see its owner. The
--      owner's name is read from the catalogue when this migration runs. The owner writes parts in
--      exactly three places: `apply_split_save_request` (definer), `drop_split_on_amount_change`
--      (definer, AC27) and the foreign-key cascade from a deleted transaction (PostgreSQL runs a
--      referential action as the owner of the referencing table). The guard function keeps round
--      1's "transaction already gone" pass for a delete, as a second line for the cascade.
--      The INSERT/DELETE grants and the member policies on the parts table STAY, against brief
--      point 2: with them gone a member's direct write would fail with 42501 before the guard,
--      and `tests/split-s1/http-app.test.ts:90`, `races.test.ts:82` and the "marker restored" test
--      require SP015; the catalogue test requires the three policies. They grant nothing now: the
--      guard refuses every non-owner write. Stamping (`updated_by`, `updated_at`, `currency`) moves
--      to its own BEFORE trigger that fires for every writer.
--   4. Category guard: a distinct change of a split row's `category_id` is refused (SP013) unless
--      the writer is the owner AND `finhub.split_save` names the row — only
--      `apply_split_save_request` is both. An `authenticated` session with a self-set marker is
--      not the owner; the hold carry (`pair_hold`, owner) never sets the marker. Both conditions
--      sit in the trigger's WHEN clause, for the same reason as in 3.
--   5. The `split` log trigger (`log_split_save`) now fires only for an owner-run update, so a
--      self-set marker and stash cannot forge a `split` entry either. Its body is unchanged; the
--      marker it reads is set by `apply_split_save_request` around its UPDATE.
--   The AC27 trigger is unchanged: it runs as the owner, so its delete passes the parts guard
--   (it still sets the marker, which is now harmless and unneeded).
--
-- ERROR CODES: unchanged from 20261009100000 (42501, SP001–SP015, PR015).
-- NOT here: anything outside the split write path.

-- ---------------------------------------------------------------------------
-- 1. The request table and the owner-run save
-- ---------------------------------------------------------------------------

create table public.split_save_requests (
  transaction_id uuid,
  remainder_category_id uuid,
  parts jsonb
);

alter table public.split_save_requests enable row level security;

create policy split_save_requests_insert on public.split_save_requests
  for insert to authenticated with check (public.is_household_member());

revoke all on table public.split_save_requests from public, anon, authenticated, service_role;
grant insert on table public.split_save_requests to authenticated;

create function public.apply_split_save_request()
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

create trigger split_save_requests_apply
  before insert on public.split_save_requests
  for each row execute function public.apply_split_save_request();

create or replace function public.save_split(p_transaction_id uuid, p_remainder_category_id uuid, p_parts jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_previous_marker text := current_setting('finhub.split_save', true);
begin
  -- No authority: see this migration's header, point 2.
  perform set_config('finhub.split_save', coalesce(p_transaction_id::text, ''), true);
  insert into public.split_save_requests (transaction_id, remainder_category_id, parts)
  values (p_transaction_id, p_remainder_category_id, p_parts);
  perform set_config('finhub.split_save', coalesce(v_previous_marker, ''), true);
end;
$$;

revoke all on function public.save_split(uuid, uuid, jsonb) from public, anon, service_role;
grant execute on function public.save_split(uuid, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Parts: only the owner writes them
-- ---------------------------------------------------------------------------

-- Fires only for a writer that is not the owner (the WHEN clause below), and refuses it.
create or replace function public.guard_transaction_split_part()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- The cascade from a deleted transaction runs as the owner and never reaches here; kept as a
  -- second line: the transaction is gone by now.
  if tg_op = 'DELETE'
     and not exists (select 1 from public.transactions as t where t.id = old.transaction_id) then
    return old;
  end if;
  raise exception 'SP015: the parts of a split are written only by save_split' using errcode = 'SP015';
end;
$$;

revoke all on function public.guard_transaction_split_part() from public, anon, authenticated, service_role;

-- Who saved it, when, and the currency are the database's, whoever the writer.
create function public.stamp_transaction_split_part()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_by := auth.uid();
  new.updated_at := now();
  new.currency := (select t.currency from public.transactions as t where t.id = new.transaction_id);
  return new;
end;
$$;

revoke all on function public.stamp_transaction_split_part() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. A split row's category: only the owner-run save, naming the row
-- ---------------------------------------------------------------------------

-- Fires only when the WHEN clause below has found a distinct change by a writer that is not the
-- owner-run save; refuses it if the row is split.
create or replace function public.guard_split_transaction_category()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.transaction_split_parts as p where p.transaction_id = new.id) then
    raise exception 'SP013: the category of a split transaction is changed only by its split'
      using errcode = 'SP013';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_split_transaction_category() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. The triggers, with the owner's name read from the catalogue
-- ---------------------------------------------------------------------------

drop trigger transaction_split_parts_guard on public.transaction_split_parts;
drop trigger transactions_split_category_guard on public.transactions;
drop trigger transactions_split_activity_log on public.transactions;

do $$
declare
  v_owner text := (
    select pg_catalog.pg_get_userbyid(c.relowner)
      from pg_catalog.pg_class as c
     where c.oid = 'public.transaction_split_parts'::regclass
  );
begin
  if v_owner is distinct from (
    select pg_catalog.pg_get_userbyid(c.relowner)
      from pg_catalog.pg_class as c
     where c.oid = 'public.transactions'::regclass
  ) then
    raise exception 'split_owner_write: transactions and transaction_split_parts must have one owner';
  end if;

  execute format($t$
    create trigger transaction_split_parts_guard
      before insert or update or delete on public.transaction_split_parts
      for each row
      when (current_user is distinct from %L)
      execute function public.guard_transaction_split_part()
  $t$, v_owner);

  execute format($t$
    create trigger transactions_split_category_guard
      before update of category_id on public.transactions
      for each row
      when (new.category_id is distinct from old.category_id
            and (current_user is distinct from %L
                 or coalesce(current_setting('finhub.split_save', true), '') is distinct from new.id::text))
      execute function public.guard_split_transaction_category()
  $t$, v_owner);

  execute format($t$
    create trigger transactions_split_activity_log
      after update on public.transactions
      for each row
      when (current_user = %L
            and coalesce(current_setting('finhub.split_save', true), '') = new.id::text)
      execute function public.log_split_save()
  $t$, v_owner);
end;
$$;

create trigger transaction_split_parts_stamp
  before insert or update on public.transaction_split_parts
  for each row execute function public.stamp_transaction_split_part();
