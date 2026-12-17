-- Soft month close (.ai/specs/2026-10-03-soft-month-close.md, board card #67):
-- closing a month marks it reviewed and never blocks a write. Owner's call,
-- 2026-10-03, option b (spec S1).
--
-- DROPPED
--   trigger  public.transactions_month_lock  on public.transactions
--   function public.enforce_month_lock()     (last body: 20261001130000, first:
--                                             20261001120000)
-- That one trigger was the whole freeze: it refused, with SQLSTATE ML001, a
-- member's change of category, category source or `excluded_from_totals` in a
-- closed month, a member's insert, update or delete of a cash entry
-- (`origin = 'manual'`) dated in one, and the sync's category and
-- `excluded_from_totals` writes there (except under `finhub.source = 'hold'`).
-- Cash entries are `transactions` rows, so the same trigger guarded them; no
-- other closed-month guard exists in the schema (grep of ML001 and
-- closed_months over supabase/migrations found none). With the function gone
-- the hold carries' exception to the lock is gone with it (AC4).
--
-- KEPT
--   `finhub.source`, and every trigger that reads it (`activity_log_source`,
--   the hold carries): the activity log still records source `hold` (R20).
--   `closed_months`, its policies and grants, its two BEFORE triggers
--   (`closed_by` is the caller's; a month not yet over cannot be closed) and
--   its activity-log trigger. Closing and unlocking behave as before (AC10).
--
-- CHANGED
--   `check_closed_month_is_over()` is re-created without its `lock table
--   public.transactions in share row exclusive mode`. That lock existed only
--   to serialise a close with a write that had passed the month look-up of the
--   lock trigger but not yet committed (see its comment in 20261001120000).
--   With no look-up there is nothing to serialise with, and it had no other
--   purpose. The "month is over" rule is unchanged.
--
-- ADDED
--   `private.one_time_passes` and two functions over it, for the one-time
--   merchant-memory pass over rows the sync skipped while the lock stood
--   (AC11; spec section 4). The pass itself is in the sync
--   (`supabase/functions/sync/index.ts`), not here: the merchant-memory rule
--   has one copy, `_shared/categorise/lookup.ts`. This migration holds only
--   the marker that makes it run once, and the functions the sync reaches it
--   through (`service_role` has no usage on schema `private`).
--
-- REVERSIBLE (spec section 7): a later forward migration can re-create the
-- guards. Rows written while the lock was off stay as they are.

drop trigger transactions_month_lock on public.transactions;
drop function public.enforce_month_lock();

create or replace function public.check_closed_month_is_over()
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

  return new;
end;
$$;

revoke all on function public.check_closed_month_is_over() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The marker of a one-time pass
-- ---------------------------------------------------------------------------

-- Like `private.carry_settings` (20261003130000): `private` is outside the
-- Data API's schemas and no application role has usage on it; the revoke
-- states the table's own privileges, and RLS is on with no policy. Only
-- `postgres` and the `security definer` functions below read or write it.
create table private.one_time_passes (
  name text primary key,
  done_at timestamptz not null default now()
);

alter table private.one_time_passes enable row level security;
revoke all on private.one_time_passes from public, anon, authenticated, service_role;

-- Whether the named pass has been recorded as done.
create function public.one_time_pass_done(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.one_time_passes as p where p.name = p_name);
$$;

revoke all on function public.one_time_pass_done(text) from public, anon, authenticated;
grant execute on function public.one_time_pass_done(text) to service_role;

-- Records the named pass as done; recording it twice changes nothing.
create function public.mark_one_time_pass_done(p_name text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into private.one_time_passes (name) values (p_name) on conflict (name) do nothing;
$$;

revoke all on function public.mark_one_time_pass_done(text) from public, anon, authenticated;
grant execute on function public.mark_one_time_pass_done(text) to service_role;
