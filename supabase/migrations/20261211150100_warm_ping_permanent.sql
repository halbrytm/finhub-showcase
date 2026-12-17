-- #269 verdict: the warm ping stays, without an end date (owner, 2026-12-11, „Zostaw na stałe”).
-- Measured in PostHog (cold `app_opened`, iPhone, median ready_ms): 4.47 s on 11-13..11-19 (n=23),
-- 2.93 s with the ping on 11-21..11-27 (n=14), 4.20 s after it stopped on 11-28..12-10 (n=32).
-- Server-side cold starts (`server_home_timing` / `server_proxy_timing`, 07-23 Warsaw): 37% / 38%
-- before, 6% / 8% with the ping, 43% / 47% after. Cost: 198 GETs of /login a day.
--
-- Only the gate changes: the end-date condition is dropped, the 06:30-23:00 Europe/Warsaw window
-- stays. `private.trigger_warm_ping()`, the cron job `finhub-warm-ping` and the Vault secret
-- `finhub_warm_url` are untouched (20261120100000_warm_ping_experiment.sql); the job has kept firing
-- every 5 minutes since 11-28, its gate returning early, so it resumes pinging once this is pushed.

create or replace function private.trigger_warm_ping_if_due(p_now timestamptz default now())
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
  then
    perform private.trigger_warm_ping();
  end if;
end;
$$;

revoke all on function private.trigger_warm_ping_if_due(timestamptz)
  from public, anon, authenticated, service_role;
