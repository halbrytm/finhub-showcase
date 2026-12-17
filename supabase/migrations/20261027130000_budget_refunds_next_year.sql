-- Budżet B7 (.ai/specs/2026-10-19-budget-2027.md §4.2, §4.5, §4.8, §4.9, §4.10, §11, decision 10
-- superseded 2026-10-27; board #165, epic #122): a *wydatek* item's refund may fall in the year
-- after its plan's. The database side of AC30 (amended), AC30a (the refund counts in no figure of
-- its own plan), AC30b (the baseline of Y+1 stores the refunds falling in Y+1 of Y's items) and
-- AC30c (an item of kind *wpływ* is saved with no refunds). Forward only: no earlier migration is
-- edited; the functions below are replaced whole (create or replace keeps their owner and grants).
--
-- NOT HERE: the figures, the month loader and the pin picker's list (supabase/functions/_shared/
-- budget/, src/lib/budget/); any screen (E1-E3, E4).
--
-- I12 (check_budget_plan_total, 20261024140000 section 6) IS extended here, in section 6: a refund
-- of year_offset 1 counts in the NEXT year's figures (AC30a), so a state the bound let through plan
-- by plan could still sum past 2^53 - 1 once the pure code adds the previous plan's refunds to the
-- next plan's. The bound now also counts them.
--
-- THE YEAR OF A REFUND. A refund row carries `month` (1-12, B1's budget_item_refunds_month_check,
-- unchanged) and, new, `year_offset`: 0 — a month of the item's plan's year; 1 — of the next year.
-- The refund's year is therefore (the item's plan year) + year_offset: that is the whole rule, and
-- `refundYear` in supabase/functions/_shared/budget/refund-year.ts is its one TypeScript copy
-- (planYear + yearOffset, an absent yearOffset read as 0 as the column's default). The only SQL use
-- of it is section 5's baseline insert, which writes it literally as `p.year + r.year_offset =
-- v_plan.year`, so the two cannot disagree on which refunds fall in a year.
--
-- AC30 / D-1. `budget_item_refunds_year_offset_check` (year_offset in (0, 1)) refuses a refund in
-- year Y+2 or later, or before Y, for EVERY role — a CHECK, not a trigger gated on current_user, so
-- postgres, the B6 import and a member's direct PostgREST insert are bound alike. With B1's month
-- check that is exactly „a refund's month outside the plan's year and the next year” (23514). The
-- column has a constant default 0: existing rows (production's 2026 plan, every refund in 2026)
-- read as the plan's year, unchanged, and the ALTER rewrites nothing.
--
-- AC30c / D-1. A refund row on a *wpływ* item stays refused for every role by B1's BU007 (insert)
-- and BU008 (kind -> wpływ while refunds exist), unchanged. budget_save_item (section 3) now
-- SAVES a *wpływ* item and writes NO refund for it, whatever `refunds` its payload carries: the
-- form hides the refunds section for *wpływ* and keeps what was typed until it closes (product log
-- 2026-10-27), so a save of a *wpływ* is not refused for them. A *wydatek* switched to *wpływ*
-- loses its refunds in the same transaction (deleted before the kind changes, as before).
--
-- PAYLOADS. budget_save_item and budget_create_plan read each refund as {month, amountMinor,
-- yearOffset?}: `yearOffset` a whole number, absent or JSON null meaning 0; a value other than 0
-- or 1 reaches the CHECK (23514). Payments are unchanged ({month, amountMinor}, the plan's year).
-- budget_create_plan copies a suggestion's refunds with their yearOffset (§4.7, AC48: „copied one
-- year on” — a Y−1 refund in Y becomes the suggestion's refund in Y+1).
--
-- LOG (AC42). log_budget_item_refund_changes() watches year_offset too; inserts and deletes log
-- the whole row as before, the new column included.
--
-- BASELINE (AC30b, D-4; replaces 20261024110000's apply_budget_approve_request, otherwise
-- unchanged). The item_refund source now reads the kept (not suggestion) *wydatek* items of the
-- approved plan AND of the plan of the year before it, and stores exactly the refunds whose year is
-- the approved plan's: a refund of the plan's own item in the next year is no longer stored in its
-- own plan's baseline (AC30a), and Y's items' refunds falling in Y+1 are stored in Y+1's baseline
-- (AC30b; §4.2 „including refunds falling in this year of the previous year's items”). Each such
-- row carries the Y item's id, name and kind and side 'wydatki', as every item_refund row (B2's
-- checks unchanged). With no plan for Y, or none of its items with such a refund, the join is empty
-- and approval stores none and succeeds (D-4). Still ONE INSERT ... SELECT statement, so Y's items
-- are read in the same snapshot as everything else. Y's suggestions are left out (AC8): a plan
-- still a draft may hold them. No lock is taken on Y's items, as none was on the plan's own.
-- REQUIREMENTS ON B5b (amended): an approved plan's baseline for month m may hold item_refund rows
-- of the previous year's items; baselineFigures sums them by side and source, as any.
--
-- Sections: 1. the column and its check; 2. the log; 3. budget_save_item; 4. budget_create_plan;
-- 5. apply_budget_approve_request; 6. the money bound across plans (I12).

-- ---------------------------------------------------------------------------
-- 1. The refund's year
-- ---------------------------------------------------------------------------

alter table public.budget_item_refunds
  add column year_offset smallint not null default 0
    constraint budget_item_refunds_year_offset_check check (year_offset in (0, 1));

comment on column public.budget_item_refunds.year_offset is
  '0: the month is of the item''s plan year; 1: of the next year (AC30, amended 2026-10-27).';

-- ---------------------------------------------------------------------------
-- 2. The log watches the new column (AC42)
-- ---------------------------------------------------------------------------

create or replace function public.log_budget_item_refund_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['month', 'year_offset', 'amount_minor', 'item_id', 'currency'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_item_refund', new.id::text, 'insert', null, null, to_jsonb(new),
            public.activity_log_source('manual'));
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'budget_item_refund', old.id::text, 'delete', null, to_jsonb(old), null,
            public.activity_log_source('manual'));
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (auth.uid(), 'budget_item_refund', new.id::text, 'update', v_field,
                nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb),
                public.activity_log_source('manual'));
      end if;
    end loop;
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. budget_save_item: a refund's yearOffset; no refund saved for a wpływ (AC30c)
-- ---------------------------------------------------------------------------

create or replace function public.budget_save_item(p_item jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_id uuid;
  v_item public.budget_items;
  v_suggestion boolean;
  v_key text;
begin
  if not public.is_household_member() then
    raise exception 'budget_save_item: not a household member with a TOTP session'
      using errcode = '42501';
  end if;

  if jsonb_typeof(p_item) is distinct from 'object'
     or jsonb_typeof(p_item -> 'name') is distinct from 'string'
     or jsonb_typeof(p_item -> 'kind') is distinct from 'string'
     or not coalesce(jsonb_typeof(p_item -> 'categoryId') = 'string' and (p_item ->> 'categoryId') ~ v_uuid, false)
     or coalesce(jsonb_typeof(p_item -> 'id'), 'null') not in ('null', 'string')
     or coalesce(jsonb_typeof(p_item -> 'planId'), 'null') not in ('null', 'string')
     or coalesce(jsonb_typeof(p_item -> 'suggestion'), 'null') not in ('null', 'boolean') then
    raise exception 'BU053: expected an item {id, planId, name, kind, categoryId, payments, refunds}'
      using errcode = 'BU053';
  end if;
  if (jsonb_typeof(p_item -> 'id') = 'string' and (p_item ->> 'id') !~ v_uuid)
     or (jsonb_typeof(p_item -> 'planId') = 'string' and (p_item ->> 'planId') !~ v_uuid) then
    raise exception 'BU053: an id is a uuid' using errcode = 'BU053';
  end if;
  foreach v_key in array array['payments', 'refunds'] loop
    if jsonb_typeof(p_item -> v_key) is distinct from 'array' then
      raise exception 'BU053: expected payments and refunds arrays' using errcode = 'BU053';
    end if;
    if exists (
      select 1 from jsonb_array_elements(p_item -> v_key) as x(e)
       where not coalesce(
         jsonb_typeof(e -> 'month') = 'number' and (e ->> 'month') ~ '^-?[0-9]{1,4}$'
         and jsonb_typeof(e -> 'amountMinor') = 'number' and (e ->> 'amountMinor') ~ '^-?[0-9]{1,16}$',
         false)
    ) then
      raise exception 'BU053: a payment or refund is {month, amountMinor}, whole numbers' using errcode = 'BU053';
    end if;
  end loop;
  -- A refund's yearOffset: absent or null (0), else a whole number; the range is the CHECK's.
  if exists (
    select 1 from jsonb_array_elements(p_item -> 'refunds') as x(e)
     where coalesce(jsonb_typeof(e -> 'yearOffset'), 'null') <> 'null'
       and not coalesce(jsonb_typeof(e -> 'yearOffset') = 'number'
                        and (e ->> 'yearOffset') ~ '^-?[0-9]{1,4}$', false)
  ) then
    raise exception 'BU053: a refund''s yearOffset is a whole number' using errcode = 'BU053';
  end if;

  -- Deferred while assembling, even if the caller set it immediate; forced before returning.
  set constraints public.budget_items_need_payment deferred;

  if coalesce(jsonb_typeof(p_item -> 'id'), 'null') = 'null' then
    if (p_item -> 'suggestion') = 'true'::jsonb then
      raise exception 'BU061: only plan creation writes a suggestion' using errcode = 'BU061';
    end if;
    if coalesce(jsonb_typeof(p_item -> 'planId'), 'null') = 'null' then
      raise exception 'BU053: a new item names its plan' using errcode = 'BU053';
    end if;
    insert into public.budget_items (plan_id, name, kind, category_id, suggestion)
    values ((p_item ->> 'planId')::uuid, p_item ->> 'name', p_item ->> 'kind',
            (p_item ->> 'categoryId')::uuid, false)
    returning id into v_id;
  else
    v_id := (p_item ->> 'id')::uuid;
    select i.* into v_item from public.budget_items as i where i.id = v_id for no key update;
    if not found then
      raise exception 'BU060: the item does not exist' using errcode = 'BU060';
    end if;
    if jsonb_typeof(p_item -> 'planId') = 'string' and (p_item ->> 'planId')::uuid <> v_item.plan_id then
      raise exception 'BU053: an item stays in its plan' using errcode = 'BU053';
    end if;
    -- Only true -> false: a kept item never becomes a suggestion again.
    if (p_item -> 'suggestion') = 'true'::jsonb and not v_item.suggestion then
      raise exception 'BU061: only plan creation writes a suggestion' using errcode = 'BU061';
    end if;
    v_suggestion := case when (p_item -> 'suggestion') = 'false'::jsonb then false else v_item.suggestion end;
    delete from public.budget_item_refunds as r where r.item_id = v_id;
    delete from public.budget_item_payments as p where p.item_id = v_id;
    update public.budget_items as i
       set name = p_item ->> 'name', kind = p_item ->> 'kind',
           category_id = (p_item ->> 'categoryId')::uuid, suggestion = v_suggestion
     where i.id = v_id;
  end if;

  insert into public.budget_item_payments (item_id, month, amount_minor)
  select v_id, (e ->> 'month')::smallint, (e ->> 'amountMinor')::bigint
    from jsonb_array_elements(p_item -> 'payments') with ordinality as x(e, n)
   order by x.n;
  -- AC30c: only a wydatek saves refunds; a wpływ is saved with none (B1's BU007 still refuses a
  -- refund row on a wpływ written any other way).
  if p_item ->> 'kind' = 'wydatek' then
    insert into public.budget_item_refunds (item_id, month, amount_minor, year_offset)
    select v_id, (e ->> 'month')::smallint, (e ->> 'amountMinor')::bigint,
           coalesce((e ->> 'yearOffset')::smallint, 0)
      from jsonb_array_elements(p_item -> 'refunds') with ordinality as x(e, n)
     order by x.n;
  end if;

  -- BU009 here, inside the RPC, so the action can map it to its copy (AC29).
  set constraints public.budget_items_need_payment immediate;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. budget_create_plan: a suggestion's refunds keep their yearOffset (AC48)
-- ---------------------------------------------------------------------------

create or replace function public.budget_create_plan(p_year smallint, p_plan jsonb)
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
    insert into public.budget_item_refunds (item_id, month, amount_minor, year_offset)
    select v_item, (r ->> 'month')::smallint, (r ->> 'amountMinor')::bigint,
           coalesce((r ->> 'yearOffset')::smallint, 0)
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

-- ---------------------------------------------------------------------------
-- 5. apply_budget_approve_request: item refunds by their year (AC30a, AC30b, D-4)
-- ---------------------------------------------------------------------------

create or replace function public.apply_budget_approve_request()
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
  ), refund_items as (
    -- The kept items of this plan and of the plan of the year before (§4.2), with their plan's year.
    select i.id, i.name, i.kind, i.category_id, p.year
      from public.budget_items as i
      join public.budget_plans as p on p.id = i.plan_id
     where p.year in (v_plan.year - 1, v_plan.year) and not i.suggestion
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
  -- A refund's year is its item's plan year + year_offset (refundYear, _shared/budget/
  -- refund-year.ts): exactly those falling in this plan's year.
  select new.plan_id, r.month, 'item_refund', 'wydatki',
         null::text, i.category_id, i.id, i.name, i.kind, r.amount_minor, r.currency
    from refund_items as i
    join public.budget_item_refunds as r on r.item_id = i.id
   where i.year + r.year_offset = v_plan.year;

  -- Owner context passes B1's invoker guard; its log still records the caller's auth.uid().
  update public.budget_plans as p
     set status = 'approved', approved_at = now(), approved_by = auth.uid()
   where p.id = new.plan_id;

  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. I12 across plans: a plan's total includes the previous plan's next-year refunds (AC30a)
-- ---------------------------------------------------------------------------
-- The total bounded for plan Y is now 20261024140000's (its line months' |amount| + |refund|, its
-- items' payments and refunds) PLUS the amounts of the refunds of year_offset 1 of the items of the
-- plan of year Y - 1, the ones the pure code subtracts in Y's figures (refund-year.ts). So the state
-- a member can commit stays summable when the two plans are read together.
--
-- Whose total a write changes. A line month, a payment or a refund of any offset raises its own
-- plan's total, as before. A refund of year_offset 1 of plan P also raises the total of the plan of
-- year P.year + 1 when that plan exists, so that plan is checked too: lock and sum, as for the
-- first. An UPDATE that raises neither returns at once: the amount of a line month or an item
-- amount not up, and for a refund its year_offset not 0 -> 1 either. Moving a refund to the next
-- year with its amount unchanged raises Y's total, so the refund trigger fires on every UPDATE
-- (below), not on a column list: the function returns at once for an UPDATE that raises nothing,
-- and a trigger with no column list leaves year_offset droppable, as the migration test needs.
--
-- Lock and deferral are B4b's, unchanged: one transaction-scoped advisory lock per plan checked,
-- 'budget_plan_total:' || plan id, taken before its sum; the trigger stays a deferred, row-level
-- constraint trigger of the same name, and `when (current_user = 'authenticated')`. A plan pair is
-- locked the earlier year first.
create or replace function public.check_budget_plan_total()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan uuid;
  v_year integer;
  v_checked uuid;
  v_total numeric;
  v_refund_offset smallint;
begin
  if tg_op = 'UPDATE' then
    if tg_table_name = 'budget_line_months' then
      if new.line_id = old.line_id
         and abs(new.amount_minor) + abs(new.refund_minor) <= abs(old.amount_minor) + abs(old.refund_minor) then
        return null;
      end if;
    elsif tg_table_name = 'budget_item_refunds' then
      if new.item_id = old.item_id and new.amount_minor <= old.amount_minor
         and new.year_offset <= old.year_offset then
        return null;
      end if;
    elsif new.item_id = old.item_id and new.amount_minor <= old.amount_minor then
      return null;
    end if;
  end if;

  if tg_table_name = 'budget_line_months' then
    select l.plan_id into v_plan from public.budget_lines as l where l.id = new.line_id;
  else
    select i.plan_id into v_plan from public.budget_items as i where i.id = new.item_id;
  end if;
  -- The line or item is gone again by commit: nothing of it is counted.
  if v_plan is null then
    return null;
  end if;
  v_refund_offset := 0;
  if tg_table_name = 'budget_item_refunds' then
    v_refund_offset := new.year_offset;
  end if;

  select p.year into v_year from public.budget_plans as p where p.id = v_plan;

  -- The plans whose total this write can raise, the earlier year first: its own, and for a refund
  -- of the next year the plan of the following year (when there is one).
  for v_checked in
    select p.id
      from public.budget_plans as p
     where p.id = v_plan
        or (v_refund_offset = 1 and p.year = v_year + 1)
     order by p.year
  loop
    perform pg_advisory_xact_lock(hashtextextended('budget_plan_total:' || v_checked::text, 0));

    select coalesce((select sum(abs(m.amount_minor) + abs(m.refund_minor))
                       from public.budget_line_months as m
                       join public.budget_lines as l on l.id = m.line_id
                      where l.plan_id = v_checked), 0)
         + coalesce((select sum(pay.amount_minor)
                       from public.budget_item_payments as pay
                       join public.budget_items as i on i.id = pay.item_id
                      where i.plan_id = v_checked), 0)
         + coalesce((select sum(r.amount_minor)
                       from public.budget_item_refunds as r
                       join public.budget_items as i on i.id = r.item_id
                      where i.plan_id = v_checked), 0)
         -- The previous plan's refunds that fall in this plan's year (refundYear: plan year + 1).
         + coalesce((select sum(r.amount_minor)
                       from public.budget_item_refunds as r
                       join public.budget_items as i on i.id = r.item_id
                       join public.budget_plans as prev on prev.id = i.plan_id
                       join public.budget_plans as this on this.id = v_checked
                      where prev.year = this.year - 1 and r.year_offset = 1), 0)
      into v_total;
    if v_total > 9007199254740991 then
      raise exception 'BU062: a plan''s amounts must add up to at most 9007199254740991 grosze'
        using errcode = 'BU062';
    end if;
  end loop;
  return null;
end;
$$;

revoke all on function public.check_budget_plan_total() from public, anon, authenticated, service_role;

-- The refund trigger also fires for a change of year_offset alone (see above): on any UPDATE, no
-- column list. Same name, same table, same WHEN.
drop trigger budget_category_needs_placement on public.budget_item_refunds;
create constraint trigger budget_category_needs_placement
  after insert or update on public.budget_item_refunds
  deferrable initially deferred
  for each row
  when (current_user = 'authenticated')
  execute function public.check_budget_plan_total();
