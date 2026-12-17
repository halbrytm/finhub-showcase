-- Fix #49 (finding A3): "Zapomnij" is an explicit choice the database checks.
--
-- deactivate_category(uuid, uuid) read a null move target as "forget" and deleted
-- the category's pairs. A client that believed the category had no pairs (a read
-- cut at PostgREST's 1000 rows, or a merchant taught to the category by the other
-- member while the sheet was open) therefore deleted pairs it never showed.
--
-- The new signature takes p_forget. A null target without p_forget refuses
-- (FH011) if the category has any pair, checked after the category row is locked.
--
-- ERROR CODE (next after FH010 of 20261003120000_job4_merchant_rpcs.sql):
--   FH011  deactivate_category: no move target and no forget flag, but the
--          category has remembered merchants

drop function public.deactivate_category(uuid, uuid);

create function public.deactivate_category(p_id uuid, p_move_to_id uuid, p_forget boolean)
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

revoke all on function public.deactivate_category(uuid, uuid, boolean) from public, anon;
grant execute on function public.deactivate_category(uuid, uuid, boolean) to authenticated;
