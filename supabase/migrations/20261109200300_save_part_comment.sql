-- CZĘŚCI step 1.4a: the read-mode part-comment writer (§6, §7;
-- AC9-AC12 database halves, AC69-AC72 write half, AC79 database half).
-- Storage, integrity and logging come from 1.1; the vanished-part path calls
-- 1.3's fold helper, including its single shared 2000-character append rule.

create function public.save_part_comment(
  p_transaction_id uuid,
  p_part uuid,
  p_body text,
  p_expected_updated_at timestamptz default null
)
returns public.transaction_part_comments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transaction public.transactions;
  v_row public.transaction_part_comments;
  v_body text;
  v_actor uuid;
  v_part_exists boolean;
  v_snapshot jsonb;
  v_parts_sum bigint;
begin
  -- Definer rights bypass RLS: membership AND aal2 must precede every read.
  if not public.is_household_member() then
    raise exception 'save_part_comment: caller is not a household member with a TOTP session'
      using errcode = '42501';
  end if;

  -- A caller can pre-set any transaction-local `finhub.*` setting before calling; the guards and triggers below honour them
  -- while this function writes as its owner (known-traps #1). This function owns none of them at this point: clear every
  -- one before any write.
  perform set_config('finhub.pair_hold', '', true);
  perform set_config('finhub.pair_removal', '', true);
  perform set_config('finhub.pair_undo', '', true);
  perform set_config('finhub.split_save', '', true);
  perform set_config('finhub.split_before', '', true);
  perform set_config('finhub.source', '', true);

  if p_transaction_id is null or p_body is null then
    raise exception 'save_part_comment: transaction_id and body are required'
      using errcode = '22023';
  end if;
  v_actor := auth.uid();

  -- §7: check visibility in the locking select, as save_comment does. Unlike
  -- FOR SHARE, this also serialises two first saves of an absent part comment.
  select t.* into v_transaction
    from public.transactions as t
   where t.id = p_transaction_id
     and (t.status = 'BOOK' or t.hold_state = 'pending')
     for no key update;
  if not found then
    raise exception 'save_part_comment: the transaction does not exist'
      using errcode = '22023';
  end if;

  -- §6 lock order: transaction, whole comment, then the part comment. The
  -- transaction lock closes the absent-row gap without a deferrable upsert.
  perform 1 from public.transaction_comments as c
   where c.transaction_id = p_transaction_id for update;
  select c.* into v_row
    from public.transaction_part_comments as c
   where c.transaction_id = p_transaction_id
     and c.part is not distinct from p_part
     for update;

  v_body := btrim(p_body, E' \t\r\n');
  select exists (
    select 1 from public.transaction_split_parts as p
     where p.transaction_id = p_transaction_id
       and (p_part is null or p.category_id = p_part)
  ) into v_part_exists;

  -- §7 / AC79: disappearance wins over the version check. The helper writes
  -- the whole comment's author/time and the member's cleared row itself (§6).
  if not v_part_exists then
    if v_body = '' then
      return null;
    end if;
    -- No part-comment row is written on this path, so enforce its 500 limit
    -- here too (§8: an over-limit client payload raises 23514, never truncates).
    if char_length(v_body) > 500 then
      raise exception 'save_part_comment: the comment exceeds 500 characters'
        using errcode = '23514';
    end if;

    select coalesce(jsonb_agg(
             jsonb_build_object('categoryId', p.category_id, 'amountMinor', p.amount_minor)
             order by p.category_id), '[]'::jsonb),
           coalesce(sum(p.amount_minor), 0)::bigint
      into v_snapshot, v_parts_sum
      from public.transaction_split_parts as p
     where p.transaction_id = p_transaction_id;

    perform private.fold_part_comments(
      p_transaction_id,
      jsonb_build_array(jsonb_build_object(
        'id', coalesce(v_row.id, gen_random_uuid()),
        'category', coalesce(p_part, v_transaction.category_id),
        'remainder', p_part is null,
        'body', v_body,
        'updatedBy', v_actor,
        'updatedAt', now()
      )),
      v_snapshot,
      v_transaction.amount_minor - v_parts_sum,
      v_actor
    );
    return null;
  end if;

  if v_row.updated_at is distinct from p_expected_updated_at then
    raise exception 'FH013: the comment version changed' using errcode = 'FH013';
  end if;

  -- §6 forbids ON CONFLICT on the deferrable part key. The transaction lock
  -- makes these plain writes safe; 1.1's triggers log them and check integrity.
  if v_body = '' then
    delete from public.transaction_part_comments as c where c.id = v_row.id;
  elsif v_row.id is null then
    insert into public.transaction_part_comments (transaction_id, part, body, updated_by, updated_at)
    values (p_transaction_id, p_part, v_body, v_actor, now())
    returning * into v_row;
  else
    update public.transaction_part_comments as c
       set body = v_body, updated_by = v_actor, updated_at = now()
     where c.id = v_row.id
    returning c.* into v_row;
  end if;

  -- §6 / AC70: current_user is the owner, so the job-2 clear trigger cannot
  -- do this for us. No transaction update means the month lock is untouched.
  insert into public.transaction_cleared (user_id, transaction_id)
  values (v_actor, p_transaction_id)
  on conflict do nothing;

  if v_body = '' then
    return null;
  end if;
  return v_row;
end;
$$;

revoke all on function public.save_part_comment(uuid, uuid, text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.save_part_comment(uuid, uuid, text, timestamptz)
  to authenticated;
