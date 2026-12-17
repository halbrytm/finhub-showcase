-- Push P3 follow-up (.ai/specs/2026-10-24-push-notifications.md §5 AC17c, owner 2026-10-25: „tylko
-- wydatki od chwili włączenia”; task #149, epic #146; brief .ai/review/push-p3-since-impl.md, "Build" 1):
-- the moments from which (e) is active for a member, so the sync sends (e) only for purchases that
-- first arrived after that moment. The rule itself — drop a candidate row whose arrival is before the
-- member's moment — is pure TypeScript (`_shared/notify/decide.ts`, `decideLargeSpend`); this migration
-- only records the moments and hands them to the sender.
--
-- THE RULE (AC17c). For member M, (e) is active since `since(M)` = the latest of:
--   - the moment the global switch `private.notify_settings.enabled` last went false → true;
--   - the moment M's `notification_settings.large_spend` went false → true, or M's row was inserted
--     with it true;
--   - the moment M last LOWERED `large_spend_threshold_minor` (raising it does not move `since`).
-- A member with no settings row (AC8's defaults) has the global moment only.
--
-- Sections, in this order:
--   1. `private.notify_settings.enabled_at` and its trigger;
--   2. `public.notification_settings.large_spend_since` and its trigger;
--   3. `notification_settings_effective()` re-created with `large_spend_since`.
--
-- 1. `enabled_at timestamptz`, null until the switch is first turned on. BEFORE INSERT OR UPDATE
--    trigger `notify_settings_stamp_enabled_at` (function `private.notify_settings_stamp_enabled_at()`):
--      INSERT                       enabled true → now(), false → null;
--      UPDATE, enabled false → true now();
--      any other UPDATE             the stored value, whatever the statement named.
--    Turning the switch off keeps the stamp (no send happens while it is off anyway, AC21); turning it
--    on again moves it. The owner's out-of-band `update private.notify_settings set enabled = true` is
--    unchanged and stamps by itself. No application role can reach the table (20261025110000).
--
-- 2. `large_spend_since timestamptz`. BEFORE INSERT OR UPDATE trigger
--    `notification_settings_stamp_large_spend_since` (function
--    `private.notification_settings_stamp_large_spend_since()`):
--      INSERT                                       large_spend true → now(), false → null;
--      UPDATE, large_spend false → true             now();
--      UPDATE, threshold strictly lower than stored now();
--      any other UPDATE                             the stored value, whatever the statement named.
--    HOW A MEMBER IS KEPT FROM WRITING IT. `authenticated` keeps P1's table-level INSERT and UPDATE on
--    its own row (20261025110000; tests/push-p1/database.test.ts asserts INSERT and UPDATE on every
--    column of this table for `authenticated`, so no column grant is narrowed). The column is written by
--    the trigger only: the trigger replaces `new.large_spend_since` on every INSERT and UPDATE, from the
--    stored row (OLD) and the statement's `large_spend` / threshold values, so any value a member (or
--    anyone else) names for the column is discarded — over PostgREST, in a direct SQL session as
--    `authenticated`, as `service_role` (which has no write on the table at all) and as `postgres`. The
--    trigger trusts nothing the caller can set besides the two settings it is about, and those can only
--    move `since` to now() — later, never earlier — so a member can only ever narrow their own (e). A
--    member cannot disable or drop the trigger (not the table's owner), and has no DELETE to re-insert
--    a row with an earlier stamp. `postgres`, the owner, could disable the trigger; that is out-of-band
--    repair, as everywhere.
--    Both trigger functions are `security invoker` (they read only OLD/NEW and now()), `search_path = ''`,
--    in `private`, and executable by no application role nor PUBLIC — a trigger function's EXECUTE is
--    checked when the trigger is created, not when it fires.
--
-- 3. `notification_settings_effective()` gains a last column `large_spend_since timestamptz`:
--      no settings row                         the global `enabled_at` (null if never turned on);
--      a row, and both moments known           greatest(global `enabled_at`, row's `large_spend_since`);
--      a row, and either moment null           null.
--    Null means "no known moment", and the sender then sends no (e) to that member (fail closed; Postgres'
--    own `greatest` would skip a null and return the other moment, which is why it is not used bare).
--    A changed result row type cannot be `create or replace`d, so the function is dropped and created
--    again with the same body otherwise (20261025150000's: household members only, AC8's defaults from
--    `notification_settings_defaults()`, ordered by user_id), the same `security definer`,
--    `set search_path = ''`, and the same privileges: executable by `service_role` only. Nothing in the
--    database depends on it (no view; SQL-language callers are not tracked); its callers are the two Edge
--    Functions (`sync`, `notify-checks`) and `scripts/notify-test/`, which select columns by name.
--    `my_notification_settings()` (P2's read; the brief calls it `notification_settings_mine()`) is left
--    exactly as it is and does not return the new column.
--
-- EXISTING ROWS. None of the push migrations is on production yet; still, a row present when this runs
-- is stamped conservatively, never towards sending: a switch already on gets `enabled_at = now()`, a
-- settings row with `large_spend` on gets `large_spend_since = now()`. So (e) for anything already in the
-- app at migration time is never sent.
--
-- NOT HERE: no change to (a), to `notification_sent`, to `push_subscriptions`, to rows, holds or
-- pairing, to any policy or grant of 20261025110000/20261025150000, or to the schedule.

-- ---------------------------------------------------------------------------
-- 1. The global moment
-- ---------------------------------------------------------------------------

alter table private.notify_settings add column enabled_at timestamptz;

-- Before the trigger exists: a switch already on is active from now, never from earlier.
update private.notify_settings set enabled_at = now() where enabled;

create function private.notify_settings_stamp_enabled_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.enabled_at := case when new.enabled then now() else null end;
  elsif new.enabled and not old.enabled then
    new.enabled_at := now();
  else
    new.enabled_at := old.enabled_at;
  end if;
  return new;
end;
$$;

revoke all on function private.notify_settings_stamp_enabled_at() from public, anon, authenticated, service_role;

create trigger notify_settings_stamp_enabled_at
  before insert or update on private.notify_settings
  for each row execute function private.notify_settings_stamp_enabled_at();

-- ---------------------------------------------------------------------------
-- 2. The member's moment
-- ---------------------------------------------------------------------------

alter table public.notification_settings add column large_spend_since timestamptz;

-- Before the trigger exists: a member with (e) already on is active from now, never from earlier.
update public.notification_settings set large_spend_since = now() where large_spend;

create function private.notification_settings_stamp_large_spend_since()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.large_spend_since := case when new.large_spend then now() else null end;
  elsif (new.large_spend and not old.large_spend)
     or new.large_spend_threshold_minor < old.large_spend_threshold_minor then
    new.large_spend_since := now();
  else
    new.large_spend_since := old.large_spend_since;
  end if;
  return new;
end;
$$;

revoke all on function private.notification_settings_stamp_large_spend_since() from public, anon, authenticated, service_role;

create trigger notification_settings_stamp_large_spend_since
  before insert or update on public.notification_settings
  for each row execute function private.notification_settings_stamp_large_spend_since();

-- ---------------------------------------------------------------------------
-- 3. The sender's reader, with the moment
-- ---------------------------------------------------------------------------

drop function public.notification_settings_effective();

create function public.notification_settings_effective()
returns table (
  user_id uuid,
  new_rows boolean,
  broken boolean,
  deadline boolean,
  large_spend boolean,
  month_ready boolean,
  new_rows_mode text,
  large_spend_threshold_minor bigint,
  currency char(3),
  large_spend_since timestamptz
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
    coalesce(s.currency, d.currency)::char(3),
    case
      when s.user_id is null then g.enabled_at
      when g.enabled_at is null or s.large_spend_since is null then null
      else greatest(g.enabled_at, s.large_spend_since)
    end
  from public.household_members as m
  cross join public.notification_settings_defaults() as d
  left join public.notification_settings as s on s.user_id = m.user_id
  left join private.notify_settings as g on true
  order by m.user_id;
$$;

revoke all on function public.notification_settings_effective() from public, anon, authenticated, service_role;
grant execute on function public.notification_settings_effective() to service_role;
