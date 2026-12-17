-- Merchant memory categorises the merchant's uncategorised rows (.ai/specs/2026-09-29-job1-close-
-- the-month.md AC21 amended, AC21a, S3 amended — owner 2026-10-27; brief .ai/cloud/merchant-retro.md,
-- decisions D-1..D-5). Satisfies, at the database: AC21a (every uncategorised, unsplit, counted row
-- with the remembered pair's key gets its category, source `merchant`, whatever its date), AC21 as
-- amended (no categorised row other than the picked ones changes), AC25 (the rows are found and
-- written inside `pick_category`'s one transaction), AC26 for them (they are in the prior state
-- `undo_pick` restores), R24 (each is a `category_id` change, logged by `log_transaction_changes`,
-- so a closed month counts it as changed after the close through `COUNTED_FIELDS`).
-- NOT here: the toast's words (`src/components/category-drawer/provider.tsx`), the Server Action
-- (`src/lib/transakcje/pick.ts`).
--
-- Sections: 1. `derive_title_key`; 2. `remembered_pair_keys` and `merchant_retro_rows`;
-- 3. `pick_category`.
--
-- WHICH PAIRS ARE "REMEMBERED". A pair write of the plan whose category is the one the plan's
-- transactions are set to — the meaning `pick_category` already gives `remembered` (the toast's
-- „Zapamiętano"). An AC49 seed pair stores the plain pair's OLD category and is not remembered, so it
-- categorises nothing; with the toggle off `planPick` writes no pair for the picked category (D-2), so
-- nothing beyond the picked rows changes. A pair dropped because its source was split since is not
-- remembered either.
--
-- WHICH ROWS (D-1, D-3). Rows with the pair's merchant key and, where the pair has a title key, the
-- same title key (`derive_title_key(description_raw)`); a plain pair matches on the merchant key alone,
-- whatever the row's title. Of those, the rows the "Bez kategorii" rule counts as uncategorised work
-- (`isUncategorised`, `_shared/transactions/filter.ts`, over rows the visibility rule shows,
-- `src/lib/transakcje/visibility.ts`): no category; visible (booked, or a pending hold — not widened);
-- not excluded from settlements; not one side of an own-transfer pair (`isOutsideTotals`: a row with
-- no category is never in an own-transfer or outside-totals category, so those two parts are moot).
-- And unsplit: no row in `transaction_split_parts`. Any date: no month filter.
--
-- THE TITLE KEY IN SQL. `deriveTitleKey` (`_shared/normalise/transaction.ts`) is TypeScript, and the
-- rows must be found in the database in the pick's own transaction (AC25), so section 1 is a SQL copy
-- of it: upper case, each run of ASCII digits (JavaScript's `\d`) to `#`, each run of JavaScript's
-- `\s` set to one space, trimmed, empty to null. THE TWO MUST CHANGE TOGETHER. Where `upper()` and
-- `toUpperCase()` differ (a character such as `ß`, which JavaScript expands to `SS`), the SQL key of
-- such a title differs from the stored pair's and the row is not matched: a miss, never a wrong label.
--
-- UNDO (D-4). Each row categorised this way is added to the prior state with what it held (no
-- category, its source), so `undo_pick` restores it exactly as it restores a picked row: put back
-- unconditionally (a row recategorised since by the other member is reset, as a picked row is), and the
-- whole undo refused with SP014 if it has been split since. `undo_pick` is unchanged.
--
-- THE ANSWER gains `others`: `[{"merchantKey": text, "count": integer}]`, one entry per merchant key
-- that had rows categorised this way, ordered by key; `[]` for none. Nothing else changes in its shape
-- or in the plan's.
--
-- RACES. The candidate rows are locked `for update` in the same id-ordered statement as the plan's
-- rows. After the plan's writes a new statement reads them again as committed now, so a row a sync,
-- a split, a pairing or the other member's pick changed meanwhile no longer matches and is left alone;
-- only rows locked earlier are written.

-- ---------------------------------------------------------------------------
-- 1. derive_title_key
-- ---------------------------------------------------------------------------

create function public.derive_title_key(p_description text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(
    btrim(
      regexp_replace(
        regexp_replace(upper(p_description), '[0-9]+', '#', 'g'),
        '[\t\n\v\f\r    -     　﻿]+', ' ', 'g'
      ),
      ' '
    ),
    ''
  );
$$;

revoke all on function public.derive_title_key(text) from public, anon;
grant execute on function public.derive_title_key(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. remembered_pair_keys and merchant_retro_rows
-- ---------------------------------------------------------------------------

-- The remembered pairs of a plan: `[{"merchantKey", "titleKey", "categoryId"}]` for every pair write
-- whose category is one the plan's transactions are set to. Reads only its arguments.
create function public.remembered_pair_keys(p_pairs jsonb, p_transactions jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'merchantKey', w."merchantKey",
           'titleKey', w."titleKey",
           'categoryId', w."categoryId"
         )), '[]'::jsonb)
    from jsonb_to_recordset(p_pairs) as w("merchantKey" text, "titleKey" text, "categoryId" uuid)
   where w."categoryId" in (
     select x."categoryId" from jsonb_to_recordset(p_transactions) as x("categoryId" uuid)
   );
$$;

revoke all on function public.remembered_pair_keys(jsonb, jsonb) from public, anon;
grant execute on function public.remembered_pair_keys(jsonb, jsonb) to authenticated;

-- The rows AC21a categorises for the remembered pairs `p_keys` (the shape above), each once, with the
-- category of the pair it matched; a row both a title pair and the plain pair of its merchant match
-- takes the title pair's (the more specific key, as the lookup reads it). `security invoker`: it sees
-- what the caller's RLS shows.
create function public.merchant_retro_rows(p_keys jsonb)
returns table (transaction_id uuid, category_id uuid)
language sql
stable
set search_path = ''
as $$
  select distinct on (t.id) t.id, k."categoryId"
    from public.transactions as t
    join jsonb_to_recordset(p_keys) as k("merchantKey" text, "titleKey" text, "categoryId" uuid)
      on t.merchant_key = k."merchantKey"
     and (k."titleKey" is null or public.derive_title_key(t.description_raw) = k."titleKey")
   where t.category_id is null
     and (t.status = 'BOOK' or t.hold_state = 'pending')
     and not t.excluded_from_totals
     and not exists (select 1 from public.transaction_pair_members as pm where pm.transaction_id = t.id)
     and not exists (select 1 from public.transaction_split_parts as p where p.transaction_id = t.id)
   order by t.id, (k."titleKey" is null);
$$;

revoke all on function public.merchant_retro_rows(jsonb) from public, anon;
grant execute on function public.merchant_retro_rows(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. pick_category
-- ---------------------------------------------------------------------------

-- As in 20261009100000, with the merchant's other uncategorised rows locked with the plan's rows,
-- categorised after the plan's writes, added to the prior state, and counted in `others`.
create or replace function public.pick_category(p_plan jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_item jsonb;
  v_source jsonb;
  v_transactions jsonb;
  v_pairs jsonb;
  v_mixed jsonb;
  v_transaction_ids uuid[] := '{}';
  v_picked_category_ids uuid[] := '{}';
  v_pair_category_ids uuid[] := '{}';
  v_mixed_keys text[] := '{}';
  v_split_ids uuid[];
  v_skipped integer := 0;
  v_rows integer;
  v_prior_transactions jsonb;
  v_prior_pairs jsonb;
  v_prior_settings jsonb;
  v_remembered boolean;
  v_retro_keys jsonb;
  v_locked_ids uuid[];
  v_retro jsonb;
  v_retro_ids uuid[] := '{}';
  v_prior_retro jsonb;
  v_others jsonb;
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
         is distinct from array['categoryId', 'merchantKey', 'origin', 'sourceIds', 'titleKey']::text[] then
      raise exception 'pick_category: a pair write has exactly merchantKey, titleKey, categoryId, origin and sourceIds'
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
         is distinct from array['isMixed', 'merchantKey', 'mixedSource', 'sourceIds']::text[] then
      raise exception 'pick_category: a mixed write has exactly merchantKey, isMixed, mixedSource and sourceIds'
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

  -- The sources of every pair and mixed write: a non-empty array of uuids, each a transaction of
  -- the plan.
  for v_item in
    select e.value from jsonb_array_elements(v_pairs) as e
    union all
    select e.value from jsonb_array_elements(v_mixed) as e
  loop
    if jsonb_typeof(v_item -> 'sourceIds') is distinct from 'array'
       or jsonb_array_length(v_item -> 'sourceIds') = 0 then
      raise exception 'pick_category: a pair or mixed write names at least one source transaction'
        using errcode = '22023';
    end if;
    for v_source in select s.value from jsonb_array_elements(v_item -> 'sourceIds') as s loop
      if jsonb_typeof(v_source) is distinct from 'string'
         or (v_source #>> '{}') !~ c_uuid
         or not ((v_source #>> '{}')::uuid = any (v_transaction_ids)) then
        raise exception 'pick_category: a source of a pair or mixed write must be a transaction of the plan'
          using errcode = '22023';
      end if;
    end loop;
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
  -- AC21a: the remembered pairs are the pair writes for the category the plan's transactions are
  -- set to (the meaning of `remembered` below). The merchant's other uncategorised rows under those
  -- keys are locked with the plan's own rows, in one statement in id order, so two picks that
  -- overlap cannot each hold what the other wants.
  v_retro_keys := public.remembered_pair_keys(v_pairs, v_transactions);
  v_locked_ids := array(
    select t.id
      from public.transactions as t
     where (t.id = any (v_transaction_ids) and (t.status = 'BOOK' or t.hold_state = 'pending'))
        or t.id in (select r.transaction_id from public.merchant_retro_rows(v_retro_keys) as r)
     order by t.id
       for update
  );
  select count(*) into v_rows
    from public.transactions as t
   where t.id = any (v_transaction_ids) and t.id = any (v_locked_ids);
  if v_rows <> cardinality(v_transaction_ids) then
    raise exception 'pick_category: a transaction of the plan does not exist' using errcode = '22023';
  end if;

  -- ---- split rows are skipped (AC26, AC29), counted with the rows locked --
  -- A new statement after the lock, so a split committed by the other member while this pick
  -- waited is seen here; one that starts later waits for this pick (save_split locks the row).
  v_split_ids := array(
    select distinct p.transaction_id
      from public.transaction_split_parts as p
     where p.transaction_id = any (v_transaction_ids)
  );
  v_skipped := cardinality(v_split_ids);
  if v_skipped > 0 then
    v_transactions := coalesce((
      select jsonb_agg(e.value order by e.ordinality)
        from jsonb_array_elements(v_transactions) with ordinality as e
       where not ((e.value ->> 'transactionId')::uuid = any (v_split_ids))
    ), '[]'::jsonb);
    v_pairs := coalesce((
      select jsonb_agg(e.value order by e.ordinality)
        from jsonb_array_elements(v_pairs) with ordinality as e
       where not exists (
         select 1 from jsonb_array_elements_text(e.value -> 'sourceIds') as s(id)
          where s.id::uuid = any (v_split_ids)
       )
    ), '[]'::jsonb);
    v_mixed := coalesce((
      select jsonb_agg(e.value order by e.ordinality)
        from jsonb_array_elements(v_mixed) with ordinality as e
       where not exists (
         select 1 from jsonb_array_elements_text(e.value -> 'sourceIds') as s(id)
          where s.id::uuid = any (v_split_ids)
       )
    ), '[]'::jsonb);
    v_transaction_ids := array(
      select x from unnest(v_transaction_ids) as x where not (x = any (v_split_ids))
    );
    v_mixed_keys := array(
      select e.value ->> 'merchantKey' from jsonb_array_elements(v_mixed) as e
    );
    -- A pair dropped with its split source is not remembered, so it categorises nothing.
    v_retro_keys := public.remembered_pair_keys(v_pairs, v_transactions);
  end if;

  if cardinality(v_transaction_ids) = 0 then
    return jsonb_build_object(
      'prior', jsonb_build_object('transactions', '[]'::jsonb, 'pairs', '[]'::jsonb, 'settings', '[]'::jsonb),
      'skipped', v_skipped,
      'remembered', false,
      'others', '[]'::jsonb
    );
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

  -- ---- AC21a: the merchant's other uncategorised rows ----------------------
  -- A new statement after the locks and the writes above, so it reads every row as committed now:
  -- a row categorised, split, paired or excluded by someone else while this pick waited for its
  -- lock no longer matches and is left alone. Only rows locked above are written; a row that
  -- arrived after the lock is not this pick's.
  select coalesce(jsonb_agg(jsonb_build_object(
           'transactionId', r.transaction_id,
           'categoryId', r.category_id
         ) order by r.transaction_id), '[]'::jsonb)
    into v_retro
    from public.merchant_retro_rows(v_retro_keys) as r
   where r.transaction_id = any (v_locked_ids)
     and not (r.transaction_id = any (v_transaction_ids));
  v_retro_ids := array(
    select (e.value ->> 'transactionId')::uuid from jsonb_array_elements(v_retro) as e
  );

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'transactionId', t.id,
             'categoryId', t.category_id,
             'categorySource', t.category_source
           ) order by t.id), '[]'::jsonb)
    into v_prior_retro
    from public.transactions as t
   where t.id = any (v_retro_ids);

  update public.transactions as t
     set category_id = w."categoryId",
         category_source = 'merchant'
    from jsonb_to_recordset(v_retro) as w("transactionId" uuid, "categoryId" uuid)
   where t.id = w."transactionId";
  get diagnostics v_rows = row_count;
  if v_rows <> cardinality(v_retro_ids) then
    raise exception 'pick_category: not every row of the remembered merchant could be updated'
      using errcode = '22023';
  end if;

  -- How many per merchant key, for the toast („Też {n} inne od {sprzedawca}”).
  select coalesce(jsonb_agg(jsonb_build_object('merchantKey', o.merchant_key, 'count', o.n)
                            order by o.merchant_key collate "C"), '[]'::jsonb)
    into v_others
    from (select t.merchant_key, count(*)::integer as n
            from public.transactions as t
           where t.id = any (v_retro_ids)
           group by t.merchant_key) as o;

  -- Cofnij restores them with the pick's own rows (D-4): `undo_pick` treats them as it treats a
  -- picked row.
  v_prior_transactions := v_prior_transactions || v_prior_retro;

  v_remembered := exists (
    select 1
      from jsonb_to_recordset(v_pairs) as w("categoryId" uuid)
      join jsonb_to_recordset(v_transactions) as x("categoryId" uuid) on x."categoryId" = w."categoryId"
  );

  return jsonb_build_object(
    'prior', jsonb_build_object(
      'transactions', v_prior_transactions,
      'pairs', v_prior_pairs,
      'settings', v_prior_settings
    ),
    'skipped', v_skipped,
    'remembered', v_remembered,
    'others', v_others
  );
end;
$$;

revoke all on function public.pick_category(jsonb) from public, anon;
grant execute on function public.pick_category(jsonb) to authenticated;
