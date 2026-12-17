-- #174 (D1-D5): a refunded category line cannot move into Drobne.
-- BU065 continues the budget-edit family (BU056 refuses a refunded line's side change;
-- BU063/BU064 were allocated by 20261028120000). Even a 0% or all-zero refund is switched on.
-- The RPC checks the stored flag after taking its existing locks and before any write, so a
-- stale payload cannot drop the refund, p/n, months, next-year refunds or activity history.
-- CREATE OR REPLACE preserves the invoker RPC's EXECUTE grants; no existing RLS/grants change.
-- Its signature, payload, lock order and unrefunded in/out paths are otherwise unchanged.
-- Source contract: 20261024140000_budget_edits.sql section 3.

create or replace function public.budget_move_drobne(
  p_plan_id uuid, p_category_id uuid, p_direction text, p_payload jsonb
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_int constant text := '^-?[0-9]{1,15}$';
  v_year integer;
  v_side text;
  v_drobne public.budget_lines;
  v_drobne_found boolean;
  v_line public.budget_lines;
  v_line_found boolean;
  v_next public.budget_lines;
  v_next_found boolean;
  v_member boolean;
  v_basis jsonb;
  v_next_months jsonb;
  v_amounts jsonb;
  v_new_line uuid;
  v_stored jsonb;
  v_given jsonb;
begin
  if not public.is_household_member() then
    raise exception 'budget_move_drobne: not a household member with a TOTP session'
      using errcode = '42501';
  end if;

  if p_direction is null or p_direction not in ('in', 'out') then
    raise exception 'BU053: the direction is in or out' using errcode = 'BU053';
  end if;
  if jsonb_typeof(p_payload) is distinct from 'object'
     or jsonb_typeof(p_payload -> 'basis') is distinct from 'object' then
    raise exception 'BU053: expected {basis, ...}' using errcode = 'BU053';
  end if;
  v_basis := p_payload -> 'basis';
  -- The amounts this move writes: Drobne's for in, the category's new line for out.
  v_amounts := case when p_direction = 'in' then p_payload -> 'drobne' else p_payload -> 'category' end;
  if jsonb_typeof(v_amounts) is distinct from 'array' then
    raise exception 'BU053: expected twelve amounts' using errcode = 'BU053';
  end if;
  if jsonb_array_length(v_amounts) <> 12
     or exists (select 1 from jsonb_array_elements(v_amounts) as x(e)
                 where not coalesce(jsonb_typeof(e) = 'number' and (e #>> '{}') ~ v_int, false)) then
    raise exception 'BU053: expected twelve whole amounts' using errcode = 'BU053';
  end if;
  v_next_months := coalesce(p_payload -> 'nextYear', 'null'::jsonb);
  if jsonb_typeof(v_next_months) not in ('null', 'array') then
    raise exception 'BU053: nextYear is null or an array' using errcode = 'BU053';
  end if;
  if jsonb_typeof(v_next_months) = 'array' and exists (
    select 1 from jsonb_array_elements(v_next_months) as x(e)
     where not coalesce(
       jsonb_typeof(e -> 'month') = 'number' and (e ->> 'month') ~ '^[0-9]{1,2}$'
       and jsonb_typeof(e -> 'refundMinor') = 'number' and (e ->> 'refundMinor') ~ v_int,
       false)
  ) then
    raise exception 'BU053: a next-year month is {month, refundMinor}' using errcode = 'BU053';
  end if;

  select p.year into v_year from public.budget_plans as p where p.id = p_plan_id;
  if not found then
    raise exception 'BU059: unknown plan' using errcode = 'BU059';
  end if;

  -- 1. Locks, in the global order.
  select s.side into v_side
    from public.budget_category_sides as s
   where s.plan_id = p_plan_id and s.category_id = p_category_id
     for no key update;
  if not found then
    raise exception 'BU059: the category has no side in this plan' using errcode = 'BU059';
  end if;
  select l.* into v_drobne from public.budget_lines as l
   where l.plan_id = p_plan_id and l.kind = 'drobne'
     for no key update;
  v_drobne_found := found;
  select l.* into v_line from public.budget_lines as l
   where l.plan_id = p_plan_id and l.kind = 'category' and l.category_id = p_category_id
     for update;
  v_line_found := found;
  select l.* into v_next
    from public.budget_lines as l join public.budget_plans as p on p.id = l.plan_id
   where p.year = v_year + 1 and l.kind = 'category' and l.category_id = p_category_id
     for no key update of l;
  v_next_found := found;
  v_member := exists (select 1 from public.budget_drobne_members as d
                       where d.plan_id = p_plan_id and d.category_id = p_category_id);

  -- 2. The state for the direction.
  if p_direction = 'in' and (v_side <> 'wydatki' or not v_line_found or v_member) then
    raise exception 'BU058: the category cannot move into Drobne from its current state'
      using errcode = 'BU058';
  end if;
  if p_direction = 'in' and v_line.refunded then
    raise exception 'BU065: the category''s line is refunded; turn the refund off first'
      using errcode = 'BU065';
  end if;
  if p_direction = 'out' and not v_member then
    raise exception 'BU058: the category is not in Drobne' using errcode = 'BU058';
  end if;

  -- The basis: the category's amounts (in), Drobne's, Y+1's p, n and refund_edited flags.
  if v_line_found then
    select coalesce(jsonb_agg(m.amount_minor order by m.month), '[]'::jsonb) into v_stored
      from public.budget_line_months as m where m.line_id = v_line.id;
  else
    v_stored := 'null'::jsonb;
  end if;
  if v_stored is distinct from coalesce(v_basis -> 'category', 'null'::jsonb) then
    raise exception 'BU051: the category''s line changed meanwhile' using errcode = 'BU051';
  end if;
  if v_drobne_found then
    select coalesce(jsonb_agg(m.amount_minor order by m.month), '[]'::jsonb) into v_stored
      from public.budget_line_months as m where m.line_id = v_drobne.id;
  else
    v_stored := 'null'::jsonb;
  end if;
  if v_stored is distinct from coalesce(v_basis -> 'drobne', 'null'::jsonb) then
    raise exception 'BU051: Drobne changed meanwhile' using errcode = 'BU051';
  end if;
  if not v_next_found then
    v_stored := 'null'::jsonb;
  else
    select jsonb_build_object(
             'lineId', v_next.id,
             'refund', case when v_next.refunded
                            then jsonb_build_object('percent', v_next.refund_percent, 'delay', v_next.refund_delay)
                            else 'null'::jsonb end,
             'refundEdited', coalesce(jsonb_agg(m.refund_edited order by m.month), '[]'::jsonb))
      into v_stored
      from public.budget_line_months as m where m.line_id = v_next.id;
  end if;
  v_given := coalesce(v_basis -> 'next', 'null'::jsonb);
  if jsonb_typeof(v_given) = 'object' then
    v_given := jsonb_build_object(
      'lineId', v_given -> 'lineId',
      'refund', case when jsonb_typeof(v_given -> 'refund') = 'object'
                     then jsonb_build_object('percent', v_given -> 'refund' -> 'percent',
                                             'delay', v_given -> 'refund' -> 'delay')
                     else v_given -> 'refund' end,
      'refundEdited', v_given -> 'refundEdited');
  end if;
  if v_stored is distinct from v_given then
    raise exception 'BU051: the next year''s line changed meanwhile' using errcode = 'BU051';
  end if;

  -- 3. The writes.
  if p_direction = 'in' then
    -- The line first (its months cascade), then the membership (BU004 refuses it while the line exists).
    delete from public.budget_lines as l where l.id = v_line.id;
    insert into public.budget_drobne_members (plan_id, category_id) values (p_plan_id, p_category_id);
    if v_drobne_found then
      update public.budget_line_months as m
         set amount_minor = (x.e #>> '{}')::bigint
        from jsonb_array_elements(v_amounts) with ordinality as x(e, n)
       where m.line_id = v_drobne.id and m.month = x.n
         and m.amount_minor is distinct from (x.e #>> '{}')::bigint;
    else
      begin
        insert into public.budget_lines (plan_id, kind) values (p_plan_id, 'drobne') returning id into v_new_line;
      exception when unique_violation then
        -- Another member's first move created Drobne meanwhile: the single retry re-reads it.
        raise exception 'BU051: Drobne was created meanwhile' using errcode = 'BU051';
      end;
      insert into public.budget_line_months (line_id, month, amount_minor)
      select v_new_line, x.n, (x.e #>> '{}')::bigint
        from jsonb_array_elements(v_amounts) with ordinality as x(e, n)
       order by x.n;
    end if;
  else
    -- The membership first, then the line (BU003 refuses the line while the membership exists).
    delete from public.budget_drobne_members as d
     where d.plan_id = p_plan_id and d.category_id = p_category_id;
    insert into public.budget_lines (plan_id, kind, category_id)
    values (p_plan_id, 'category', p_category_id) returning id into v_new_line;
    insert into public.budget_line_months (line_id, month, amount_minor)
    select v_new_line, x.n, (x.e #>> '{}')::bigint
      from jsonb_array_elements(v_amounts) with ordinality as x(e, n)
     order by x.n;
  end if;

  -- Y+1's months 1..its own delay that are not hand-edited: Y's line is gone (in) or zeros (out).
  if jsonb_typeof(v_next_months) = 'array' and jsonb_array_length(v_next_months) > 0 then
    if not v_next_found or not v_next.refunded then
      raise exception 'BU053: next-year months for a line that is not refunded' using errcode = 'BU053';
    end if;
    if exists (select 1 from jsonb_array_elements(v_next_months) as x(e)
                where (e ->> 'month')::integer not between 1 and v_next.refund_delay)
       or exists (select 1 from jsonb_array_elements(v_next_months) as x(e)
                   group by e ->> 'month' having count(*) > 1) then
      raise exception 'BU053: a next-year month outside 1..its delay, or twice' using errcode = 'BU053';
    end if;
    update public.budget_line_months as m
       set refund_minor = (e ->> 'refundMinor')::bigint
      from jsonb_array_elements(v_next_months) as x(e)
     where m.line_id = v_next.id and m.month = (e ->> 'month')::smallint
       and not m.refund_edited and m.refund_minor is distinct from (e ->> 'refundMinor')::bigint;
  end if;
end;
$$;

-- Direct-write boundary (known-traps #1): a member also has DELETE on budget_lines.
-- A refunded Wydatki line must have its refund explicitly switched off before removal; otherwise
-- DELETE + INSERT membership would bypass the RPC. BEFORE DELETE uses the locked OLD row, not
-- a caller-controlled setting. Definer sees parents regardless of RLS; its EXECUTE is revoked.
-- Cascading removal of a plan passes once its parent is gone. Non-Wydatki repair/import states
-- still pass (20261024140000 section 6 explicitly preserves those postgres operations). Missing
-- sides do not bypass the guard. No changes to membership, month, baseline or log privileges.
-- Paths: aal2 members may use the RPC or direct SQL/PostgREST, but a refunded line raises BU065
-- before removal. RLS still hides it from anon/nonmembers/aal1. service_role/postgres direct
-- deletes of normal Wydatki lines obey this trigger too; plan cascades and non-Wydatki repairs
-- pass. Existing log triggers see no refused write.
create function public.guard_budget_refunded_line_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.kind = 'category' and old.refunded
     and exists (select 1 from public.budget_plans as p where p.id = old.plan_id)
     and not exists (
       select 1 from public.budget_category_sides as s
        where s.plan_id = old.plan_id and s.category_id = old.category_id and s.side <> 'wydatki'
     ) then
    raise exception 'BU065: the category''s line is refunded; turn the refund off first'
      using errcode = 'BU065';
  end if;
  return old;
end;
$$;

revoke all on function public.guard_budget_refunded_line_delete() from public, anon, authenticated, service_role;

create trigger budget_lines_refunded_delete
  before delete on public.budget_lines
  for each row execute function public.guard_budget_refunded_line_delete();
