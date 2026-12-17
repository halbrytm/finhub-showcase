-- #61 (review findings D2, D3, D4): three races between the two members.
--
-- D3  open_app(): two simultaneous first calls both selected nothing and both inserted;
--     one got 23505. The insert is now `on conflict do nothing`; the loser returns the
--     row the winner wrote.
-- D2  pick_category and set_mixed checked `categories.active` without a lock, so a
--     concurrent deactivate_category could leave a pair on an inactive category. The
--     check now takes `for share` on the row (as set_pair_category does);
--     deactivate_category already takes `for update` on it first, so the two serialise.
-- D4  undo_pick restored the prior pair state without comparing it with the current one.
--     It now locks the transactions and pairs (the order pick_category uses) and reverts
--     a pair only if it was last written by the caller (`updated_by`). Otherwise the pair is left alone; the transaction rows
--     are restored regardless, as before. A pair that vanished is no longer re-created.
--
-- Signatures, grants and security modes are unchanged (`create or replace`).

create or replace function public.open_app()
returns public.member_seen
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.member_seen;
begin
  if not public.is_household_member() then
    raise exception 'open_app: caller is not a household member with a TOTP session'
      using errcode = '42501';
  end if;

  select * into v_row from public.member_seen where user_id = auth.uid();

  if not found then
    insert into public.member_seen (user_id, seen_at, baseline)
    values (auth.uid(), now(), now())
    on conflict (user_id) do nothing
    returning * into v_row;
    if found then
      return v_row;
    end if;
    -- A simultaneous first call inserted the row between our select and insert
    -- (D3). Its row is this member's first-open state; return it as it stands.
    select * into v_row from public.member_seen where user_id = auth.uid();
    return v_row;
  end if;

  update public.member_seen
  set baseline = case
        when exists (
          select 1 from public.bank_connections c
          where c.status = 'active' and c.last_successful_sync_at > v_row.seen_at
        ) then v_row.seen_at
        else baseline
      end,
      seen_at = now()
  where user_id = auth.uid()
  returning * into v_row;

  return v_row;
end;
$$;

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
  if (select count(*) from public.categories as c where c.id = any (v_pair_category_ids))
       <> (select count(distinct x) from unnest(v_pair_category_ids) as x) then
    raise exception 'pick_category: a pair names a category that does not exist' using errcode = '22023';
  end if;
  -- Every category the call will write, the transactions' and the pairs', must be
  -- active. Locked `for share` in one statement in id order, so a concurrent
  -- deactivate_category (which takes `for update` on the row) either finishes first,
  -- and the category then reads as inactive here, or waits for this pick to commit (D2).
  select count(*) into v_rows
    from (select 1 from public.categories as c
           where c.id = any (v_picked_category_ids || v_pair_category_ids) and c.active
           order by c.id for share) as locked;
  if v_rows <> (select count(distinct x) from unnest(v_picked_category_ids || v_pair_category_ids) as x) then
    raise exception 'pick_category: the category does not exist or is no longer active'
      using errcode = '22023';
  end if;

  -- ---- lock, then read what is about to be replaced -----------------------
  -- Ordered, so two picks that overlap cannot each hold what the other wants.
  select count(*) into v_rows
    from (select 1 from public.transactions as t where t.id = any (v_transaction_ids) and (t.status = 'BOOK' or t.hold_state = 'pending') order by t.id for update) as locked;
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
     and (t.status = 'BOOK' or t.hold_state = 'pending');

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

create or replace function public.set_mixed(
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
    perform 1 from public.categories as c where c.id = p_seed_category_id and c.active for share;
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
  v_own_pairs jsonb;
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

  -- ---- visibility (job 5 steps 1.2 and 2.1) -------------------------------
  -- `p_prior` comes from the client, so a crafted one could name a paired or
  -- expired hold. The whole undo is refused if any named transaction is not
  -- a booked row or a pending hold, the way `pick_category` refuses a plan
  -- that names one; nothing is skipped.
  if (select count(*) from public.transactions as t
       where t.id = any (v_transaction_ids) and (t.status = 'BOOK' or t.hold_state = 'pending'))
       <> cardinality(v_transaction_ids) then
    raise exception 'undo_pick: a transaction of the prior state does not exist' using errcode = '22023';
  end if;

  -- ---- lock, then decide which pairs are still this pick's (D4) ----------
  -- Same order as pick_category: transactions, then pairs. Each statement of a
  -- READ COMMITTED function sees what the previous lock waited for.
  perform 1 from public.transactions as t
   where t.id = any (v_transaction_ids)
   order by t.id for update;
  perform 1
    from public.merchant_categories as mc
    join jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text)
      on mc.merchant_key = w."merchantKey" and mc.title_key is not distinct from w."titleKey"
   order by mc.id
     for update of mc;

  -- A pair is still this pick's only if it was last written by the caller
  -- (force_merchant_pair_identity stamps updated_by from the JWT). The prior state
  -- does not carry what the pick wrote, and a pick's pairs need not share the
  -- transactions' category, so the category cannot be compared; the author can.
  select coalesce(jsonb_agg(jsonb_build_object('merchantKey', mc.merchant_key, 'titleKey', mc.title_key)), '[]'::jsonb)
    into v_own_pairs
    from public.merchant_categories as mc
    join jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text)
      on mc.merchant_key = w."merchantKey" and mc.title_key is not distinct from w."titleKey"
   where mc.updated_by is not distinct from auth.uid();

  -- ---- write, logged as the member's own act (AC51) ----------------------
  v_previous_source := current_setting('finhub.source', true);
  perform set_config('finhub.source', 'manual', true);

  update public.transactions as t
     set category_id = w."categoryId",
         category_source = w."categorySource"
    from jsonb_to_recordset(v_transactions) as w("transactionId" uuid, "categoryId" uuid, "categorySource" text)
   where t.id = w."transactionId"
     and (t.status = 'BOOK' or t.hold_state = 'pending');
  get diagnostics v_rows = row_count;
  if v_rows <> cardinality(v_transaction_ids) then
    raise exception 'undo_pick: not every transaction could be restored' using errcode = '22023';
  end if;

  -- Only the pairs found above as still this pick's are reverted: deleted if the
  -- pick created them, rewritten to the prior state if it replaced one. A pair
  -- that is gone, or that someone else wrote, is left as it is.
  delete from public.merchant_categories as mc
   using jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text, pair jsonb),
         jsonb_to_recordset(v_own_pairs) as o("merchantKey" text, "titleKey" text)
   where jsonb_typeof(w.pair) is distinct from 'object'
     and mc.merchant_key = w."merchantKey"
     and mc.title_key is not distinct from w."titleKey"
     and o."merchantKey" = w."merchantKey"
     and o."titleKey" is not distinct from w."titleKey";

  update public.merchant_categories as mc
     set category_id = (w.pair ->> 'categoryId')::uuid,
         origin = w.pair ->> 'origin',
         updated_at = now()
    from jsonb_to_recordset(v_pairs) as w("merchantKey" text, "titleKey" text, pair jsonb),
         jsonb_to_recordset(v_own_pairs) as o("merchantKey" text, "titleKey" text)
   where jsonb_typeof(w.pair) = 'object'
     and mc.merchant_key = w."merchantKey"
     and mc.title_key is not distinct from w."titleKey"
     and o."merchantKey" = w."merchantKey"
     and o."titleKey" is not distinct from w."titleKey";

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
