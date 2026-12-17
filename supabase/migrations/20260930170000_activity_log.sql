-- Step 2.1 of .ai/specs/2026-09-29-job1-close-the-month.md: the activity log
-- (§6.3; R20, D28) and the triggers that write it, for the entities that exist
-- today: a transaction's category (and its `excluded_from_totals` flag), and
-- the two merchant tables. Cash rows (step 3.2) and months (step 4.3) extend
-- this with triggers of their own; the `entity` vocabulary already holds
-- `month`, and `transactions.origin` does not exist yet, so nothing here reads
-- it.
--
--   AC39  every change of a transaction's category is recorded: who (or that
--         the app did), when, the old and new category, and the source;
--   AC40  a merchant pair or a merchant's mixed flag, created, changed or
--         deleted, is recorded the same way;
--   AC42  no signed-in user can insert, change or delete an entry directly;
--   AC43  a run that changes no watched field adds no entry.
--
-- WHY TRIGGERS (S8). Nothing that writes a category can forget to log it, and
-- the app cannot forge an entry: the table has no write path except these
-- functions. They are `security definer` — they run as `postgres`, the table's
-- owner, who holds every privilege on it implicitly — so no application role
-- is granted (or needs) a write on it.
--
-- HOW THE CALLER IS SEEN. A `security definer` function runs as its owner, so
-- `current_user` inside it is always `postgres` and says nothing about who
-- wrote the row. The caller is read from the request's JWT claims instead,
-- through `auth.uid()` and `auth.role()`, which PostgREST sets from the
-- verified token — the same source row level security reads. `auth.uid()` is
-- null for the service role (the sync) and for `postgres` (the scripts).

-- ---------------------------------------------------------------------------
-- The table
-- ---------------------------------------------------------------------------

create table public.activity_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  -- Null = the app or a script. A bare uuid with no foreign key, like
  -- merchant_categories.updated_by: a removed user must not remove history.
  actor uuid,
  entity text not null
    constraint activity_log_entity_check
    check (entity in ('transaction', 'merchant_category', 'merchant_setting', 'month')),
  entity_id text not null,
  action text not null
    constraint activity_log_action_check
    check (action in ('insert', 'update', 'delete')),
  -- The changed column of a field-level entry; null for a whole-row action.
  field text,
  old_value jsonb,
  new_value jsonb,
  -- `hold` is written from job 5 on.
  source text not null
    constraint activity_log_source_check
    check (source in ('manual', 'merchant', 'import', 'app', 'hold'))
);

alter table public.activity_log enable row level security;

-- Read only, and only for a member at aal2. There is no insert, update or
-- delete policy (AC42), and the grants below agree with that.
create policy activity_log_select on public.activity_log
  for select to authenticated using (public.is_household_member());

revoke all on table public.activity_log from anon, authenticated, service_role;
grant select on table public.activity_log to authenticated;

-- Supabase's default privileges hand every new sequence in `public` to anon,
-- authenticated and service_role, and the identity column's is no exception.
-- Nothing but the owner's triggers ever draws from it.
revoke all on sequence public.activity_log_id_seq from anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The source of an entry (§6.3: two overrides apply to every entity, and the
-- first match wins)
-- ---------------------------------------------------------------------------

-- p_mapped is the source that §6.3's per-entity table gives for the row; null
-- reads as `app`. p_authenticated is what a signed-in caller logs instead —
-- `manual`, except where a trigger passes `app` for the one case §6.3 names.
--
--   1. the transaction-local setting `finhub.source`, set by an RPC (`manual`
--      for an undo) or by job 5's pairing (`hold`). `current_setting(…, true)`
--      returns null when it was never set and '' once it has been reset in the
--      session; both mean "not set";
--   2. any change by an `authenticated` caller;
--   3. the per-entity mapping.
--
-- A value in (1) outside the five the table allows fails the check
-- constraint and, with it, the statement that caused the change: a typo in an
-- RPC is loud, not a silently mislabelled log.
--
-- Not `security definer`: it reads only settings and writes nothing. It is
-- called from the trigger functions below, which run as `postgres`; it is
-- revoked from `public`, `anon` and `authenticated` like them, and
-- `service_role` keeps Supabase's default grant, which lets it read two
-- settings and nothing more.
create function public.activity_log_source(p_mapped text, p_authenticated text default 'manual')
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(
    nullif(current_setting('finhub.source', true), ''),
    case when auth.role() = 'authenticated' then p_authenticated else p_mapped end,
    'app'
  );
$$;

revoke all on function public.activity_log_source(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- transactions: category_id and excluded_from_totals
-- ---------------------------------------------------------------------------

-- An INSERT counts as a change from nothing: a row that arrives with a
-- category, or already excluded, is logged with a null old value, and a row
-- that arrives with neither (the ordinary bank row, on every sync run) is
-- not. The entry is field-level (`update`, field set) in both cases, so
-- `insert` and `delete` keep meaning a whole-row action, which for
-- `transactions` is only the cash rows of step 3.2.
--
-- An update that rewrites identical values — the sync's upsert re-delivering a
-- row it already holds — changes neither watched column and logs nothing
-- (AC43). The sync's upsert never names `category_id` in the first place, so
-- a category written earlier is not touched; the comparison below keeps an
-- unchanged value out of the log even if that ever changed.
--
-- Source, per §6.3: for the category, the row's new `category_source`
-- (`manual`, `merchant`, `import`), `app` when it is null; for
-- `excluded_from_totals`, `manual`. Then the two overrides.
create function public.log_transaction_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old_category uuid;
  v_old_excluded boolean;
  v_category_changed boolean;
  v_excluded_changed boolean;
begin
  if tg_op = 'INSERT' then
    -- Nothing before: only a value other than the column's default is a change.
    v_category_changed := new.category_id is not null;
    v_excluded_changed := new.excluded_from_totals;
  else
    v_old_category := old.category_id;
    v_old_excluded := old.excluded_from_totals;
    v_category_changed := new.category_id is distinct from old.category_id;
    v_excluded_changed := new.excluded_from_totals is distinct from old.excluded_from_totals;
  end if;

  if v_category_changed then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (
      auth.uid(), 'transaction', new.id::text, 'update', 'category_id',
      to_jsonb(v_old_category), to_jsonb(new.category_id),
      public.activity_log_source(new.category_source)
    );
  end if;

  if v_excluded_changed then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (
      auth.uid(), 'transaction', new.id::text, 'update', 'excluded_from_totals',
      to_jsonb(v_old_excluded), to_jsonb(new.excluded_from_totals),
      public.activity_log_source('manual')
    );
  end if;

  return null;
end;
$$;

revoke all on function public.log_transaction_changes() from public, anon, authenticated;

create trigger transactions_activity_log
  after insert or update on public.transactions
  for each row execute function public.log_transaction_changes();

-- ---------------------------------------------------------------------------
-- merchant_categories
-- ---------------------------------------------------------------------------

-- An insert or a delete is one whole-row entry (field null, the row in
-- new_value or old_value). An update is one field-level entry per changed
-- watched column: the pair's identity (`merchant_key`, `title_key`), its
-- `category_id` and its `origin`. `updated_at` and `updated_by` are
-- bookkeeping, not content: an upsert that re-asserts a pair it already holds
-- bumps both and logs nothing. The spec names no column list for the merchant
-- tables; this one is ours.
--
-- entity_id is the pair's primary key, `id`; the merchant key is in the
-- whole-row entries of its insert and delete.
--
-- Source, per §6.3: `origin` — `user` -> `manual`, `import` -> `import` — of
-- the row as it stands after the change (before it, for a delete). Then the
-- two overrides.
create function public.log_merchant_category_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['merchant_key', 'title_key', 'category_id', 'origin'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
  v_origin text;
  v_source text;
begin
  if tg_op = 'DELETE' then
    v_origin := old.origin;
  else
    v_origin := new.origin;
  end if;
  v_source := public.activity_log_source(
    case v_origin when 'user' then 'manual' when 'import' then 'import' end
  );

  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'merchant_category', new.id::text, 'insert', null, null, to_jsonb(new), v_source);
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'merchant_category', old.id::text, 'delete', null, to_jsonb(old), null, v_source);
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        -- `->` yields a JSON null for a null column; the log keeps SQL null.
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (
          auth.uid(), 'merchant_category', new.id::text, 'update', v_field,
          nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb), v_source
        );
      end if;
    end loop;
  end if;

  return null;
end;
$$;

revoke all on function public.log_merchant_category_changes() from public, anon, authenticated;

create trigger merchant_categories_activity_log
  after insert or update or delete on public.merchant_categories
  for each row execute function public.log_merchant_category_changes();

-- ---------------------------------------------------------------------------
-- merchant_settings
-- ---------------------------------------------------------------------------

-- The same shape as merchant_categories: one whole-row entry for an insert or a
-- delete, one field-level entry per changed watched column for an update. The
-- watched columns are the merchant key, the mixed flag, who set it, and
-- `always_ask`; `updated_at` and `updated_by` are bookkeeping. entity_id is
-- the primary key, `merchant_key`.
--
-- Source, per §6.3: `mixed_source` — `user` -> `manual`, `automatic` -> `app`,
-- `import` -> `import`. A row whose `mixed_source` is null (not mixed, or only
-- `always_ask` set) is not covered by that table; the spec does not name the
-- case, and ours is `app`. Then the two overrides, with §6.3's one exception:
-- a signed-in caller's change logs `manual`, except a change *to*
-- `mixed_source = 'automatic'`, which is the app marking a merchant mixed on
-- the member's behalf and logs `app`. "Change to" is read as a transition —
-- the new row is automatic and the old one was not, or there was none — so a
-- member toggling `always_ask` on a merchant the app once marked mixed is
-- logged as the member's own act, which it is.
create function public.log_merchant_setting_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['merchant_key', 'is_mixed', 'mixed_source', 'always_ask'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
  v_mapped_from text;
  v_authenticated text := 'manual';
  v_source text;
begin
  if tg_op = 'DELETE' then
    v_mapped_from := old.mixed_source;
  else
    v_mapped_from := new.mixed_source;
    if tg_op = 'INSERT' then
      if new.mixed_source = 'automatic' then
        v_authenticated := 'app';
      end if;
    elsif new.mixed_source = 'automatic' and old.mixed_source is distinct from 'automatic' then
      v_authenticated := 'app';
    end if;
  end if;

  v_source := public.activity_log_source(
    case v_mapped_from
      when 'user' then 'manual'
      when 'automatic' then 'app'
      when 'import' then 'import'
      -- Null is the case the spec does not name.
      else 'app'
    end,
    v_authenticated
  );

  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'merchant_setting', new.merchant_key, 'insert', null, null, to_jsonb(new), v_source);
  elsif tg_op = 'DELETE' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'merchant_setting', old.merchant_key, 'delete', null, to_jsonb(old), null, v_source);
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (
          auth.uid(), 'merchant_setting', new.merchant_key, 'update', v_field,
          nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb), v_source
        );
      end if;
    end loop;
  end if;

  return null;
end;
$$;

revoke all on function public.log_merchant_setting_changes() from public, anon, authenticated;

create trigger merchant_settings_activity_log
  after insert or update or delete on public.merchant_settings
  for each row execute function public.log_merchant_setting_changes();
