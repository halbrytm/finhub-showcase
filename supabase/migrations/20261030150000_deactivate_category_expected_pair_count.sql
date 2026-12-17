-- #180 S1: "Zapomnij" applies only to the merchant-pair count shown by the sheet.
-- FH012: the count changed (or was not supplied). The category's existing FOR UPDATE lock stays
-- ahead of the count and deletion; pick_category/set_pair_category take FOR SHARE on that category.
-- Old non-forget calls still resolve through the default; an old forget call refuses with FH012.
-- The replacement keeps invoker security, the empty search_path and the existing role grants.

drop function public.deactivate_category(uuid, uuid, boolean);

create function public.deactivate_category(
  p_id uuid, p_move_to_id uuid, p_forget boolean, p_expected_pair_count integer default null
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform 1 from public.categories as c where c.id = p_id for update;
  if not found then
    raise exception 'FH006: the category does not exist' using errcode = 'FH006';
  end if;

  if p_move_to_id is null then
    if coalesce(p_forget, false) then
      if (select count(*) from public.merchant_categories as mc where mc.category_id = p_id)
         is distinct from p_expected_pair_count then
        raise exception 'FH012: the remembered merchant count changed' using errcode = 'FH012';
      end if;
      delete from public.merchant_categories as mc where mc.category_id = p_id;
    elsif exists (select 1 from public.merchant_categories as mc where mc.category_id = p_id) then
      raise exception 'FH011: the category has remembered merchants and no choice was made'
        using errcode = 'FH011';
    end if;
  else
    if p_move_to_id = p_id then
      raise exception 'FH005: the move target is the category itself' using errcode = 'FH005';
    end if;
    perform 1 from public.categories as t where t.id = p_move_to_id and t.active for share;
    if not found then
      raise exception 'FH005: the move target does not exist or is inactive' using errcode = 'FH005';
    end if;
    update public.merchant_categories as mc set category_id = p_move_to_id where mc.category_id = p_id;
  end if;

  update public.categories as c set active = false where c.id = p_id;
end;
$$;

revoke all on function public.deactivate_category(uuid, uuid, boolean, integer) from public, anon;
grant execute on function public.deactivate_category(uuid, uuid, boolean, integer) to authenticated;
