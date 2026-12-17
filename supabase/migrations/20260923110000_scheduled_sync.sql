-- Step 4.1 of .ai/specs/2026-09-16-eb-sync-and-history-import.md: pg_cron
-- invokes the sync function on a schedule, without any human present.
--
-- WHY TWICE A DAY (brief D21, AC46). Enable Banking's PSD2 access budget is
-- four accesses per connection per 24 hours (step 1.3,
-- 20260919162115_connection_access_budget.sql). The owner's call is to spend
-- exactly half of that budget on the unattended schedule — 10:00 and 16:00
-- UTC — and keep the other two accesses free for a manual run triggered
-- from a laptop (AC35, scripts/run-sync/) without ever risking the fifth
-- access being refused by the budget this same day. UTC is used verbatim,
-- not local time, so the schedule does not silently shift under DST; in
-- Warsaw that lands at 12:00/18:00 in summer and 11:00/17:00 in winter.
--
-- WHY VAULT, NOT A LITERAL VALUE (AC47). This statement is forward-only and
-- replayed by every environment from `npm run db:reset` to production
-- (AGENTS.md, "supabase/migrations/"). The three values the scheduled call
-- needs — the sync function's own URL, the project's publishable key, and
-- SYNC_TRIGGER_SECRET (supabase/functions/_shared/eb/callerAuth.ts) — differ
-- per environment, and one of the three is a credential. A literal in this
-- file would be wrong the moment it left the machine it was written on, and
-- SYNC_TRIGGER_SECRET is exactly the value AGENTS.md forbids ever writing
-- into a tracked file. Vault is read BY NAME, at call time, inside the
-- security definer function below — never at migration-apply time, and
-- never copied into a column, a log or a return value.
--
-- WHY RAISE ON A MISSING SECRET (AC48). §7.1 of the spec runs this function
-- through pg_net, which is fire-and-forget from the caller's perspective:
-- `net.http_post` enqueues a request and returns immediately, so a
-- plpgsql function that swallowed a missing secret and simply skipped the
-- call would fail *silently* — no row anywhere would say why nothing ever
-- synced. Raising turns a misconfigured environment into a failed row in
-- pg_cron's own `cron.job_run_details`, which is the loudest place available
-- to a job that has no caller waiting on its result. The function raises
-- before it ever reaches `net.http_post`, so a missing secret queues no
-- request at all.
--
-- THE JOB EXISTS BUT DOES NOTHING ON AN UNFILLED VAULT. This migration
-- creates the `finhub-sync` job and the function it calls in every
-- environment it runs in, including the local test stack, where the three
-- Vault secrets are never set by `pretest` (AGENTS.md: "db:reset wipes
-- Vault, and a value left behind would let the local job fire" — a test run
-- must never spend a real PSD2 access or call a real bank). On such an
-- environment the job still fires on schedule, the function still raises
-- for the first missing secret, and pg_cron records the failure — a schema
-- that is safe to replay everywhere, at the cost of an expected failed job
-- run on any environment whose Vault has not been filled.
--
-- Style follows 20260919162115_connection_access_budget.sql: security
-- definer with a pinned search_path, and an explicit revoke-then-grant
-- block for every new object.

-- ---------------------------------------------------------------------------
-- Extensions
-- ---------------------------------------------------------------------------

-- pg_cron's own install script creates its target schema itself when given
-- an explicit, not-yet-existing SCHEMA clause; pre-creating "cron" first and
-- letting the extension re-create it fails ("schema cron already exists"),
-- confirmed against the local stack (pg_cron 1.6.4). `cron.job`,
-- `cron.job_run_details` and `cron.schedule` all end up in the `cron`
-- schema, the name every Supabase cron example and this migration's own
-- `cron.schedule` call below assume.
create extension if not exists pg_cron with schema cron;

-- pg_net's install script contains its own internal `create schema if not
-- exists net`, and errors ("schema net is not a member of extension pg_net")
-- if that schema already exists from anywhere else — so, unlike pg_cron
-- above, pg_net must be created WITHOUT an explicit SCHEMA clause, letting
-- its own script create and own `net`. Confirmed against the local stack
-- (pg_net 0.20.4): `net.http_post` and the rest of the pg_net functions land
-- in the `net` schema either way.
create extension if not exists pg_net;

-- supabase_vault (0.3.1) is already installed by Supabase's own local and
-- production bootstrap, pinned to the `vault` schema by its control file
-- (`schema = vault`); nothing to enable here.

-- ---------------------------------------------------------------------------
-- A schema PostgREST does not expose
-- ---------------------------------------------------------------------------

-- supabase/config.toml's [api] "schemas" is ["public", "graphql_public"]
-- only, so anything created in `private` is unreachable through the Data
-- API under any role, by construction — not merely by a grant this
-- migration could get wrong. The function below still gets its own
-- explicit revoke block (below), because AC49 asks for a privilege proof,
-- not only an unreachable route.
create schema private;

revoke all on schema private from public, anon, authenticated, service_role;
-- No grant to anyone: postgres owns this schema (it is the role every
-- migration runs as) and an object's owner always has full privileges on
-- it, without needing a grant. Nobody else has any reason to reach in here.

-- ---------------------------------------------------------------------------
-- The scheduled call
-- ---------------------------------------------------------------------------

-- security definer + search_path = '' for the same reason as
-- claim_connection_access and is_household_member: every name referenced
-- inside is schema-qualified, so the function's behaviour cannot be changed
-- by a caller's search_path, and it runs with the privileges of its owner
-- (postgres) regardless of who — nobody but postgres can, see the revoke
-- block below — ends up calling it.
create function private.trigger_scheduled_sync()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_publishable_key text;
  v_trigger_secret text;
begin
  -- Read all three by name before checking any of them, so the check below
  -- sees a consistent snapshot and the function never calls net.http_post
  -- having read only part of its configuration.
  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'finhub_sync_url';

  select decrypted_secret into v_publishable_key
  from vault.decrypted_secrets where name = 'finhub_publishable_key';

  select decrypted_secret into v_trigger_secret
  from vault.decrypted_secrets where name = 'finhub_sync_trigger_secret';

  -- AC48: missing OR empty, and never the value itself in the message —
  -- only which secret NAME was missing. Checked in a fixed order so the
  -- message is deterministic when more than one is absent; every branch
  -- raises before net.http_post is ever reached, so no request is queued.
  if v_url is null or v_url = '' then
    raise exception
      'private.trigger_scheduled_sync: missing Vault secret "finhub_sync_url"';
  end if;
  if v_publishable_key is null or v_publishable_key = '' then
    raise exception
      'private.trigger_scheduled_sync: missing Vault secret "finhub_publishable_key"';
  end if;
  if v_trigger_secret is null or v_trigger_secret = '' then
    raise exception
      'private.trigger_scheduled_sync: missing Vault secret "finhub_sync_trigger_secret"';
  end if;

  -- Two gates, both satisfied here (supabase/functions/_shared/eb/callerAuth.ts,
  -- supabase/functions/sync/index.ts top): "apikey" and "Authorization:
  -- Bearer <publishable key>" pass the platform's own verify_jwt gate;
  -- X-Finhub-Sync-Trigger passes this deployment's own SYNC_TRIGGER_SECRET
  -- check. Body is "{}" — an unscoped run of every active connection
  -- (parseSyncRequestBody in supabase/functions/sync/index.ts treats an
  -- empty-or-"{}" body with no connection_id as "sync every active
  -- connection"), exactly what the schedule, as opposed to AC35's local
  -- single-connection trigger, is for.
  --
  -- Timeout: 60 seconds. The Edge Function does not answer until the whole
  -- run finishes (supabase/functions/sync/index.ts computes the full sync
  -- synchronously before returning), and a real run pages through two
  -- banks' transactions, so a short timeout would misreport a slow-but-
  -- successful run as a failed request in net._http_response. 60s is
  -- generous next to the 30s per-request timeout the sync itself uses
  -- against Enable Banking (supabase/functions/sync/index.ts
  -- REQUEST_TIMEOUT_MS) while still well inside typical Edge Function
  -- wall-clock limits. This bound is on pg_net's own bookkeeping of the
  -- request, not on the sync run itself: the run's effects are already
  -- committed to the database regardless of whether pg_net is still
  -- waiting when it happens.
  perform net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', v_publishable_key,
      'Authorization', 'Bearer ' || v_publishable_key,
      'X-Finhub-Sync-Trigger', v_trigger_secret
    ),
    timeout_milliseconds := 60000
  );
end;
$$;

-- AC49: no application role — anon, authenticated, service_role — nor the
-- PUBLIC pseudo-role may call this, directly or through the REST API
-- (moot for the latter: `private` is not in supabase/config.toml's exposed
-- schemas, so PostgREST has no route to it at all). It spends a PSD2
-- access, the same reasoning 20260919162115_connection_access_budget.sql
-- already applied to claim_connection_access. Nobody is granted execute
-- afterwards, including service_role: only postgres, the pg_cron job
-- owner below, may ever call it, and postgres has that by owning the
-- function, not by any grant.
revoke all on function private.trigger_scheduled_sync() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The schedule
-- ---------------------------------------------------------------------------

-- Runs as the role that scheduled it (postgres, since migrations run as
-- postgres — cron.job.username defaults to the scheduling role and gates
-- execution with a row policy on cron.job comparing it to CURRENT_USER).
-- Fully schema-qualified: cron jobs get no special search_path.
select cron.schedule(
  'finhub-sync',
  '0 10,16 * * *',
  $$select private.trigger_scheduled_sync();$$
);
