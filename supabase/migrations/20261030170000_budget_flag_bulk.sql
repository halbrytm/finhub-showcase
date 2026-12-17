-- #199 F1: the bulk flag checks splits under the same transaction lock as its write.
-- A separate RPC keeps budget_flag's single-piece/remainder contract unchanged.
-- Mirror budget_pin_bulk's ordered locks and per-row subtransactions; the existing
-- guard remains the authority for every other refusal. No table grants or RLS changes.
-- The new invoker RPC has the same caller gate and execute grant as budget_pin_bulk.
create function public.budget_flag_bulk(p_transaction_ids uuid[])
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
  v_flagged integer := 0;
  v_skipped integer := 0;
  v_reason text;
  v_reasons jsonb := '{}'::jsonb;
begin
  if not public.is_household_member() then
    raise exception 'budget_flag_bulk: caller is not a household member with a TOTP session'
      using errcode = '42501';
  end if;

  -- Conflicts with split save's FOR UPDATE. Check splits in a later statement,
  -- with a fresh READ COMMITTED snapshot after any preceding writer commits.
  perform 1 from public.transactions as t
   where t.id in (select distinct x.id from unnest(p_transaction_ids) as x(id))
   order by t.id for no key update;

  for v_id in select distinct x.id from unnest(p_transaction_ids) as x(id) order by x.id loop
    v_reason := null;
    if exists (select 1 from public.transaction_split_parts as p where p.transaction_id = v_id) then
      v_reason := 'podzielona';
    else
      begin
        perform public.budget_flag(v_id, null);
        v_flagged := v_flagged + 1;
      exception
        when sqlstate 'BU010' or sqlstate 'BU011' or sqlstate 'BU012' or sqlstate 'BU013'
          or sqlstate 'BU014' or sqlstate 'BU015' or sqlstate 'BU016' or sqlstate 'BU017' then
          -- Match bulk-preview.ts's existing reason vocabulary. A vanished/non-visible
          -- piece has no matching reason there; it still contributes to skipped.
          v_reason := case sqlstate
            when 'BU012' then 'przypieta'
            when 'BU013' then 'bez_kategorii'
            when 'BU014' then 'poza_sumami'
            when 'BU015' then 'bez_planu'
            when 'BU016' then 'poza_planem'
            when 'BU017' then 'poza_planem'
            else null
          end;
          v_skipped := v_skipped + 1;
      end;
    end if;
    if v_reason is not null then
      if v_reason = 'podzielona' then
        v_skipped := v_skipped + 1;
      end if;
      v_reasons := jsonb_set(v_reasons, array[v_reason],
        to_jsonb(coalesce((v_reasons ->> v_reason)::integer, 0) + 1));
    end if;
  end loop;
  return jsonb_build_object('flagged', v_flagged, 'skipped', v_skipped, 'skipped_reasons', v_reasons);
end;
$$;

revoke all on function public.budget_flag_bulk(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.budget_flag_bulk(uuid[]) to authenticated;
