-- Push P2 (.ai/specs/2026-10-24-push-notifications.md §4.1, AC8; board #148, epic #146; brief
-- .ai/review/push-p2-impl.md, "Build" point 4): the read path Więcej → Powiadomienia uses to show a
-- member their own settings, with AC8's defaults when they have no row — without a second copy of
-- the defaults.
--
-- WHY A NEW FUNCTION. P1's `notification_settings_effective()` (20261025110000) is the sender's: a
-- definer, executable by `service_role` only, returning every member. The screen runs under the
-- member's session, so it cannot call it. The brief offers a member-callable view or a definer
-- wrapper; both are refused by tests/rls/household-access.test.ts, which requires that `public` has
-- NO view and NO definer function executable by `authenticated` other than `is_household_member()`.
-- So the member's read path is a SECURITY INVOKER function: it reads `notification_settings` through
-- the member's own RLS (own row, member, aal2) and needs no privilege the member lacks.
--
-- ONE SOURCE OF THE DEFAULTS. AC8's values move into `notification_settings_defaults()`, and P1's
-- `notification_settings_effective()` is re-created (same signature, same rows, same privileges —
-- CREATE OR REPLACE keeps its owner and grants) to read them from there instead of from literals.
-- After this migration the defaults are written once, in section 1. (`_shared/notify/settings.ts`
-- still has a TypeScript copy for the pure decisions of #149/#150; the screen does not read it.)
--
-- Sections, in this order:
--   1. `notification_settings_defaults()`: AC8, once — every kind on, (a) 'per_sync', the threshold
--      100000 grosze (1 000 zł), PLN. One row of the settings columns, no user. IMMUTABLE, INVOKER,
--      `search_path = ''`. Executable by `authenticated` (the invoker function below calls it under
--      the member's role); not by `anon`, `service_role` or `public`.
--   2. `notification_settings_effective()` re-created over (1). Unchanged for every caller: definer,
--      `service_role` only, one row per household member ordered by user_id.
--   3. `my_notification_settings()`: the caller's effective settings. SECURITY INVOKER, STABLE,
--      `search_path = ''`, executable by `authenticated` only. Returns exactly one row (the stored
--      row, or (1)'s values where there is none) for a household member with an aal2 session, and
--      no row for anyone else (`where public.is_household_member()`). It can only ever see the
--      caller's own row: the join is on `auth.uid()` AND the table's RLS
--      (`notification_settings_select_own`) filters to `user_id = auth.uid()` regardless.
--
-- NOTHING ELSE CHANGES. No table, column, constraint, policy or grant of P1 is touched; writes still
-- go straight to `notification_settings` (own row, INSERT/UPDATE, P1's policies) and
-- `push_subscriptions` (own rows, INSERT/DELETE, no UPDATE). The access matrix of 20261025110000's
-- header stands as written.

-- ---------------------------------------------------------------------------
-- 1. AC8's defaults, once
-- ---------------------------------------------------------------------------

create function public.notification_settings_defaults()
returns table (
  new_rows boolean,
  broken boolean,
  deadline boolean,
  large_spend boolean,
  month_ready boolean,
  new_rows_mode text,
  large_spend_threshold_minor bigint,
  currency char(3)
)
language sql
immutable
security invoker
set search_path = ''
as $$
  select true, true, true, true, true, 'per_sync'::text, 100000::bigint, 'PLN'::char(3);
$$;

revoke all on function public.notification_settings_defaults() from public, anon, authenticated, service_role;
grant execute on function public.notification_settings_defaults() to authenticated;

-- ---------------------------------------------------------------------------
-- 2. The sender's reader, over the same defaults
-- ---------------------------------------------------------------------------

create or replace function public.notification_settings_effective()
returns table (
  user_id uuid,
  new_rows boolean,
  broken boolean,
  deadline boolean,
  large_spend boolean,
  month_ready boolean,
  new_rows_mode text,
  large_spend_threshold_minor bigint,
  currency char(3)
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    m.user_id,
    coalesce(s.new_rows, d.new_rows),
    coalesce(s.broken, d.broken),
    coalesce(s.deadline, d.deadline),
    coalesce(s.large_spend, d.large_spend),
    coalesce(s.month_ready, d.month_ready),
    coalesce(s.new_rows_mode, d.new_rows_mode),
    coalesce(s.large_spend_threshold_minor, d.large_spend_threshold_minor),
    coalesce(s.currency, d.currency)::char(3)
  from public.household_members as m
  cross join public.notification_settings_defaults() as d
  left join public.notification_settings as s on s.user_id = m.user_id
  order by m.user_id;
$$;

-- Restated, though CREATE OR REPLACE keeps them: the sender only.
revoke all on function public.notification_settings_effective() from public, anon, authenticated, service_role;
grant execute on function public.notification_settings_effective() to service_role;

-- ---------------------------------------------------------------------------
-- 3. The member's own settings, for the screen
-- ---------------------------------------------------------------------------

create function public.my_notification_settings()
returns table (
  new_rows boolean,
  broken boolean,
  deadline boolean,
  large_spend boolean,
  month_ready boolean,
  new_rows_mode text,
  large_spend_threshold_minor bigint,
  currency char(3)
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    coalesce(s.new_rows, d.new_rows),
    coalesce(s.broken, d.broken),
    coalesce(s.deadline, d.deadline),
    coalesce(s.large_spend, d.large_spend),
    coalesce(s.month_ready, d.month_ready),
    coalesce(s.new_rows_mode, d.new_rows_mode),
    coalesce(s.large_spend_threshold_minor, d.large_spend_threshold_minor),
    coalesce(s.currency, d.currency)::char(3)
  from public.notification_settings_defaults() as d
  left join public.notification_settings as s on s.user_id = auth.uid()
  where public.is_household_member();
$$;

revoke all on function public.my_notification_settings() from public, anon, authenticated, service_role;
grant execute on function public.my_notification_settings() to authenticated;
