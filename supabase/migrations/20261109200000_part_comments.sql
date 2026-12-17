-- CZĘŚCI, step 1.1 (.ai/specs/2026-11-09-czesci-card-in-details.md §6):
-- part-comment storage, deferred integrity, logging and member-only reads.
-- Writers, comment folding and the search RPC change belong to later steps.

-- ---------------------------------------------------------------------------
-- 1. Storage and access (§6, AC72 read half)
-- ---------------------------------------------------------------------------

create table public.transaction_part_comments (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references public.transactions (id) on delete cascade,
  part uuid references public.categories (id) on delete no action,
  body text not null check (char_length(body) between 1 and 500),
  updated_by uuid not null default auth.uid(),
  updated_at timestamptz not null default now(),
  constraint transaction_part_comments_transaction_part_key
    unique nulls not distinct (transaction_id, part) deferrable initially deferred
);

alter table public.transaction_part_comments enable row level security;

create policy transaction_part_comments_select on public.transaction_part_comments
  for select to authenticated using (public.is_household_member());

-- Supabase's defaults also grant writes; remove them explicitly. The later
-- definer writers set author, time and the member's cleared row themselves (§6).
revoke all on table public.transaction_part_comments from public, anon, authenticated, service_role;
grant select on table public.transaction_part_comments to authenticated, service_role;

create index transaction_part_comments_body_search_idx on public.transaction_part_comments
  using gin (public.fold_for_search(body) extensions.gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- 2. Final-state integrity (§6, AC73)
-- ---------------------------------------------------------------------------

-- Re-read stored rows at commit: an event may precede a category swap, a full
-- replacement of the split, or a cascade that has since removed the comment.
-- Definer rights let this read the final state after a definer writer returns.
-- There is deliberately no owner exemption: this is an integrity rule.
create function public.guard_transaction_part_comment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transaction_ids uuid[];
  v_id uuid;
begin
  if tg_table_name = 'transaction_part_comments' then
    v_transaction_ids := case when tg_op = 'UPDATE' then array[old.transaction_id, new.transaction_id]
                              else array[new.transaction_id] end;
  elsif tg_op = 'DELETE' then
    v_transaction_ids := array[old.transaction_id];
  else
    -- /cto ruling, 2026-11-09: a split-part move must check BOTH transactions,
    -- including any remainder comment stranded on the old transaction.
    v_transaction_ids := array[old.transaction_id, new.transaction_id];
  end if;

  -- Serialise every integrity-affecting write on the same transaction (verifier, 2026-11-09: two owner writers —
  -- one deleting a part, one adding its comment — each checked a snapshot without the other's change and both
  -- committed an orphan). The lock is held to the end of this transaction, so a concurrent writer's guard waits
  -- here until this one has committed, and the check below — a new statement under READ COMMITTED — then sees it.
  -- Transactions are locked in id order, so two moves between the same pair cannot deadlock.
  for v_id in select distinct t from unnest(v_transaction_ids) as t where t is not null order by t loop
    perform pg_advisory_xact_lock(hashtextextended('transaction_part_comments_guard:' || v_id::text, 0));
  end loop;

  if exists (
    select 1
      from public.transaction_part_comments as c
     where c.transaction_id = any(v_transaction_ids)
       and not exists (
         select 1
           from public.transaction_split_parts as p
          where p.transaction_id = c.transaction_id
            and (c.part is null or p.category_id = c.part)
       )
  ) then
    raise exception 'A part comment requires its split part, or a split for the remainder'
      using errcode = '23514';
  end if;

  return null;
end;
$$;

revoke all on function public.guard_transaction_part_comment() from public, anon, authenticated, service_role;

create constraint trigger transaction_part_comments_integrity
  after insert or update on public.transaction_part_comments
  deferrable initially deferred
  for each row execute function public.guard_transaction_part_comment();

-- The extra transaction_id event is the /cto ruling above. Existing writers
-- can still delete/reinsert or move parts: only the committed state is checked.
create constraint trigger transaction_split_parts_comments_integrity
  after delete or update of category_id, transaction_id on public.transaction_split_parts
  deferrable initially deferred
  for each row execute function public.guard_transaction_part_comment();

-- ---------------------------------------------------------------------------
-- 3. Trigger-only activity log (§6, AC69 groundwork, AC74 cascade)
-- ---------------------------------------------------------------------------

-- Keep every entity from 20261028120000_budget_item_realised.sql:107-115.
alter table public.activity_log drop constraint activity_log_entity_check;
alter table public.activity_log add constraint activity_log_entity_check
  check (entity in (
    'transaction', 'merchant_category', 'merchant_setting', 'month', 'comment', 'category',
    'manual_item', 'manual_balance',
    'budget_plan', 'budget_side', 'budget_line', 'budget_line_month', 'budget_drobne',
    'budget_item', 'budget_item_payment', 'budget_item_refund', 'budget_pin', 'budget_one_off',
    'budget_item_realised', 'part_comment'
  ));

-- Pattern: 20261002120000_job2_transaction_comments.sql:219-259. The row's own
-- id identifies the part even for a one-field update or a transaction move.
-- A cash-delete cascade retains auth.uid() from the member's request.
create function public.log_part_comment_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['body', 'updated_by', 'part', 'transaction_id'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
  v_source text := public.activity_log_source('manual');
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'part_comment', new.id::text, 'insert', null, null, to_jsonb(new), v_source);
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'part_comment', old.id::text, 'delete', null, to_jsonb(old), null, v_source);
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (
          auth.uid(), 'part_comment', new.id::text, 'update', v_field,
          nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb), v_source
        );
      end if;
    end loop;
  end if;
  return null;
end;
$$;

revoke all on function public.log_part_comment_changes() from public, anon, authenticated, service_role;

create trigger transaction_part_comments_activity_log
  after insert or update or delete on public.transaction_part_comments
  for each row execute function public.log_part_comment_changes();
