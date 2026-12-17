-- Step 4.3 of .ai/specs/2026-09-29-job1-close-the-month.md (§6.2, §6.3): a
-- month can be closed, and a closed month cannot be changed by a signed-in
-- user, nor by the sync's category writes. Enforced in the database, because
-- the rule is one whose violation must be impossible, not merely unlikely
-- (AGENTS.md, "The exception"; S7).
--
--   AC35  the current month, or a later one, cannot be closed (Warsaw time);
--   AC36  while a month is closed the database rejects, for a signed-in user,
--         a change of the category of that month's transactions and any
--         creation, edit or deletion of a cash entry dated in it;
--   AC37  the sync can still insert that month's late bank rows and update
--         their bank fields;
--   AC53  the sync's category writes into a closed month are rejected too
--         (R09), except a category carried from a hold (job 5);
--   AC45  closing and unlocking a month are written to the activity log.
--
-- This migration also adds `bank_connections.created_at` (section 5), which
-- /cto decided belongs here: job 1's AC31 and job 3's AC14 both pick "the
-- newest connection per institution", and nothing stored says which is newest.
--
-- Five sections, in this order:
--   1. the table, its policies and grants;
--   2. the two BEFORE triggers on it: closed_by is the caller's, and a month
--      that is not over yet cannot be closed;
--   3. the lock trigger on `transactions`;
--   4. the activity-log trigger for the table;
--   5. bank_connections.created_at.
--
-- THE ERROR THE APP MAPS (step 4.4). A rejection by the lock is SQLSTATE
-- 'ML001' ("month locked"), raised with a message that names the month. It is
-- the only thing in this schema that raises that code, so the app tells "this
-- month is closed" from every other refusal by `error.code` alone. 'ML' is in
-- the class range PostgreSQL leaves to applications, and PostgREST passes an
-- unknown code through with its HTTP 400 and the code in the body.

-- ---------------------------------------------------------------------------
-- 1. closed_months
-- ---------------------------------------------------------------------------

-- A month is closed by a row and unlocked by deleting it. The key is the
-- month's first day, so "is this day in a closed month" is a primary-key
-- lookup. `closed_by` has no foreign key, like `created_by` on transactions
-- and `activity_log.actor`: a removed user must not remove history.
create table public.closed_months (
  month date primary key
    constraint closed_months_month_is_first_day check (extract(day from month) = 1),
  closed_at timestamptz not null default now(),
  closed_by uuid not null default auth.uid()
);

alter table public.closed_months enable row level security;

-- select, insert and delete for a member (at aal2: that is what the predicate
-- reads). No update policy and no update privilege below: a closed month is
-- opened by deleting its row, and nothing about a row is edited after the fact.
create policy closed_months_select on public.closed_months
  for select to authenticated using (public.is_household_member());
create policy closed_months_insert on public.closed_months
  for insert to authenticated with check (public.is_household_member());
create policy closed_months_delete on public.closed_months
  for delete to authenticated using (public.is_household_member());

-- Explicit grants, as on every table here: Supabase's defaults for a new
-- public table are already revoked from the three application roles
-- (20260922132000), and these lines say what each one is given. The sync reads
-- the table (sync AC66) and has no reason to write it.
revoke all on table public.closed_months from anon, authenticated, service_role;
grant select, insert, delete on table public.closed_months to authenticated;
grant select on table public.closed_months to service_role;

-- ---------------------------------------------------------------------------
-- 2. The two BEFORE triggers on closed_months
-- ---------------------------------------------------------------------------

-- closed_by is forced to the caller for `authenticated`, "like created_by"
-- (§6.2): the column default is only a default, and a signed-in caller can name
-- the column in an insert. The caller is read the way every forcing trigger
-- here reads it (20260930190000, 20261001100000): `auth.role()` from the
-- verified JWT claims. Only `authenticated` is forced; a script run as
-- `postgres` says who it means, or fails the NOT NULL.
--
-- Insert only. There is no update path for an application role, so there is
-- nothing to guard against on update.
create function public.force_closed_month_closed_by()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.role() = 'authenticated' then
    new.closed_by := auth.uid();
  end if;
  return new;
end;
$$;

revoke all on function public.force_closed_month_closed_by() from public, anon, authenticated;

create trigger closed_months_force_closed_by
  before insert on public.closed_months
  for each row execute function public.force_closed_month_closed_by();

-- AC35: a month that is not over yet cannot be closed. "Over" is Warsaw time
-- (spec §4): at 00:30 Warsaw on 1 October, September is already over, and a
-- server in UTC would still think it is not.
--
-- A trigger rather than a CHECK because the rule reads the clock. A CHECK that
-- calls now() is allowed by Postgres but is not immutable, and a constraint is
-- supposed to be a property of the row alone. It raises SQLSTATE 23514 and
-- names a constraint, so for a caller it is indistinguishable from the CHECK
-- it stands in for. It binds every role, `postgres` included: the exemption of
-- §6.2 is from the lock, not from the rule that a current month stays open.
-- It fires on an update of `month` too, so a row cannot be moved into the
-- current month either.
--
-- ONE MORE THING, ON INSERT ONLY: the table lock below. The lock trigger
-- (section 3) looks a month up when a write begins. Without this, a write that
-- has passed that look-up but not yet committed would land in a month whose
-- close commits a moment later: the report would change after the member who
-- closed it saw it. SHARE ROW EXCLUSIVE conflicts with the ROW EXCLUSIVE lock
-- that every write to `transactions` holds from its first instant until it
-- commits, so a close waits for the writes in flight and holds new ones back
-- until it commits, and then they look the month up and find it closed. It
-- costs the sync and the app a wait of milliseconds, once, when someone
-- closes a month. This is the same shape as claim_connection_access's row lock
-- (20260919162115), which is what makes that gate real.
create function public.check_closed_month_is_over()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_this_month date := date_trunc('month', now() at time zone 'Europe/Warsaw')::date;
begin
  if new.month >= v_this_month then
    raise exception 'the current month, or a month still to come, cannot be closed'
      using errcode = '23514',
            constraint = 'closed_months_month_is_over',
            table = 'closed_months',
            schema = 'public';
  end if;

  if tg_op = 'INSERT' then
    lock table public.transactions in share row exclusive mode;
  end if;

  return new;
end;
$$;

revoke all on function public.check_closed_month_is_over() from public, anon, authenticated;

create trigger closed_months_month_is_over
  before insert or update of month on public.closed_months
  for each row execute function public.check_closed_month_is_over();

-- ---------------------------------------------------------------------------
-- 3. The lock on transactions
-- ---------------------------------------------------------------------------

-- WHO IS THE CALLER. The function is `security invoker` and reads the caller
-- with `auth.role()`: the role in the verified JWT claims, which PostgREST sets
-- from the token and which stays the caller's even inside a `security definer`
-- function (where `current_user` is the owner, and would be wrong). When there
-- are no claims at all, `auth.role()` is null and the database role that is
-- actually running the statement decides, `current_user`: a session that
-- `set role`s to `authenticated` or `service_role` without claims (a direct
-- connection, or a test) is still that role, not an exempt one. For PostgREST
-- the two always agree, so nothing changes there; for `postgres` there are no
-- claims and `current_user` is `postgres`, which is exempt.
--
--   authenticated  the category rule and the cash rule below (AC36);
--   service_role   inserts and bank-field updates pass (AC37); a change of
--                  category_id or category_source is rejected (AC53) unless
--                  the transaction-local setting `finhub.source` is `hold`
--                  (job 5's carry); a change of `excluded_from_totals` is
--                  rejected, with no exemption (§6.1a: "held by the month lock
--                  like a category"; job 5's AC9 extends the hold exemption to
--                  it when that job needs it). The sync deletes nothing, and a
--                  delete by this role passes: §6.2 names none for it;
--   postgres       exempt, deliberately (§6.2): an import or a correction run
--                  by hand against a closed month is a conscious act.
--
-- THE CATEGORY RULE: an update that changes `category_id`, `category_source`
-- or `excluded_from_totals`. "Changes" is `is distinct from`, like the
-- activity log: an update that rewrites the values a row already holds changes
-- nothing and is not refused (the sync's upsert re-delivering a row is exactly
-- that).
--
-- THE CASH RULE: any insert, any update and any delete of a row whose origin
-- is `manual` (a cash entry).
--
-- THE ROW'S MONTH IS READ ON BOTH SIDES. A row is in a closed month if its
-- `transaction_date_resolved` is, before the change or after it: moving a cash
-- entry out of a closed month is an edit of that month, and moving one into it
-- is one too. And a row is a cash entry if it is `manual` before the change or
-- after it: RLS lets a member change `origin`, and keying on the new value
-- alone would let a bank row in a closed month be turned into an editable
-- cash row, then edited.
--
-- WHAT THIS DOES NOT COVER, because §6.2 and AC36 do not say it does: a
-- signed-in user inserting, deleting or editing the *amounts* of a bank row in
-- a closed month. RLS lets a member write any row of this table (D14), and the
-- rules above are the ones the spec names.
--
-- The cheap column comparisons come first and the month look-up only when a
-- rule could fire, so the sync's bank-row inserts and updates, which are most
-- of what this trigger sees, never query `closed_months`.
--
-- BEFORE, so a refused change does no work. It returns `old` for a delete and
-- `new` otherwise. Security invoker, `search_path` pinned, revoked from the
-- application roles like every trigger function here (a trigger does not
-- check EXECUTE when it fires).
create function public.enforce_month_lock()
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
        new.excluded_from_totals is distinct from old.excluded_from_totals
        or (
          coalesce(current_setting('finhub.source', true), '') <> 'hold'
          and (
            new.category_id is distinct from old.category_id
            or new.category_source is distinct from old.category_source
          )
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

create trigger transactions_month_lock
  before insert or update or delete on public.transactions
  for each row execute function public.enforce_month_lock();

-- ---------------------------------------------------------------------------
-- 4. The activity log: closing and unlocking a month (AC45)
-- ---------------------------------------------------------------------------

-- Close is an `insert`, unlock a `delete`, entity `month`, as whole-row
-- entries (field null), like the merchant tables: the row, which carries who
-- closed it and when, is in `new_value` on a close and in `old_value` on an
-- unlock. `entity_id` is the table's primary key as text, the month's first day
-- ('2026-09-01'), as `merchant_settings` uses its key. Source `manual` (§6.3:
-- "month (close, unlock) | manual"), then the two overrides of
-- `activity_log_source`; `actor` is `auth.uid()`.
--
-- Insert and delete only. Nothing but `postgres` can update a row of this
-- table, and an update is not a close or an unlock.
--
-- `security definer` with `search_path` pinned, revoked from the application
-- roles, like the log functions of 20260930170000: it is what lets the
-- trigger write a table that no application role can.
create function public.log_closed_month_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (
      auth.uid(), 'month', new.month::text, 'insert', null, null, to_jsonb(new),
      public.activity_log_source('manual')
    );
  else
    insert into public.activity_log (actor, entity, entity_id, action, field, old_value, new_value, source)
    values (
      auth.uid(), 'month', old.month::text, 'delete', null, to_jsonb(old), null,
      public.activity_log_source('manual')
    );
  end if;

  return null;
end;
$$;

revoke all on function public.log_closed_month_changes() from public, anon, authenticated;

create trigger closed_months_activity_log
  after insert or delete on public.closed_months
  for each row execute function public.log_closed_month_changes();

-- ---------------------------------------------------------------------------
-- 5. bank_connections.created_at
-- ---------------------------------------------------------------------------

-- When a connection was created, so that "the newest connection of an
-- institution" (job 1 AC31, job 3 AC14) means something. New connections get
-- the default, `now()`: scripts/bootstrap-connection/ names four columns in
-- its insert and none of them is this one, so it needs no change.
--
-- Existing rows. Adding the column with a default stamps every existing row
-- with this migration's own instant, which is true of none of them. The
-- earliest instant the database already holds for a connection is the closest
-- thing it has to when the connection was created, and it is read from two
-- places:
--   - `connection_accesses.accessed_at`, the moment the first sync run for the
--     connection claimed an access, before it called the bank;
--   - `raw_payloads.fetched_at`, the moment the first stored page arrived,
--     after that call.
-- The bootstrap stores neither (it writes a connection and its accounts and
-- stops), so both are the first moment the sync met the connection, and the
-- earlier of the two is taken. Neither `sync_runs` (its per-connection part is
-- a jsonb array of outcomes, with no timestamp of its own) nor `accounts` (no
-- timestamp) can say anything about a connection.
--
-- A connection with neither an access nor a payload (created and never
-- synced) keeps the migration's instant, which is the `now()` fallback: it
-- sorts after every connection that has been synced.
alter table public.bank_connections
  add column created_at timestamptz not null default now();

update public.bank_connections as bc
   set created_at = first_seen.at
  from (
    select seen.connection_id, min(seen.at) as at
      from (
        select ca.connection_id, ca.accessed_at as at from public.connection_accesses as ca
        union all
        select rp.connection_id, rp.fetched_at as at from public.raw_payloads as rp
      ) as seen
     group by seen.connection_id
  ) as first_seen
 where first_seen.connection_id = bc.id
   and first_seen.at < bc.created_at;
