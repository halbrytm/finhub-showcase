-- #145 round 2, W6 (brief .ai/review/outside-totals-145-impl.md; verdict
-- tests/outside-totals-145/verification.md, finding 3): a row whose category counts in no total
-- (`categories.counts_in_totals = false`, 20261025130000 — „Wypłata gotówki”) is never a side of an
-- own-transfer pair, by any evidence (`number`, `category`, `manual`) and by every path: the
-- automatic run (`apply_own_transfer_pairs`), „Połącz” (`link_own_transfer_pair`) and a direct insert
-- (the guard), because all three reach `own_transfer_pair_problem`. Round 1 left pairing alone on the
-- reasoning that it reads only `is_own_transfer`; counterparty-number evidence and „Połącz” did not
-- need that flag, so a withdrawal naming the other household account still paired.
--
-- The pure planner asks the same question (`_shared/pairs/match.ts` `isOutsideTotalsCategory`, used
-- by `planOwnTransferPairs`, `candidates.ts` and `gaps.ts`); THE TWO MUST CHANGE TOGETHER. The readers
-- mark such a row from the categories they read beside it (`_shared/pairs/run.ts` `toCandidates`).
--
-- Sections:
--   1. `own_transfer_pair_problem`: the body of 20261025100000 §1 verbatim, plus one test after the
--      split refusal — 'a row counts in no total' when either side's category has
--      `counts_in_totals = false`;
--   2. `link_own_transfer_pair`: the body of 20261025100000 §2 verbatim, plus one case mapping that
--      reason to PR016.
--
-- The category is read through the caller's own role (the function stays SECURITY INVOKER): a
-- household member and `service_role` both see every category, and nobody else reaches the pair
-- tables. An uncategorised row counts in totals and is unaffected.
--
-- NOT HERE: a pair that already exists is not removed, and re-categorising a paired row into such a
-- category is not refused: the guard is on forming a pair. Whether a stored pair holds such a row is
-- for /cto to check on production before deploying. Gaps need nothing in the database: they are
-- computed in TypeScript (`_shared/pairs/gaps.ts`).
--
-- ERROR CODES. New: PR016 (`link_own_transfer_pair`) a row's category counts in no total. Every other
-- code of 20261005100000, 20261009100000 and 20261025100000 stands.
-- DEPLOY: apply with (after) 20261025130000, before deploying the app and the sync.

-- ---------------------------------------------------------------------------
-- 1. A row whose category counts in no total is never a side of a pair (#145 W6)
-- ---------------------------------------------------------------------------

-- As in 20261025100000, with one change: after the split refusal, a row whose category has
-- `counts_in_totals = false` answers 'a row counts in no total'.
create or replace function public.own_transfer_pair_problem(p_debit uuid, p_credit uuid, p_evidence text)
returns text
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  d public.transactions;
  c public.transactions;
  s public.pairing_settings;
  d_own text;
  c_own text;
  d_cp text;
  c_cp text;
  v_number boolean;
begin
  select * into d from public.transactions as t where t.id = p_debit;
  select * into c from public.transactions as t where t.id = p_credit;
  if d.id is null or c.id is null then return 'unknown transaction'; end if;
  -- #141 (AC43, AC25 amended): a booked row, or a card hold that is still pending. An expired or
  -- paired hold is invisible everywhere and never a side of a new pair.
  if not (d.status = 'BOOK' or (d.status = 'HOLD' and d.hold_state = 'pending'))
     or not (c.status = 'BOOK' or (c.status = 'HOLD' and c.hold_state = 'pending')) then
    return 'a row is neither booked nor a pending hold';
  end if;
  if d.account_id is null or c.account_id is null then return 'both rows must be on an account'; end if;
  if d.account_id = c.account_id then return 'the rows are on the same account'; end if;
  if d.direction <> 'DBIT' or c.direction <> 'CRDT' then return 'opposite directions, debit first'; end if;
  if d.amount_minor <> c.amount_minor or d.currency <> c.currency then
    return 'amount or currency differ';
  end if;
  if exists (
    select 1 from public.transaction_pair_members as m where m.transaction_id in (p_debit, p_credit)
  ) then
    return 'already paired';
  end if;
  -- AC3: a split transaction is never a side of a pair (either side, any evidence).
  if exists (
    select 1 from public.transaction_split_parts as p where p.transaction_id in (p_debit, p_credit)
  ) then
    return 'a row is split';
  end if;
  -- #145 W6: a row whose category counts in no total („Wypłata gotówki”) is never a side of a pair
  -- (either side, any evidence). `_shared/pairs/match.ts` `isOutsideTotalsCategory` asks the same.
  if exists (
    select 1 from public.categories as k
     where k.id in (d.category_id, c.category_id) and not k.counts_in_totals
  ) then
    return 'a row counts in no total';
  end if;
  select * into s from public.pairing_settings;
  if p_evidence <> 'manual' then
    if not coalesce(s.enabled, false) or s.window_days is null then return 'pairing is off'; end if;
    if exists (
      select 1 from public.transaction_pair_breaks as b where b.transaction_id in (p_debit, p_credit)
    ) then
      return 'broken by a member';
    end if;
  elsif s.window_days is null then
    -- A manual pair skips the switch but not the window; with no window there is nothing to hold it to.
    return 'PR003: the pairing window is not set';
  end if;
  if d.transaction_date_resolved < date '2026-01-01' or c.transaction_date_resolved < date '2026-01-01' then
    return 'resolved before 2026-01-01';
  end if;
  if abs(d.transaction_date_resolved - c.transaction_date_resolved) > s.window_days then
    return 'outside the pairing window';
  end if;

  if p_evidence <> 'manual' then
    -- The evidence rule of spec 4.5 (AC22, AC23), enforced here and planned in
    -- `_shared/pairs/match.ts`: THE TWO MUST CHANGE TOGETHER.
    select a.own_number into d_own from public.accounts as a where a.id = d.account_id;
    select a.own_number into c_own from public.accounts as a where a.id = c.account_id;
    d_cp := nullif(btrim(d.counterparty_number), '');
    c_cp := nullif(btrim(c.counterparty_number), '');
    -- A counterparty number restricts its row to the one account it names.
    if d_cp is not null and d_cp is distinct from c_own then return 'a counterparty number names another account'; end if;
    if c_cp is not null and c_cp is distinct from d_own then return 'a counterparty number names another account'; end if;
    v_number := d_cp is not null or c_cp is not null;
    if p_evidence = 'number' then
      if not v_number then return 'no counterparty number evidence'; end if;
    else
      -- `category`: no number on either side, an own-transfer category on both (S12). The label
      -- must be the evidence that holds, so a pair with a matching number is not labelled `category`.
      if v_number then return 'category evidence needs no counterparty number'; end if;
      if not exists (select 1 from public.categories as k where k.id = d.category_id and k.active and k.is_own_transfer)
         or not exists (select 1 from public.categories as k where k.id = c.category_id and k.active and k.is_own_transfer) then
        return 'category evidence needs an own-transfer category on both sides';
      end if;
    end if;
  end if;
  return null;
end;
$$;

revoke all on function public.own_transfer_pair_problem(uuid, uuid, text) from public, anon;
grant execute on function public.own_transfer_pair_problem(uuid, uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. „Połącz” refuses such a row with PR016 (#145 W6)
-- ---------------------------------------------------------------------------

-- As in 20261025100000, with one change: the reason of section 1 raises PR016.
create or replace function public.link_own_transfer_pair(p_transaction_id uuid, p_other_id uuid)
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
      when v_problem = 'a row is split' then
        raise exception 'PR015: a split transaction cannot be paired' using errcode = 'PR015';
      when v_problem = 'a row counts in no total' then
        raise exception 'PR016: a row''s category counts in no total' using errcode = 'PR016';
      when v_problem = 'a row is neither booked nor a pending hold' then
        raise exception 'PR007: a row is neither booked nor a pending hold' using errcode = 'PR007';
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
