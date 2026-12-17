-- Job 5 step 2.2 (.ai/specs/2026-09-29-job5-see-it-at-once.md, section 11):
-- the carries, built but switched OFF. A pairing can now hand the hold's
-- category, category source, exclusion and date to the booked row, once a
-- one-row switch in `private` says so. The migration seeds the switch OFF and
-- never turns it on: that is a separate production write by the owner, one
-- `update private.carry_settings set carry = true`, after /cto and the owner
-- agree that several days of pairs were correct (S9). While it is off,
-- `pair_hold()` behaves exactly as in 20261001130000.
--
--   AC4a  a pair gives the booked row the hold's category and source (unless it
--         already has a human category), its `excluded_from_totals` and its
--         date; "a later sync shall not undo any of these";
--   AC8   the carry is logged with source `hold`;
--   AC9   the carries pass job 1's month lock only through `finhub.source =
--         'hold'`, which `pair_hold()` sets around the booked-row write;
--   AC14  (category and exclusion, date) a label put on a pending hold shows on
--         its booked row.
--
-- Three sections: 1. the switch; 2. `maintain_hold_state()` with the date
-- pin; 3. `pair_hold()` with the carries. Both functions are `create or
-- replace` of the newest prior definition (20261001130000, sections 3 and 5;
-- no later migration redefines either), same signatures, owner, and
-- grants (restated).
--
-- TWO "ONLY IF" CHOICES (/cto's defaults, 2026-10-03; the spec does not say):
--   - the hold's category is carried only if the hold HAS one. An
--     uncategorised hold must not wipe a category the booked row got from
--     merchant memory on arrival. A human category on the booked row
--     (`category_source = 'manual'`, the value a pick writes and the sync
--     spec's AC14 protects; `merchant` and `import` are not human) is never
--     replaced;
--   - `excluded_from_totals` is carried only if the hold is excluded. A carry
--     passes on what a member did; a hold that was not excluded changes
--     nothing, so a booked row a member excluded stays excluded.
-- A carry that changes nothing writes nothing, so no empty activity-log
-- entries. A booked row's date changes silently in the log (it is not a
-- watched column) and may move it to another month, as spec section 8 says.
--
-- WHAT KEEPS A LATER SYNC FROM UNDOING A CARRY. The sync's upsert
-- (`toUpsertRow`) never names `category_id`, `category_source` or
-- `excluded_from_totals`, and categorisation on arrival writes only where
-- `category_id is null`; so those three are safe by construction. The upsert
-- does rewrite `transaction_date_resolved` on every conflict, so section 2 adds
-- the date pin: a booked row some paired hold points to keeps its date against
-- `authenticated` and `service_role` writes unless the write is the pairing's,
-- recognised by the `finhub.pair_hold` marker naming that row and a
-- `current_user` that is not an application role (as for `hold_state`). The
-- pin applies to every paired booked row, including pairs made while the
-- carries were off, whose date was then simply the bank's.
--
-- NOT HERE, deliberately (step 2.4, after job 2 and with 2.2 on): the carries
-- of comments, `transaction_cleared` rows and `inserted_at`. The `service_role`
-- grants on job 2's tables belong to 2.4 as well.

-- ---------------------------------------------------------------------------
-- 1. The switch
-- ---------------------------------------------------------------------------

-- One row, enforced by a boolean primary key that can only be true. `private`
-- is outside the Data API's schemas and no application role has usage on it
-- (20260923110000); the revoke below states the table's own privileges as
-- well, and RLS is on with no policy. Only `postgres` and the `security
-- definer` function below can read it. Seeded OFF.
create table private.carry_settings (
  singleton boolean primary key default true check (singleton),
  carry boolean not null default false
);

insert into private.carry_settings (singleton, carry) values (true, false);

alter table private.carry_settings enable row level security;
revoke all on private.carry_settings from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. maintain_hold_state(): the date pin
-- ---------------------------------------------------------------------------

create or replace function public.maintain_hold_state()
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
    -- The date pin (step 2.2, AC4a "a later sync shall not undo any of
    -- these"): a booked row some hold points to keeps its date against the
    -- sync's upsert (which rewrites `transaction_date_resolved` on every
    -- conflict) and against any `authenticated` or `service_role` write,
    -- unless the write is the pairing's own, marked as in section 3 of
    -- 20261001130000. Silent, like the hold-state revert: the rest of the
    -- upsert's columns must still be written.
    if v_caller in ('authenticated', 'service_role')
       and not v_by_pair_hold
       and new.transaction_date_resolved is distinct from old.transaction_date_resolved
       and exists (
         select 1
           from public.transactions as h
          where h.paired_with = new.id
            and h.hold_state = 'paired'
       ) then
      new.transaction_date_resolved := old.transaction_date_resolved;
    end if;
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

-- ---------------------------------------------------------------------------
-- 3. pair_hold(): the carries
-- ---------------------------------------------------------------------------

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

  -- The carries (step 2.2), only while the switch is on. The booked row is
  -- written under the same `finhub.source = 'hold'`, with the marker now
  -- naming the booked row so the date pin lets this one write through.
  select s.carry into v_carry from private.carry_settings as s;
  if coalesce(v_carry, false) then
    -- A human category (category_source = 'manual', the only value a pick
    -- writes; sync AC14) is never replaced; an uncategorised hold carries
    -- no category at all.
    if v_hold.category_id is not null and v_booked.category_source is distinct from 'manual' then
      v_category := v_hold.category_id;
      v_category_source := v_hold.category_source;
    else
      v_category := v_booked.category_id;
      v_category_source := v_booked.category_source;
    end if;
    -- Exclusion is passed on only when the hold has it.
    v_excluded := v_booked.excluded_from_totals or v_hold.excluded_from_totals;
    v_date := v_hold.transaction_date_resolved;

    if v_category is distinct from v_booked.category_id
       or v_category_source is distinct from v_booked.category_source
       or v_excluded is distinct from v_booked.excluded_from_totals
       or v_date is distinct from v_booked.transaction_date_resolved then
      perform set_config('finhub.pair_hold', booked_id::text, true);
      update public.transactions as t
         set category_id = v_category,
             category_source = v_category_source,
             excluded_from_totals = v_excluded,
             transaction_date_resolved = v_date
       where t.id = booked_id;
    end if;
  end if;

  perform set_config('finhub.pair_hold', coalesce(v_previous_marker, ''), true);
  perform set_config('finhub.source', coalesce(v_previous_source, ''), true);
end;
$$;

revoke all on function public.pair_hold(uuid, uuid) from public, anon, authenticated;
grant execute on function public.pair_hold(uuid, uuid) to service_role;
