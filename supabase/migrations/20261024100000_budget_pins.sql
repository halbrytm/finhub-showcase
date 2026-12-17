-- Budżet B3a (.ai/specs/2026-10-19-budget-2027.md §4.1, §4.3, §4.5-§4.6, §6, §8,
-- §11; board #125, epic #122): pins and one-off flags, tables and writes. Satisfies at the
-- database AC9 (pins/flags), AC13, AC31, AC32, AC33, AC34 and AC42 (pins/flags).
--
-- NOT HERE: B3b (#126) changes apply_split_save_request, drop_split_on_amount_change, pair_hold
-- and the sync's expiry drop. Until then a vanished extra part can leave a pin/flag behind.
-- No computation, loader, server action or screen; no change to a previous migration.
--
-- THE MODEL. A piece is (transaction_id, part), UNIQUE NULLS NOT DISTINCT in each table:
-- part NULL is an unsplit transaction or a split one's remainder; otherwise it is the extra
-- part's category id. No FK to transaction_split_parts: the split writer replaces every row,
-- including surviving parts. The category FK is NO ACTION; transaction and item FKs CASCADE.
-- Recategorising an unsplit row keeps its key (AC13); splitting it keeps the remainder key
-- (AC14's stored side; B3b checks the writers). itemKind is read from budget_items.kind, never
-- stored twice: transaction_id / part / item_id map to B5a's transactionId / part / itemId.
--
-- ACCESS. Both tables: RLS; member + aal2 SELECT/INSERT/DELETE; no UPDATE grant or policy.
-- service_role SELECT only; anon nothing. A member's insert gets auth.uid() and now(), even
-- after a direct SQL session forges the stamp or sets finhub.pair_hold itself. The guard is
-- SECURITY INVOKER (current_user is the writing role, B1's pattern); only the log functions
-- are definers, revoked from every application role. All five RPCs are invokers, refuse a
-- non-member up front (42501), and are executable by authenticated only, not PUBLIC or anon.
--
-- LOCKS AND SNAPSHOTS (READ COMMITTED, as PostgREST uses). Every RPC locks the transaction
-- FOR NO KEY UPDATE before deleting or inserting any pin/flag; those deletes lock the old
-- pin/flag rows, then the INSERT guard locks the item FOR SHARE. The guard itself first locks
-- the transaction, then reads in later statements, so it sees the previous writer's committed
-- pin/flag and split. This lock conflicts with split save's FOR UPDATE and the sync's amount
-- update, but not FK KEY SHARE. A pin move serialises with another move and with B3b's carry.
-- A repeat pin to the same item returns without writes or log; the later different pin wins.
-- Direct inserts use the same guard and lock; mutual exclusion with the other table holds.
--
-- PINNABILITY. guard_budget_piece is the one rule, on INSERT and UPDATE OF piece/item keys.
-- Every role: the transaction is BOOK or a pending HOLD, an extra part exists, and the other
-- table has no row for the piece. Then: category present; not outside totals (net.ts:70:
-- own-transfer category, excluded_from_totals, or transaction_pair_members); a side exists
-- and is not poza_planem; a pin's item is not a suggestion. The item is locked FOR SHARE so
-- a suggestion change queues. The side comes from the transaction_date_resolved year's
-- plan, falling back ONLY for a pin to its item's plan. A missing side is refused, as B5a
-- treats it; a flag without its year's plan is refused. A missing item is an item error.
-- The category/outside/side/suggestion checks yield ONLY to the table owner AND a transaction-
-- local finhub.pair_hold marker naming this transaction (B3b's carry). The marker alone grants
-- nothing; postgres without it (B6) gets all checks. Existing pins/flags may become unpinnable
-- later: no trigger on transaction/category/side changes, no constraint forbids that state.
--
-- BULK. First checks the item without locking (a bad item is an error even for an empty list),
-- then locks all distinct existing transaction ids in one ordered statement. DISTINCT lives
-- in a subquery: PostgreSQL refuses DISTINCT and a locking clause at the same query level.
-- Each distinct input id counts once; split rows skip, other rows call budget_pin in an inner
-- subtransaction catching ONLY BU010-BU017, the piece errors. A caught row restores its old
-- pin/flag AND its log entries. An already matching pin counts as pinned without a write.
-- BU018/BU019 (item), 42501, deadlocks and all unexpected errors surface, rolling back the RPC.
-- ACCEPTED: a bulk pin racing the sync's upserts can lose a deadlock (40P01); the ordered
-- statement keeps the window small. B4b/E3 maps it to the retry message "spróbuj ponownie".
--
-- LOG. activity_log_entity_check adds budget_pin and budget_one_off. Each table has its own
-- revoked definer log trigger in B1's shape: whole-row insert/delete; field-level update for
-- transaction_id, part, and (pins only) item_id. auth.uid(), now() via activity_log, source via
-- activity_log_source('manual'); cascades from an item or transaction deletion log the delete.
--
-- ERROR CODES (continue B1's BU009; messages begin with the code):
--   BU010 no such transaction, or neither BOOK nor a pending HOLD (paired/expired are hidden)
--   BU011 no extra part with this category on this transaction
--   BU012 the piece is already in the other table (a pinned piece cannot be flagged)
--   BU013 the piece has no category
--   BU014 the piece is outside totals (own transfer, excluded, or an own-transfer pair member)
--   BU015 a flag has no plan for the transaction's calendar year
--   BU016 no side row in the selected plan
--   BU017 the piece's side is poza_planem
--   BU018 the pin's item is a suggestion
--   BU019 the pin's item does not exist
-- Other PostgreSQL codes: 42501 access denied; 23505 duplicate piece within one table (direct
-- INSERT only, not concurrent RPC pin moves); 23503 FK violation; 23502 missing required key;
-- 40P01 deadlock (accepted above). Unpin/unflag of an absent piece are no-ops.

-- ---------------------------------------------------------------------------
-- 1. Tables, RLS and grants
-- ---------------------------------------------------------------------------

create table public.budget_pins (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references public.transactions (id) on delete cascade,
  part uuid references public.categories (id) on delete no action,
  item_id uuid not null references public.budget_items (id) on delete cascade,
  -- No user FK: removing an account must not remove the history (B1).
  pinned_by uuid,
  pinned_at timestamptz not null default now(),
  constraint budget_pins_piece_key unique nulls not distinct (transaction_id, part)
);

create index budget_pins_item_id_idx on public.budget_pins (item_id);
create index budget_pins_part_idx on public.budget_pins (part) where part is not null;

create table public.budget_one_offs (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references public.transactions (id) on delete cascade,
  part uuid references public.categories (id) on delete no action,
  flagged_by uuid,
  flagged_at timestamptz not null default now(),
  constraint budget_one_offs_piece_key unique nulls not distinct (transaction_id, part)
);

create index budget_one_offs_part_idx on public.budget_one_offs (part) where part is not null;

alter table public.budget_pins enable row level security;
alter table public.budget_one_offs enable row level security;

create policy budget_pins_select on public.budget_pins
  for select to authenticated using (public.is_household_member());
create policy budget_pins_insert on public.budget_pins
  for insert to authenticated with check (public.is_household_member());
create policy budget_pins_delete on public.budget_pins
  for delete to authenticated using (public.is_household_member());
create policy budget_one_offs_select on public.budget_one_offs
  for select to authenticated using (public.is_household_member());
create policy budget_one_offs_insert on public.budget_one_offs
  for insert to authenticated with check (public.is_household_member());
create policy budget_one_offs_delete on public.budget_one_offs
  for delete to authenticated using (public.is_household_member());

revoke all on table public.budget_pins, public.budget_one_offs
  from public, anon, authenticated, service_role;
grant select, insert, delete on table public.budget_pins, public.budget_one_offs to authenticated;
grant select on table public.budget_pins, public.budget_one_offs to service_role;

-- ---------------------------------------------------------------------------
-- 2. The shared BEFORE guard (invoker: owner identity cannot come from a marker)
-- ---------------------------------------------------------------------------

create function public.guard_budget_piece()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_transaction public.transactions;
  v_pin boolean := tg_table_name = 'budget_pins';
  v_owner name;
  v_carry boolean;
  v_category_id uuid;
  v_item_plan_id uuid;
  v_suggestion boolean;
  v_plan_id uuid;
  v_side text;
begin
  if current_user = 'authenticated' and not public.is_household_member() then
    raise exception 'budget piece: caller is not a household member with a TOTP session'
      using errcode = '42501';
  end if;

  -- First statement: serialise with the split save, sync update and every other pin/flag.
  perform 1 from public.transactions as t where t.id = new.transaction_id for no key update;
  -- Later statement, fresh snapshot after waiting for the preceding writer.
  select * into v_transaction from public.transactions as t where t.id = new.transaction_id;
  if not found then
    raise exception 'BU010: the transaction does not exist' using errcode = 'BU010';
  end if;
  if not (v_transaction.status = 'BOOK'
          or (v_transaction.status = 'HOLD' and v_transaction.hold_state = 'pending')) then
    raise exception 'BU010: only a booked transaction or a pending hold is a piece' using errcode = 'BU010';
  end if;
  if new.part is not null and not exists (
    select 1 from public.transaction_split_parts as p
     where p.transaction_id = new.transaction_id and p.category_id = new.part
  ) then
    raise exception 'BU011: the extra part does not exist' using errcode = 'BU011';
  end if;

  if v_pin then
    if exists (select 1 from public.budget_one_offs as f
                where f.transaction_id = new.transaction_id and f.part is not distinct from new.part) then
      raise exception 'BU012: the piece is already flagged' using errcode = 'BU012';
    end if;
  else
    if exists (select 1 from public.budget_pins as p
                where p.transaction_id = new.transaction_id and p.part is not distinct from new.part) then
      raise exception 'BU012: the piece is already pinned' using errcode = 'BU012';
    end if;
  end if;

  select pg_catalog.pg_get_userbyid(c.relowner) into v_owner
    from pg_catalog.pg_class as c where c.oid = tg_relid;
  v_carry := current_user = v_owner
    and coalesce(current_setting('finhub.pair_hold', true), '') = new.transaction_id::text;

  if not v_carry then
    v_category_id := coalesce(new.part, v_transaction.category_id);
    if v_category_id is null then
      raise exception 'BU013: the piece has no category' using errcode = 'BU013';
    end if;
    -- The stored-row counterpart of isOutsideTotals (_shared/month/net.ts:70).
    if v_transaction.excluded_from_totals
       or exists (select 1 from public.categories as c where c.id = v_category_id and c.is_own_transfer)
       or exists (select 1 from public.transaction_pair_members as m where m.transaction_id = new.transaction_id) then
      raise exception 'BU014: the piece is outside totals' using errcode = 'BU014';
    end if;

    -- After transaction and old pin/flag rows; FOR SHARE also blocks suggestion updates.
    if v_pin then
      select i.plan_id, i.suggestion into v_item_plan_id, v_suggestion
        from public.budget_items as i where i.id = new.item_id for share;
      if not found then
        raise exception 'BU019: the item does not exist' using errcode = 'BU019';
      end if;
    end if;

    select p.id into v_plan_id from public.budget_plans as p
     where p.year = extract(year from v_transaction.transaction_date_resolved)::integer;
    if not found then
      if not v_pin then
        raise exception 'BU015: a flag needs a plan for the transaction year' using errcode = 'BU015';
      end if;
      v_plan_id := v_item_plan_id;
    end if;
    select s.side into v_side from public.budget_category_sides as s
     where s.plan_id = v_plan_id and s.category_id = v_category_id;
    if not found then
      raise exception 'BU016: the category has no side in the selected plan' using errcode = 'BU016';
    end if;
    if v_side = 'poza_planem' then
      raise exception 'BU017: the piece is outside the plan' using errcode = 'BU017';
    end if;
    if v_pin and v_suggestion then
      raise exception 'BU018: a suggestion cannot receive a pin' using errcode = 'BU018';
    end if;
  end if;

  -- B1's current_user guard: JWT role claims and caller-controlled markers are not trusted.
  if tg_op = 'INSERT' and current_user = 'authenticated' then
    if v_pin then
      new.pinned_by := auth.uid();
      new.pinned_at := now();
    else
      new.flagged_by := auth.uid();
      new.flagged_at := now();
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.guard_budget_piece() from public, anon, authenticated, service_role;

create trigger budget_pins_guard
  before insert or update of transaction_id, part, item_id on public.budget_pins
  for each row execute function public.guard_budget_piece();
create trigger budget_one_offs_guard
  before insert or update of transaction_id, part on public.budget_one_offs
  for each row execute function public.guard_budget_piece();

-- ---------------------------------------------------------------------------
-- 3. The activity log (AC42), including FK cascades
-- ---------------------------------------------------------------------------

alter table public.activity_log drop constraint activity_log_entity_check;
alter table public.activity_log add constraint activity_log_entity_check
  check (entity in (
    'transaction', 'merchant_category', 'merchant_setting', 'month', 'comment', 'category',
    'manual_item', 'manual_balance',
    'budget_plan', 'budget_side', 'budget_line', 'budget_line_month', 'budget_drobne',
    'budget_item', 'budget_item_payment', 'budget_item_refund', 'budget_pin', 'budget_one_off'
  ));

create function public.log_budget_pin_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['transaction_id', 'part', 'item_id'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_pin', new.id::text, 'insert', null, null, to_jsonb(new),
            public.activity_log_source('manual'));
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_pin', old.id::text, 'delete', null, to_jsonb(old), null,
            public.activity_log_source('manual'));
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (auth.uid(), 'budget_pin', new.id::text, 'update', v_field,
                nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb),
                public.activity_log_source('manual'));
      end if;
    end loop;
  end if;
  return null;
end;
$$;

create function public.log_budget_one_off_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['transaction_id', 'part'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_one_off', new.id::text, 'insert', null, null, to_jsonb(new),
            public.activity_log_source('manual'));
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_one_off', old.id::text, 'delete', null, to_jsonb(old), null,
            public.activity_log_source('manual'));
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (auth.uid(), 'budget_one_off', new.id::text, 'update', v_field,
                nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb),
                public.activity_log_source('manual'));
      end if;
    end loop;
  end if;
  return null;
end;
$$;

revoke all on function public.log_budget_pin_changes() from public, anon, authenticated, service_role;
revoke all on function public.log_budget_one_off_changes() from public, anon, authenticated, service_role;

create trigger budget_pins_activity_log
  after insert or update or delete on public.budget_pins
  for each row execute function public.log_budget_pin_changes();
create trigger budget_one_offs_activity_log
  after insert or update or delete on public.budget_one_offs
  for each row execute function public.log_budget_one_off_changes();

-- ---------------------------------------------------------------------------
-- 4. RPCs (invoker): lock, replace, insert; the guard owns pinnability
-- ---------------------------------------------------------------------------

create function public.budget_pin(p_transaction_id uuid, p_part uuid, p_item_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not public.is_household_member() then
    raise exception 'budget_pin: caller is not a household member with a TOTP session' using errcode = '42501';
  end if;
  perform 1 from public.transactions as t where t.id = p_transaction_id for no key update;
  if exists (select 1 from public.budget_pins as p
              where p.transaction_id = p_transaction_id and p.part is not distinct from p_part
                and p.item_id = p_item_id) then
    return;
  end if;
  delete from public.budget_pins as p
   where p.transaction_id = p_transaction_id and p.part is not distinct from p_part;
  delete from public.budget_one_offs as f
   where f.transaction_id = p_transaction_id and f.part is not distinct from p_part;
  insert into public.budget_pins (transaction_id, part, item_id)
  values (p_transaction_id, p_part, p_item_id);
end;
$$;

create function public.budget_unpin(p_transaction_id uuid, p_part uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not public.is_household_member() then
    raise exception 'budget_unpin: caller is not a household member with a TOTP session' using errcode = '42501';
  end if;
  perform 1 from public.transactions as t where t.id = p_transaction_id for no key update;
  delete from public.budget_pins as p
   where p.transaction_id = p_transaction_id and p.part is not distinct from p_part;
end;
$$;

create function public.budget_flag(p_transaction_id uuid, p_part uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not public.is_household_member() then
    raise exception 'budget_flag: caller is not a household member with a TOTP session' using errcode = '42501';
  end if;
  perform 1 from public.transactions as t where t.id = p_transaction_id for no key update;
  insert into public.budget_one_offs (transaction_id, part) values (p_transaction_id, p_part)
  on conflict on constraint budget_one_offs_piece_key do nothing;
end;
$$;

create function public.budget_unflag(p_transaction_id uuid, p_part uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not public.is_household_member() then
    raise exception 'budget_unflag: caller is not a household member with a TOTP session' using errcode = '42501';
  end if;
  perform 1 from public.transactions as t where t.id = p_transaction_id for no key update;
  delete from public.budget_one_offs as f
   where f.transaction_id = p_transaction_id and f.part is not distinct from p_part;
end;
$$;

create function public.budget_pin_bulk(p_transaction_ids uuid[], p_item_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_suggestion boolean;
  v_id uuid;
  v_pinned integer := 0;
  v_skipped integer := 0;
begin
  if not public.is_household_member() then
    raise exception 'budget_pin_bulk: caller is not a household member with a TOTP session' using errcode = '42501';
  end if;
  -- The brief requires item errors before any row attempt, even for an empty selection.
  -- No item lock before the transaction locks; the INSERT guard rechecks it FOR SHARE.
  select i.suggestion into v_suggestion from public.budget_items as i where i.id = p_item_id;
  if not found then
    raise exception 'BU019: the item does not exist' using errcode = 'BU019';
  end if;
  if v_suggestion then
    raise exception 'BU018: a suggestion cannot receive a pin' using errcode = 'BU018';
  end if;

  perform 1 from public.transactions as t
   where t.id in (select distinct x.id from unnest(p_transaction_ids) as x(id))
   order by t.id for no key update;

  for v_id in select distinct x.id from unnest(p_transaction_ids) as x(id) order by x.id loop
    if exists (select 1 from public.transaction_split_parts as p where p.transaction_id = v_id) then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    begin
      perform public.budget_pin(v_id, null, p_item_id);
      v_pinned := v_pinned + 1;
    exception
      when sqlstate 'BU010' or sqlstate 'BU011' or sqlstate 'BU012' or sqlstate 'BU013'
        or sqlstate 'BU014' or sqlstate 'BU015' or sqlstate 'BU016' or sqlstate 'BU017' then
        v_skipped := v_skipped + 1;
    end;
  end loop;
  return jsonb_build_object('pinned', v_pinned, 'skipped', v_skipped);
end;
$$;

revoke all on function public.budget_pin(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.budget_unpin(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.budget_flag(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.budget_unflag(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.budget_pin_bulk(uuid[], uuid) from public, anon, authenticated, service_role;
grant execute on function public.budget_pin(uuid, uuid, uuid) to authenticated;
grant execute on function public.budget_unpin(uuid, uuid) to authenticated;
grant execute on function public.budget_flag(uuid, uuid) to authenticated;
grant execute on function public.budget_unflag(uuid, uuid) to authenticated;
grant execute on function public.budget_pin_bulk(uuid[], uuid) to authenticated;
