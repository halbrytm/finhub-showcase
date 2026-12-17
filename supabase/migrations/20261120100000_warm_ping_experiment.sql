-- #269 — a one-week warm-ping experiment (brief .ai/review/warm-ping-impl.md). Owner, 2026-11-20:
-- "Rób tygodniowy test z Vercel". A cold open of the PWA on the phone takes ~3.8 s against ~0.6 s for
-- in-app navigation, because a visit after a gap of 1-24 h lands on a fresh Vercel instance. The
-- experiment keeps the production deployment's functions warm by requesting one public page every five
-- minutes during the hours the household uses the app, for one week; the cold-open numbers are then
-- compared with the week before. It ends by itself (the gate below stops firing at the end date); a
-- later migration removes the job and both functions whatever the result.
--
-- WHEN. Every five minutes (pg_cron fires in UTC only, so the job is simply '*/5 * * * *'), and a gate
-- decides per firing from the actual instant: the Warsaw local time of the firing is >= 06:30:00 and
-- < 23:00:00, AND the instant is before 2026-11-28 00:00:00 Europe/Warsaw (a week from the first full
-- day, 2026-11-21). The zone is named, never a fixed offset, so the window follows CET and CEST alike
-- (the same argument as private.sync_due_at, 20260929150000_local_time_schedule.sql). Outside the
-- window or after the end date the gate returns without reading Vault and without queuing a request.
--
-- HOW IT CALLS. `net.http_get` to the URL held in one Vault secret, read BY NAME at call time and never
-- copied anywhere:
--   finhub_warm_url   NEW — the production app's public page to request (its /login); the owner adds it.
-- Timeout 10 s. NO HEADERS beyond pg_net's defaults: no `apikey`, no `Authorization`, no
-- `X-Finhub-Sync-Trigger`. The target is a public page of the Vercel app and must never receive a
-- secret. A missing, empty, non-https value, or one containing any whitespace or control character
-- (a trailing newline pasted with the URL, say — net.http_get would reject it and quote the whole
-- value in its own error), raises (naming the secret, never its value) before anything is queued — the
-- sync's AC48 reasoning: pg_net is fire-and-forget, so a silent skip would leave no trace, and a raise
-- leaves a failed row in `cron.job_run_details`. The local test stack never
-- fills Vault, so there a due firing raises and queues nothing — expected, as for the other two jobs.
--
-- OBJECTS, and who may call them (the sync's AC49 pattern: no application role, nor PUBLIC, may call
-- either function; only `postgres`, the job's owner, by owning them):
--   private.trigger_warm_ping()                         — reads Vault, raises or requests;
--   private.trigger_warm_ping_if_due(p_now timestamptz default now())
--                                                       — the gate; `p_now` is the clock-as-parameter
--                                                         pattern of trigger_scheduled_sync_if_due, so
--                                                         a test can drive both window edges and the
--                                                         end date without waiting for them;
--   cron job `finhub-warm-ping`, '*/5 * * * *', `select private.trigger_warm_ping_if_due();`, run as
--   `postgres`. Created with cron.schedule(name, ...) like the other two jobs; the same name updates
--   the job in place, so a replay leaves one row.
--
-- NOT HERE: no change to `finhub-sync`, `finhub-notify-checks`, their functions or Vault secrets; no
-- table; no `src/` change; no Vault secret created; no removal (that is a migration after the week).

-- ---------------------------------------------------------------------------
-- 1. The call
-- ---------------------------------------------------------------------------

create function private.trigger_warm_ping()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
begin
  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'finhub_warm_url';

  if v_url is null or v_url = '' then
    raise exception
      'private.trigger_warm_ping: missing Vault secret "finhub_warm_url"';
  end if;
  if left(v_url, 8) <> 'https://' then
    raise exception
      'private.trigger_warm_ping: Vault secret "finhub_warm_url" must start with https://';
  end if;
  if v_url ~ '[[:space:][:cntrl:]]' then
    raise exception
      'private.trigger_warm_ping: Vault secret "finhub_warm_url" must not contain whitespace or control characters';
  end if;

  perform net.http_get(
    url := v_url,
    timeout_milliseconds := 10000
  );
end;
$$;

revoke all on function private.trigger_warm_ping()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. The gate
-- ---------------------------------------------------------------------------

create function private.trigger_warm_ping_if_due(p_now timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_local time;
begin
  v_local := (p_now at time zone 'Europe/Warsaw')::time;

  if v_local >= time '06:30:00'
     and v_local < time '23:00:00'
     and p_now < (timestamp '2026-11-28 00:00:00' at time zone 'Europe/Warsaw')
  then
    perform private.trigger_warm_ping();
  end if;
end;
$$;

revoke all on function private.trigger_warm_ping_if_due(timestamptz)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. The schedule
-- ---------------------------------------------------------------------------

select cron.schedule(
  'finhub-warm-ping',
  '*/5 * * * *',
  $$select private.trigger_warm_ping_if_due();$$
);
