-- Job 4 step 2.1 (.ai/specs/2026-09-29-job4-teach-the-app.md §4.2, §6, §7, §8):
-- the database side of "Sprzedawcy". Satisfies AC10, AC13, AC14 and AC15 at
-- the database; AC11 and AC12 are the RPCs below, AC12's seed choice is the
-- route handler's (_shared/categorise/set-mixed.ts).
--
-- 1. merchant_settings_mixed_source_iff_mixed (step 3.5a) is widened (§6):
--    `is_mixed = false, mixed_source = 'user'` is allowed and means "a person
--    said no". Everything else is as before: mixed needs a source; a merchant
--    that is not mixed has none, except 'user'; 'import' and 'automatic' on a
--    non-mixed row stay refused. The old rule is a strict subset of the new
--    one, so no stored row can fail it.
-- 2. AC13/job 1 AC24 — automatic mixing must skip a "no". NOTHING IS CHANGED
--    HERE, deliberately: pick_category (last defined in
--    20261001150000_visibility_pending_holds.sql, "insert into
--    public.merchant_settings ... on conflict ... where not is_mixed and
--    mixed_source is null") only ever flips a row whose mixed_source is null,
--    so a row with mixed_source = 'user' is already left alone. That guard was
--    written for exactly this state (20260930190000_pick_and_undo.sql, "or
--    that a member has decided about"). undo_pick already accepts a stored
--    mixedSource of 'user'. The seeding command's skip is in
--    scripts/seed-mixed-merchants/.
-- 3. Five RPCs, `security invoker`, one transaction each, so RLS applies and
--    NO POLICY OR GRANT ON A TABLE IS ADDED: merchant_categories and
--    merchant_settings already carry select/insert/update/delete policies on
--    public.is_household_member() and table-wide grants to `authenticated`
--    (20260929180000_merchant_source_and_settings.sql, the initial schema).
--    Pair writes go through the table, so job 1's
--    merchant_categories_force_identity trigger sets origin = 'user' and
--    updated_by = auth.uid() (AC48), and the merchant_settings identity
--    trigger sets updated_by.
-- 4. AC15 needs nothing new. The log triggers on both tables
--    (20260930170000_activity_log.sql) call activity_log_source, whose second
--    rule logs any change by an `authenticated` caller as `manual`, actor
--    auth.uid(); the only exception, a change TO mixed_source = 'automatic',
--    is not something these RPCs write. Inserts, updates and deletes are all
--    covered (a pair deletion by delete_pair logs source manual even when the
--    pair's origin was 'import').
--
-- ERROR CODES (continuing step 1.1's FH001-FH006), raised with `using errcode`;
-- the message begins with the same code.
--
--   FH007  the pair does not exist
--   FH008  the category does not exist or is inactive
--   FH009  set_mixed: the seed title pair is malformed (a title key without a
--          category or the reverse, an empty title key, or a seed with p_on
--          false)
--   FH010  the merchant key is empty

-- ---------------------------------------------------------------------------
-- 1. The widened check
-- ---------------------------------------------------------------------------

alter table public.merchant_settings
  drop constraint merchant_settings_mixed_source_iff_mixed;
alter table public.merchant_settings
  add constraint merchant_settings_mixed_source_iff_mixed
    check (
      (is_mixed and mixed_source is not null)
      or (not is_mixed and (mixed_source is null or mixed_source = 'user'))
    );

-- ---------------------------------------------------------------------------
-- 3. The RPCs
-- ---------------------------------------------------------------------------

-- AC10: the pair now points at p_category_id with origin 'user' (the trigger).
-- Memory only: no transaction is touched (S2). The target must be active (§8:
-- an inactive category is not offered).
create function public.set_pair_category(p_pair_id uuid, p_category_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform 1 from public.merchant_categories as mc where mc.id = p_pair_id for update;
  if not found then
    raise exception 'FH007: the pair does not exist' using errcode = 'FH007';
  end if;
  perform 1 from public.categories as c where c.id = p_category_id and c.active for share;
  if not found then
    raise exception 'FH008: the category does not exist or is inactive' using errcode = 'FH008';
  end if;
  update public.merchant_categories as mc
     set category_id = p_category_id, updated_at = now()
   where mc.id = p_pair_id;
end;
$$;

revoke all on function public.set_pair_category(uuid, uuid) from public, anon;
grant execute on function public.set_pair_category(uuid, uuid) to authenticated;

-- AC14: the next sync finds no pair and does not categorise from it.
create function public.delete_pair(p_pair_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  delete from public.merchant_categories as mc where mc.id = p_pair_id;
  if not found then
    raise exception 'FH007: the pair does not exist' using errcode = 'FH007';
  end if;
end;
$$;

revoke all on function public.delete_pair(uuid) from public, anon;
grant execute on function public.delete_pair(uuid) to authenticated;

-- AC11. On: upsert the row, touching only always_ask. Off: clear it; a row
-- that is then empty (not mixed, no source, not always-ask) is deleted so that
-- Sprzedawcy does not list a ghost. A "no" (mixed_source = 'user') is never
-- deleted. Off with no row is a no-op.
create function public.set_always_ask(p_merchant_key text, p_on boolean)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if coalesce(p_merchant_key, '') ~ '^[[:space:]\u00a0]*$' then  -- any whitespace, not only spaces (/cto, F1)
    raise exception 'FH010: the merchant key is empty' using errcode = 'FH010';
  end if;
  if p_on is null then
    raise exception 'set_always_ask: p_on must not be null' using errcode = '22023';
  end if;

  if p_on then
    insert into public.merchant_settings (merchant_key, always_ask)
    values (p_merchant_key, true)
    on conflict (merchant_key)
    do update set always_ask = true, updated_at = now();
  else
    update public.merchant_settings as ms
       set always_ask = false, updated_at = now()
     where ms.merchant_key = p_merchant_key;
    delete from public.merchant_settings as ms
     where ms.merchant_key = p_merchant_key
       and not ms.is_mixed
       and ms.mixed_source is null
       and not ms.always_ask;
  end if;
end;
$$;

revoke all on function public.set_always_ask(text, boolean) from public, anon;
grant execute on function public.set_always_ask(text, boolean) to authenticated;

-- AC12 / AC13. The seed title pair comes from the route handler
-- (planSetMixed in _shared/categorise/set-mixed.ts); this applies it and
-- decides nothing about which title or category.
--
--   p_on = true : the merchant becomes mixed with source 'user'. When the
--     handler passes a seed (title key AND category, both or neither), the
--     title pair is upserted like job 1's AC49 write (an existing pair under
--     that title key is replaced; origin 'user' by the trigger). A merchant
--     that is ALREADY mixed (whatever the source) is left exactly as it is and
--     no seed is written, as planSetMixed does ("nothing is written").
--   p_on = false: is_mixed = false, mixed_source = 'user' - the durable "no"
--     (AC13). Title pairs are neither written nor deleted. A seed with p_on
--     false is refused (FH009). always_ask is never touched.
create function public.set_mixed(
  p_merchant_key text,
  p_on boolean,
  p_seed_title_key text default null,
  p_seed_category_id uuid default null
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_already_mixed boolean;
begin
  if coalesce(p_merchant_key, '') ~ '^[[:space:]\u00a0]*$' then  -- any whitespace, not only spaces (/cto, F1)
    raise exception 'FH010: the merchant key is empty' using errcode = 'FH010';
  end if;
  if p_on is null then
    raise exception 'set_mixed: p_on must not be null' using errcode = '22023';
  end if;
  if (p_seed_title_key is null) is distinct from (p_seed_category_id is null)
     or (p_seed_title_key is not null and p_seed_title_key ~ '^[[:space:]\u00a0]*$')
     or (not p_on and p_seed_title_key is not null) then
    raise exception 'FH009: the seed title pair is malformed' using errcode = 'FH009';
  end if;

  -- The seed must point at an active category, as set_pair_category's must, and
  -- is checked before any early return (/cto, F5; round 2 found it after one).
  if p_seed_category_id is not null then
    perform 1 from public.categories as c where c.id = p_seed_category_id and c.active;
    if not found then
      raise exception 'FH008: the category does not exist or is inactive' using errcode = 'FH008';
    end if;
  end if;

  if p_on then
    select ms.is_mixed into v_already_mixed
      from public.merchant_settings as ms
     where ms.merchant_key = p_merchant_key
       for update;
    if found and v_already_mixed then
      return;
    end if;

    insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
    values (p_merchant_key, true, 'user')
    on conflict (merchant_key)
    do update set is_mixed = true, mixed_source = 'user', updated_at = now();

    if p_seed_title_key is not null then
      insert into public.merchant_categories (merchant_key, title_key, category_id)
      values (p_merchant_key, p_seed_title_key, p_seed_category_id)
      on conflict on constraint merchant_categories_merchant_key_title_key_key
      do update set category_id = excluded.category_id, updated_at = now();
    end if;
  else
    insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
    values (p_merchant_key, false, 'user')
    on conflict (merchant_key)
    do update set is_mixed = false, mixed_source = 'user', updated_at = now();
  end if;
end;
$$;

revoke all on function public.set_mixed(text, boolean, text, uuid) from public, anon;
grant execute on function public.set_mixed(text, boolean, text, uuid) to authenticated;

-- "Usuń z pamięci" on a settings-only row (§4.2): clears always_ask and the
-- mixed flag, and forgets a member's "no" too (owner, 2026-10-03: "Usuń z
-- pamięci" means the app forgets everything it held about the merchant;
-- automatic mixing may then apply again). Any row becomes plain (is_mixed
-- false, no source); a row that is then empty is deleted. Settings
-- only: pairs are never touched (delete_pair removes them). No row: no-op.
create function public.forget_merchant_settings(p_merchant_key text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if coalesce(p_merchant_key, '') ~ '^[[:space:]\u00a0]*$' then  -- any whitespace, not only spaces (/cto, F1)
    raise exception 'FH010: the merchant key is empty' using errcode = 'FH010';
  end if;

  update public.merchant_settings as ms
     set always_ask = false,
         is_mixed = false,
         -- Forgets a member's "no" to title mixing too (owner, 2026-10-03): the
         -- row then empties and is deleted below.
         mixed_source = null,
         updated_at = now()
   where ms.merchant_key = p_merchant_key;

  delete from public.merchant_settings as ms
   where ms.merchant_key = p_merchant_key
     and not ms.is_mixed
     and ms.mixed_source is null
     and not ms.always_ask;
end;
$$;

revoke all on function public.forget_merchant_settings(text) from public, anon;
grant execute on function public.forget_merchant_settings(text) to authenticated;
