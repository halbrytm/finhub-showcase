-- Step 1.1 of .ai/specs/2026-09-29-job5-see-it-at-once.md (§6): the database
-- can hold card holds (Lazur's pending card operations, `status = 'HOLD'`) next
-- to booked rows, remember which booked row a hold turned into, and let the
-- sync say so in one call. Nothing writes a hold yet (the sync is step 1.4), no
-- query reads one (the visibility helper is step 1.2), and no screen shows one
-- (phase 2): this migration makes the table able to carry them and nothing
-- more.
--
--   AC2   a hold is stored once per account and entry reference, `status =
--         'HOLD'`, no booking date, its purchase date as its resolved date; a
--         later fetch updates its bank fields without changing its state;
--   AC9   a pairing succeeds in a closed month, and its carries pass job 1's
--         lock only through `finhub.source = 'hold'`, which this migration
--         extends from the category to `excluded_from_totals`.
--
-- Five sections, in this order:
--   1. the widened `status` check, `hold_state`, `paired_with`, and the shape
--      checks that go with them;
--   2. the unique index on `paired_with`;
--   3. the BEFORE trigger that owns `hold_state` and `paired_with`;
--   4. the month lock's exception for `excluded_from_totals`;
--   5. `pair_hold()` and its grants.
--
-- WHAT IS DELIBERATELY NOT HERE. Spec §4.1 says that from phase 2 a pairing
-- also carries the hold's category, `excluded_from_totals`, comment, cleared
-- rows, `inserted_at` and date onto the booked row, switched on by a setting
-- (`finhub.carry`) that step 2.2 flips. The carries of `transaction_cleared` and
-- `transaction_comments` read job 2's tables, which do not exist yet (step 2.4
-- adds them); `inserted_at` arrived early, in 20261001160000. And §4.1 itself says
-- that in phase 1 `pair_hold()` "does nothing more" than mark the hold, so that
-- nothing hidden changes a row members see. `pair_hold()` below is that phase-1
-- function; step 2.2 replaces it (`create or replace`, same signature and
-- grants) with the carries and creates the settings table in the same
-- migration. The lock exception (section 4) is here already because it is a
-- property of the table, not of the carries, and 2.2 must not have to touch
-- the lock to switch a carry on.
--
-- ALSO NOT HERE: THE DATE PIN. §4.1 says the before-update trigger also keeps
-- a paired booked row's carried `transaction_date_resolved` from being put back
-- by the sync's upsert. That pin protects a date the pairing carried, and with
-- the carries off nothing is carried, so the bank's own date must apply: a pin
-- here would freeze a date the bank may still correct. Step 2.2 adds the pin to
-- `maintain_hold_state()` in the same migration that switches the carries on
-- (a booked row some hold points to keeps its date against `authenticated` and
-- `service_role` writes unless `finhub.source = 'hold'`).
--
-- THE UNIQUE KEY, AND WHETHER A HOLD AND ITS BOOKED ROW CAN COLLIDE ON IT.
-- `unique (account_id, entry_reference)` (R03, the sync's `onConflict`) is
-- untouched, and a hold is stored under it like any row. Measured
-- (docs/bank-behaviour.md, "A hold does not keep its identifiers once it
-- books", 2026-09-26): over 9138 `BOOK` entries, none of the 5 holds shares an
-- `entry_reference` (or a `transaction_id`, or the two crossed) with any booked
-- row, and the owner confirmed in the Lazur app that all five had booked. So
-- the key does not collide for the measured case, and a hold and its booked row
-- are two rows — which is why the pairing exists at all. Not measured: whether
-- a hold keeps its own `entry_reference` from one run to the next (§10 lists
-- it for the first week on production), and whether a booked row could ever
-- carry the reference of an unrelated hold. If one ever did, `ON CONFLICT`
-- would update the stored row in place; section 3 says what becomes of it.
-- Nothing in this migration depends on the answer.

-- ---------------------------------------------------------------------------
-- 1. status, hold_state, paired_with, and their shape
-- ---------------------------------------------------------------------------

-- The check is dropped and re-added in one statement, so no row is ever
-- unchecked. Sync AC42 ("only `BOOK`") is amended by this job: only Lazur's
-- mapper will ever produce a `HOLD` (§4.1); Orbita's stays `BOOK`-only.
alter table public.transactions
  drop constraint transactions_status_check,
  add constraint transactions_status_check check (status in ('BOOK', 'HOLD'));

-- `hold_state` is null for a booked row and required for a hold (§6); the
-- BEFORE trigger of section 3 sets it, so a sender cannot choose it. The
-- column's own check lists the three values; the shape check below ties it to
-- `status`. `paired_with` is a hold's pointer to the booked row it became
-- (AC4: "pointing to the booked row"), default `NO ACTION` as §6 words it: a
-- booked row a hold points to cannot be deleted until the hold is.
alter table public.transactions
  add column hold_state text
    constraint transactions_hold_state_check check (hold_state in ('pending', 'paired', 'expired')),
  add column paired_with uuid references public.transactions (id);

-- The shape of each status. Plain booleans throughout (a CHECK passes on NULL,
-- so every term is `is null`, `is not null`, or an `=` over NOT NULL columns):
--   BOOK  no hold state, no pointer — the row is what it always was;
--   HOLD  a state is required, and a pointer exists exactly when the state is
--         `paired`. The second half is not in §6's wording; it is what keeps
--         "booked rows that no hold points to" (§4.1) from being fooled by a
--         pointer left on a hold that is no longer paired.
-- `transactions_origin_shape` (cash rows are `BOOK`) already says a cash row
-- is a booked row, so a cash row can never be a hold.
alter table public.transactions
  add constraint transactions_hold_shape check (
    (status = 'BOOK' and hold_state is null and paired_with is null)
    or
    (
      status = 'HOLD'
      and hold_state is not null
      and ((hold_state = 'paired') = (paired_with is not null))
    )
  );

-- Job 1's `origin = 'bank'` rule required `booking_date` of every bank row. A
-- hold has none (§6, docs/bank-behaviour.md: `booking_date` null on 5 of 5), so
-- the rule is widened to exactly what §6 says: required only when `status =
-- 'BOOK'`. The `manual` branch is copied unchanged from 20261001100000. `status`
-- is NOT NULL, so `status <> 'BOOK'` cannot come out NULL.
alter table public.transactions
  drop constraint transactions_origin_shape,
  add constraint transactions_origin_shape check (
    (
      origin = 'bank'
      and account_id is not null
      and entry_reference is not null
      and raw_payload_id is not null
      and (status <> 'BOOK' or booking_date is not null)
    )
    or
    (
      origin = 'manual'
      and account_id is null
      and entry_reference is null
      and raw_payload_id is null
      and currency = 'PLN'
      and category_id is not null
      and category_source is not distinct from 'manual'
      and booking_date is null
      and merchant_key is null
      and merchant_source is null
      and description_raw is null
      and operation_type is null
      and status = 'BOOK'
    )
  );

-- ---------------------------------------------------------------------------
-- 2. One hold per booked row
-- ---------------------------------------------------------------------------

-- S7's mutual uniqueness, enforced where two concurrent callers cannot both
-- pass it: no booked row can be the target of two holds. The matcher
-- (`_shared/holds/match.ts`) already refuses to offer such a pair; this is the
-- floor under it. It is also what makes "the booked rows that no hold points
-- to" (§4.1), and later step 2.2's date pin, a lookup instead of a scan.
-- Partial: a booked row's own `paired_with` is null, so only a paired hold is
-- in it.
create unique index transactions_paired_with_key
  on public.transactions (paired_with)
  where paired_with is not null;

-- ---------------------------------------------------------------------------
-- 3. hold_state and paired_with belong to the system
-- ---------------------------------------------------------------------------

-- §6 ("set by a before-insert trigger") and §4.1 ("a before-update trigger
-- keeps `hold_state` and `paired_with` from being overwritten by the upsert";
-- its third duty, the date pin, is not here, see the header).
--
-- INSERT, whoever the caller. A new row has no history: `hold_state` is
-- `pending` for a hold and null for a booked row, and `paired_with` is null.
-- Whatever the statement named for them is replaced, so a fixture or a script
-- cannot create a hold that is already paired; it goes through `pair_hold()`.
--
-- UPDATE, in three steps.
--
-- (0) `status` is a bank field and drives the whole lifecycle, so a signed-in
-- user may not change it: an `authenticated` update that changes `status` is
-- REFUSED (SQLSTATE 42501), not silently kept. Refused rather than reverted
-- because the other columns of the same statement would otherwise still be
-- written (a hold hit by `status = 'BOOK', booking_date = ...` would be left a
-- hold with a booking date, a state nobody asked for and the shape does not
-- forbid), and because nothing in the application ever names `status` in an
-- update, so the refusal can only meet a caller that is wrong. An update that
-- names `status` without changing it passes. Without this, a member turning a
-- `HOLD` into `BOOK` would reach step (a) and wipe the hold's state.
--
-- (a) The row is `BOOK` after the update. It carries no hold state: both columns
-- are cleared. This is §4.1's "if a stored `HOLD` row is ever re-sent as `BOOK`
-- under the same entry reference (unmeasured), the trigger sets `hold_state` to
-- null and the row becomes a normal booked row", and it is also what makes the
-- ordinary booked upsert (which never names the two columns) a no-op on them.
-- Because of step (0), only `service_role` (the sync's re-send) and `postgres`
-- can reach it with a change of status.
--
-- (b) The row is a `HOLD` after the update. For `authenticated` and
-- `service_role`, a change of `hold_state` or `paired_with` is kept only if it
-- is one of two transitions, and is otherwise undone, silently, as the upsert
-- must go on updating the hold's bank fields (AC2: "a later fetch shall update
-- its bank fields without changing its `hold_state`"):
--   pending|expired -> paired, with a pointer: only when `pair_hold()` is the
--     writer. `finhub.source = 'hold'` is NOT enough, because any `service_role`
--     session can set that. `pair_hold()` sets a setting of its own,
--     `finhub.pair_hold`, to the id of the hold it is pairing (transaction-local,
--     put back afterwards like `finhub.source`), and the trigger requires it to
--     name this very row. A `service_role` session can set any setting, so the
--     trigger also requires `current_user` not to be an application role:
--     inside a `security definer` function `current_user` is the function's
--     owner, and a session of `authenticated`, `service_role` or `anon` cannot
--     become that without going through such a function. Forging the setting
--     from `service_role` therefore changes nothing;
--   pending -> expired, with no pointer: `service_role`, the sync's expiry
--     (§4.1 "Expire"), a plain update.
-- So a hold never comes back from `expired`, and a `paired` hold never changes
-- again, whatever a fetch or a member sends. A signed-in user changes neither
-- column. `postgres` is exempt, deliberately, like the month lock: the rollback
-- of §10 ("mark every pending hold expired") is a conscious act, run by hand.
-- A booked row that an update tries to turn into a hold has no state to give
-- it (it was null, and the caller may not set one), so the `transactions_hold_shape`
-- check refuses it: a booked row is never demoted by a hold that happens to
-- carry its entry reference. That case is unmeasured (above); the refusal is
-- the shape's, not a rule of this function.
--
-- WHO THE CALLER IS is read as the month lock reads it: `auth.role()` from the
-- verified JWT claims, else `current_user` for a session with no claims.
--
-- Security invoker, `search_path` pinned, revoked from the application roles
-- like every trigger function here. It sorts between `transactions_force_created_by`
-- and `transactions_month_lock` by name, so the month lock sees the row as this
-- function leaves it.
create function public.maintain_hold_state()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_caller text := coalesce(nullif(auth.role(), ''), current_user);
  -- True only inside `pair_hold()`'s own update of this very row: its marker
  -- names the row, and the statement runs as the function's owner, which an
  -- application role cannot be outside a `security definer` function.
  v_by_pair_hold boolean :=
    coalesce(current_setting('finhub.pair_hold', true), '') = new.id::text
    and current_user not in ('authenticated', 'service_role', 'anon');
begin
  if tg_op = 'INSERT' then
    new.hold_state := case when new.status = 'HOLD' then 'pending' end;
    new.paired_with := null;
    return new;
  end if;

  if v_caller = 'authenticated' and new.status is distinct from old.status then
    raise exception 'a signed-in user cannot change the status of a transaction'
      using errcode = '42501',
            hint = 'status is set by the bank sync.',
            table = 'transactions',
            schema = 'public';
  end if;

  if new.status = 'BOOK' then
    new.hold_state := null;
    new.paired_with := null;
  elsif v_caller in ('authenticated', 'service_role')
        and (new.hold_state is distinct from old.hold_state
             or new.paired_with is distinct from old.paired_with) then
    if v_caller = 'service_role'
       and v_by_pair_hold
       and old.hold_state in ('pending', 'expired')
       and new.hold_state = 'paired'
       and new.paired_with is not null then
      null;
    elsif v_caller = 'service_role'
          and old.hold_state = 'pending'
          and new.hold_state = 'expired'
          and new.paired_with is null then
      null;
    else
      new.hold_state := old.hold_state;
      new.paired_with := old.paired_with;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.maintain_hold_state() from public, anon, authenticated;

create trigger transactions_hold_state
  before insert or update on public.transactions
  for each row execute function public.maintain_hold_state();

-- ---------------------------------------------------------------------------
-- 4. The month lock: the carry exception reaches excluded_from_totals (AC9)
-- ---------------------------------------------------------------------------

-- 20261001120000 refused a `service_role` change of `category_id`,
-- `category_source` or `excluded_from_totals` in a closed month (AC53; §6.1a:
-- "held by the month lock like a category"), except that a change of the two
-- category columns passed while the transaction-local setting `finhub.source`
-- was `hold`, and a change of `excluded_from_totals` passed under nothing:
-- "job 5's AC9 extends the hold exemption to it when that job needs it". This
-- is that extension: under `finhub.source = 'hold'` none of the three is
-- guarded for `service_role`, because a pairing's carries are exactly these
-- three, and AC9 says they pass the lock "only through" the setting. It is
-- still the only way through: without the setting every one of the three is
-- refused for `service_role`, and nothing changes for `authenticated` (a member
-- cannot set the setting) or `postgres`.
--
-- The body is the one of 20261001120000 with the `service_role` branch
-- restated. `create or replace` keeps the owner and the privileges; the revoke
-- is repeated so this file states them.
create or replace function public.enforce_month_lock()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_caller text := coalesce(nullif(auth.role(), ''), current_user);
  v_guarded boolean := false;
  v_old_month date;
  v_new_month date;
  v_closed date;
begin
  if v_caller = 'authenticated' then
    if tg_op = 'INSERT' then
      v_guarded := new.origin = 'manual';
    elsif tg_op = 'DELETE' then
      v_guarded := old.origin = 'manual';
    else
      v_guarded :=
        old.origin = 'manual'
        or new.origin = 'manual'
        or new.category_id is distinct from old.category_id
        or new.category_source is distinct from old.category_source
        or new.excluded_from_totals is distinct from old.excluded_from_totals;
    end if;
  elsif v_caller = 'service_role' then
    if tg_op = 'UPDATE' then
      v_guarded :=
        coalesce(current_setting('finhub.source', true), '') <> 'hold'
        and (
          new.category_id is distinct from old.category_id
          or new.category_source is distinct from old.category_source
          or new.excluded_from_totals is distinct from old.excluded_from_totals
        );
    end if;
  end if;

  if v_guarded then
    -- A date minus (day of month - 1) is the first of its month, with no
    -- time zone anywhere in it.
    if tg_op <> 'INSERT' then
      v_old_month := old.transaction_date_resolved - (extract(day from old.transaction_date_resolved)::integer - 1);
    end if;
    if tg_op <> 'DELETE' then
      v_new_month := new.transaction_date_resolved - (extract(day from new.transaction_date_resolved)::integer - 1);
    end if;

    select cm.month into v_closed
      from public.closed_months as cm
     where cm.month = v_old_month or cm.month = v_new_month
     order by cm.month
     limit 1;

    if found then
      raise exception 'the month % is closed', to_char(v_closed, 'YYYY-MM')
        using errcode = 'ML001',
              detail = format('%s on a transaction in a closed month was refused for %s.', tg_op, v_caller),
              hint = 'Unlock the month to change it.',
              table = 'transactions',
              schema = 'public';
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_month_lock() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. pair_hold(hold_id, booked_id)
-- ---------------------------------------------------------------------------

-- §4.1 and §6: one database transaction, called by the sync for each pair
-- `matchHoldsToBookedRows` returns. It sets `finhub.source = 'hold'` and marks
-- the hold `paired`, pointing to the booked row, and in phase 1 does nothing
-- more: it changes no column of the booked row, so a row members can see is not
-- changed by anything they cannot. The parameters are named as the spec names
-- them, because they are the names the sync passes through PostgREST.
--
-- WHAT IT CHECKS, AND WHAT IT LEAVES TO THE MATCHER. It refuses what could
-- never be a pair: the two ids are not different rows, the first is not a hold,
-- the second is not a booked bank row, the two are on different accounts, or
-- the hold is already paired with another row. It does not re-check the rest of
-- the key (direction, currency, amount) or the 0-3 day window: that rule has
-- one copy, `_shared/holds/match.ts`, and the week of measurement (§10, S5) may
-- change it, and it should then change in one place.
--
-- WHAT IT ACCEPTS. A hold that is `pending`, or `expired` (S10: a hold can
-- vanish one run before its booked row appears, and the matcher offers such a
-- hold for three days). A hold already paired with this very booked row is a
-- no-op, not an error, so a retry after a lost response (AC10) is harmless.
-- Both rows are locked in id order, so two calls cannot deadlock; two calls
-- naming one booked row cannot both succeed, because of section 2.
--
-- THE LOCK. The hold row's own update is not one the month lock guards (it
-- changes neither category nor exclusion), so a pairing succeeds whatever
-- month the rows are in (AC9). The setting is what the later carries will pass
-- the lock through. It is put back to what it was before the function
-- returns, as `undo_pick` does, so a caller that shares the transaction is not
-- left mislabelled in the activity log.
--
-- THE MARKER. `finhub.source = 'hold'` says "this write is a pairing's carry"
-- to the month lock and the log, but any `service_role` session can set it, so
-- it cannot say "this write is `pair_hold()`". For that the function sets a
-- second transaction-local setting, `finhub.pair_hold`, to the id of the hold,
-- immediately around its one update, and puts it back afterwards exactly as it
-- does `finhub.source`. `maintain_hold_state()` accepts a hold becoming `paired`
-- only with that marker naming the row (and `current_user` not an application
-- role, see section 3). A direct update that merely sets `finhub.source` leaves
-- the hold as it was.
--
-- PRIVILEGES. `security definer` because §6 says so: a pairing must write the
-- hold's two columns whatever the caller's table grants and, from phase 2, the
-- comment and cleared tables, with the same rights as the trigger functions of
-- the log. `search_path` pinned; executable by `service_role` only (revoked
-- from public, anon and authenticated), so no signed-in user can reach it, and
-- the household-access test's "no definer-powered reader for authenticated"
-- stays true by that grant. The caller is still `service_role` to the
-- triggers, which read the JWT claims (`auth.role()`), not `current_user`.
create function public.pair_hold(hold_id uuid, booked_id uuid)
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
begin
  if hold_id is null or booked_id is null or hold_id = booked_id then
    raise exception 'pair_hold: two different transaction ids are required'
      using errcode = '22023';
  end if;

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

  perform set_config('finhub.pair_hold', coalesce(v_previous_marker, ''), true);
  perform set_config('finhub.source', coalesce(v_previous_source, ''), true);
end;
$$;

revoke all on function public.pair_hold(uuid, uuid) from public, anon, authenticated;
grant execute on function public.pair_hold(uuid, uuid) to service_role;

-- Table-level privileges and policies are unchanged: the grants of 20260918210515
-- cover the two new columns, and no policy names either.
