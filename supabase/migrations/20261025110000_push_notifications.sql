-- Push P1 (.ai/specs/2026-10-24-push-notifications.md §6, §7, §8, §10, §11 row P1, §12; board #147,
-- epic #146; brief .ai/review/push-p1-impl.md): the database behind push notifications. Satisfies at
-- the database AC7 (a member reads and changes only their own settings and subscriptions), AC8's
-- defaults (one function), AC21 (the global switch, seeded OFF), the storage AC5a/AC6 act on, and
-- §6's "once" guard (unique member + kind + occurrence key).
--
-- NOT HERE (later tasks): the screen and the service worker (P2), which insert and delete
-- subscriptions and write settings; any sender — the sync's (a)/(e) (P3) and the scheduled checks'
-- (b)/(c)/(a) daily/(f) (P4) — and every decision of who gets what. Nothing here sends anything, no
-- trigger fires on a transaction, and no row is seeded except the switch. The owner's test send is
-- `scripts/notify-test/` (P1), connecting as `postgres`. Not logged to `activity_log`: a member's
-- device and preferences, not household data (as `banner_dismissals`, 20261003100000).
--
-- Sections, in this order:
--   1. `push_subscriptions`: one row per device per member;
--   2. `notification_settings` and `notification_settings_effective()`, the one place AC8's
--      defaults live;
--   3. `notification_sent`: the "once" ledger;
--   4. the global switch `private.notify_settings` and `notifications_enabled()`.
--
-- TABLES. `push_subscriptions` (id, `user_id` → auth.users ON DELETE CASCADE, `endpoint` unique,
-- `p256dh`, `auth`, `created_at`, `last_success_at`). `endpoint` must be an absolute http(s) URL with
-- no whitespace; `p256dh` must be base64url of 65 octets (87 characters, optional one `=`) and `auth`
-- of 16 octets (22 characters, optional `==`) — the Push API's key sizes (RFC 8291 §3.2), so a
-- malformed key is refused at insert rather than at the first send. An endpoint is a device
-- identifier (personal data, spec §6): it is unique across members, so one device's subscription
-- belongs to one member at a time.
-- `notification_settings` (`user_id` primary key → auth.users ON DELETE CASCADE, booleans `new_rows`
-- (a), `broken` (b), `deadline` (c), `large_spend` (e), `month_ready` (f), `new_rows_mode` in
-- ('per_sync', 'daily'), `large_spend_threshold_minor` bigint > 0, in grosze, and its `currency`
-- char(3), default and only value 'PLN' (`notification_settings_currency_check`) — AGENTS.md's
-- integer minor units plus an ISO-4217 code, in the budget tables' shape (20261023100000); spec §4.1
-- states the threshold in zł). The setting columns have NO column defaults: a row states every
-- value, and the defaults exist once, in `notification_settings_effective()` (brief: "not
-- scattered"). No row = AC8: every kind on, `per_sync`, 100000 grosze (1 000 zł), PLN.
-- `notification_sent` (`user_id` → auth.users ON DELETE CASCADE, `kind` — the settings' column name
-- of the kind: 'new_rows', 'broken', 'deadline', 'large_spend', 'month_ready' — `occurrence_key`
-- text, neither empty nor whitespace only, `sent_at`), with `notification_sent_once` UNIQUE
-- (user_id, kind, occurrence_key): a second insert of the same occurrence fails (23505) or, with
-- `on conflict do nothing`, inserts nothing, for every role, so "once" holds against two concurrent
-- senders. The keys are spec §6's (ids, a Warsaw date, a level, a month); the table has no column
-- for an amount or a merchant, and a sender must not put either into the key.
--
-- ACCESS, per table and role (`anon` has nothing anywhere; `public` has nothing):
--   push_subscriptions
--     authenticated  SELECT, DELETE own rows; INSERT own rows of (user_id, endpoint, p256dh, auth)
--                    only — `id`, `created_at` and `last_success_at` take their defaults; no UPDATE.
--                    Policies: `user_id = auth.uid() and public.is_household_member()` (a member row
--                    AND an aal2 session). Another member's row is invisible (read, delete affect 0
--                    rows); an insert naming another member's `user_id` is refused (42501).
--     service_role   SELECT, DELETE (the sender: a 404/410 deletes, AC6) and UPDATE of
--                    `last_success_at` only; no INSERT. Bypasses RLS (Supabase's role attribute).
--   notification_settings
--     authenticated  SELECT, INSERT, UPDATE own row (same predicate); no DELETE.
--     service_role   nothing directly: the sender reads `notification_settings_effective()`.
--   notification_sent
--     authenticated  SELECT own rows; never INSERT, UPDATE or DELETE.
--     service_role   SELECT, INSERT; no UPDATE or DELETE.
--   private.notify_settings: no application role (as `private.carry_settings`, 20261003130000).
--   `postgres` keeps owner access everywhere (out-of-band repair, the owner's test send).
--
-- FUNCTIONS. Both are `security definer`, `set search_path = ''`, executable by `service_role` only
-- (revoked from `public`, `anon`, `authenticated`), so the definer allow-list for `authenticated` in
-- tests/rls/household-access.test.ts (only `is_household_member()`) is unchanged and no view is added.
-- `notification_settings_effective()` returns one row per HOUSEHOLD MEMBER (`household_members`,
-- which `service_role` cannot read directly — hence definer) with their stored settings or AC8's
-- defaults, ordered by user_id: a user no longer in the household gets no row, so a sender driven by
-- it notifies nobody outside the household. `notifications_enabled()` returns the switch, false
-- when the row is missing (fail closed).
--
-- THE SWITCH (AC21, spec §10). `private.notify_settings`, one row (a boolean primary key that can
-- only be true), `enabled` seeded FALSE. The migration never turns it on: that is the owner's
-- out-of-band `update private.notify_settings set enabled = true` (and `= false` stops every send
-- without a deploy). Every sender must check `public.notifications_enabled()` before sending.

-- ---------------------------------------------------------------------------
-- 1. push_subscriptions
-- ---------------------------------------------------------------------------

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  last_success_at timestamptz,
  constraint push_subscriptions_endpoint_key unique (endpoint),
  constraint push_subscriptions_endpoint_check check (endpoint ~ '^https?://[^[:space:]]+$'),
  constraint push_subscriptions_p256dh_check check (p256dh ~ '^[A-Za-z0-9_-]{87}=?$'),
  constraint push_subscriptions_auth_check check (auth ~ '^[A-Za-z0-9_-]{22}(==)?$')
);

create index push_subscriptions_user_id_idx on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;

create policy push_subscriptions_select_own on public.push_subscriptions
  for select to authenticated
  using (user_id = auth.uid() and public.is_household_member());
create policy push_subscriptions_insert_own on public.push_subscriptions
  for insert to authenticated
  with check (user_id = auth.uid() and public.is_household_member());
create policy push_subscriptions_delete_own on public.push_subscriptions
  for delete to authenticated
  using (user_id = auth.uid() and public.is_household_member());

revoke all on public.push_subscriptions from public, anon, authenticated, service_role;
grant select, delete on public.push_subscriptions to authenticated;
grant insert (user_id, endpoint, p256dh, auth) on public.push_subscriptions to authenticated;
grant select, delete on public.push_subscriptions to service_role;
grant update (last_success_at) on public.push_subscriptions to service_role;

-- ---------------------------------------------------------------------------
-- 2. notification_settings and the defaults
-- ---------------------------------------------------------------------------

create table public.notification_settings (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  new_rows boolean not null,
  broken boolean not null,
  deadline boolean not null,
  large_spend boolean not null,
  month_ready boolean not null,
  new_rows_mode text not null,
  large_spend_threshold_minor bigint not null,
  currency char(3) not null default 'PLN',
  constraint notification_settings_new_rows_mode_check check (new_rows_mode in ('per_sync', 'daily')),
  constraint notification_settings_threshold_check check (large_spend_threshold_minor > 0),
  constraint notification_settings_currency_check check (currency = 'PLN')
);

alter table public.notification_settings enable row level security;

create policy notification_settings_select_own on public.notification_settings
  for select to authenticated
  using (user_id = auth.uid() and public.is_household_member());
create policy notification_settings_insert_own on public.notification_settings
  for insert to authenticated
  with check (user_id = auth.uid() and public.is_household_member());
create policy notification_settings_update_own on public.notification_settings
  for update to authenticated
  using (user_id = auth.uid() and public.is_household_member())
  with check (user_id = auth.uid() and public.is_household_member());

revoke all on public.notification_settings from public, anon, authenticated, service_role;
grant select, insert, update on public.notification_settings to authenticated;

-- AC8's defaults, in one place: every kind on, (a) per sync, the threshold 1 000 zł (100000 grosze).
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
  currency char(3)
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    m.user_id,
    coalesce(s.new_rows, true),
    coalesce(s.broken, true),
    coalesce(s.deadline, true),
    coalesce(s.large_spend, true),
    coalesce(s.month_ready, true),
    coalesce(s.new_rows_mode, 'per_sync'),
    coalesce(s.large_spend_threshold_minor, 100000::bigint),
    coalesce(s.currency, 'PLN')::char(3)
  from public.household_members as m
  left join public.notification_settings as s on s.user_id = m.user_id
  order by m.user_id;
$$;

revoke all on function public.notification_settings_effective() from public, anon, authenticated, service_role;
grant execute on function public.notification_settings_effective() to service_role;

-- ---------------------------------------------------------------------------
-- 3. notification_sent: the "once" ledger
-- ---------------------------------------------------------------------------

create table public.notification_sent (
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null,
  occurrence_key text not null,
  sent_at timestamptz not null default now(),
  constraint notification_sent_once unique (user_id, kind, occurrence_key),
  constraint notification_sent_kind_check
    check (kind in ('new_rows', 'broken', 'deadline', 'large_spend', 'month_ready')),
  constraint notification_sent_occurrence_key_check check (occurrence_key !~ '^[[:space:]]*$')
);

alter table public.notification_sent enable row level security;

create policy notification_sent_select_own on public.notification_sent
  for select to authenticated
  using (user_id = auth.uid() and public.is_household_member());

revoke all on public.notification_sent from public, anon, authenticated, service_role;
grant select on public.notification_sent to authenticated;
grant select, insert on public.notification_sent to service_role;

-- ---------------------------------------------------------------------------
-- 4. The global switch (AC21)
-- ---------------------------------------------------------------------------

-- One row, enforced by a boolean primary key that can only be true. `private` is outside the Data
-- API's schemas and no application role has usage on it (20260923110000); the revoke states the
-- table's own privileges as well, and RLS is on with no policy. Seeded OFF.
create table private.notify_settings (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false
);

insert into private.notify_settings (singleton, enabled) values (true, false);

alter table private.notify_settings enable row level security;
revoke all on private.notify_settings from public, anon, authenticated, service_role;

create function public.notifications_enabled()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.enabled from private.notify_settings as s), false);
$$;

revoke all on function public.notifications_enabled() from public, anon, authenticated, service_role;
grant execute on function public.notifications_enabled() to service_role;
