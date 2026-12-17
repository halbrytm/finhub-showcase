-- Job 2 step 2.1 (.ai/specs/2026-09-29-job2-stay-current.md §5 AC2, AC18-AC20, §6.5, §7):
-- one shared comment per transaction, its two RPCs, the trigger that clears
-- "new" for the member who touched it, and its activity-log trigger.
--
--   AC18  saving empty text, or deleting, leaves the transaction with no comment;
--   AC19  a comment created, changed or deleted -- including by the cascade when
--         its cash row is deleted -- is logged with actor, time, old and new text;
--   AC20  a comment over 500 characters is not saved (an error, never a truncation);
--   AC2   a member's own comment act clears the row from THEIR "new" list.
--
-- Sections: 1. the table, its triggers, RLS and grants; 2. the RPCs;
-- 3. clearing "new"; 4. the entity check and the log trigger.
--
-- NOT HELD BY THE MONTH LOCK. Comments do not change the report (S7, AC16): the
-- lock watches `transactions`, and this is another table, so a comment in a
-- closed month is allowed with no special case.
--
-- WHO IS THE AUTHOR. `updated_by` is forced to `auth.uid()` for a signed-in
-- member (`current_user = 'authenticated'`, the idiom of `force_seen_user_id`),
-- on insert and on every update. `service_role` and job 5's `security definer`
-- `pair_hold()` set it explicitly.

-- ---------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------

create function public.guard_comment_author_and_time()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    new.updated_by := auth.uid();
  end if;
  if tg_op = 'UPDATE' then
    -- A member cannot move a comment to another transaction. `service_role`
    -- and job 5's definer `pair_hold()` can (the carry onto a booked row).
    if current_user = 'authenticated' and new.transaction_id is distinct from old.transaction_id then
      raise exception 'transaction_comments.transaction_id cannot be changed by a signed-in user'
        using errcode = '42501';
    end if;
    new.updated_at := now();
  end if;
  return new;
end;
$$;

revoke all on function public.guard_comment_author_and_time() from public, anon, authenticated;

create table public.transaction_comments (
  transaction_id uuid primary key references public.transactions (id) on delete cascade,
  body text not null check (char_length(body) between 1 and 500),
  updated_by uuid not null default auth.uid(),
  updated_at timestamptz not null default now()
);

alter table public.transaction_comments enable row level security;

create trigger transaction_comments_guard
  before insert or update on public.transaction_comments
  for each row execute function public.guard_comment_author_and_time();

create policy transaction_comments_select on public.transaction_comments
  for select to authenticated using (public.is_household_member());
create policy transaction_comments_insert on public.transaction_comments
  for insert to authenticated with check (public.is_household_member());
create policy transaction_comments_update on public.transaction_comments
  for update to authenticated
  using (public.is_household_member()) with check (public.is_household_member());
create policy transaction_comments_delete on public.transaction_comments
  for delete to authenticated using (public.is_household_member());

revoke all on public.transaction_comments from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.transaction_comments to authenticated;
grant select, insert, update, delete on public.transaction_comments to service_role;

-- ---------------------------------------------------------------------------
-- 2. The RPCs
-- ---------------------------------------------------------------------------

-- Parameters are named as in spec §7 (`transaction_id`, `body`); every column
-- reference below is qualified, so the names do not collide.
--
-- Returns the saved row (body, updated_by, updated_at: what the drawer shows),
-- or NULL when the call deleted the comment because the text was empty (AC18).
-- The text is stored trimmed: spaces, tabs, carriage returns and newlines are
-- removed at both ends, inner newlines are kept. A text empty after trimming
-- deletes the comment. The 500-character limit (AC20) applies to the trimmed
-- text: over 500 the table's check constraint raises 23514; the RPC does not
-- truncate and does not pre-empt it.
--
-- Visibility (job 5; spec §9): a transaction that is neither a booked row nor a
-- pending hold -- a paired or expired hold -- is refused, with the same
-- predicate the job 1 RPCs use (20261001150000): `status = 'BOOK' or
-- hold_state = 'pending'`. Under invoker rights the caller's RLS applies too.
create function public.save_comment(transaction_id uuid, body text)
returns public.transaction_comments
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.transaction_comments;
  v_body text;
begin
  if transaction_id is null or body is null then
    raise exception 'save_comment: transaction_id and body are required' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.transactions as t
     where t.id = save_comment.transaction_id
       and (t.status = 'BOOK' or t.hold_state = 'pending')
  ) then
    raise exception 'save_comment: the transaction does not exist' using errcode = '22023';
  end if;

  v_body := btrim(body, E' \t\r\n');
  if v_body = '' then
    delete from public.transaction_comments as c where c.transaction_id = save_comment.transaction_id;
    return null;
  end if;

  insert into public.transaction_comments as c (transaction_id, body)
  values (save_comment.transaction_id, v_body)
  on conflict on constraint transaction_comments_pkey
  do update set body = excluded.body
  returning c.* into v_row;

  return v_row;
end;
$$;

-- Returns whether a comment was there to delete.
create function public.delete_comment(transaction_id uuid)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  delete from public.transaction_comments as c where c.transaction_id = delete_comment.transaction_id;
  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$$;

revoke all on function public.save_comment(uuid, text) from public, anon;
grant execute on function public.save_comment(uuid, text) to authenticated;
revoke all on function public.delete_comment(uuid) from public, anon;
grant execute on function public.delete_comment(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Clearing "new" (AC2, comment part)
-- ---------------------------------------------------------------------------

-- A trigger, as step 1.4 did for `transactions`, so a direct PostgREST write
-- cannot skip it. Only a signed-in member clears (`current_user =
-- 'authenticated'`); `service_role` and `pair_hold()` do not. Security invoker,
-- so the own-row RLS of `transaction_cleared` applies. A delete by cascade
-- (the cash row is gone) clears nothing: RI actions do not run as
-- `authenticated`, and the `exists` check below refuses a row whose
-- transaction no longer exists, which the foreign key would reject anyway.
create function public.clear_transaction_for_comment_author()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := case when tg_op = 'DELETE' then old.transaction_id else new.transaction_id end;
begin
  if current_user = 'authenticated'
     and exists (select 1 from public.transactions as t where t.id = v_id) then
    insert into public.transaction_cleared (user_id, transaction_id)
    values (auth.uid(), v_id)
    on conflict do nothing;
  end if;
  return null;
end;
$$;

revoke all on function public.clear_transaction_for_comment_author() from public, anon, authenticated;

create trigger transaction_comments_clear_for_author
  after insert or update or delete on public.transaction_comments
  for each row execute function public.clear_transaction_for_comment_author();

-- ---------------------------------------------------------------------------
-- 4. The activity log
-- ---------------------------------------------------------------------------

alter table public.activity_log drop constraint activity_log_entity_check;
alter table public.activity_log add constraint activity_log_entity_check
  check (entity in ('transaction', 'merchant_category', 'merchant_setting', 'month', 'comment'));

-- Shape, as for the cash rows: insert and delete are one whole-row entry
-- (`to_jsonb(row)`, which carries `body`), an update is one field-level entry
-- per changed watched column. Watched: `body`, `updated_by`, `transaction_id`
-- (`updated_at` is bookkeeping). `entity_id` is the transaction's id as text.
-- A move to a booked row by job 5 (an update of `transaction_id`) is therefore
-- logged as a `transaction_id` entry.
--
-- ACTOR AND THE CASCADE. `security definer`, and `actor` is `auth.uid()`, which
-- reads the request's JWT claims, not the current role. When a member deletes a
-- cash row, the cascade deletes its comment inside that same request, so the
-- trigger fires with the member's `auth.uid()` and the entry carries them. A
-- delete by `service_role` or `postgres` has a null actor, as elsewhere.
--
-- SOURCE. `activity_log_source('manual')`: the transaction-local
-- `finhub.source` setting first (job 5's `pair_hold()` sets `hold`, the
-- mechanism of job 1 §6.3, so nothing here changes when its comment carry
-- arrives in job 5 step 2.4), then `manual` for any signed-in member, else
-- `manual` as the mapped value.
create function public.log_comment_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['body', 'updated_by', 'transaction_id'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
  v_source text := public.activity_log_source('manual');
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'comment', new.transaction_id::text, 'insert', null, null, to_jsonb(new), v_source);
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'comment', old.transaction_id::text, 'delete', null, to_jsonb(old), null, v_source);
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (
          auth.uid(), 'comment', new.transaction_id::text, 'update', v_field,
          nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb), v_source
        );
      end if;
    end loop;
  end if;
  return null;
end;
$$;

revoke all on function public.log_comment_changes() from public, anon, authenticated;

create trigger transaction_comments_activity_log
  after insert or update or delete on public.transaction_comments
  for each row execute function public.log_comment_changes();
