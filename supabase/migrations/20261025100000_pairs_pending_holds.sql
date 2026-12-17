-- #141 (.ai/specs/2026-10-03-sosna-upload-and-own-transfer-pairs.md §4.5 as amended 2026-10-24,
-- „A pair with a pending side", and §4.6; board #141, epic #73; brief .ai/review/pairs-holds-141-impl.md):
-- own-transfer pairs with a pending card hold, in the database. Satisfies at the database AC43 (a
-- pending hold is a candidate on the same terms as a booked row), AC44 (the write side of „Połącz"
-- and „Rozłącz" on a pending hold), AC45 (the pair moves to the booked row on the hold carry), AC46
-- (removed instead when the booked amount differs), AC47 as refined (removed once the hold is past the
-- expired-hold window), AC48 (the "unpaired by a member" mark moves to the booked row) and AC25 as
-- amended; keeps AC21-AC24, AC26-AC34, AC41 and AC42. AC49 needs nothing here: every total excludes a
-- pair by membership whatever the row's status (`_shared/month/net.ts` `isOutsideTotals`,
-- `src/lib/transakcje/data.ts` `paired`). The pure candidate rule and the readers are TypeScript
-- (`_shared/pairs/match.ts`, `candidates.ts`, `run.ts`; `src/lib/pairs/`).
--
-- NOT HERE: any screen or copy (frames T3-T6 apply; a pending row keeps its hourglass); gaps, which
-- stay booked-only (spec §4.6, amended: a pending hold is never a gap; `_shared/pairs/gaps.ts`); any
-- change to the B1-B4b budget migrations other than `budget_drop_stale_hold_marks` (brief point 7).
-- DEPLOY: ships with B3a/B3b on `budget-db`; apply the migrations BEFORE deploying the sync and the app.
--
-- Sections, in this order:
--   1. `own_transfer_pair_problem`: a pending hold is a candidate; PR007's reason reworded;
--   2. `link_own_transfer_pair`: PR007 reworded, nothing else;
--   3. a system removal is not a member's „Rozłącz": `record_transaction_pair_break` gains a system
--      branch, and its trigger is split in two, chosen by WHEN;
--   4. `pair_hold`: the pair moves (or is removed) on the hold carry, and the break mark moves;
--   5. a paired hold whose amount or currency changes on a fetch loses its pair;
--   6. `budget_drop_stale_hold_marks`: a hold past the expired-hold window loses its pair;
--   7. the owner assertion every owner-identity WHEN above relies on.
--
-- CANDIDATES (AC43, AC25 amended). `status = 'BOOK'`, or `status = 'HOLD' and hold_state =
-- 'pending'`, the visibility rule (`src/lib/transakcje/visibility.ts`). An expired or paired hold is
-- invisible everywhere and never a candidate, by either pairing path (the automatic run, „Połącz")
-- or a direct insert, because all three reach `own_transfer_pair_problem`. Everything else about a
-- pair is unchanged: the split refusal, PR015, the guard's advisory lock (`guard_transaction_pair` is
-- not replaced; its body of 20261009100000 stands), the evidence rule. THE EVIDENCE RULE HERE AND
-- `_shared/pairs/match.ts` STILL MUST CHANGE TOGETHER.
--
-- SYSTEM REMOVALS (brief point 4, the reviewer's H1). Three things remove a pair that no member
-- unpaired: `pair_hold` when the pair cannot move (AC46), the amount-change trigger (section 5) and
-- the stale-hold drop (AC47). None of them is „Rozłącz": no "unpaired by a member" mark is written
-- (both sides are candidates again, AC46/AC47), no category the pair carried is cleared, and the log
-- says who did it: one `activity_log` entry per side, entity `transaction`, field `pair`, old value
-- the partner's id, new value null, actor null, source `hold` (inside `pair_hold`) or `app` (the
-- other two). A system remover sets the transaction-local marker `finhub.pair_removal` to the pair's
-- id around its delete and puts it back afterwards. The two BEFORE DELETE triggers on
-- `transaction_pairs` are chosen by WHEN, evaluated in the deleting statement's own role:
--   transaction_pairs_record_removal  current_user is the table owner AND the marker names the pair;
--   transaction_pairs_record_break    every other delete (unchanged behaviour: the break mark, the
--                                     `manual` log with `auth.uid()`, the carried category cleared).
-- An application role is never the table owner, so an `authenticated` SQL session that sets the
-- marker itself and deletes a pair still takes the member path and records a break (known trap 1:
-- a marker is no boundary; the owner identity of a revoked definer function is). Both triggers run
-- the one function `record_transaction_pair_break`, which branches on TG_NAME. A pair that goes
-- because one of its transactions was deleted (cascade) still writes nothing, on either path.
--
-- THE MOVE (AC45, AC46, brief point 5), inside `pair_hold`, after the carry-switch block (the booked
-- row's switch-carried category and date are in place) and before the budget-mark block, outside the
-- switch. H is the hold, R its partner (R may itself be a hold; no special case), B the booked row.
-- The pair moves only if B is in no pair, B is not split, B's direction is H's, and B's amount and
-- currency are R's; otherwise it is removed by the system path, logged `hold`. A move updates
-- `transaction_pairs` (`debit_id` or `credit_id`, whichever was H) and the member row together,
-- keeping the pair's id, evidence, formed_by and formed_at, then writes the two `activity_log`
-- entries itself (no trigger logs an UPDATE of the pair tables): B old null -> new R, and R old H ->
-- new B, field `pair`, source `hold`, actor null. Then AC29 between B and R: if exactly one has a
-- category, it carries to the other under `finhub.source = 'pair'` (put back to `hold` afterwards),
-- never overwriting — the UPDATE fires no `carry_category_on_pair`, and with the carry switch off
-- nothing else would give B a category. The pairing window is NOT re-checked after a move: with the
-- switch on B takes the hold's date; with it off B keeps its own booking date, and the pair stands
-- whatever the distance (the members' or the pairing's decision about the money, spec §4.5).
-- AC48: an "unpaired by a member" mark on H moves to B, or is dropped when B already has one
-- (insert-on-conflict-do-nothing, then delete: a concurrent break of B never makes this raise). The
-- mark moves whether or not H is still in a pair (a member may have relinked after a break).
-- Nothing in the block raises: every write is chosen under the locks below, and a pair a member
-- deleted meanwhile (a direct delete does not take the advisory lock) is noticed by the UPDATE's
-- row count and skipped.
--
-- A HOLD RE-SENT AS BOOK (`maintain_hold_state`, 20261001130000 §3 (a)) keeps its pair: it is now a
-- booked row, and a booked row is a candidate and a pair side like any other.
--
-- AN EXPIRED HOLD (AC47 as refined). A paired hold that expires keeps its pair while it can still
-- pair with its booking: `pair_hold` accepts an `expired` hold, and the move above applies to it.
-- `budget_drop_stale_hold_marks` — the moment B3b drops budget marks on such a hold, called by the
-- sync after every run while `holdsEnabled` — now also removes the pair of every expired hold
-- purchased strictly before its argument (`holdPairingWindows(now).expiredHoldsFrom`, the hold
-- matcher's 7 days), by the system path, logged `app`. Its return value is unchanged: the number
-- of budget marks it dropped (pairs are not counted).
--
-- AMOUNT OR CURRENCY CHANGE (brief point 6). AC2 lets a fetch change a hold's amount: the sync's
-- upsert rewrites `amount_minor` and `currency`. A revoked definer trigger
-- (`transactions_pair_hold_amount_change`, AFTER UPDATE OF amount_minor, currency, WHEN the row was
-- a HOLD before the update and either value really changed) removes the hold's pair by the system
-- path, logged `app`, as `drop_split_on_amount_change` does for splits. It keys on the OLD status,
-- so a hold re-sent as BOOK with a different amount loses its pair too (its two sides would no
-- longer match); a re-send with the same amount keeps it (above).
--
-- LOCKS (brief point 8). Every pair writer takes `pg_advisory_xact_lock(hashtextextended(
-- 'apply_own_transfer_pairs', 0))` first and reads the pair tables after it: `apply_own_transfer_pairs`,
-- `link_own_transfer_pair`, `break_own_transfer_pair`, the guard on a direct insert (all unchanged),
-- `pair_hold` (already first, before its two row locks), the amount-change trigger and the stale drop
-- (both before reading members). Order in `pair_hold`: advisory lock -> H and B `for update` in id
-- order -> the pair and member rows (UPDATE or DELETE) -> R's row only if the AC29 carry writes it.
-- ACCEPTED DEADLOCKS (PostgreSQL detects them and aborts one side; the loser is retried by the next
-- run): (a) the sync's upsert holds a hold's row lock when the amount-change trigger asks for the
-- advisory lock, while another transaction that holds the advisory lock (`pair_hold`, `save_split`)
-- wants that same row — the upsert then fails its page, which the next run stores again; (b) a
-- member's direct DELETE of a pair (which takes no advisory lock) locks the pair row, then its break
-- trigger clears a carried category on the hold's row, while a `pair_hold` holding that row waits to
-- move that very pair; (c) the AC29 carry locks R last, so an upsert changing R's own amount (R a
-- hold, case a) can meet it the other way round. Each needs two writers on the same rows in the same
-- instant.
--
-- ACCEPTED, NOT BUILT (brief point 10). A hold and its own unmatched booked twin (same account, same
-- amount and direction) can both be candidates while `pair_hold` skipped them for ambiguity. With
-- one partner R the planner's component has two debits and one credit and pairs nothing (AC24).
-- With two equal partners the 2x2 rule may pair the hold with one and the twin with the other; the
-- next `pair_hold` of that hold onto that twin then finds B already paired and removes the hold's
-- pair (logged `hold`), and the freed partner pairs again on a later run if it still fits.
--
-- PAIRING SWITCH (AC34): automatic pairing still runs only when switched on; „Połącz" works either way.
--
-- ERROR CODES. None new. PR007 (`link_own_transfer_pair`) is reworded: a row is neither booked nor a
-- pending hold (an expired or paired hold). Every other code of 20261005100000 and 20261009100000
-- stands (42501, PR003-PR015, 22P02). `pair_hold`'s own codes are unchanged (22023); the move and
-- the removals raise nothing of their own.

-- ---------------------------------------------------------------------------
-- 1. A pending hold is a candidate (AC43, AC25 amended)
-- ---------------------------------------------------------------------------

-- As in 20261009100000, with one change: the booked-only test admits a pending hold, and its
-- reason reads 'a row is neither booked nor a pending hold'.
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
-- 2. „Połącz" on a pending hold (AC44): PR007 reworded
-- ---------------------------------------------------------------------------

-- As in 20261009100000, with one change: PR007 answers the reworded reason of section 1.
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

-- ---------------------------------------------------------------------------
-- 3. A system removal is not a member's „Rozłącz" (brief point 4)
-- ---------------------------------------------------------------------------

-- As in 20261005100000 for the member path, unchanged. New: the system path, reached only through
-- the trigger `transaction_pairs_record_removal` (TG_NAME), whose WHEN admits only the table owner
-- with `finhub.pair_removal` naming the pair (section 7 creates both triggers).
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

revoke all on function public.record_transaction_pair_break() from public, anon, authenticated, service_role;

-- The two triggers are created in section 7, once the owner is known.
drop trigger transaction_pairs_record_break on public.transaction_pairs;

-- ---------------------------------------------------------------------------
-- 4. The hold carry moves the pair (AC45, AC46, AC48)
-- ---------------------------------------------------------------------------

-- B3b's body (20261024120000) copied verbatim; added: the #141 declarations and the #141 block
-- between the carry-switch block and the budget-mark block. Nothing else moves.

create or replace function public.pair_hold(hold_id uuid, booked_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hold public.transactions;
  v_booked public.transactions;
  v_previous_source text;
  v_previous_marker text;
  v_carry boolean;
  v_category uuid;
  v_category_source text;
  v_excluded boolean;
  v_date date;
  v_hold_comment public.transaction_comments;
  v_booked_comment public.transaction_comments;
  v_room integer;
  v_appended text;
  -- The split (Podział 5).
  v_hold_parts_sum numeric;
  v_booked_split boolean;
  v_booked_paired boolean;
  v_move_parts boolean;
  -- B3b: one mark at a time; nondeferrable piece keys and cross-table exclusion.
  v_mark record;
  v_target_part uuid;
  v_target_marked boolean;
  -- #141: the own-transfer pair (H the hold, R its partner, B the booked row).
  v_pair public.transaction_pairs;
  v_partner public.transactions;
  v_booked_now public.transactions;
  v_pair_rows integer;
  v_previous_removal text;
  -- LF, U+2014, " z blokady:", LF (spec section 4.1).
  v_marker constant text := E'\n' || chr(8212) || ' z blokady:' || E'\n';
begin
  if hold_id is null or booked_id is null or hold_id = booked_id then
    raise exception 'pair_hold: two different transaction ids are required'
      using errcode = '22023';
  end if;

  -- The pairing lock before the row locks, the order `save_split` (apply_split_save_request) and
  -- both pairing writers use: a split save racing this call either commits first (its parts are
  -- read below and carried) or waits and then finds the hold `paired` (SP002). The reverse order
  -- would deadlock against the save. Split spec §6a.4: a row never ends paired and split.
  perform pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0));

  perform 1
    from public.transactions as t
   where t.id in (hold_id, booked_id)
   order by t.id
     for update;

  select * into v_hold from public.transactions as t where t.id = hold_id;
  select * into v_booked from public.transactions as t where t.id = booked_id;

  if v_hold.id is null or v_hold.status <> 'HOLD' then
    raise exception 'pair_hold: % is not a hold', hold_id using errcode = '22023';
  end if;
  if v_booked.id is null or v_booked.status <> 'BOOK' or v_booked.origin <> 'bank' then
    raise exception 'pair_hold: % is not a booked bank row', booked_id using errcode = '22023';
  end if;
  if v_hold.account_id is distinct from v_booked.account_id then
    raise exception 'pair_hold: the hold and the booked row are on different accounts'
      using errcode = '22023';
  end if;

  if v_hold.hold_state = 'paired' then
    if v_hold.paired_with = booked_id then
      return;
    end if;
    raise exception 'pair_hold: % is already paired with another row', hold_id
      using errcode = '22023';
  end if;

  v_previous_source := current_setting('finhub.source', true);
  v_previous_marker := current_setting('finhub.pair_hold', true);
  perform set_config('finhub.source', 'hold', true);
  perform set_config('finhub.pair_hold', hold_id::text, true);

  update public.transactions as t
     set hold_state = 'paired',
         paired_with = booked_id
   where t.id = hold_id;

  -- The carries (steps 2.2 and 2.4, and the split), only while the switch is on. The booked
  -- row is written under the same `finhub.source = 'hold'`, with the marker now
  -- naming the booked row so the date pin lets this one write through.
  select s.carry into v_carry from private.carry_settings as s;
  if coalesce(v_carry, false) then
    -- The split (Podział 5). Read under both locks, so no save can add or remove a part on
    -- either row until this transaction ends.
    select sum(p.amount_minor) into v_hold_parts_sum
      from public.transaction_split_parts as p
     where p.transaction_id = hold_id;
    v_booked_split := exists (
      select 1 from public.transaction_split_parts as p where p.transaction_id = booked_id
    );
    v_booked_paired := exists (
      select 1 from public.transaction_pair_members as m where m.transaction_id = booked_id
    );
    -- The split moves only onto a booked row that has no category of a member's own (manual) and
    -- no split of its own (AC35), is not a side of an own-transfer pair (a row never ends paired
    -- and split, §6a.4), and is in the hold's currency (a part's amount is in its transaction's
    -- currency). Anything else: the parts stay on the hidden hold and nothing here raises.
    v_move_parts := v_hold_parts_sum is not null
                    and v_hold.category_id is not null
                    and v_booked.category_source is distinct from 'manual'
                    and not v_booked_split
                    and not v_booked_paired
                    and v_hold.currency = v_booked.currency;

    -- A human category (category_source = 'manual', the only value a pick
    -- writes; sync AC14) is never replaced; an uncategorised hold carries
    -- no category at all. A booked row with its own split keeps its category
    -- whatever its source (AC28: SP013 would refuse the change, and the carry
    -- must never raise).
    if v_hold.category_id is not null
       and v_booked.category_source is distinct from 'manual'
       and not v_booked_split then
      v_category := v_hold.category_id;
      -- A moved split is a member's split: the source a saved split writes.
      v_category_source := case when v_move_parts then 'manual' else v_hold.category_source end;
    else
      v_category := v_booked.category_id;
      v_category_source := v_booked.category_source;
    end if;
    -- Exclusion is passed on only when the hold has it.
    v_excluded := v_booked.excluded_from_totals or v_hold.excluded_from_totals;
    v_date := v_hold.transaction_date_resolved;

    -- Written before any part is: the booked row has no part yet, so the
    -- category guard (SP013) has nothing to refuse.
    if v_category is distinct from v_booked.category_id
       or v_category_source is distinct from v_booked.category_source
       or v_excluded is distinct from v_booked.excluded_from_totals
       or v_date is distinct from v_booked.transaction_date_resolved
       or v_hold.inserted_at is distinct from v_booked.inserted_at then
      perform set_config('finhub.pair_hold', booked_id::text, true);
      update public.transactions as t
         set category_id = v_category,
             category_source = v_category_source,
             excluded_from_totals = v_excluded,
             transaction_date_resolved = v_date,
             inserted_at = v_hold.inserted_at
       where t.id = booked_id;
    end if;

    -- The split moves (AC33, AC34). The remainder is never stored: it is the booked amount minus
    -- the parts, so it absorbs a difference between the two amounts by construction. When the
    -- parts would leave 0,00 or less, none is copied and the booked row stays plain in the
    -- remainder's category (AC27's rule). Either way the hold's parts are deleted. Written as the
    -- owner, so the parts guard lets it through; `finhub.pair_hold` names the booked row, so the
    -- stamp keeps the hold's `updated_by`/`updated_at` (the carried-stamp trigger) and sets the
    -- booked row's currency. `finhub.split_save` is never set here: a carry is not a member's
    -- save and writes no `split` log entry.
    if v_move_parts then
      perform set_config('finhub.pair_hold', booked_id::text, true);
      if v_hold_parts_sum < v_booked.amount_minor then
        insert into public.transaction_split_parts
               (transaction_id, category_id, amount_minor, currency, updated_by, updated_at)
        select booked_id, p.category_id, p.amount_minor, v_booked.currency, p.updated_by, p.updated_at
          from public.transaction_split_parts as p
         where p.transaction_id = hold_id
         order by p.category_id;
      end if;
      delete from public.transaction_split_parts as p where p.transaction_id = hold_id;
    end if;

    -- Step 2.4: cleared state. Each member's cleared row on the hold is copied
    -- to the booked row (AC14), same member and time; an existing row wins.
    insert into public.transaction_cleared (user_id, transaction_id, cleared_at)
    select c.user_id, booked_id, c.cleared_at
      from public.transaction_cleared as c
     where c.transaction_id = hold_id
    on conflict (user_id, transaction_id) do nothing;

    -- Step 2.4: the comment. Both rows are locked first, so a member saving
    -- over the same comment waits for this transaction.
    select * into v_hold_comment
      from public.transaction_comments as c
     where c.transaction_id = hold_id
       for update;

    if found then
      select * into v_booked_comment
        from public.transaction_comments as c
       where c.transaction_id = booked_id
         for update;

      if not found then
        update public.transaction_comments as c
           set transaction_id = booked_id
         where c.transaction_id = hold_id;
      else
        v_room := 500
                  - char_length(v_booked_comment.body)
                  - char_length(v_marker);
        if v_room >= 2 then
          v_appended := case
            when char_length(v_hold_comment.body) <= v_room then v_hold_comment.body
            else left(v_hold_comment.body, v_room - 1) || chr(8230)
          end;
          update public.transaction_comments as c
             set body = v_booked_comment.body || v_marker || v_appended
           where c.transaction_id = booked_id;
        end if;
      end if;
    end if;
  end if;

  -- #141 (sosna spec §4.5 „A pair with a pending side", AC45, AC46, AC48): the own-transfer pair
  -- follows the money whatever the carry switch says. After the carry-switch block (B's carried
  -- category and date are in place), before the budget-mark block. The pairing advisory lock was
  -- taken first, above, before H and B were locked `for update`; every other pair writer takes it
  -- too, so no pair can form on B, H or R meanwhile. Nothing here may raise.
  select p.* into v_pair
    from public.transaction_pair_members as m
    join public.transaction_pairs as p on p.id = m.pair_id
   where m.transaction_id = hold_id;
  if v_pair.id is not null then
    select * into v_partner
      from public.transactions as t
     where t.id = case when v_pair.debit_id = hold_id then v_pair.credit_id else v_pair.debit_id end;
    -- B as it is now, after the carries.
    select * into v_booked_now from public.transactions as t where t.id = booked_id;

    if v_partner.id is not null
       and v_booked_now.direction = v_hold.direction
       and v_booked_now.amount_minor = v_partner.amount_minor
       and v_booked_now.currency = v_partner.currency
       and not exists (select 1 from public.transaction_pair_members as m where m.transaction_id = booked_id)
       and not exists (select 1 from public.transaction_split_parts as s where s.transaction_id = booked_id) then
      -- AC45: the pair moves to B, keeping its id, evidence, formed_by and formed_at. The window is
      -- not re-checked (see the header). A member's direct delete does not take the advisory lock:
      -- a pair deleted meanwhile updates no row, and the move is skipped whole.
      update public.transaction_pairs as p
         set debit_id = case when p.debit_id = hold_id then booked_id else p.debit_id end,
             credit_id = case when p.credit_id = hold_id then booked_id else p.credit_id end
       where p.id = v_pair.id
         and hold_id in (p.debit_id, p.credit_id);
      get diagnostics v_pair_rows = row_count;
      if v_pair_rows = 1 then
        update public.transaction_pair_members as m
           set transaction_id = booked_id
         where m.transaction_id = hold_id
           and m.pair_id = v_pair.id;

        -- No trigger logs an UPDATE of the pair tables: the two entries are written here.
        insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
        values
          (null, 'transaction', booked_id::text, 'update', 'pair', null, to_jsonb(v_partner.id), 'hold'),
          (null, 'transaction', v_partner.id::text, 'update', 'pair', to_jsonb(hold_id), to_jsonb(booked_id), 'hold');

        -- AC29 between B and R: exactly one categorised side gives its category to the other, never
        -- overwriting. Neither is split (B checked above; R is a pair side, and a split row never
        -- is), so the split guard has nothing to refuse.
        perform set_config('finhub.source', 'pair', true);
        update public.transactions as t
           set category_id = o.category_id, category_source = 'pair'
          from public.transactions as o
         where t.id in (booked_id, v_partner.id)
           and o.id in (booked_id, v_partner.id)
           and o.id <> t.id
           and t.category_id is null
           and o.category_id is not null;
        perform set_config('finhub.source', 'hold', true);
      end if;
    else
      -- AC46 (and B already paired, B split, a direction mismatch): the pair is removed by the
      -- system path (section 3): no break mark, no category cleared, logged `hold`.
      v_previous_removal := current_setting('finhub.pair_removal', true);
      perform set_config('finhub.pair_removal', v_pair.id::text, true);
      delete from public.transaction_pairs as p where p.id = v_pair.id;
      perform set_config('finhub.pair_removal', coalesce(v_previous_removal, ''), true);
    end if;
  end if;

  -- AC48: an "unpaired by a member" mark on H moves to B; dropped when B already has one.
  insert into public.transaction_pair_breaks (transaction_id, broken_at, broken_by)
  select booked_id, b.broken_at, b.broken_by
    from public.transaction_pair_breaks as b
   where b.transaction_id = hold_id
  on conflict (transaction_id) do nothing;
  delete from public.transaction_pair_breaks as b where b.transaction_id = hold_id;

  -- B3b: marks follow the money even with the carry switch off. A paired hold never
  -- expires, so leaving a mark on it would hide that intent forever (§11 amendment).
  -- Nothing here may raise: choose an existing piece, then check BOTH tables under the
  -- transaction locks before every single-row write. Existing target marks always win.
  perform set_config('finhub.pair_hold', booked_id::text, true);
  for v_mark in
    select p.id, p.part, true as is_pin
      from public.budget_pins as p where p.transaction_id = hold_id
    union all
    select f.id, f.part, false as is_pin
      from public.budget_one_offs as f where f.transaction_id = hold_id
    order by part nulls first
  loop
    v_target_part := null;
    -- A booked row's own part of the same category is not a copied hold part. Also,
    -- v_move_parts can be true when the parts were deleted without being copied.
    if v_mark.part is not null
       and coalesce(v_move_parts, false)
       and v_hold_parts_sum < v_booked.amount_minor
       and exists (
         select 1 from public.transaction_split_parts as p
          where p.transaction_id = booked_id and p.category_id = v_mark.part
       ) then
      v_target_part := v_mark.part;
    end if;

    v_target_marked := exists (
      select 1 from public.budget_pins as p
       where p.transaction_id = booked_id and p.part is not distinct from v_target_part
    ) or exists (
      select 1 from public.budget_one_offs as f
       where f.transaction_id = booked_id and f.part is not distinct from v_target_part
    );
    if v_mark.is_pin then
      if v_target_marked then
        delete from public.budget_pins as p where p.id = v_mark.id;
      else
        update public.budget_pins as p
           set transaction_id = booked_id, part = v_target_part
         where p.id = v_mark.id;
      end if;
    else
      if v_target_marked then
        delete from public.budget_one_offs as f where f.id = v_mark.id;
      else
        update public.budget_one_offs as f
           set transaction_id = booked_id, part = v_target_part
         where f.id = v_mark.id;
      end if;
    end if;
  end loop;

  perform set_config('finhub.pair_hold', coalesce(v_previous_marker, ''), true);
  perform set_config('finhub.source', coalesce(v_previous_source, ''), true);
end;
$$;

revoke all on function public.pair_hold(uuid, uuid) from public, anon, authenticated;
grant execute on function public.pair_hold(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 5. A paired hold's amount or currency changes on a fetch (brief point 6)
-- ---------------------------------------------------------------------------

-- The pairing advisory lock first, then the member read (a pair forming meanwhile either commits
-- first and is seen here, or waits and then reads the new amount, which no longer fits). Removes by
-- the system path, logged `app`. `security definer`, so the delete runs as the table owner, which
-- the removal trigger's WHEN requires; revoked from every application role.
create function public.drop_pair_on_hold_amount_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pair_id uuid;
  v_previous_removal text;
  v_previous_source text;
begin
  perform pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0));
  select m.pair_id into v_pair_id
    from public.transaction_pair_members as m
   where m.transaction_id = new.id;
  if v_pair_id is null then
    return null;
  end if;

  v_previous_removal := current_setting('finhub.pair_removal', true);
  v_previous_source := current_setting('finhub.source', true);
  perform set_config('finhub.source', 'app', true);
  perform set_config('finhub.pair_removal', v_pair_id::text, true);
  delete from public.transaction_pairs as p where p.id = v_pair_id;
  perform set_config('finhub.pair_removal', coalesce(v_previous_removal, ''), true);
  perform set_config('finhub.source', coalesce(v_previous_source, ''), true);
  return null;
end;
$$;

revoke all on function public.drop_pair_on_hold_amount_change() from public, anon, authenticated, service_role;

-- Only on a real change, of a row that was a hold: the sync re-upserts the same values on every
-- delivery, and a booked row's own amount is not this rule's.
create trigger transactions_pair_hold_amount_change
  after update of amount_minor, currency on public.transactions
  for each row
  when (old.status = 'HOLD'
        and (new.amount_minor is distinct from old.amount_minor
             or new.currency is distinct from old.currency))
  execute function public.drop_pair_on_hold_amount_change();

-- ---------------------------------------------------------------------------
-- 6. A hold past the expired-hold window loses its pair (AC47 as refined)
-- ---------------------------------------------------------------------------

-- B3b's body (20261024120000) with one addition: before the marks, under the pairing advisory lock,
-- the pair of every expired hold purchased strictly before `p_expired_before` is removed by the
-- system path, logged `app` (`finhub.source` is already `app` here). Same boundary as the marks; a
-- null argument removes nothing. The return value is unchanged: the marks dropped.
create or replace function public.budget_drop_stale_hold_marks(p_expired_before date)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_previous_source text;
  v_pins integer;
  v_flags integer;
  -- #141
  v_pair_id uuid;
  v_previous_removal text;
begin
  v_previous_source := current_setting('finhub.source', true);
  perform set_config('finhub.source', 'app', true);

  -- #141 (AC47): the pairing lock before the members are read.
  perform pg_advisory_xact_lock(hashtextextended('apply_own_transfer_pairs', 0));
  v_previous_removal := current_setting('finhub.pair_removal', true);
  for v_pair_id in
    select distinct m.pair_id
      from public.transaction_pair_members as m
      join public.transactions as t on t.id = m.transaction_id
     where t.status = 'HOLD' and t.hold_state = 'expired'
       and t.transaction_date_resolved < p_expired_before
     order by m.pair_id
  loop
    perform set_config('finhub.pair_removal', v_pair_id::text, true);
    delete from public.transaction_pairs as p where p.id = v_pair_id;
  end loop;
  perform set_config('finhub.pair_removal', coalesce(v_previous_removal, ''), true);

  delete from public.budget_pins as p
   using public.transactions as t
   where p.transaction_id = t.id
     and t.status = 'HOLD' and t.hold_state = 'expired'
     and t.transaction_date_resolved < p_expired_before;
  get diagnostics v_pins = row_count;

  delete from public.budget_one_offs as f
   using public.transactions as t
   where f.transaction_id = t.id
     and t.status = 'HOLD' and t.hold_state = 'expired'
     and t.transaction_date_resolved < p_expired_before;
  get diagnostics v_flags = row_count;

  perform set_config('finhub.source', coalesce(v_previous_source, ''), true);
  return v_pins + v_flags;
end;
$$;

revoke all on function public.budget_drop_stale_hold_marks(date) from public, anon, authenticated;
grant execute on function public.budget_drop_stale_hold_marks(date) to service_role;

-- ---------------------------------------------------------------------------
-- 7. The owner: the two delete triggers, and the assertion behind them
-- ---------------------------------------------------------------------------

-- Every system remover is a `security definer` function, so its delete runs as the function's
-- owner; the removal trigger admits exactly the table owner. They must be one role, or a system
-- removal would silently take the member path (a break mark, a cleared category).
do $$
declare
  v_owner text := (
    select pg_catalog.pg_get_userbyid(c.relowner)
      from pg_catalog.pg_class as c
     where c.oid = 'public.transaction_pairs'::regclass
  );
begin
  if v_owner is distinct from (select pg_catalog.pg_get_userbyid(p.proowner) from pg_catalog.pg_proc as p
                               where p.oid = 'public.pair_hold(uuid, uuid)'::regprocedure)
     or v_owner is distinct from (select pg_catalog.pg_get_userbyid(p.proowner) from pg_catalog.pg_proc as p
                                  where p.oid = 'public.drop_pair_on_hold_amount_change()'::regprocedure)
     or v_owner is distinct from (select pg_catalog.pg_get_userbyid(p.proowner) from pg_catalog.pg_proc as p
                                  where p.oid = 'public.budget_drop_stale_hold_marks(date)'::regprocedure) then
    raise exception 'pairs_pending_holds: the system pair removers must be owned by the owner of transaction_pairs';
  end if;

  -- Every delete but a system removal: the member's „Rozłącz" (unchanged behaviour).
  execute format($t$
    create trigger transaction_pairs_record_break
      before delete on public.transaction_pairs
      for each row
      when (current_user is distinct from %L
            or coalesce(current_setting('finhub.pair_removal', true), '') is distinct from old.id::text)
      execute function public.record_transaction_pair_break()
  $t$, v_owner);

  -- A system removal: the owner, inside a definer remover, with its marker naming the pair.
  execute format($t$
    create trigger transaction_pairs_record_removal
      before delete on public.transaction_pairs
      for each row
      when (current_user = %L
            and coalesce(current_setting('finhub.pair_removal', true), '') = old.id::text)
      execute function public.record_transaction_pair_break()
  $t$, v_owner);
end;
$$;
