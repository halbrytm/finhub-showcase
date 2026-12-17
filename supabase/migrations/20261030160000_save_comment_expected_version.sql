-- #180 S3: refuse an unseen comment version with FH013, including a concurrent first insert.
-- The original transaction visibility check and FOR SHARE lock (20261029140000) stay first:
-- pair_hold must finish before this check or carry this save after it. Then lock the existing
-- comment, in the same transaction -> comment order as pair_hold. The conditional upsert closes
-- the absent-row gap: a concurrent first insert must never turn into an unconditional overwrite.
-- Empty text with no existing comment is a no-op; it cannot delete a concurrent first insert.
-- The default means an unversioned caller can create, but cannot overwrite an existing comment.
-- Invoker security, search_path, table grants, RLS, delete_comment and triggers are unchanged.

drop function public.save_comment(uuid, text);

create function public.save_comment(
  transaction_id uuid, body text, p_expected_updated_at timestamptz default null
)
returns public.transaction_comments
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.transaction_comments;
  v_body text;
  v_locked uuid;
begin
  if transaction_id is null or body is null then
    raise exception 'save_comment: transaction_id and body are required' using errcode = '22023';
  end if;

  select t.id into v_locked
    from public.transactions as t
   where t.id = save_comment.transaction_id
     and (t.status = 'BOOK' or t.hold_state = 'pending')
     for share;

  if v_locked is null then
    raise exception 'save_comment: the transaction does not exist' using errcode = '22023';
  end if;

  select c.* into v_row from public.transaction_comments as c
   where c.transaction_id = save_comment.transaction_id for update;
  if v_row.updated_at is distinct from p_expected_updated_at then
    raise exception 'FH013: the comment version changed' using errcode = 'FH013';
  end if;

  v_body := btrim(body, E' \t\r\n');
  if v_body = '' then
    if v_row.transaction_id is not null then
      delete from public.transaction_comments as c where c.transaction_id = save_comment.transaction_id;
    end if;
    return null;
  end if;

  insert into public.transaction_comments as c (transaction_id, body)
  values (save_comment.transaction_id, v_body)
  on conflict on constraint transaction_comments_pkey
  do update set body = excluded.body
    where c.updated_at = p_expected_updated_at
  returning c.* into v_row;

  if not found then
    raise exception 'FH013: the comment version changed' using errcode = 'FH013';
  end if;

  return v_row;
end;
$$;

revoke all on function public.save_comment(uuid, text, timestamptz) from public, anon;
grant execute on function public.save_comment(uuid, text, timestamptz) to authenticated;
