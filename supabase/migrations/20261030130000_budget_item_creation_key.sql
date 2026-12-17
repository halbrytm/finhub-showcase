-- #175 I1-I4: idempotent creation from one new-item form opening.
-- New optional p_item.creationKey: a client UUID reused on every send from that opening; stored
-- as budget_items.id, whose existing primary key enforces uniqueness on every write path.
-- First committed creation wins, including when a retry carries changed content (I2). Explicit
-- edits still use p_item.id and keep their previous replace semantics. Callers without a key
-- keep the previous insert contract; the new form always supplies one.
--
-- Sources: budget_save_item / refund yearOffset contract: 20261027130000, section 3;
-- item primary key and immutable member id: 20261023100000, budget_items / guard_budget_item;
-- pin replay no-op: 20261024100000, budget_pin (same piece and same item).
--
-- WRITE PATHS (known trap 1): RPC and direct authenticated SQL/PostgREST writes use the same
-- primary key; a second INSERT with that id cannot create a second row. Direct INSERT raises
-- 23505; this RPC returns the existing id without child writes. UPDATE cannot change a member's
-- item id (B1 guard). DELETE retains B1's cascade; this is no tombstone for a deliberately deleted
-- item. Triggers and postgres also obey the primary key. service_role keeps no budget table or
-- RPC grant. RLS, table privileges, function owner, SECURITY INVOKER and EXECUTE grants unchanged
-- by CREATE OR REPLACE; the membership/TOTP check still precedes any item lookup.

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
     or coalesce(jsonb_typeof(p_item -> 'creationKey'), 'null') not in ('null', 'string')
     or coalesce(jsonb_typeof(p_item -> 'suggestion'), 'null') not in ('null', 'boolean') then
    raise exception 'BU053: expected an item {id, planId, name, kind, categoryId, payments, refunds}'
      using errcode = 'BU053';
  end if;
  if (jsonb_typeof(p_item -> 'id') = 'string' and (p_item ->> 'id') !~ v_uuid)
     or (jsonb_typeof(p_item -> 'planId') = 'string' and (p_item ->> 'planId') !~ v_uuid)
     or (jsonb_typeof(p_item -> 'creationKey') = 'string' and (p_item ->> 'creationKey') !~ v_uuid) then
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
    -- The form's UUID is the new item's primary key. The unique index waits for a concurrent
    -- creator to commit (or roll back); no check-then-insert race and no caller-set bypass marker.
    -- Missing keys retain the older RPC contract for callers predating #175.
    insert into public.budget_items (id, plan_id, name, kind, category_id, suggestion)
    values (coalesce((p_item ->> 'creationKey')::uuid, gen_random_uuid()),
            (p_item ->> 'planId')::uuid, p_item ->> 'name', p_item ->> 'kind',
            (p_item ->> 'categoryId')::uuid, false)
    on conflict (id) do nothing
    returning id into v_id;
    if not found then
      -- A new statement sees the winning commit under READ COMMITTED. First creation wins:
      -- changed retry contents never overwrite an item another member may already have edited.
      select i.id into v_id from public.budget_items as i
       where i.id = (p_item ->> 'creationKey')::uuid
         and i.plan_id = (p_item ->> 'planId')::uuid;
      if not found then
        raise exception 'BU060: the item does not exist in this plan' using errcode = 'BU060';
      end if;
      -- Do not append payments or refunds on replay. Keep the RPC's constraint mode on return.
      set constraints public.budget_items_need_payment immediate;
      return v_id;
    end if;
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

