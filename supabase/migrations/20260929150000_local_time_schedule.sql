-- Step 4.3 of .ai/specs/2026-09-16-eb-sync-and-history-import.md: the
-- schedule follows Polish local time, all year (AC46, amended 2026-09-29 by
-- the owner, brief D22), and a firing at any other Polish local hour sends
-- nothing (AC59).
--
-- WHY LOCAL TIME, NOT A FIXED UTC HOUR (D22). The owner matches the sync to
-- when he actually spends and opens the app — 07:00, 13:00 and 20:00, his
-- clock, not the server's. Step 4.1's job
-- (20260923110000_scheduled_sync.sql) fired at a fixed UTC hour, which is
-- exactly wrong for this: Warsaw is UTC+1 under CET and UTC+2 under CEST, so
-- a fixed UTC hour silently drifts by one hour, twice a year, at each DST
-- change — the owner would see the sync move against his own clock without
-- anyone having touched the schedule.
--
-- WHY AN HOURLY-PATTERN CRON PLUS A GATE, RATHER THAN A FIXED UTC CRON.
-- pg_cron itself only ever fires in UTC (cron.timezone is a server-wide
-- setting this migration does not touch, and changing a shared setting to
-- chase one job's local time would move every other job on it too). There
-- is no cron expression that means "07:00, 13:00 and 20:00 Europe/Warsaw,
-- following DST" — cron syntax has no timezone-aware field. So the job is
-- scheduled at every UTC hour that COULD be 07:00, 13:00 or 20:00 Warsaw
-- time under either offset, and a gate function, evaluated at the moment
-- each firing actually runs, decides whether this particular firing is the
-- real one:
--   Warsaw local hour = UTC hour + 1 (CET, winter) or UTC hour + 2 (CEST, summer)
--   local 07:00 -> UTC 06:00 (CET) or UTC 05:00 (CEST)
--   local 13:00 -> UTC 12:00 (CET) or UTC 11:00 (CEST)
--   local 20:00 -> UTC 19:00 (CET) or UTC 18:00 (CEST)
-- union: 05, 06, 11, 12, 18, 19 -- exactly the cron.schedule pattern below.
-- On any ordinary day this fires the job six times and the gate lets three
-- of the six through -- the three that are actually due are always exactly
-- three, per below.
--
-- WHY A DST-CHANGE DAY STILL YIELDS EXACTLY THREE DUE FIRINGS. The EU
-- switches at 01:00 UTC, so five of the six firings for that day and the
-- sixth all see a single, consistent offset -- the switch never lands
-- between two of this job's own firing times (05/06, 11/12, 18/19 UTC are
-- each over an hour after 01:00 UTC). On the day clocks fall back
-- (Europe/Warsaw goes from CEST to CET at 01:00 UTC, e.g. 2026-10-25): every
-- firing that day sees CET, so the three CEST-shaped firings (05, 11, 18)
-- are NOT due and the three CET-shaped ones (06, 12, 19) ARE -- three due,
-- not six and not zero. Symmetrically, on the day clocks spring forward
-- (CET to CEST, e.g. 2027-03-28): every firing that day sees CEST, so
-- 05/11/18 are due and 06/12/19 are not -- three again. The gate is
-- evaluated per firing, from the actual instant it runs, so this falls out
-- of private.sync_due_at rather than needing to be special-cased for either
-- transition day.
--
-- THE PSD2 ARITHMETIC (brief D22). Three of the four daily accesses per
-- connection (step 1.3, 20260919162115_connection_access_budget.sql) go to
-- this schedule; the fourth stays free for a manual run (AC35,
-- scripts/run-sync/) or a retry, the same headroom step 4.1 reasoned about
-- for two scheduled runs and the owner is now spending a third of.
--
-- private.trigger_scheduled_sync() ITSELF IS UNCHANGED. It is on production
-- and verified (AGENTS.md); this migration does not touch it, its Vault
-- reads, or its revoke block. It gains a gate in front of it instead:
-- private.sync_due_at (pure, no side effects, decides whether an instant is
-- a due Warsaw local hour) and private.trigger_scheduled_sync_if_due (the
-- new pg_cron target, which calls trigger_scheduled_sync() only when the
-- gate says yes -- AC59: on every other firing it sends no request and
-- therefore spends no PSD2 access).
--
-- THE CLOCK-AS-PARAMETER PATTERN is public.claim_connection_access's
-- (20260919162115_connection_access_budget.sql, "p_now timestamptz default
-- now()"): trigger_scheduled_sync_if_due takes p_now the same way, so a
-- test can drive it across a DST change without waiting for one, and no
-- production caller ever needs to pass it explicitly.
--
-- HOW THE EXISTING JOB IS RESCHEDULED. Read: pg_cron 1.6.4's
-- cron.schedule(job_name, schedule, command) is documented nowhere in this
-- image (no README ships with the extension; checked
-- /nix/store/*-pg_cron-1.6.4/share/postgresql/extension/, only the
-- versioned .sql upgrade scripts, none of which are prose). So the actual
-- behaviour was read the only way available: exercised directly against
-- the local stack's installed pg_cron 1.6.4. Calling cron.schedule twice
-- with the same job name updates the existing row in place -- same jobid,
-- new schedule and command, one row -- rather than creating a duplicate.
-- (`select cron.schedule('probe','0 1 * * *','select 1;'); select
-- cron.schedule('probe','0 2 * * *','select 2;');` left exactly one row in
-- cron.job for jobname = 'probe', jobid unchanged, schedule and command
-- both updated to the second call's values; cron.unschedule('probe') then
-- removed it, confirming the row was singular throughout.) So the
-- cron.schedule call below, using the same job name 'finhub-sync' step 4.1
-- already created, updates that job's schedule and command rather than
-- scheduling a second one; cron.unschedule is not needed here.
--
-- Style follows 20260923110000_scheduled_sync.sql and, before it,
-- 20260919162115_connection_access_budget.sql: security definer with a
-- pinned search_path, every name schema-qualified, and an explicit
-- revoke-then-grant block for every new object (AC49 continues to hold).

-- ---------------------------------------------------------------------------
-- The gate: is this instant a due Polish local hour?
-- ---------------------------------------------------------------------------

-- Pure: reads no table, writes nothing, and its result depends only on its
-- argument and the server's timezone database. "p_at at time zone
-- 'Europe/Warsaw'" converts an instant to Warsaw wall-clock time, correctly
-- following CET/CEST because Europe/Warsaw is a named zone, not a fixed
-- offset -- the same operation Postgres's own two-argument timezone(text,
-- timestamptz) performs, which is itself marked immutable in this
-- database's own pg_proc (checked: `select provolatile from pg_proc where
-- proname = 'timezone' and pronargs = 2` shows 'i' for the
-- (text, timestamptz) overload) -- so marking this function immutable
-- matches Postgres's own precedent for the identical underlying operation.
--
-- security definer + search_path = '' for the same reason as
-- claim_connection_access and trigger_scheduled_sync: nothing here is
-- resolved through a caller's search_path, and no privilege is actually
-- needed since no table is touched -- the revoke block below is the AC49
-- privilege proof, not a requirement this function's own body creates.
create function private.sync_due_at(p_at timestamptz)
returns boolean
language sql
immutable
security definer
set search_path = ''
as $$
  select extract(hour from p_at at time zone 'Europe/Warsaw')::int in (7, 13, 20);
$$;

revoke all on function private.sync_due_at(timestamptz)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The new pg_cron target: trigger the sync only when the gate says yes
-- ---------------------------------------------------------------------------

-- p_now defaults to now(), exactly as public.claim_connection_access's p_now
-- does, so production never has to pass it and a test can drive the gate
-- across a DST change by passing an invented instant.
--
-- AC59: when private.sync_due_at(p_now) is false, this returns without ever
-- calling private.trigger_scheduled_sync() -- no Vault read, no
-- net.http_post, no PSD2 access spent, for every one of the three UTC
-- firings a day that are not actually 07:00/13:00/20:00 Warsaw time.
create function private.trigger_scheduled_sync_if_due(p_now timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.sync_due_at(p_now) then
    perform private.trigger_scheduled_sync();
  end if;
end;
$$;

-- Same AC49 reasoning as private.trigger_scheduled_sync() itself
-- (20260923110000_scheduled_sync.sql): no application role, nor the PUBLIC
-- pseudo-role, may call this, directly or through the REST API (moot for
-- the latter -- `private` is not among supabase/config.toml's exposed
-- schemas). Only postgres, the pg_cron job owner below, may ever call it,
-- by owning the function, not by any grant.
revoke all on function private.trigger_scheduled_sync_if_due(timestamptz)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Reschedule the existing job: same name, new hourly pattern, new target
-- ---------------------------------------------------------------------------

-- 'finhub-sync' already exists, created by 20260923110000_scheduled_sync.sql
-- at '0 10,16 * * *' calling private.trigger_scheduled_sync() directly.
-- Calling cron.schedule again with the same job name updates that job in
-- place (see the empirical note above) -- there is exactly one row in
-- cron.job for jobname = 'finhub-sync' after this statement, and it is not
-- left on '0 10,16 * * *'. Runs as the role that (re)scheduled it (postgres,
-- since migrations run as postgres); fully schema-qualified, as cron jobs
-- get no special search_path.
select cron.schedule(
  'finhub-sync',
  '0 5,6,11,12,18,19 * * *',
  $$select private.trigger_scheduled_sync_if_due();$$
);
