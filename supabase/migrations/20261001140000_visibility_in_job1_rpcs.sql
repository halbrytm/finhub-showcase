-- Step 1.2 of .ai/specs/2026-09-29-job5-see-it-at-once.md (AC12, phase-1 form):
-- no card hold, of any `hold_state`, is read by a job 1 function.
--
-- Every function that selects or counts `transactions` rows for a member was
-- inspected; each, and what was done:
--
--   pick_category   Reads rows: it locks the planned transaction ids, checks
--                   that all of them exist, and reads their prior state for
--                   undo. Those two reads now carry `status = 'BOOK'`, so a
--                   plan naming a hold fails as "a transaction of the plan
--                   does not exist" and the whole pick is refused (AC25),
--                   whatever a client sends. The function takes explicit ids
--                   and selects no row by merchant or by month, so a pick can
--                   never categorise a hold it was not handed. REPLACED below,
--                   body otherwise identical to 20260930190000, signature,
--                   `security invoker`, `search_path = ''` and grants kept
--                   (`create or replace` keeps the grants).
--   undo_pick       Its `p_prior` comes from the client, so a crafted one can
--                   name any row id, a hold's included. It reads rows (the
--                   existence check) and writes by id. Now it refuses the
--                   WHOLE undo, before anything is written, when any
--                   `transactionId` of the prior state is not a `status =
--                   'BOOK'` row; nothing is skipped, so a partial undo cannot
--                   differ from what the member was told. The restoring UPDATE
--                   also carries the predicate. REPLACED below, body otherwise
--                   identical to 20260930190000, grants kept.
--   pair_hold, maintain_hold_state, enforce_month_lock, log_transaction_changes,
--   log_cash_row_changes, force_transaction_created_by,
--   check_closed_month_is_over (locks the table, selects no row)
--                   Triggers on a single row being written, or hold plumbing;
--                   not reads for a list. UNCHANGED.
--   is_household_member, claim_connection_access, private.sync_due_at,
--   private.trigger_scheduled_sync*, force_merchant_*
--                   Read no `transactions` row. UNCHANGED.
--
-- Step 2.1 widens this predicate to `status = 'BOOK' or hold_state = 'pending'`
-- here and in src/lib/transakcje/visibility.ts.

create or replace function public.pick_category(p_plan jsonb)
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
    from (select 1 from public.transactions as t where t.id = any (v_transaction_ids) and t.status = 'BOOK' order by t.id for update) as locked;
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
   where t.id = any (v_transaction_ids)
     and t.status = 'BOOK';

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

create or replace function public.undo_pick(p_prior jsonb)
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

  -- ---- visibility (job 5 step 1.2) ----------------------------------------
  -- `p_prior` comes from the client, so a crafted one could name a hold. The
  -- whole undo is refused if any named transaction is not a booked row, the
  -- way `pick_category` refuses a plan that names one; nothing is skipped.
  if (select count(*) from public.transactions as t
       where t.id = any (v_transaction_ids) and t.status = 'BOOK')
       <> cardinality(v_transaction_ids) then
    raise exception 'undo_pick: a transaction of the prior state does not exist' using errcode = '22023';
  end if;

  -- ---- write, logged as the member's own act (AC51) ----------------------
  v_previous_source := current_setting('finhub.source', true);
  perform set_config('finhub.source', 'manual', true);

  update public.transactions as t
     set category_id = w."categoryId",
         category_source = w."categorySource"
    from jsonb_to_recordset(v_transactions) as w("transactionId" uuid, "categoryId" uuid, "categorySource" text)
   where t.id = w."transactionId"
     and t.status = 'BOOK';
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
