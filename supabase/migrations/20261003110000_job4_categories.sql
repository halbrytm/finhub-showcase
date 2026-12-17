-- Job 4 step 1.1 (.ai/specs/2026-09-29-job4-teach-the-app.md §6, §7, §8):
-- the database side of "Kategorie". Satisfies AC2 (uniqueness), AC3 (log),
-- AC4, AC5 and AC8 at the database.
--
-- 1. A unique index on categories (lower(btrim(name))) (§6). The initial
--    schema's `name text not null unique` stays: it is the exact-match twin,
--    and `add_category` / `rename_category` trim, so the index is the one that
--    decides.
-- 2. A check: an own-transfer category cannot be inactive (AC8, S3). It
--    refuses whatever the route (an RPC, PostgREST, a script).
-- 3. The activity log learns the entity `category` (§6): insert, and updates
--    of `name`, `active` and `color_group`. Same shape as the other log
--    triggers (whole-row insert, one field-level entry per changed watched
--    column, nothing written when no watched column changed, AC43), and the
--    same source logic: the first match of `activity_log_source`
--    (`finhub.source`, then any `authenticated` caller -> `manual`), else the
--    mapped value. §6.3's table has no row for categories; the mapped value is
--    ours and follows the spec's §6 sentence "`import` for `postgres` inserts
--    by the import script": an insert maps to `import`, an update to `app`.
--    `is_own_transfer` is not watched: nothing changes it after the insert.
--    Deletes are not logged: categories are never deleted (D13), and no
--    delete path exists in this step.
-- 4. Four RPCs, `security invoker`, one transaction each. They run as the
--    member, so RLS applies: the initial schema already gives
--    `categories` and `merchant_categories` select/insert/update/delete
--    policies on `public.is_household_member()` and table-wide grants to
--    `authenticated`. No policy or grant is added; section 5 removes the
--    categories delete policy and DELETE from `authenticated` and
--    `service_role`. Pair writes go
--    through the table, so job 1's `merchant_categories_force_identity`
--    trigger sets `origin = 'user'` and `updated_by = auth.uid()`, and the
--    pair log trigger records them (source `manual`).
--    `validate_category_name` is a helper the two name-taking RPCs share; it is
--    `security invoker` too, so a caller needs execute on it, and it is
--    granted like the RPCs.
--
-- 5. After verification rounds 1-3 (/cto): a trigger keeps `is_own_transfer`
--    fixed and own-transfer categories active for every role, and stops a
--    member creating one; a check keeps edge whitespace out of stored names
--    (`[[:space:]]` matches U+00A0 under ICU, measured on local and production
--    2026-10-03). Beyond spec §6's list, deliberately.
--
-- ERROR CODES, so that the screen can say which (AC2, §8). Custom SQLSTATEs
-- of class `FH`, raised with `using errcode`; the message begins with the
-- same code.
--
--   FH001  the name is empty (null, or only spaces) after trimming
--   FH002  the name is longer than 40 characters after trimming
--   FH003  the name equals an ACTIVE category's, ignoring case and spaces
--   FH004  the name equals an INACTIVE category's (§8: "Taka kategoria już
--          istnieje (nieaktywna)")
--   FH005  deactivate_category: the move target is missing, inactive, or the
--          category itself
--   FH006  the category does not exist
--
-- A race between two adders is caught by the unique index (23505); an
-- own-transfer deactivation by section 5's trigger (23514, no constraint
-- name) or, behind it, the check; an unknown `color_group` by the
-- existing categories_color_group_check (23514).

-- ---------------------------------------------------------------------------
-- 1 and 2. The index and the check
-- ---------------------------------------------------------------------------

create unique index categories_name_folded_key
  on public.categories (lower(btrim(name)));

alter table public.categories
  add constraint categories_own_transfer_active_check
    check (not (is_own_transfer and not active));

-- ---------------------------------------------------------------------------
-- 3. The activity log
-- ---------------------------------------------------------------------------

alter table public.activity_log drop constraint activity_log_entity_check;
alter table public.activity_log add constraint activity_log_entity_check
  check (entity in ('transaction', 'merchant_category', 'merchant_setting', 'month', 'comment', 'category'));

create function public.log_category_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_watched constant text[] := array['name', 'active', 'color_group'];
  v_field text;
  v_old jsonb;
  v_new jsonb;
  v_source text;
begin
  -- Mapped source: an insert outside a member's request is the import script
  -- (or a seed); an update outside it is the app.
  v_source := public.activity_log_source(case tg_op when 'INSERT' then 'import' else 'app' end);

  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (auth.uid(), 'category', new.id::text, 'insert', null, null, to_jsonb(new), v_source);
  else
    foreach v_field in array v_watched loop
      v_old := to_jsonb(old) -> v_field;
      v_new := to_jsonb(new) -> v_field;
      if v_old is distinct from v_new then
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values (
          auth.uid(), 'category', new.id::text, 'update', v_field,
          nullif(v_old, 'null'::jsonb), nullif(v_new, 'null'::jsonb), v_source
        );
      end if;
    end loop;
  end if;

  return null;
end;
$$;

revoke all on function public.log_category_changes() from public, anon, authenticated;

create trigger categories_activity_log
  after insert or update on public.categories
  for each row execute function public.log_category_changes();

-- ---------------------------------------------------------------------------
-- 4. The RPCs
-- ---------------------------------------------------------------------------

-- Returns the trimmed name, or raises FH001-FH004. p_except_id is the category
-- being renamed (null for an add), so renaming a category to its own name, or
-- to its own name in another case, is allowed.
create function public.validate_category_name(p_name text, p_except_id uuid)
returns text
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  -- Trims every edge whitespace, the no-break space an iPhone paste carries included, not only
  -- spaces as btrim does (/cto, after round 1).
  v_name text := regexp_replace(coalesce(p_name, ''), '^[[:space:]\u00a0]+|[[:space:]\u00a0]+$', '', 'g');
  v_existing_active boolean;
begin
  if v_name = '' then
    raise exception 'FH001: the category name is empty' using errcode = 'FH001';
  end if;
  if char_length(v_name) > 40 then
    raise exception 'FH002: the category name is longer than 40 characters' using errcode = 'FH002';
  end if;

  select c.active into v_existing_active
    from public.categories as c
   where lower(btrim(c.name)) = lower(v_name)
     and c.id is distinct from p_except_id
   limit 1;
  if found then
    if v_existing_active then
      raise exception 'FH003: a category with this name already exists' using errcode = 'FH003';
    end if;
    raise exception 'FH004: a category with this name already exists (inactive)' using errcode = 'FH004';
  end if;

  return v_name;
end;
$$;

revoke all on function public.validate_category_name(text, uuid) from public, anon;
grant execute on function public.validate_category_name(text, uuid) to authenticated;

create function public.add_category(p_name text, p_color_group text)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_name text := public.validate_category_name(p_name, null);
  v_id uuid;
begin
  insert into public.categories (name, color_group)
  values (v_name, p_color_group)
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.add_category(text, text) from public, anon;
grant execute on function public.add_category(text, text) to authenticated;

create function public.rename_category(p_id uuid, p_name text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_name text;
begin
  perform 1 from public.categories as c where c.id = p_id for update;
  if not found then
    raise exception 'FH006: the category does not exist' using errcode = 'FH006';
  end if;
  v_name := public.validate_category_name(p_name, p_id);
  update public.categories as c set name = v_name where c.id = p_id;
end;
$$;

revoke all on function public.rename_category(uuid, text) from public, anon;
grant execute on function public.rename_category(uuid, text) to authenticated;

-- p_move_to_id null = "Zapomnij" (AC5): the pairs pointing at p_id are
-- deleted. Non-null = "Przenieś do" (AC4): they are re-pointed at it, which
-- must be an active category other than p_id. Either way the category is then
-- set inactive, in the same transaction: if the deactivation is refused (an
-- own-transfer category, AC8) the pair writes roll back with it. Memory only:
-- no transaction is touched (S2).
create function public.deactivate_category(p_id uuid, p_move_to_id uuid)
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
    delete from public.merchant_categories as mc where mc.category_id = p_id;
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

revoke all on function public.deactivate_category(uuid, uuid) from public, anon;
grant execute on function public.deactivate_category(uuid, uuid) to authenticated;

create function public.restore_category(p_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.categories as c set active = true where c.id = p_id;
  if not found then
    raise exception 'FH006: the category does not exist' using errcode = 'FH006';
  end if;
end;
$$;

revoke all on function public.restore_category(uuid) from public, anon;
grant execute on function public.restore_category(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Closing AC8 (/cto, after verification round 1)
-- ---------------------------------------------------------------------------
-- The §6 check sees only the new row, so one UPDATE setting `active = false`
-- and `is_own_transfer = false` together passed it (shown by the verifier as a
-- member over PostgREST and as postgres). Two rules close it, for every role:
--   * `is_own_transfer` never changes after insert (S3: nothing changes it;
--     reports exclude by it, R10, and the flag is not logged);
--   * an own-transfer category is never deactivated (the check stays as the
--     row-level statement of the same rule).
-- And members cannot DELETE a category at all: categories are only
-- deactivated (D13), and a delete was a route around AC8 that left no log.
-- `postgres` keeps delete for test cleanup and out-of-band repair.

create function public.guard_categories_own_transfer()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- A member cannot create an own-transfer category: such a row can never
    -- be unflagged, deactivated or deleted by a member, so a slip would be
    -- permanent. The four exist from the import (round 2, finding G3).
    if current_user = 'authenticated' and new.is_own_transfer then
      raise exception 'a member cannot create an own-transfer category' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.is_own_transfer is distinct from old.is_own_transfer then
    raise exception 'categories.is_own_transfer cannot be changed' using errcode = '23514';
  end if;
  if old.is_own_transfer and not new.active then
    raise exception 'an own-transfer category cannot be deactivated' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_categories_own_transfer() from public, anon, authenticated;

create trigger categories_guard_own_transfer
  before insert or update on public.categories
  for each row execute function public.guard_categories_own_transfer();

drop policy categories_delete on public.categories;
revoke delete on public.categories from authenticated;
-- service_role bypasses RLS; nothing that runs as it deletes a category (round 2, G1).
revoke delete on public.categories from service_role;

-- Stored names carry no edge whitespace of any kind, whatever the route, so
-- the btrim-based index (§6) and the RPCs' fuller trim can never disagree: a
-- hand-made POST of "Name<U+00A0>" beside "Name" is refused (round 2, G2).
alter table public.categories
  add constraint categories_name_trimmed_check
    check (name = regexp_replace(name, '^[[:space:]]+|[[:space:]]+$', '', 'g'));

