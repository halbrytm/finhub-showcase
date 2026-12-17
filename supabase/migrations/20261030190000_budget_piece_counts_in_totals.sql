-- #181 G1 (D6/P5): a category outside totals refuses a new pin or flag with BU014,
-- exactly as an own-transfer category does. Read the effective piece category: new.part
-- for an extra split part, otherwise the transaction's category (unsplit or remainder).
-- Previous definition: 20261024100000_budget_pins.sql:130-241.
-- counts_in_totals: 20261025130000_categories_counts_in_totals.sql:36-37.
--
-- Replace only the guard body: security invoker, empty search_path, owner and ACL unchanged.
-- budget_pins_guard stays BEFORE INSERT OR UPDATE OF transaction_id, part, item_id;
-- budget_one_offs_guard stays BEFORE INSERT OR UPDATE OF transaction_id, part.
-- Category/transaction updates never invoke these guards, so existing pins stay in place
-- when their category stops counting (the pin wins); no backfill or mark removal.
--
-- Write paths (unchanged): a household aal2 member's pin/flag RPC or direct INSERT
-- (PostgREST or SQL) reaches this guard and refuses outside-total pieces; UPDATE has
-- neither a member grant nor policy. service_role can SELECT only, not write marks.
-- postgres ordinary INSERT/key UPDATE gets the same checks; the revoked definer hold
-- carry still bypasses only category/side checks using the table owner's identity AND
-- the transaction-local marker. A marker forged by an authenticated caller cannot bypass.
-- Bulk pin catches BU014 in its per-row subtransaction, restoring that row's prior mark
-- and skipping it; unexpected failures still abort the RPC. No RLS/grant/trigger changes.
--
-- Owner applies this migration and deploys notify-checks for #181 G2; no sync deploy needed.

create or replace function public.guard_budget_piece()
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
       or exists (select 1 from public.categories as c where c.id = v_category_id
                   and (c.is_own_transfer or not c.counts_in_totals))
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

