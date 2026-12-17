-- Step 2.4 of .ai/specs/2026-09-29-job1-close-the-month.md: the two writes the
-- category drawer makes (§7, "Writes that must be atomic"), and the trigger
-- that makes AC48 true whatever a client sends.
--
--   AC18, AC19-AC24, AC47, AC49   a pick is one call that applies everything
--                                 `planPick` decided: the row, the pairs, the
--                                 mixed flag (rules: supabase/functions/
--                                 _shared/categorise/memory.ts; this file
--                                 applies them and decides nothing);
--   AC25                          one call is one transaction: if any write of
--                                 it fails, none is kept;
--   AC26, AC51                    Cofnij restores what the pick replaced, and
--                                 the log records the restoring changes as
--                                 `manual` by the signed-in user;
--   AC48                          every pair written by a signed-in caller
--                                 carries origin `user` and that caller as
--                                 `updated_by`, because a trigger says so.
--
-- MECHANISM (the spec leaves it to /cto): one function per action, not a
-- generic "apply these writes". A generic writer would be a door onto four
-- tables whose argument is data; two functions each know exactly what their
-- action may change. Step 2.5's bulk pick is this same function called with
-- more than one transaction in the plan, and "Oznacz jako przelew własny" is a
-- plan with no pair and no mixed write, so neither needs these rewritten.
--
-- SECURITY INVOKER (§7). The functions run as the caller: row level security
-- and every trigger apply to each statement inside them exactly as they would
-- to the same statement sent from the app, which is what lets the lock trigger
-- of step 4.3 refuse a pick in a closed month without this file knowing about
-- months. Privileges: `revoke all … from public, anon`, `grant execute … to
-- authenticated` (§6.3), and `tests/rls/household-access.test.ts` asserts that
-- no function executable by `authenticated` is `security definer` except the
-- membership predicate.
--
-- VALIDATION. Both functions check the shape of what they are handed before
-- they write anything: a JSON object with exactly the keys named, every id a
-- uuid, every enumerated value one the tables accept. This is not
-- authorisation (a member may write these rows directly through RLS anyway);
-- it is what turns a client bug or a hand-made request into an error instead
-- of a half-understood write. A malformed plan raises before the first write.
--
-- WHAT THE RETURNED PRIOR STATE IS. `pick_category` reads the rows it is about
-- to overwrite, inside its own transaction and with the rows locked, and
-- returns them in the shape `PriorState` (memory.ts) names. That — not the
-- `prior` the pure function computed from what the handler read a moment
-- earlier — is what Cofnij sends back: it is the state that was actually
-- replaced, even if a sync or the other member changed a row in between.

-- ---------------------------------------------------------------------------
-- AC48: the forcing triggers
-- ---------------------------------------------------------------------------

-- "Whatever the client sends". `origin` and `updated_by` are columns a client
-- can name in an insert or an update; RLS says who may write a row, not what
-- the row may say about itself. These triggers overwrite the two columns for a
-- signed-in caller, before the row is stored and before the activity log sees
-- it (the log triggers are AFTER triggers, so the entry records what was
-- stored, and its source follows the forced origin).
--
-- Only `authenticated` is forced: the history import (`postgres`) writes
-- origin `import`, and the sync and any script (`service_role`, `postgres`)
-- write what they mean. The caller is read from the verified JWT claims, like
-- the log's actor and its `authenticated` rule (20260930170000): `auth.role()`.
--
-- One consequence, stated because it is easy to miss: Cofnij of a pick that
-- replaced an `import` pair writes that pair back with origin `user`. AC48 is
-- "impossible, not merely unlikely", so the trigger cannot have an exception
-- that a client could ask for by sending `origin: 'import'` in an undo. The
-- category comes back; the origin of a restored pair is the member's.
--
-- Security invoker, like the function it is next to: it reads the caller's own
-- claims and needs no power beyond its own. Trigger functions are revoked from
-- every application role (§6.3); a trigger does not check its function's
-- EXECUTE privilege when it fires.
create function public.force_merchant_pair_identity()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.role() = 'authenticated' then
    new.origin := 'user';
    new.updated_by := auth.uid();
  end if;
  return new;
end;
$$;

revoke all on function public.force_merchant_pair_identity() from public, anon, authenticated;

create trigger merchant_categories_force_identity
  before insert or update on public.merchant_categories
  for each row execute function public.force_merchant_pair_identity();

-- `merchant_settings` has no `origin`; its counterpart, `mixed_source`, is
-- deliberately left as given: the app writes `automatic` (AC24) and job 4's
-- merchants screen writes `user`, both through this same signed-in path, so
-- forcing one value would be wrong for one of them. What is forced is
-- `updated_by`.
create function public.force_merchant_setting_identity()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.role() = 'authenticated' then
    new.updated_by := auth.uid();
  end if;
  return new;
end;
$$;

revoke all on function public.force_merchant_setting_identity() from public, anon, authenticated;

create trigger merchant_settings_force_identity
  before insert or update on public.merchant_settings
  for each row execute function public.force_merchant_setting_identity();

-- ---------------------------------------------------------------------------
-- pick_category(plan)
-- ---------------------------------------------------------------------------

-- `p_plan` is `PickPlan.writes` of `planPick` (memory.ts), as JSON:
--
--   { "transactions": [ { "transactionId", "categoryId", "categorySource": "manual" } ],
--     "pairs":        [ { "merchantKey", "titleKey": string|null, "categoryId", "origin": "user" } ],
--     "mixed":        [ { "merchantKey", "isMixed": true, "mixedSource": "automatic" } ] }
--
-- All three keys are present, each an array; `transactions` is not empty (a
-- pick always sets a category), `pairs` and `mixed` may be.
--
-- It returns the state it replaced, in the shape of `PriorState`:
--
--   { "transactions": [ { "transactionId", "categoryId": uuid|null, "categorySource": string|null } ],
--     "pairs":        [ { "merchantKey", "titleKey": string|null, "pair": { "categoryId", "origin" } | null } ],
--     "settings":     [ { "merchantKey", "settings": { "isMixed", "mixedSource": string|null } | null } ] }
--
-- and `undo_pick` takes exactly that back.
--
-- What each check below is for:
--   - the picked category must exist and be active (§8: an inactive category
--     is not offered; a stale drawer must not be able to pick one);
--   - a pair's category must exist but may be inactive: AC49 writes a title
--     pair for the merchant's *previous* plain-pair category, which may since
--     have been retired, and refusing it would refuse the whole pick;
--   - a transaction the caller cannot see, or that does not exist, fails the
--     pick: every transaction in the plan is updated or none is.
--
-- Mixed: the upsert only ever turns an *unmixed* merchant mixed and leaves a
-- merchant that is already mixed, or that a member has decided about
-- (`mixed_source = 'user'`, AC24), exactly as it is. `planPick` already decided
-- this from what the handler read; the guard is the same decision made again
-- at the moment of the write, so a change between the read and the call
-- cannot make the app overwrite a member's choice.
create function public.pick_category(p_plan jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_key text;
  v_item jsonb;
  v_transactions jsonb;
  v_pairs jsonb;
  v_mixed jsonb;
  v_transaction_ids uuid[] := '{}';
  v_picked_category_ids uuid[] := '{}';
  v_pair_category_ids uuid[] := '{}';
  v_mixed_keys text[] := '{}';
  v_rows integer;
  v_prior_transactions jsonb;
  v_prior_pairs jsonb;
  v_prior_settings jsonb;
begin
  -- ---- shape --------------------------------------------------------------
  if jsonb_typeof(p_plan) is distinct from 'object' then
    raise exception 'pick_category: the plan must be a JSON object' using errcode = '22023';
  end if;
  if (select array_agg(k order by k collate "C") from jsonb_object_keys(p_plan) as k)
       is distinct from array['mixed', 'pairs', 'transactions']::text[] then
    raise exception 'pick_category: the plan must have exactly the keys transactions, pairs and mixed'
      using errcode = '22023';
  end if;

  v_transactions := p_plan -> 'transactions';
  v_pairs := p_plan -> 'pairs';
  v_mixed := p_plan -> 'mixed';
  if jsonb_typeof(v_transactions) is distinct from 'array'
     or jsonb_typeof(v_pairs) is distinct from 'array'
     or jsonb_typeof(v_mixed) is distinct from 'array' then
    raise exception 'pick_category: transactions, pairs and mixed must each be an array'
      using errcode = '22023';
  end if;
  if jsonb_array_length(v_transactions) = 0 then
    raise exception 'pick_category: a pick sets the category of at least one transaction'
      using errcode = '22023';
  end if;

  for v_item in select e.value from jsonb_array_elements(v_transactions) as e loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      raise exception 'pick_category: a transaction write must be an object' using errcode = '22023';
    end if;
    if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_item) as k)
         is distinct from array['categoryId', 'categorySource', 'transactionId']::text[] then
      raise exception 'pick_category: a transaction write has exactly transactionId, categoryId and categorySource'
        using errcode = '22023';
    end if;
    if jsonb_typeof(v_item -> 'transactionId') is distinct from 'string'
       or jsonb_typeof(v_item -> 'categoryId') is distinct from 'string'
       or (v_item ->> 'transactionId') !~ c_uuid
       or (v_item ->> 'categoryId') !~ c_uuid
       or (v_item ->> 'categorySource') is distinct from 'manual' then
      raise exception 'pick_category: a transaction write needs uuid ids and categorySource "manual"'
        using errcode = '22023';
    end if;
    v_transaction_ids := v_transaction_ids || (v_item ->> 'transactionId')::uuid;
    v_picked_category_ids := v_picked_category_ids || (v_item ->> 'categoryId')::uuid;
  end loop;

  for v_item in select e.value from jsonb_array_elements(v_pairs) as e loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      raise exception 'pick_category: a pair write must be an object' using errcode = '22023';
    end if;
    if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_item) as k)
         is distinct from array['categoryId', 'merchantKey', 'origin', 'titleKey']::text[] then
      raise exception 'pick_category: a pair write has exactly merchantKey, titleKey, categoryId and origin'
        using errcode = '22023';
    end if;
    if jsonb_typeof(v_item -> 'merchantKey') is distinct from 'string'
       or (v_item ->> 'merchantKey') = ''
       or jsonb_typeof(v_item -> 'titleKey') is null
       or jsonb_typeof(v_item -> 'titleKey') not in ('null', 'string')
       or (jsonb_typeof(v_item -> 'titleKey') = 'string' and (v_item ->> 'titleKey') = '')
       or jsonb_typeof(v_item -> 'categoryId') is distinct from 'string'
       or (v_item ->> 'categoryId') !~ c_uuid
       or (v_item ->> 'origin') is distinct from 'user' then
      raise exception 'pick_category: a pair write needs a merchant key, a title key that is null or not empty, a uuid category and origin "user"'
        using errcode = '22023';
    end if;
    v_pair_category_ids := v_pair_category_ids || (v_item ->> 'categoryId')::uuid;
  end loop;

  for v_item in select e.value from jsonb_array_elements(v_mixed) as e loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      raise exception 'pick_category: a mixed write must be an object' using errcode = '22023';
    end if;
    if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_item) as k)
         is distinct from array['isMixed', 'merchantKey', 'mixedSource']::text[] then
      raise exception 'pick_category: a mixed write has exactly merchantKey, isMixed and mixedSource'
        using errcode = '22023';
    end if;
    if jsonb_typeof(v_item -> 'merchantKey') is distinct from 'string'
       or (v_item ->> 'merchantKey') = ''
       or (v_item -> 'isMixed') is distinct from 'true'::jsonb
       or (v_item ->> 'mixedSource') is distinct from 'automatic' then
      raise exception 'pick_category: a mixed write needs a merchant key, isMixed true and mixedSource "automatic"'
        using errcode = '22023';
    end if;
    v_mixed_keys := v_mixed_keys || (v_item ->> 'merchantKey');
  end loop;

  -- One write per key: two writes to one row would make "the state before"
  -- ambiguous and the later one silently win.
  if cardinality(v_transaction_ids) <> (select count(distinct t) from unnest(v_transaction_ids) as t) then
    raise exception 'pick_category: a transaction appears twice in the plan' using errcode = '22023';
  end if;
  if (select count(*) from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text))
       <> (select count(distinct array[w."merchantKey", coalesce(w."titleKey", '')])
             from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text)) then
    raise exception 'pick_category: a pair appears twice in the plan' using errcode = '22023';
  end if;
  if cardinality(v_mixed_keys) <> (select count(distinct m) from unnest(v_mixed_keys) as m) then
    raise exception 'pick_category: a merchant appears twice in the mixed writes' using errcode = '22023';
  end if;

  -- ---- categories ---------------------------------------------------------
  if (select count(*) from public.categories as c where c.id = any (v_picked_category_ids) and c.active)
       <> (select count(distinct x) from unnest(v_picked_category_ids) as x) then
    raise exception 'pick_category: the category does not exist or is no longer active'
      using errcode = '22023';
  end if;
  if (select count(*) from public.categories as c where c.id = any (v_pair_category_ids))
       <> (select count(distinct x) from unnest(v_pair_category_ids) as x) then
    raise exception 'pick_category: a pair names a category that does not exist' using errcode = '22023';
  end if;

  -- ---- lock, then read what is about to be replaced -----------------------
  -- Ordered, so two picks that overlap cannot each hold what the other wants.
  select count(*) into v_rows
    from (select 1 from public.transactions as t where t.id = any (v_transaction_ids) order by t.id for update) as locked;
  if v_rows <> cardinality(v_transaction_ids) then
    raise exception 'pick_category: a transaction of the plan does not exist' using errcode = '22023';
  end if;

  perform 1
    from public.merchant_categories as mc
    join jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text)
      on mc.merchant_key = w."merchantKey" and mc.title_key is not distinct from w."titleKey"
   order by mc.id
     for update of mc;
  perform 1
    from public.merchant_settings as ms
   where ms.merchant_key = any (v_mixed_keys)
   order by ms.merchant_key
     for update of ms;

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'transactionId', t.id,
             'categoryId', t.category_id,
             'categorySource', t.category_source
           ) order by t.id), '[]'::jsonb)
    into v_prior_transactions
    from public.transactions as t
   where t.id = any (v_transaction_ids);

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'merchantKey', w."merchantKey",
             'titleKey', w."titleKey",
             'pair', case when mc.id is null then null::jsonb
                          else jsonb_build_object('categoryId', mc.category_id, 'origin', mc.origin) end
           )), '[]'::jsonb)
    into v_prior_pairs
    from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text)
    left join public.merchant_categories as mc
      on mc.merchant_key = w."merchantKey" and mc.title_key is not distinct from w."titleKey";

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'merchantKey', m.key,
             'settings', case when ms.merchant_key is null then null::jsonb
                              else jsonb_build_object('isMixed', ms.is_mixed, 'mixedSource', ms.mixed_source) end
           )), '[]'::jsonb)
    into v_prior_settings
    from unnest(v_mixed_keys) as m(key)
    left join public.merchant_settings as ms on ms.merchant_key = m.key;

  -- ---- write --------------------------------------------------------------
  update public.transactions as t
     set category_id = w."categoryId",
         category_source = w."categorySource"
    from jsonb_to_recordset(v_transactions) as w("transactionId" uuid, "categoryId" uuid, "categorySource" text)
   where t.id = w."transactionId";
  get diagnostics v_rows = row_count;
  if v_rows <> cardinality(v_transaction_ids) then
    raise exception 'pick_category: not every transaction of the plan could be updated' using errcode = '22023';
  end if;

  insert into public.merchant_categories (merchant_key, title_key, category_id, origin)
  select w."merchantKey", w."titleKey", w."categoryId", w.origin
    from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text, "categoryId" uuid, origin text)
  on conflict on constraint merchant_categories_merchant_key_title_key_key
  do update set category_id = excluded.category_id,
                origin = excluded.origin,
                updated_at = now();

  insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
  select m.key, true, 'automatic'
    from unnest(v_mixed_keys) as m(key)
  on conflict (merchant_key)
  do update set is_mixed = true,
                mixed_source = 'automatic',
                updated_at = now()
  where not public.merchant_settings.is_mixed
    and public.merchant_settings.mixed_source is null;

  return jsonb_build_object(
    'transactions', v_prior_transactions,
    'pairs', v_prior_pairs,
    'settings', v_prior_settings
  );
end;
$$;

revoke all on function public.pick_category(jsonb) from public, anon;
grant execute on function public.pick_category(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- undo_pick(prior)
-- ---------------------------------------------------------------------------

-- `p_prior` is what `pick_category` returned. It puts every transaction, every
-- pair and every mixed flag named in it back to that value, in one
-- transaction, and nothing else (AC26).
--
-- Undo is a change like any other (§7): RLS and every trigger apply to it,
-- and it is logged — with source `manual` and the signed-in user as actor
-- (AC51). The source comes from the transaction-local setting `finhub.source`
-- that the log reads first (20260930170000, `activity_log_source`); without
-- it, restoring a mixed flag to a pre-pick value of `automatic` would be
-- logged `app`. The setting is put back to what it was before the function
-- returns, so a caller that shares the transaction is not left mislabelled.
--
-- What restoring means, per entry:
--   - a transaction: its category and category source back (both null for a
--     row that was uncategorised);
--   - a pair with `pair: null` did not exist, so it is deleted; otherwise it
--     is written back (an upsert: a pair someone removed meanwhile returns).
--     Its origin comes back as `user` whatever it was, for AC48 (see the
--     forcing trigger above);
--   - a merchant whose `settings` is null had no settings row. The row is
--     deleted — unless a member has since set "always ask" on it (job 4), in
--     which case it is kept and only the mixed flag is reset, so undo never
--     erases a setting the pick did not make. Otherwise the two mixed columns
--     are written back and `always_ask` is not touched.
create function public.undo_pick(p_prior jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_item jsonb;
  v_inner jsonb;
  v_transactions jsonb;
  v_pairs jsonb;
  v_settings jsonb;
  v_transaction_ids uuid[] := '{}';
  v_settings_keys text[] := '{}';
  v_rows integer;
  v_previous_source text;
begin
  -- ---- shape --------------------------------------------------------------
  if jsonb_typeof(p_prior) is distinct from 'object' then
    raise exception 'undo_pick: the prior state must be a JSON object' using errcode = '22023';
  end if;
  if (select array_agg(k order by k collate "C") from jsonb_object_keys(p_prior) as k)
       is distinct from array['pairs', 'settings', 'transactions']::text[] then
    raise exception 'undo_pick: the prior state must have exactly the keys transactions, pairs and settings'
      using errcode = '22023';
  end if;

  v_transactions := p_prior -> 'transactions';
  v_pairs := p_prior -> 'pairs';
  v_settings := p_prior -> 'settings';
  if jsonb_typeof(v_transactions) is distinct from 'array'
     or jsonb_typeof(v_pairs) is distinct from 'array'
     or jsonb_typeof(v_settings) is distinct from 'array' then
    raise exception 'undo_pick: transactions, pairs and settings must each be an array'
      using errcode = '22023';
  end if;
  if jsonb_array_length(v_transactions) = 0 then
    raise exception 'undo_pick: there is nothing to undo' using errcode = '22023';
  end if;

  for v_item in select e.value from jsonb_array_elements(v_transactions) as e loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      raise exception 'undo_pick: a transaction entry must be an object' using errcode = '22023';
    end if;
    if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_item) as k)
         is distinct from array['categoryId', 'categorySource', 'transactionId']::text[] then
      raise exception 'undo_pick: a transaction entry has exactly transactionId, categoryId and categorySource'
        using errcode = '22023';
    end if;
    if jsonb_typeof(v_item -> 'transactionId') is distinct from 'string'
       or (v_item ->> 'transactionId') !~ c_uuid
       or jsonb_typeof(v_item -> 'categoryId') is null
       or jsonb_typeof(v_item -> 'categoryId') not in ('null', 'string')
       or (jsonb_typeof(v_item -> 'categoryId') = 'string' and (v_item ->> 'categoryId') !~ c_uuid)
       or jsonb_typeof(v_item -> 'categorySource') is null
       or jsonb_typeof(v_item -> 'categorySource') not in ('null', 'string')
       or (jsonb_typeof(v_item -> 'categorySource') = 'string'
           and (v_item ->> 'categorySource') not in ('merchant', 'import', 'manual')) then
      raise exception 'undo_pick: a transaction entry needs a uuid id, a category that is null or a uuid, and a source that is null, merchant, import or manual'
        using errcode = '22023';
    end if;
    v_transaction_ids := v_transaction_ids || (v_item ->> 'transactionId')::uuid;
  end loop;

  for v_item in select e.value from jsonb_array_elements(v_pairs) as e loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      raise exception 'undo_pick: a pair entry must be an object' using errcode = '22023';
    end if;
    if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_item) as k)
         is distinct from array['merchantKey', 'pair', 'titleKey']::text[] then
      raise exception 'undo_pick: a pair entry has exactly merchantKey, titleKey and pair' using errcode = '22023';
    end if;
    if jsonb_typeof(v_item -> 'merchantKey') is distinct from 'string'
       or (v_item ->> 'merchantKey') = ''
       or jsonb_typeof(v_item -> 'titleKey') is null
       or jsonb_typeof(v_item -> 'titleKey') not in ('null', 'string')
       or (jsonb_typeof(v_item -> 'titleKey') = 'string' and (v_item ->> 'titleKey') = '')
       or jsonb_typeof(v_item -> 'pair') is null
       or jsonb_typeof(v_item -> 'pair') not in ('null', 'object') then
      raise exception 'undo_pick: a pair entry needs a merchant key, a title key that is null or not empty, and a pair that is null or an object'
        using errcode = '22023';
    end if;
    v_inner := v_item -> 'pair';
    if jsonb_typeof(v_inner) = 'object' then
      if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_inner) as k)
           is distinct from array['categoryId', 'origin']::text[]
         or jsonb_typeof(v_inner -> 'categoryId') is distinct from 'string'
         or (v_inner ->> 'categoryId') !~ c_uuid
         or (v_inner ->> 'origin') not in ('import', 'user') then
        raise exception 'undo_pick: a stored pair has exactly a uuid categoryId and an origin of import or user'
          using errcode = '22023';
      end if;
    end if;
  end loop;

  for v_item in select e.value from jsonb_array_elements(v_settings) as e loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      raise exception 'undo_pick: a settings entry must be an object' using errcode = '22023';
    end if;
    if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_item) as k)
         is distinct from array['merchantKey', 'settings']::text[] then
      raise exception 'undo_pick: a settings entry has exactly merchantKey and settings' using errcode = '22023';
    end if;
    if jsonb_typeof(v_item -> 'merchantKey') is distinct from 'string'
       or (v_item ->> 'merchantKey') = ''
       or jsonb_typeof(v_item -> 'settings') is null
       or jsonb_typeof(v_item -> 'settings') not in ('null', 'object') then
      raise exception 'undo_pick: a settings entry needs a merchant key and settings that are null or an object'
        using errcode = '22023';
    end if;
    v_inner := v_item -> 'settings';
    if jsonb_typeof(v_inner) = 'object' then
      if (select array_agg(k order by k collate "C") from jsonb_object_keys(v_inner) as k)
           is distinct from array['isMixed', 'mixedSource']::text[]
         or jsonb_typeof(v_inner -> 'isMixed') is distinct from 'boolean'
         or jsonb_typeof(v_inner -> 'mixedSource') is null
         or jsonb_typeof(v_inner -> 'mixedSource') not in ('null', 'string')
         or (jsonb_typeof(v_inner -> 'mixedSource') = 'string'
             and (v_inner ->> 'mixedSource') not in ('import', 'automatic', 'user')) then
        raise exception 'undo_pick: stored settings have exactly a boolean isMixed and a mixedSource of null, import, automatic or user'
          using errcode = '22023';
      end if;
    end if;
    v_settings_keys := v_settings_keys || (v_item ->> 'merchantKey');
  end loop;

  if cardinality(v_transaction_ids) <> (select count(distinct t) from unnest(v_transaction_ids) as t) then
    raise exception 'undo_pick: a transaction appears twice' using errcode = '22023';
  end if;
  if (select count(*) from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text))
       <> (select count(distinct array[w."merchantKey", coalesce(w."titleKey", '')])
             from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text)) then
    raise exception 'undo_pick: a pair appears twice' using errcode = '22023';
  end if;
  if cardinality(v_settings_keys) <> (select count(distinct m) from unnest(v_settings_keys) as m) then
    raise exception 'undo_pick: a merchant appears twice in the settings' using errcode = '22023';
  end if;

  -- ---- write, logged as the member's own act (AC51) ----------------------
  v_previous_source := current_setting('finhub.source', true);
  perform set_config('finhub.source', 'manual', true);

  update public.transactions as t
     set category_id = w."categoryId",
         category_source = w."categorySource"
    from jsonb_to_recordset(v_transactions) as w("transactionId" uuid, "categoryId" uuid, "categorySource" text)
   where t.id = w."transactionId";
  get diagnostics v_rows = row_count;
  if v_rows <> cardinality(v_transaction_ids) then
    raise exception 'undo_pick: not every transaction could be restored' using errcode = '22023';
  end if;

  delete from public.merchant_categories as mc
   using jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text, pair jsonb)
   where jsonb_typeof(w.pair) is distinct from 'object'
     and mc.merchant_key = w."merchantKey"
     and mc.title_key is not distinct from w."titleKey";

  insert into public.merchant_categories (merchant_key, title_key, category_id, origin)
  select w."merchantKey", w."titleKey", (w.pair ->> 'categoryId')::uuid, w.pair ->> 'origin'
    from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text, pair jsonb)
   where jsonb_typeof(w.pair) = 'object'
  on conflict on constraint merchant_categories_merchant_key_title_key_key
  do update set category_id = excluded.category_id,
                origin = excluded.origin,
                updated_at = now();

  delete from public.merchant_settings as ms
   using jsonb_to_recordset(v_settings) as w("merchantKey" text, settings jsonb)
   where jsonb_typeof(w.settings) is distinct from 'object'
     and ms.merchant_key = w."merchantKey"
     and not ms.always_ask;

  update public.merchant_settings as ms
     set is_mixed = false,
         mixed_source = null,
         updated_at = now()
    from jsonb_to_recordset(v_settings) as w("merchantKey" text, settings jsonb)
   where jsonb_typeof(w.settings) is distinct from 'object'
     and ms.merchant_key = w."merchantKey"
     and ms.always_ask;

  insert into public.merchant_settings (merchant_key, is_mixed, mixed_source)
  select w."merchantKey", (w.settings ->> 'isMixed')::boolean, w.settings ->> 'mixedSource'
    from jsonb_to_recordset(v_settings) as w("merchantKey" text, settings jsonb)
   where jsonb_typeof(w.settings) = 'object'
  on conflict (merchant_key)
  do update set is_mixed = excluded.is_mixed,
                mixed_source = excluded.mixed_source,
                updated_at = now();

  perform set_config('finhub.source', coalesce(v_previous_source, ''), true);
end;
$$;

revoke all on function public.undo_pick(jsonb) from public, anon;
grant execute on function public.undo_pick(jsonb) to authenticated;
