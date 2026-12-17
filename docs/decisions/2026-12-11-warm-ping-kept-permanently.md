# 2026-12-11 — The #269 warm ping stays, without an end date

**Decision (owner, 2026-12-11: „Zostaw na stałe”).** The experiment's end date (2026-11-28) is dropped; the warm ping
keeps firing every 5 minutes inside 06:30–23:00 Europe/Warsaw (`20261211150100_warm_ping_permanent.sql`). The cron job
`finhub-warm-ping`, `private.trigger_warm_ping()` and the Vault secret `finhub_warm_url` stay as built in
`20261120100000_warm_ping_experiment.sql`.

**Why.** Measured in PostHog:
- Cold `app_opened` on iPhone, median `ready_ms`: 4.47 s before (11-13..11-19, n=23), 2.93 s with the ping
  (11-21..11-27, n=14), 4.20 s after it stopped (11-28..12-10, n=32).
- Server-side cold starts (`server_home_timing` / `server_proxy_timing`, 07–23 Warsaw): 37% / 38% before, 6% / 8% with
  the ping, 43% / 47% after.

**Cost and reversibility.** 198 GETs of `/login` a day. Reversible with one migration that restores a gate or
unschedules the job; the owner then deletes the Vault secret.
