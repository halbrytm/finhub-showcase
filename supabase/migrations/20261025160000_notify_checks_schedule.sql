-- Push P4 (.ai/specs/2026-10-24-push-notifications.md §4.2, §7, §8; board #150, epic #146; brief
-- .ai/review/push-p4-impl.md, "Build" 2): the schedule of the notification checks — (b), (c) at every
-- check; (a)'s daily digest and (f) only at the one after 20:00 — and the one privilege their sender
-- lacks. The checks themselves are the Edge Function `notify-checks`
-- (supabase/functions/notify-checks/index.ts, `_shared/notify/checks.ts`).
--
-- WHEN. A few minutes after each scheduled sync: 07:10, 13:10 and 20:10 Europe/Warsaw, all year. The
-- sync's job (`finhub-sync`, 20260929150000_local_time_schedule.sql) is fired at :00 and its pg_net
-- request waits up to 60 seconds for the run (20260923110000); ten minutes leave the run time to
-- finish its writes before the checks read them. DST is handled exactly as the sync's job handles it:
-- pg_cron fires only in UTC, so the job fires at minute 10 of every UTC hour that can be 07, 13 or 20
-- in Warsaw under CET or CEST (05, 06, 11, 12, 18, 19 UTC), and the gate decides per firing from the
-- actual instant. The gate is the sync's own `private.sync_due_at(p_at)` — Warsaw hour in (7, 13, 20)
-- — reused rather than restated, so the checks follow the sync's hours by construction: 07:10 is hour
-- 7, and the CEST-shaped firing that lands at 06:10 or 08:10 Warsaw is not due. On a clock-change day
-- every firing that day sees one offset (the EU switches at 01:00 UTC), so exactly three are due, as
-- the sync's migration argues.
--
-- WHICH CHECK IS THE EVENING ONE. The due firing whose Warsaw hour is 20 sends `{"evening": true}`;
-- the 07:10 and 13:10 firings send `{"evening": false}`. The function reads only that flag
-- (`parseCheckRequestBody`) and has no clock rule of its own for it.
--
-- HOW IT CALLS. As `private.trigger_scheduled_sync()` calls the sync: `net.http_post` with the
-- publishable key as `apikey` and `Authorization: Bearer` (the platform's verify_jwt gate) and the
-- deployment's SYNC_TRIGGER_SECRET as `X-Finhub-Sync-Trigger` (the function's own gate,
-- `_shared/eb/callerAuth.ts` — function secrets are project-wide, so `notify-checks` checks the same
-- secret the sync does). Three Vault secrets, read BY NAME at call time, never copied anywhere:
--   finhub_notify_checks_url   NEW — the notify-checks function's own URL (the owner adds it);
--   finhub_publishable_key     the sync's, reused;
--   finhub_sync_trigger_secret the sync's, reused.
-- A missing or empty one raises (naming the secret, never a value) before any request is queued —
-- the sync's AC48 reasoning: pg_net is fire-and-forget, so a silent skip would leave no trace, and a
-- raise leaves a failed row in `cron.job_run_details`. The local test stack never fills Vault
-- (tests/sync/schedule.test.ts asserts it is empty), so there the job fires, raises and queues
-- nothing — safe to replay everywhere, at the cost of an expected failed job run on an unfilled Vault.
-- Timeout 60 s: the function answers after its sends.
--
-- THE PRIVILEGE. The checks read the newest backup (AC13: "the newest backup becomes older than 8
-- calendar days", job 3 AC12's amber) as `service_role`, and `public.backups` grants `service_role`
-- nothing (20260921103000). Granted here: SELECT of `id` and `ran_at` only — the two columns the check
-- reads (the occurrence key and the age). Not `file_name`, `encrypted_size_bytes` or `row_counts`, and
-- no write. `authenticated` and `anon` are unchanged.
--
-- OBJECTS, and who may call them (the sync's AC49 pattern: no application role, nor PUBLIC, may call
-- either function; only `postgres`, the job's owner, by owning them):
--   private.trigger_notify_checks(p_evening boolean)      — reads Vault, raises or posts;
--   private.trigger_notify_checks_if_due(p_now timestamptz default now())
--                                                         — the gate: posts only when
--                                                           `private.sync_due_at(p_now)`, with
--                                                           p_evening = (Warsaw hour of p_now = 20);
--   cron job `finhub-notify-checks`, '10 5,6,11,12,18,19 * * *',
--     `select private.trigger_notify_checks_if_due();`, run as `postgres`.
-- `p_now` follows `private.trigger_scheduled_sync_if_due(p_now)`'s clock-as-parameter pattern, so a
-- test can drive the gate across a DST change without waiting for one.
--
-- NOT HERE: no change to `finhub-sync`, the sync function or its Vault secrets; no table; no change to
-- the switch (`private.notify_settings` stays as the owner set it — seeded OFF, 20261025110000).

-- ---------------------------------------------------------------------------
-- 1. The sender may read the newest backup's id and time
-- ---------------------------------------------------------------------------

grant select (id, ran_at) on table public.backups to service_role;

-- ---------------------------------------------------------------------------
-- 2. The call
-- ---------------------------------------------------------------------------

create function private.trigger_notify_checks(p_evening boolean)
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
  if p_evening is null then
    raise exception 'private.trigger_notify_checks: p_evening must be true or false';
  end if;

  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'finhub_notify_checks_url';

  select decrypted_secret into v_publishable_key
  from vault.decrypted_secrets where name = 'finhub_publishable_key';

  select decrypted_secret into v_trigger_secret
  from vault.decrypted_secrets where name = 'finhub_sync_trigger_secret';

  if v_url is null or v_url = '' then
    raise exception
      'private.trigger_notify_checks: missing Vault secret "finhub_notify_checks_url"';
  end if;
  if v_publishable_key is null or v_publishable_key = '' then
    raise exception
      'private.trigger_notify_checks: missing Vault secret "finhub_publishable_key"';
  end if;
  if v_trigger_secret is null or v_trigger_secret = '' then
    raise exception
      'private.trigger_notify_checks: missing Vault secret "finhub_sync_trigger_secret"';
  end if;

  perform net.http_post(
    url := v_url,
    body := jsonb_build_object('evening', p_evening),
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

revoke all on function private.trigger_notify_checks(boolean)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. The gate
-- ---------------------------------------------------------------------------

create function private.trigger_notify_checks_if_due(p_now timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.sync_due_at(p_now) then
    perform private.trigger_notify_checks(
      extract(hour from p_now at time zone 'Europe/Warsaw')::int = 20
    );
  end if;
end;
$$;

revoke all on function private.trigger_notify_checks_if_due(timestamptz)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. The schedule
-- ---------------------------------------------------------------------------

select cron.schedule(
  'finhub-notify-checks',
  '10 5,6,11,12,18,19 * * *',
  $$select private.trigger_notify_checks_if_due();$$
);
