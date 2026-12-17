-- Sosna 9 (.ai/specs/2026-10-03-sosna-upload-and-own-transfer-pairs.md 4.5, board #85, epic #73):
-- "Połącz" and "Rozłącz" in the database. Satisfies AC32 (unlink), AC33 (link, the write side),
-- AC25 (a broken pair is never re-paired automatically), AC41 and AC42 (logged, one entry per
-- side), S13 and S16. The candidate rule and the "looks like an own transfer" rule are pure
-- TypeScript: `_shared/pairs/candidates.ts`. NOT here: the screen (#86), any change to
-- `apply_own_transfer_pairs`, the automatic rule or the switch.
--
-- No new authenticated-executable `security definer` function: both public functions are
-- `security invoker`. The one definer function is a trigger function, revoked from every
-- application role, like `log_transaction_pair_formed`.
--
-- link_own_transfer_pair(p_transaction_id uuid, p_other_id uuid) returns uuid (the pair id)
--   Forms a `manual` pair (formed_by = auth.uid(), set by the guard), debit and credit ordered
--   by the function. Logged by the existing trigger: one entry per side, source `manual`, actor
--   the member. All of it is checked again by `own_transfer_pair_problem` (window, 2026 floor,
--   amount, currency, directions, accounts, unpaired). It may link rows a member broke (AC33).
--   Serialised with the automatic writer by the same advisory lock.
--
-- break_own_transfer_pair(p_transaction_id uuid) returns jsonb
--   { "debitId", "creditId", "clearedTransactionIds": [uuid] }. Takes either side.
--   Deletes the pair (its members go with it). A BEFORE DELETE trigger does the rest, so a
--   direct delete by a member does the same: it records the break for both sides
--   (`transaction_pair_breaks`, upserted), sets category NULL and category_source NULL on every
--   side whose category_source is `pair` (a category the member set, or a merchant one, stays),
--   and logs. Log entries: per side `field = 'pair'`, old value the partner's id, new value
--   null, source `manual`, actor the member; and per cleared category the ordinary
--   `category_id` entry (old = the carried category, new = null) with source `pair`
--   (finhub.source = 'pair' is set around the update, as the carry does). A pair removed because
--   one of its transactions was deleted (cascade) is not a break and writes nothing.
--
-- UNDO (S16): "Cofnij" of a break is link_own_transfer_pair of the same two rows. That restores
--   the carried category when the other side still has its category: the member insert fires
--   `carry_category_on_pair`, which gives a categorised side's category to an uncategorised one
--   (source `pair`, logged `pair`). The break mark stays (a manual pair ignores it, and the rows
--   are paired, so automatic pairing never sees them). If the origin side's category changed
--   meanwhile, the carry gives what it holds now, or nothing; the clearedTransactionIds say which
--   rows had a carried category.
--
-- ERROR CODES. Both: 42501 not a household member; PR004 an id is null (or, for link, the two
-- ids are equal); PR005 unknown transaction (or not visible). link: PR003 the window is not set
-- (from `own_transfer_pair_problem`); PR006 a row is already paired (also the race loser);
-- PR007 a row is not booked; PR008 a row has no account; PR009 same account; PR010 same
-- direction; PR011 amount or currency differ; PR012 a row resolved before 2026-01-01; PR013
-- outside the window. break: PR014 the row is not in a pair. 22P02 for a malformed uuid.

-- A member may delete a pair (the break function runs with the caller's own rights). Nothing
-- else about the tables changes; members and breaks have no delete or write grant.
create policy transaction_pairs_delete on public.transaction_pairs
  for delete to authenticated using (public.is_household_member());
grant delete on table public.transaction_pairs to authenticated;

-- ---------------------------------------------------------------------------
-- The break, as a trigger so that a direct delete cannot skip it
-- ---------------------------------------------------------------------------

create function public.record_transaction_pair_break()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_previous text;
begin
  -- A pair that goes because a transaction was deleted (cascade) is not a break.
  if (select count(*) from public.transactions as t where t.id in (old.debit_id, old.credit_id)) <> 2 then
    return old;
  end if;

  insert into public.transaction_pair_breaks (transaction_id, broken_at, broken_by)
  select x.id, now(), v_actor from (values (old.debit_id), (old.credit_id)) as x (id)
  on conflict (transaction_id) do update
    set broken_at = excluded.broken_at, broken_by = excluded.broken_by;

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

revoke all on function public.record_transaction_pair_break() from public, anon, authenticated;

create trigger transaction_pairs_record_break
  before delete on public.transaction_pairs
  for each row execute function public.record_transaction_pair_break();

-- ---------------------------------------------------------------------------
-- link_own_transfer_pair
-- ---------------------------------------------------------------------------

create function public.link_own_transfer_pair(p_transaction_id uuid, p_other_id uuid)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  a public.transactions;
  b public.transactions;
  v_debit uuid;
  v_credit uuid;
  v_problem text;
  v_pair uuid;
begin
  if not public.is_household_member() then
    raise exception 'not a household member' using errcode = '42501';
  end if;
  if p_transaction_id is null or p_other_id is null or p_transaction_id = p_other_id then
    raise exception 'PR004: two different transactions are needed' using errcode = 'PR004';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0));

  select * into a from public.transactions as t where t.id = p_transaction_id;
  select * into b from public.transactions as t where t.id = p_other_id;
  if a.id is null or b.id is null then
    raise exception 'PR005: unknown transaction' using errcode = 'PR005';
  end if;

  if a.direction = 'CRDT' and b.direction = 'DBIT' then
    v_debit := b.id; v_credit := a.id;
  else
    v_debit := a.id; v_credit := b.id;
  end if;

  v_problem := public.own_transfer_pair_problem(v_debit, v_credit, 'manual');
  if v_problem is not null then
    case
      when v_problem like 'PR003:%' then
        raise exception '%', v_problem using errcode = 'PR003';
      when v_problem = 'already paired' then
        raise exception 'PR006: a row is already paired' using errcode = 'PR006';
      when v_problem = 'both rows must be booked' then
        raise exception 'PR007: both rows must be booked' using errcode = 'PR007';
      when v_problem = 'both rows must be on an account' then
        raise exception 'PR008: both rows must be on an account' using errcode = 'PR008';
      when v_problem = 'the rows are on the same account' then
        raise exception 'PR009: the rows are on the same account' using errcode = 'PR009';
      when v_problem = 'opposite directions, debit first' then
        raise exception 'PR010: the rows must have opposite directions' using errcode = 'PR010';
      when v_problem = 'amount or currency differ' then
        raise exception 'PR011: amount or currency differ' using errcode = 'PR011';
      when v_problem = 'resolved before 2026-01-01' then
        raise exception 'PR012: a row resolved before 2026-01-01' using errcode = 'PR012';
      when v_problem = 'outside the pairing window' then
        raise exception 'PR013: outside the pairing window' using errcode = 'PR013';
      else
        raise exception 'PR005: unknown transaction' using errcode = 'PR005';
    end case;
  end if;

  begin
    insert into public.transaction_pairs (debit_id, credit_id, evidence, formed_by)
    values (v_debit, v_credit, 'manual', auth.uid())
    returning id into v_pair;
    insert into public.transaction_pair_members (transaction_id, pair_id)
    select x.id, v_pair from (values (v_debit), (v_credit)) as x (id) order by x.id;
  exception when unique_violation then
    raise exception 'PR006: a row is already paired' using errcode = 'PR006';
  end;

  return v_pair;
end;
$$;

revoke all on function public.link_own_transfer_pair(uuid, uuid) from public, anon;
grant execute on function public.link_own_transfer_pair(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- break_own_transfer_pair
-- ---------------------------------------------------------------------------

create function public.break_own_transfer_pair(p_transaction_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_pair public.transaction_pairs;
  v_cleared uuid[];
  v_deleted integer;
begin
  if not public.is_household_member() then
    raise exception 'not a household member' using errcode = '42501';
  end if;
  if p_transaction_id is null then
    raise exception 'PR004: a transaction is needed' using errcode = 'PR004';
  end if;
  if not exists (select 1 from public.transactions as t where t.id = p_transaction_id) then
    raise exception 'PR005: unknown transaction' using errcode = 'PR005';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0));

  select p.* into v_pair
    from public.transaction_pair_members as m
    join public.transaction_pairs as p on p.id = m.pair_id
   where m.transaction_id = p_transaction_id;
  if v_pair.id is null then
    raise exception 'PR014: the transaction is not in a pair' using errcode = 'PR014';
  end if;

  v_cleared := array(
    select t.id from public.transactions as t
     where t.id in (v_pair.debit_id, v_pair.credit_id) and t.category_source = 'pair'
     order by t.id
  );

  -- The trigger records the break, the log and the cleared carry.
  delete from public.transaction_pairs as p where p.id = v_pair.id;
  get diagnostics v_deleted = row_count;
  if v_deleted <> 1 then
    raise exception 'PR014: the transaction is not in a pair' using errcode = 'PR014';
  end if;

  return jsonb_build_object(
    'debitId', v_pair.debit_id,
    'creditId', v_pair.credit_id,
    'clearedTransactionIds', to_jsonb(v_cleared)
  );
end;
$$;

revoke all on function public.break_own_transfer_pair(uuid) from public, anon;
grant execute on function public.break_own_transfer_pair(uuid) to authenticated;
