-- Budżet B4b part 1 (spec 2026-10-19-budget-2027 §4.2-4.7, §7, §8, §11;
-- board #129, epic #122): persist a newly prefilled draft in one transaction.
-- AC2 (created draft reloads), AC10, AC42 through B1's log triggers, AC43-48 orchestration.
-- NOT HERE: edits, approval, pins/flags, screens, usage events, month loader, 2026 import.
-- No earlier migration or privilege on an existing table changes.
--
-- RPC. budget_create_plan(p_year smallint, p_plan jsonb) RETURNS uuid, SECURITY INVOKER,
-- search_path empty. Membership + aal2 checked first (42501). EXECUTE only authenticated;
-- PUBLIC, anon and service_role revoked. It uses B1's member table privileges and RLS;
-- no definer, marker, request setting or owner-write path is introduced.
--
-- PAYLOAD. Object, with these required arrays (camelCase matches B4a's pure output):
--   sides: [{categoryId, side}] -- every category, retired included;
--   lines: [{kind, categoryId, mode, refund: null | {percent, delay},
--            months: [{amountMinor, refundMinor}, ... exactly 12, January first]}];
--   drobneMembers: [category UUID, ...];
--   items: [{name, kind, categoryId, payments: [{month, amountMinor}],
--            refunds: [{month, amountMinor}]}];
--   nextYearRefunds: [{lineId, months: [{month, refundMinor}]}].
-- IDs and timestamps are database-generated. Every new month has edited/refund_edited false;
-- every item is a suggestion. PLN comes from B1's defaults and checks. Side seed and its
-- missingSeedNames report are the action's; prefill and refund formulas remain solely in
-- _shared/budget/. Next-year rows are computed with nextYearRefundRows using that line's own
-- p/n, Y's new category-line amounts (null when absent), keeping hand-edited refunds.
--
-- ORDER / LOCKS. Insert the draft first; write payload sides, category-ordered lines and
-- memberships, then suggestions with their payments/refunds. Read categories in subsequent
-- statements, AFTER the plan insert (B1 REQUIREMENTS ON B4b): fill missing sides by B1's
-- new-category rule, and active counted categories without a line/membership with 12 zeros,
-- in category_id order. B1's category triggers take budget_plans in SHARE mode: a concurrent
-- category either commits before this insert obtains ROW EXCLUSIVE (and is read here), or
-- waits and adds itself to the committed new plan. No FOR UPDATE on the plan row.
-- Next-year targets are checked/locked FOR SHARE in id order; write only refunds of months
-- 1..that line's delay, still not hand-edited. Neither amounts nor flags are overwritten.
-- One RPC transaction includes these updates and every activity log entry: any error rolls
-- everything back. Force B1's deferred no-payment check before returning (BU009), also when
-- the caller initially set that constraint immediate; defer while assembling suggestions.
--
-- ACCESS / DIRECT WRITES (known trap 1). Members with aal2 may also use B1's direct writes,
-- both PostgREST and SQL: their invariants, pinned fields and logs are unchanged. Creation's
-- computed payload is orchestration, not an authority boundary over those editable figures.
-- anon has no access; nonmembers and aal1 fail RLS / the upfront RPC gate; service_role has
-- SELECT only on B1's tables and no RPC execute. postgres retains owner repair access, while
-- calling this RPC still requires a member's claims. Category/log triggers remain B1's
-- revoked owner-run writers. No path bypasses B1's unique-year or stored-row constraints.
--
-- ERROR CODES (allocation starts at BU040):
--   BU040 null year, or outside the current Warsaw year and the next year (RPC rule)
--   BU041 a plan for this year already exists (including a concurrent creator)
--   BU042 malformed payload arrays, line month count, or next-year month/duplicate target
--   BU043 next-year target is absent, no longer refunded, or outside year Y+1 (retry)
--   42501 not a member with aal2, or no function/table privilege
-- B1 codes/checks/FKs keep their codes (including BU009); casts keep PostgreSQL's codes.
-- The action also refuses no complete source months without a Y-1 plan, and mixed currencies,
-- before calling the RPC. It maps the months from B4a's result into its typed outcome.

create function public.budget_create_plan(p_year smallint, p_plan jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_year integer := extract(year from now() at time zone 'Europe/Warsaw');
  v_plan uuid;
  v_line uuid;
  v_item uuid;
  v_json jsonb;
  v_next jsonb;
  v_target record;
  v_key text;
begin
  if not public.is_household_member() then
    raise exception 'budget_create_plan: not a household member with a TOTP session'
      using errcode = '42501';
  end if;
  if p_year is null or p_year not in (v_year, v_year + 1) then
    raise exception 'BU040: only the current Warsaw year or the next year can be created'
      using errcode = 'BU040';
  end if;
  if jsonb_typeof(p_plan) is distinct from 'object' then
    raise exception 'BU042: expected a plan object' using errcode = 'BU042';
  end if;
  foreach v_key in array array['sides', 'lines', 'drobneMembers', 'items', 'nextYearRefunds'] loop
    if jsonb_typeof(p_plan -> v_key) is distinct from 'array' then
      raise exception 'BU042: expected payload arrays' using errcode = 'BU042';
    end if;
  end loop;

  begin
    insert into public.budget_plans (year) values (p_year) returning id into v_plan;
  exception when unique_violation then
    -- The only supplied unique key is year; id is database-generated.
    raise exception 'BU041: a plan for this year already exists' using errcode = 'BU041';
  end;

  insert into public.budget_category_sides (plan_id, category_id, side)
  select v_plan, (s ->> 'categoryId')::uuid, s ->> 'side'
    from jsonb_array_elements(p_plan -> 'sides') as x(s)
   order by (s ->> 'categoryId')::uuid;

  for v_json in
    select l from jsonb_array_elements(p_plan -> 'lines') as x(l)
     order by (l ->> 'categoryId')::uuid nulls last
  loop
    if jsonb_typeof(v_json -> 'months') is distinct from 'array' then
      raise exception 'BU042: expected twelve line months' using errcode = 'BU042';
    end if;
    if jsonb_array_length(v_json -> 'months') <> 12 then
      raise exception 'BU042: expected twelve line months' using errcode = 'BU042';
    end if;
    insert into public.budget_lines (plan_id, kind, category_id, mode, refunded, refund_percent, refund_delay)
    values (v_plan, v_json ->> 'kind', (v_json ->> 'categoryId')::uuid, v_json ->> 'mode',
            coalesce(v_json -> 'refund' <> 'null'::jsonb, false),
            (v_json -> 'refund' ->> 'percent')::smallint, (v_json -> 'refund' ->> 'delay')::smallint)
    returning id into v_line;
    insert into public.budget_line_months (line_id, month, amount_minor, refund_minor, edited, refund_edited)
    select v_line, n, (m ->> 'amountMinor')::bigint, (m ->> 'refundMinor')::bigint, false, false
      from jsonb_array_elements(v_json -> 'months') with ordinality as x(m, n)
     order by n;
  end loop;

  insert into public.budget_drobne_members (plan_id, category_id)
  select v_plan, c::uuid from jsonb_array_elements_text(p_plan -> 'drobneMembers') as x(c)
   order by c::uuid;

  set constraints public.budget_items_need_payment deferred;
  for v_json in select i from jsonb_array_elements(p_plan -> 'items') as x(i) loop
    if jsonb_typeof(v_json -> 'payments') is distinct from 'array'
       or jsonb_typeof(v_json -> 'refunds') is distinct from 'array' then
      raise exception 'BU042: expected item payments and refunds' using errcode = 'BU042';
    end if;
    insert into public.budget_items (plan_id, name, kind, category_id, suggestion)
    values (v_plan, v_json ->> 'name', v_json ->> 'kind', (v_json ->> 'categoryId')::uuid, true)
    returning id into v_item;
    insert into public.budget_item_payments (item_id, month, amount_minor)
    select v_item, (p ->> 'month')::smallint, (p ->> 'amountMinor')::bigint
      from jsonb_array_elements(v_json -> 'payments') as x(p);
    insert into public.budget_item_refunds (item_id, month, amount_minor)
    select v_item, (r ->> 'month')::smallint, (r ->> 'amountMinor')::bigint
      from jsonb_array_elements(v_json -> 'refunds') as x(r);
  end loop;

  -- These category reads MUST follow the plan insert: see B1's category-trigger locks.
  insert into public.budget_category_sides (plan_id, category_id, side)
  select v_plan, c.id, case when c.color_group = 'przychody' then 'przychody'
                           when c.is_own_transfer then 'poza_planem' else 'wydatki' end
    from public.categories as c
   where not exists (select 1 from public.budget_category_sides as s
                      where s.plan_id = v_plan and s.category_id = c.id)
   order by c.id;

  for v_target in
    select c.id from public.categories as c
      join public.budget_category_sides as s on s.category_id = c.id and s.plan_id = v_plan
     where c.active and s.side in ('wydatki', 'przychody')
       and not exists (select 1 from public.budget_lines as l
                        where l.plan_id = v_plan and l.category_id = c.id)
       and not exists (select 1 from public.budget_drobne_members as d
                        where d.plan_id = v_plan and d.category_id = c.id)
     order by c.id
  loop
    insert into public.budget_lines (plan_id, kind, category_id)
    values (v_plan, 'category', v_target.id) returning id into v_line;
    insert into public.budget_line_months (line_id, month)
    select v_line, m from generate_series(1, 12) as x(m) order by m;
  end loop;

  if exists (select 1 from jsonb_array_elements(p_plan -> 'nextYearRefunds') as x(r)
              group by r ->> 'lineId' having count(*) > 1) then
    raise exception 'BU042: duplicate next-year target' using errcode = 'BU042';
  end if;
  for v_next in
    select r from jsonb_array_elements(p_plan -> 'nextYearRefunds') as x(r)
     order by (r ->> 'lineId')::uuid
  loop
    select l.id, l.refund_delay into v_target
      from public.budget_lines as l join public.budget_plans as p on p.id = l.plan_id
     where l.id = (v_next ->> 'lineId')::uuid and p.year = p_year + 1 and l.refunded
       for share of l;
    if not found then
      raise exception 'BU043: next-year refunded line changed; retry' using errcode = 'BU043';
    end if;
    if jsonb_typeof(v_next -> 'months') is distinct from 'array' then
      raise exception 'BU042: expected next-year refund months' using errcode = 'BU042';
    end if;
    if exists (select 1 from jsonb_array_elements(v_next -> 'months') as x(m)
                where (m ->> 'month')::integer is null
                   or (m ->> 'month')::integer not between 1 and v_target.refund_delay)
       or exists (select 1 from jsonb_array_elements(v_next -> 'months') as x(m)
                   group by m ->> 'month' having count(*) > 1) then
      raise exception 'BU042: invalid next-year refund month' using errcode = 'BU042';
    end if;
    update public.budget_line_months as m
       set refund_minor = (r ->> 'refundMinor')::bigint
      from jsonb_array_elements(v_next -> 'months') as x(r)
     where m.line_id = v_target.id and m.month = (r ->> 'month')::smallint
       and not m.refund_edited;
  end loop;

  set constraints public.budget_items_need_payment immediate;
  return v_plan;
end;
$$;

revoke all on function public.budget_create_plan(smallint, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.budget_create_plan(smallint, jsonb) to authenticated;
