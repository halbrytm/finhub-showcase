-- #171 (code review 2026-10-29, D5 = T3 and T4; brief .ai/review/fix-171-impl.md): „Cofnij” after a
-- pick whose prior state holds a pair-sourced row, and after a pick that formed an own-transfer
-- pair or carried its category to a pair partner. Satisfies U1-U4 of the brief.
--
-- Sections: 1. the system pair removals gain a third kind, an undo (`record_transaction_pair_break`
-- and the triggers on `transaction_pairs`); 2. `pick_category` records the partners its category was
-- carried to; 3. `undo_pick` accepts `pair` as a source, dissolves the pairs the pick formed and
-- restores the partners (rows with a category first, R2-1); 4. `apply_own_transfer_pairs` stamps the
-- pairs a call inserted with the call's run id (R2-2).
--
-- U1. `transactions.category_source` allows 'pair' since 20261004160000, and `pick_category` has
-- always recorded a row's source as it was, but `undo_pick`'s allow-list was written before
-- 'pair' existed: Cofnij of a pick that replaced a pair-carried category was refused whole. The
-- allow-list is now exactly the check constraint's: merchant, import, manual, pair.
--
-- U3, at the pick. A pick of row R whose pair partner P has no category is carried to P by
-- `carry_category_to_partner` (source 'pair'), in the pick's own statement. `pick_category` now reads,
-- before it writes, the uncategorised partners of the plan's rows that are not themselves in the plan
-- (locked with the plan's rows, in the same id-ordered statement), and after the write adds to the
-- prior state `transactions` — the place a retro row is already recorded — every one of them that
-- now has a category: its id, null and the source it had. `undo_pick` puts it back as it puts back
-- a picked row. The pair itself existed before the pick and is not touched by Cofnij.
--
-- U2/U3, after the pick. A pick of an `is_own_transfer` category may form a pair: the Server Action
-- runs the pairing after `pick_category` returns, so `pick_category` cannot know which pair it formed.
-- The writer can: the action gives its pairing call a run id (section 3, `apply_own_transfer_pairs`
-- stamps `transaction_pairs.formed_run` on every pair that call inserts), reads back the pairs
-- stamped with it that have one of the written rows as a side, and hands them to the undo state as
-- a fourth, optional key, `formedPairs` (an array of pair uuids), beside
-- `transactions`, `pairs` and `settings`. `undo_pick` dissolves a listed pair only when it still
-- exists, is not a `manual` pair (a „Połącz” is a member's act and never a pick's) and one of its
-- sides is a row of the undone pick; anything else listed is left as it is, as a merchant pair that
-- someone else wrote is. A pair that was there before the pick is never listed, so never touched.
-- Dissolving a pair carries nothing but the pair: a side whose category was carried by it
-- (`category_source = 'pair'`) is cleared, exactly as „Rozłącz” clears it, and a row of the pick is
-- then restored from the prior state.
--
-- NO BREAK MARK. Deleting a pair as a member writes `transaction_pair_breaks` (AC25: a pair a member
-- unpaired is never re-paired automatically) — right for „Rozłącz”, wrong for an undo, which must leave
-- the rows as if the pair had never formed. `authenticated` cannot write or delete a mark, and no
-- `authenticated`-executable `security definer` function may exist (`tests/rls/household-access.test.ts`),
-- so the removal is a third trigger on `transaction_pairs` beside the two of 20261025100000, chosen by
-- WHEN: `transaction_pairs_record_undo` when the transaction-local marker `finhub.pair_undo` names the
-- pair AND the pair is not `manual` AND it is not a system removal; the other two are narrowed so
-- that exactly one of the three fires for any delete. It logs as the member's own act (source
-- `manual`, actor `auth.uid()`, one entry per side, as „Rozłącz” does), writes no mark, and clears
-- the carried categories as „Rozłącz” does.
--
-- THE LIMIT OF THE MARKER (known trap 1, stated, not hidden). `finhub.pair_undo` is a setting any
-- session can make, so — unlike `finhub.pair_removal`, which is honoured only for the table owner —
-- a household member in a direct SQL session as `authenticated` can delete an AUTOMATIC pair
-- without leaving a break mark. What that buys them is nothing a member cannot already do: delete
-- the pair through „Rozłącz” (with the mark) and re-link it; the only difference is that the
-- automatic run may form the same pair again, which is what it does for any unpaired candidates. A
-- `manual` pair is never reachable by this path. Closing it fully would need an
-- `authenticated`-executable definer function, which the project forbids.
--
-- UNCHANGED (U4). Merchant memory, retro rows, the closed-month rules, the visibility check, the SP014
-- refusal and the rule that a pair is reverted only if its author is the caller. `undo_pick` still
-- accepts the old three-key prior state, and `pick_category` still answers with it.

-- ---------------------------------------------------------------------------
-- 1. Pair removals: the undo
-- ---------------------------------------------------------------------------

-- As in 20261025100000, with a third branch for `transaction_pairs_record_undo`.
create or replace function public.record_transaction_pair_break()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_previous text;
  v_source text;
begin
  -- A pair that goes because a transaction was deleted (cascade) is not a break.
  if (select count(*) from public.transactions as t where t.id in (old.debit_id, old.credit_id)) <> 2 then
    return old;
  end if;

  -- #141: a system removal (the hold carry, a hold's amount change, a stale expired hold). No break
  -- mark, no category clear; one entry per side, actor null, source `hold` inside `pair_hold`
  -- (which runs under `finhub.source = 'hold'`) and `app` otherwise.
  if tg_name = 'transaction_pairs_record_removal' then
    v_source := case when coalesce(current_setting('finhub.source', true), '') = 'hold' then 'hold' else 'app' end;
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values
      (null, 'transaction', old.debit_id::text, 'update', 'pair', to_jsonb(old.credit_id), null, v_source),
      (null, 'transaction', old.credit_id::text, 'update', 'pair', to_jsonb(old.debit_id), null, v_source);
    return old;
  end if;

  -- #171: the undo of a pick that formed the pair. Not „Rozłącz”: no break mark. The member's own
  -- act in the log, and the carried categories cleared, as the member path below does.
  if tg_name <> 'transaction_pairs_record_undo' then
    insert into public.transaction_pair_breaks (transaction_id, broken_at, broken_by)
    select x.id, now(), v_actor from (values (old.debit_id), (old.credit_id)) as x (id)
    on conflict (transaction_id) do update
      set broken_at = excluded.broken_at, broken_by = excluded.broken_by;
  end if;

  insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
  values
    (v_actor, 'transaction', old.debit_id::text, 'update', 'pair', to_jsonb(old.credit_id), null, 'manual'),
    (v_actor, 'transaction', old.credit_id::text, 'update', 'pair', to_jsonb(old.debit_id), null, 'manual');

  v_previous := current_setting('finhub.source', true);
  perform set_config('finhub.source', 'pair', true);
  update public.transactions as t
     set category_id = null, category_source = null
   where t.id in (old.debit_id, old.credit_id) and t.category_source = 'pair';
  perform set_config('finhub.source', coalesce(v_previous, ''), true);
  return old;
end;
$$;

revoke all on function public.record_transaction_pair_break() from public, anon, authenticated, service_role;

-- The member's „Rozłącz” trigger is narrowed (a delete under the undo marker is the undo's), and the
-- undo's is new. Same owner identity as 20261025100000: the table owner, for the removal trigger.
do $$
declare
  v_owner text := (
    select pg_catalog.pg_get_userbyid(c.relowner)
      from pg_catalog.pg_class as c
     where c.oid = 'public.transaction_pairs'::regclass
  );
begin
  drop trigger transaction_pairs_record_break on public.transaction_pairs;

  execute format($t$
    create trigger transaction_pairs_record_break
      before delete on public.transaction_pairs
      for each row
      when ((current_user is distinct from %L
             or coalesce(current_setting('finhub.pair_removal', true), '') is distinct from old.id::text)
            and (coalesce(current_setting('finhub.pair_undo', true), '') is distinct from old.id::text
                 or old.evidence = 'manual'))
      execute function public.record_transaction_pair_break()
  $t$, v_owner);

  execute format($t$
    create trigger transaction_pairs_record_undo
      before delete on public.transaction_pairs
      for each row
      when (coalesce(current_setting('finhub.pair_undo', true), '') = old.id::text
            and old.evidence <> 'manual'
            and not (current_user = %L
                     and coalesce(current_setting('finhub.pair_removal', true), '') = old.id::text))
      execute function public.record_transaction_pair_break()
  $t$, v_owner);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. pick_category: the partners its category was carried to
-- ---------------------------------------------------------------------------

-- As in 20261027120000, with the uncategorised pair partners of the plan's rows locked with the plan's
-- rows and, once they carry the pick's category, added to the prior state (U3).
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
  v_prior_carry jsonb;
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
        or t.id in (select case when pr.debit_id = pm.transaction_id then pr.credit_id else pr.debit_id end
                      from public.transaction_pair_members as pm
                      join public.transaction_pairs as pr on pr.id = pm.pair_id
                     where pm.transaction_id = any (v_transaction_ids))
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

  -- U3: the uncategorised partners of the plan's rows that are not themselves in the plan. If the
  -- write below gives them a category (the carry), they are restored with the pick's rows.
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'transactionId', t.id,
             'categoryId', t.category_id,
             'categorySource', t.category_source
           ) order by t.id), '[]'::jsonb)
    into v_prior_carry
    from public.transactions as t
   where t.category_id is null
     and not (t.id = any (v_transaction_ids))
     and (t.status = 'BOOK' or t.hold_state = 'pending')
     and t.id in (select case when pr.debit_id = pm.transaction_id then pr.credit_id else pr.debit_id end
                    from public.transaction_pair_members as pm
                    join public.transaction_pairs as pr on pr.id = pm.pair_id
                   where pm.transaction_id = any (v_transaction_ids));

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

  -- U3: of the partners read before the write, the ones the carry has categorised now (they had no
  -- category). A partner whose category the pick did not change (the same category picked again) is
  -- not carried to and is not recorded.
  select coalesce(jsonb_agg(c.value order by c.ordinality), '[]'::jsonb)
    into v_prior_carry
    from jsonb_array_elements(v_prior_carry) with ordinality as c
    join public.transactions as t on t.id = (c.value ->> 'transactionId')::uuid
   where t.category_id is not null;

  -- Cofnij restores them with the pick's own rows (D-4): `undo_pick` treats them as it treats a
  -- picked row. So are the partners the carry categorised (U3).
  v_prior_transactions := v_prior_transactions || v_prior_retro || v_prior_carry;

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


-- ---------------------------------------------------------------------------
-- 3. undo_pick
-- ---------------------------------------------------------------------------

-- undo_pick, as in 20261009100000, with three changes: a prior row's source may be 'pair' (U1); the
-- prior state may carry `formedPairs`, and each of those pairs that is still the pick's is dissolved
-- before the rows are restored, leaving no break mark (U2); the carried partners are rows of
-- `transactions` and need nothing here (U3).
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
  v_formed_pairs uuid[] := '{}';
  v_formed jsonb;
  v_restored integer;
  v_pair uuid;
  v_previous_undo text;
begin
  -- ---- shape --------------------------------------------------------------
  if jsonb_typeof(p_prior) is distinct from 'object' then
    raise exception 'undo_pick: the prior state must be a JSON object' using errcode = '22023';
  end if;
  if (select array_agg(k order by k collate "C") from jsonb_object_keys(p_prior) as k)
       not in (array['pairs', 'settings', 'transactions']::text[],
               array['formedPairs', 'pairs', 'settings', 'transactions']::text[]) then
    raise exception 'undo_pick: the prior state must have exactly the keys transactions, pairs and settings, and optionally formedPairs'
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
           and (v_item ->> 'categorySource') not in ('merchant', 'import', 'manual', 'pair')) then
      raise exception 'undo_pick: a transaction entry needs a uuid id, a category that is null or a uuid, and a source that is null, merchant, import, manual or pair'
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

  -- The pairs the pick formed (U2): an array of uuids, each once.
  v_formed := p_prior -> 'formedPairs';
  if v_formed is not null then
    if jsonb_typeof(v_formed) is distinct from 'array' then
      raise exception 'undo_pick: formedPairs must be an array' using errcode = '22023';
    end if;
    for v_item in select e.value from jsonb_array_elements(v_formed) as e loop
      if jsonb_typeof(v_item) is distinct from 'string' or (v_item #>> '{}') !~ c_uuid then
        raise exception 'undo_pick: a formed pair is a uuid' using errcode = '22023';
      end if;
      v_formed_pairs := v_formed_pairs || (v_item #>> '{}')::uuid;
    end loop;
    if cardinality(v_formed_pairs) <> (select count(distinct x) from unnest(v_formed_pairs) as x) then
      raise exception 'undo_pick: a formed pair appears twice' using errcode = '22023';
    end if;
  end if;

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

  -- A pair writer takes the advisory lock before it locks any row (`pair_hold`, the pair triggers,
  -- „Rozłącz”): so does the undo that is about to delete a pair.
  if cardinality(v_formed_pairs) > 0 then
    perform pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0));
  end if;

  -- ---- lock, then decide which pairs are still this pick's (D4) ----------
  -- Same order as pick_category: transactions, then pairs. Each statement of a
  -- READ COMMITTED function sees what the previous lock waited for.
  perform 1 from public.transactions as t
   where t.id = any (v_transaction_ids)
   order by t.id for update;

  -- A transaction split since the pick: the whole undo is refused, nothing is skipped.
  if exists (
    select 1 from public.transaction_split_parts as p where p.transaction_id = any (v_transaction_ids)
  ) then
    raise exception 'SP014: a transaction of the pick has been split since' using errcode = 'SP014';
  end if;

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

  -- ---- the pairs the pick formed (U2) -------------------------------------
  -- Dissolved first, so that restoring a row below carries nothing to a partner. Only a pair that
  -- still exists, is not a member's own („Połącz”) and has a side among the pick's rows; the
  -- marker makes the delete an undo rather than a „Rozłącz” (no break mark, section 1).
  if cardinality(v_formed_pairs) > 0 then
    v_previous_undo := current_setting('finhub.pair_undo', true);
    for v_pair in
      select p.id
        from public.transaction_pairs as p
       where p.id = any (v_formed_pairs)
         and p.evidence <> 'manual'
         and (p.debit_id = any (v_transaction_ids) or p.credit_id = any (v_transaction_ids))
       order by p.id
    loop
      perform set_config('finhub.pair_undo', v_pair::text, true);
      delete from public.transaction_pairs as p where p.id = v_pair;
    end loop;
    perform set_config('finhub.pair_undo', coalesce(v_previous_undo, ''), true);
  end if;

  -- ---- write, logged as the member's own act (AC51) ----------------------
  v_previous_source := current_setting('finhub.source', true);
  perform set_config('finhub.source', 'manual', true);

  -- Two statements, rows with a category first (R2-1). Restoring a row to a category fires
  -- `transactions_carry_category_to_partner`, which gives that category to a partner that has none
  -- when the statement ends. If a partner whose prior is „no category” were restored in the same
  -- statement it would already be empty at that moment and be carried into again. Restored after, it
  -- ends exactly at its prior state; and a restored row's own category is never changed by it.
  update public.transactions as t
     set category_id = w."categoryId",
         category_source = w."categorySource"
    from jsonb_to_recordset(v_transactions) as w("transactionId" uuid, "categoryId" uuid, "categorySource" text)
   where t.id = w."transactionId"
     and w."categoryId" is not null
     and (t.status = 'BOOK' or t.hold_state = 'pending');
  get diagnostics v_rows = row_count;
  v_restored := v_rows;

  update public.transactions as t
     set category_id = w."categoryId",
         category_source = w."categorySource"
    from jsonb_to_recordset(v_transactions) as w("transactionId" uuid, "categoryId" uuid, "categorySource" text)
   where t.id = w."transactionId"
     and w."categoryId" is null
     and (t.status = 'BOOK' or t.hold_state = 'pending');
  get diagnostics v_rows = row_count;
  v_restored := v_restored + v_rows;
  if v_restored <> cardinality(v_transaction_ids) then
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

revoke all on function public.undo_pick(jsonb) from public, anon;
grant execute on function public.undo_pick(jsonb) to authenticated;


-- ---------------------------------------------------------------------------
-- 4. apply_own_transfer_pairs: the pairs a call inserted (R2-2)
-- ---------------------------------------------------------------------------

-- Which pairs a pick's pairing call formed cannot be read as a difference between two snapshots: the
-- other member's run may form a pair between them. The call says so itself: `p_run` (default null, a
-- random id the caller makes for the call) is stamped on every pair this call inserts, in
-- `transaction_pairs.formed_run`, together with the caller's own id (`formed_run_by`, `auth.uid()`,
-- forced by the pair guard on every insert a member makes, so a caller cannot choose it). A pair another call inserted, or one that existed before, carries
-- another stamp; a caller that copied the run id of someone else still differs in the second part.
-- `own_transfer_pairs_formed_in_run` reads back the pairs of one run of the caller. The writer is the one of
-- 20261004160000, unchanged but for the new argument; it still returns how many pairs it formed, and
-- every existing caller (one argument) still works. The old signature is dropped: with a defaulted
-- second argument both would match a one-argument call.
alter table public.transaction_pairs add column formed_run uuid, add column formed_run_by uuid;

-- `formed_run_by` is forced by the pair guard, like `formed_at` and `formed_by`, so it is not a value a
-- member can write. `formed_by` itself cannot carry it: an automatic pair has none (check constraint).
-- As in 20261009100000, with one added line: for `authenticated`, whoever inserts a pair directly or
-- through a function, `formed_run_by` is the caller when the pair carries a run id and null
-- otherwise. `service_role` (the sync) is not a member and is not forced; it does not pass a run id.
create or replace function public.guard_transaction_pair()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_problem text;
begin
  perform pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0));
  v_problem := public.own_transfer_pair_problem(new.debit_id, new.credit_id, new.evidence);
  if v_problem is not null then
    if v_problem like 'PR003:%' then
      raise exception 'transaction_pairs: %', v_problem using errcode = 'PR003';
    end if;
    raise exception 'transaction_pairs: %', v_problem using errcode = '23514';
  end if;
  if current_user = 'authenticated' then
    new.formed_at := now();
    new.formed_by := case when new.evidence = 'manual' then auth.uid() end;
    new.formed_run_by := case when new.formed_run is not null then auth.uid() end;
  end if;
  return new;
end;
$$;

revoke all on function public.guard_transaction_pair() from public, anon, authenticated;

drop function public.apply_own_transfer_pairs(jsonb);

create function public.apply_own_transfer_pairs(p_pairs jsonb, p_run uuid default null)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_item jsonb;
  v_debit uuid;
  v_credit uuid;
  v_evidence text;
  v_pair uuid;
  v_formed integer := 0;
  v_settings public.pairing_settings;
begin
  -- `service_role` cannot execute the membership predicate, so it is asked only of the others.
  if current_user <> 'service_role' then
    if not public.is_household_member() then
      raise exception 'not a household member' using errcode = '42501';
    end if;
  end if;

  select * into v_settings from public.pairing_settings;
  if not coalesce(v_settings.enabled, false) or v_settings.window_days is null then
    raise exception 'PR001: pairing is off' using errcode = 'PR001';
  end if;

  if p_pairs is null or jsonb_typeof(p_pairs) <> 'array' then
    raise exception 'PR002: p_pairs must be an array' using errcode = 'PR002';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0));

  for v_item in select e from jsonb_array_elements(p_pairs) as e loop
    if jsonb_typeof(v_item) <> 'object'
       or v_item ->> 'debitId' is null
       or v_item ->> 'creditId' is null
       or coalesce(v_item ->> 'evidence', '') not in ('number', 'category') then
      raise exception 'PR002: malformed pair' using errcode = 'PR002';
    end if;
    v_debit := (v_item ->> 'debitId')::uuid;
    v_credit := (v_item ->> 'creditId')::uuid;
    v_evidence := v_item ->> 'evidence';

    if public.own_transfer_pair_problem(v_debit, v_credit, v_evidence) is not null then
      continue;
    end if;

    -- The whole pair or nothing: a failure of either insert leaves neither.
    begin
      insert into public.transaction_pairs (debit_id, credit_id, evidence, formed_run, formed_run_by)
      values (v_debit, v_credit, v_evidence, p_run, case when p_run is null then null else auth.uid() end)
      returning id into v_pair;
      insert into public.transaction_pair_members (transaction_id, pair_id)
      select x.id, v_pair from (values (v_debit), (v_credit)) as x (id) order by x.id;
      v_formed := v_formed + 1;
    exception when unique_violation then
      null;
    end;
  end loop;

  return v_formed;
end;
$$;

revoke all on function public.apply_own_transfer_pairs(jsonb, uuid) from public, anon;
grant execute on function public.apply_own_transfer_pairs(jsonb, uuid) to authenticated, service_role;

-- The pairs the caller's own call `p_run` inserted (and not those of any other call that was given the
-- same id): the caller's session is part of the match. `security invoker`: RLS applies, as to any read
-- of `transaction_pairs`. Ordered by pair id, so a caller can page through it (PostgREST answers at
-- most 1000 rows).
create function public.own_transfer_pairs_formed_in_run(p_run uuid)
returns table (pair_id uuid, debit_id uuid, credit_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  select p.id, p.debit_id, p.credit_id
    from public.transaction_pairs as p
   where p_run is not null
     and auth.uid() is not null
     and p.formed_run = p_run
     and p.formed_run_by = auth.uid()
   order by p.id;
$$;

revoke all on function public.own_transfer_pairs_formed_in_run(uuid) from public, anon, service_role;
grant execute on function public.own_transfer_pairs_formed_in_run(uuid) to authenticated;
