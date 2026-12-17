-- Budżet B2 (.ai/specs/2026-10-19-budget-2027.md §4.2, §4.4, §4.5, §4.8, §6, §8, §10,
-- §11; board #124, epic #122): final approval and the immutable baseline. Database side of
-- AC3, AC4 (stored amounts and sides), AC6, AC7, AC9 (baseline and approval), AC42 (approval).
-- Follows B1 (20261023100000_budget_plans.sql) and the owner-run request pattern in
-- 20261009110000_split_owner_write.sql §1. No change to B1 or its guards.
--
-- NOT HERE: screens or server actions (E5), pins/flags (B3a/B3b), plan creation, prefill or
-- refund computation (B4a/B4b), or reading the baseline on the month screen (B5b).
--
-- BASELINE. One row per stored line month, refunded line month, kept-item payment or refund.
-- `plan_id` is the only foreign key, ON DELETE NO ACTION: a plan with a baseline cannot be
-- deleted, even by postgres. Category and item ids are copies, with NO foreign keys, so later
-- deletion, retirement, renaming, re-siding and Drobne moves cannot alter the stored snapshot.
-- The checks tie line_kind/category_id and item_id/item_name/item_kind to source, and side to
-- Drobne or the item's kind. Money is integer grosze plus PLN, with B1's inclusive 15-digit
-- bound (-999999999999999..999999999999999); zero and negative line nets/refunds are valid.
-- BEFORE UPDATE OR DELETE and BEFORE TRUNCATE triggers always refuse (BU020), also for postgres.
-- An approved plan itself is undeletable too (BU024, a BEFORE DELETE trigger on budget_plans, for
-- every role including postgres): an empty approved plan has no baseline row to hold it through
-- the FK. Deleting a draft stays possible for postgres; members have no DELETE grant on plans.
-- Members have SELECT only through is_household_member(); service_role has SELECT only;
-- no application role has a write privilege. There is no baseline log trigger: these rows are
-- immutable; the approval's log entries are on budget_plans through B1's log_budget_plan_changes
-- (status, approved_at, approved_by), with auth.uid() as actor, even inside the definer trigger.
-- REQUIREMENTS ON B5b: a plan's baseline is about 70 lines x 12 plus refunds and items, beyond
-- PostgREST's silent 1000-row cap (known trap 4). Read by plan AND month, or page explicitly.
--
-- SELECTION AND SNAPSHOT. Exactly month.ts's line selection (_shared/budget/month.ts:230-251,
-- :392): category lines on wydatki/przychody, except retired categories whose amounts are all
-- zero; Drobne on wydatki. Poza_planem and retired-without-line refunds are excluded too.
-- Every counted refunded line's refund stays on its OWN side (month.ts:367), including a
-- refunded line re-sided to przychody. Refunds are stored resolved (§11), never recomputed here.
-- The entire baseline is ONE INSERT ... SELECT ... UNION ALL statement, after suggestion
-- deletion, also filtering NOT suggestion: under READ COMMITTED, separate statements could
-- freeze mutually inconsistent versions of a concurrent item save or Drobne move. Later member
-- edits change only the current plan; no extra locks on lines or kept items are taken.
--
-- APPROVE PATH. budget_approve(uuid, integer) is SECURITY INVOKER, executable only by
-- authenticated; it inserts one request, then returns the confirmed expected_discarded count.
-- A direct request INSERT is the same path (without the RPC's scalar return). The request table
-- has RLS and a member INSERT policy, INSERT granted only to authenticated, no other grants.
-- Its BEFORE INSERT definer trigger apply_budget_approve_request() does all the work and returns
-- NULL: no request is stored, and the RLS WITH CHECK NEVER RUNS. The trigger's own membership
-- check is therefore the only gate; is_household_member() reads the caller's auth.uid() and aal
-- claims even inside a definer function. No marker or request setting grants owner authority.
-- Every trigger function is revoked from public, anon, authenticated and service_role; no new
-- authenticated-executable definer function (tests/rls/household-access.test.ts:366).
--
-- ORDER / LOCKS. Check membership, lock the plan FOR NO KEY UPDATE, refuse unknown or approved,
-- delete suggestions, compare ROW_COUNT to expected_discarded (IS DISTINCT FROM also refuses
-- null), write the baseline, update the plan to approved with now() and auth.uid(). A mismatch
-- raises BU023 and rolls the entire deletion and its log entries back. Payments/refunds and,
-- once B3a is merged, pins go by their ON DELETE CASCADE; their deletes are logged with the
-- approving member as actor. B1's deferred no-payment check passes for the deleted item.
-- Two approvers queue on the plan; the second sees approved and refuses. NEVER FOR UPDATE:
-- B1's category triggers lock budget_plans in SHARE mode and insert sides whose FK takes KEY
-- SHARE on plan rows. NO KEY UPDATE is compatible with that FK lock and avoids the deadlock.
-- The final plan UPDATE may wait for the category transaction's SHARE table lock to finish.
-- A concurrent budget_pin_bulk moving pins off a suggestion may lose a deadlock to the cascade
-- (40P01, accepted by B3a); no additional locks are introduced here.
--
-- ERROR CODES (start at BU020, leaving B3a's parallel allocation below it):
--   BU020  a baseline UPDATE, DELETE or TRUNCATE, by any role (including postgres)
--   BU021  unknown plan (including a null plan id)
--   BU022  a plan already approved (AC6, approval is final)
--   BU023  deleted suggestion count differs from the confirmed expected count (including null)
--   BU024  a DELETE of an approved budget plan, by any role (including postgres)
--   42501  caller lacks table/function privileges, or is not a household member with aal2
-- Other refusals use PostgreSQL's codes: 23503 for the plan FK; 23514 for the named checks;
-- 23502 for a required field. Owner repair access to budget_plans remains B1's, not an RPC.

-- ---------------------------------------------------------------------------
-- 1. The immutable baseline
-- ---------------------------------------------------------------------------

create table public.budget_baseline (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.budget_plans (id) on delete no action,
  month smallint not null
    constraint budget_baseline_month_check check (month between 1 and 12),
  source text not null
    constraint budget_baseline_source_check
      check (source in ('line', 'line_refund', 'item_payment', 'item_refund')),
  side text not null
    constraint budget_baseline_side_check check (side in ('wydatki', 'przychody')),
  line_kind text
    constraint budget_baseline_line_kind_check check (line_kind in ('category', 'drobne')),
  category_id uuid,
  item_id uuid,
  item_name text,
  item_kind text
    constraint budget_baseline_item_kind_check check (item_kind in ('wydatek', 'wplyw')),
  amount_minor bigint not null
    constraint budget_baseline_amount_check
      check (amount_minor between -999999999999999 and 999999999999999),
  currency char(3) not null default 'PLN'
    constraint budget_baseline_currency_check check (currency = 'PLN'),
  created_at timestamptz not null default now(),
  constraint budget_baseline_source_fields_check check (
    (source in ('line', 'line_refund')
      and line_kind is not null
      and ((line_kind = 'category' and category_id is not null)
           or (line_kind = 'drobne' and category_id is null))
      and item_id is null and item_name is null and item_kind is null)
    or
    (source in ('item_payment', 'item_refund')
      and line_kind is null and category_id is not null
      and item_id is not null and item_name is not null and item_kind is not null)
  ),
  constraint budget_baseline_source_side_check check (
    (source in ('line', 'line_refund') and (line_kind = 'category' or side = 'wydatki'))
    or (source = 'item_payment'
        and ((item_kind = 'wydatek' and side = 'wydatki')
             or (item_kind = 'wplyw' and side = 'przychody')))
    or (source = 'item_refund' and item_kind = 'wydatek' and side = 'wydatki')
  )
);

create index budget_baseline_plan_month_idx on public.budget_baseline (plan_id, month);

alter table public.budget_baseline enable row level security;

create policy budget_baseline_select on public.budget_baseline
  for select to authenticated using (public.is_household_member());

revoke all on table public.budget_baseline from public, anon, authenticated, service_role;
grant select on table public.budget_baseline to authenticated, service_role;

create function public.guard_budget_baseline()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  raise exception 'BU020: the budget baseline cannot be updated, deleted or truncated'
    using errcode = 'BU020';
end;
$$;

revoke all on function public.guard_budget_baseline() from public, anon, authenticated, service_role;

create trigger budget_baseline_immutable
  before update or delete on public.budget_baseline
  for each row execute function public.guard_budget_baseline();

create trigger budget_baseline_no_truncate
  before truncate on public.budget_baseline
  for each statement execute function public.guard_budget_baseline();

-- An approved plan cannot be deleted (§4.2: approval is final; AC4). The baseline FK holds only
-- a plan that has baseline rows; this also holds an approved plan whose baseline is empty.
create function public.guard_approved_budget_plan_delete()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.status = 'approved' then
    raise exception 'BU024: an approved budget plan cannot be deleted'
      using errcode = 'BU024';
  end if;
  return old;
end;
$$;

revoke all on function public.guard_approved_budget_plan_delete() from public, anon, authenticated, service_role;

create trigger budget_plans_no_approved_delete
  before delete on public.budget_plans
  for each row execute function public.guard_approved_budget_plan_delete();

-- ---------------------------------------------------------------------------
-- 2. The request table and owner-run approval
-- ---------------------------------------------------------------------------

create table public.budget_approve_requests (
  plan_id uuid,
  expected_discarded integer
);

alter table public.budget_approve_requests enable row level security;

create policy budget_approve_requests_insert on public.budget_approve_requests
  for insert to authenticated with check (public.is_household_member());

revoke all on table public.budget_approve_requests from public, anon, authenticated, service_role;
grant insert on table public.budget_approve_requests to authenticated;

create function public.apply_budget_approve_request()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan public.budget_plans;
  v_discarded integer;
begin
  -- WITH CHECK is skipped when this BEFORE trigger returns NULL. Check the caller here.
  if not public.is_household_member() then
    raise exception 'budget_approve: caller is not a household member with a TOTP session'
      using errcode = '42501';
  end if;

  select p.* into v_plan
    from public.budget_plans as p
   where p.id = new.plan_id
     for no key update;
  if not found then
    raise exception 'BU021: unknown budget plan' using errcode = 'BU021';
  end if;
  if v_plan.status = 'approved' then
    raise exception 'BU022: the budget plan is already approved' using errcode = 'BU022';
  end if;

  delete from public.budget_items as i where i.plan_id = new.plan_id and i.suggestion;
  get diagnostics v_discarded = row_count;
  if v_discarded is distinct from new.expected_discarded then
    raise exception 'BU023: the number of discarded suggestions differs from the confirmed count'
      using errcode = 'BU023';
  end if;

  -- One statement / one snapshot for all four sources, including their line-selection reads.
  with counted_lines as (
    select l.id, l.kind, l.category_id, l.refunded,
           case when l.kind = 'drobne' then 'wydatki' else s.side end as side
      from public.budget_lines as l
      left join public.budget_category_sides as s
        on s.plan_id = l.plan_id and s.category_id = l.category_id
      left join public.categories as c on c.id = l.category_id
     where l.plan_id = new.plan_id
       and (l.kind = 'drobne'
            or (s.side in ('wydatki', 'przychody')
                and (c.active or exists (
                  select 1 from public.budget_line_months as m
                   where m.line_id = l.id and m.amount_minor <> 0
                ))))
  ), kept_items as (
    select i.id, i.name, i.kind, i.category_id
      from public.budget_items as i
     where i.plan_id = new.plan_id and not i.suggestion
  )
  insert into public.budget_baseline (
    plan_id, month, source, side, line_kind, category_id,
    item_id, item_name, item_kind, amount_minor, currency
  )
  select new.plan_id, m.month, 'line', l.side, l.kind, l.category_id,
         null::uuid, null::text, null::text, m.amount_minor, m.currency
    from counted_lines as l
    join public.budget_line_months as m on m.line_id = l.id
  union all
  select new.plan_id, m.month, 'line_refund', l.side, l.kind, l.category_id,
         null::uuid, null::text, null::text, m.refund_minor, m.currency
    from counted_lines as l
    join public.budget_line_months as m on m.line_id = l.id
   where l.refunded
  union all
  select new.plan_id, p.month, 'item_payment',
         case when i.kind = 'wplyw' then 'przychody' else 'wydatki' end,
         null::text, i.category_id, i.id, i.name, i.kind, p.amount_minor, p.currency
    from kept_items as i
    join public.budget_item_payments as p on p.item_id = i.id
  union all
  select new.plan_id, r.month, 'item_refund', 'wydatki',
         null::text, i.category_id, i.id, i.name, i.kind, r.amount_minor, r.currency
    from kept_items as i
    join public.budget_item_refunds as r on r.item_id = i.id;

  -- Owner context passes B1's invoker guard; its log still records the caller's auth.uid().
  update public.budget_plans as p
     set status = 'approved', approved_at = now(), approved_by = auth.uid()
   where p.id = new.plan_id;

  return null;
end;
$$;

revoke all on function public.apply_budget_approve_request() from public, anon, authenticated, service_role;

create trigger budget_approve_requests_apply
  before insert on public.budget_approve_requests
  for each row execute function public.apply_budget_approve_request();

create function public.budget_approve(p_plan_id uuid, p_expected_discarded integer)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
begin
  insert into public.budget_approve_requests (plan_id, expected_discarded)
  values (p_plan_id, p_expected_discarded);
  return p_expected_discarded;
end;
$$;

revoke all on function public.budget_approve(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.budget_approve(uuid, integer) to authenticated;
