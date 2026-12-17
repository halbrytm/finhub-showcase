# 2026-11-13 — Docker runs on demand, stopped after work, shared rules with RekoHub

**Decision (owner, 2026-11-13: "uruchamiały wtedy, kiedy potrzeba i wyłączało, kiedy nie jest używane").** OrbStack
and the local Supabase stack no longer run all the time. Rules R1–R5 below are agreed word for word with RekoHub's
/cto, so the two projects share one Docker without stepping on each other.

- **R1. A test or verify entry point brings Docker up itself.** `scripts/test-env/` (the `pretest`, `npm run
  db:start` and ship-check's first step) runs `open -a OrbStack` when `docker info` fails and waits up to 120 s. If
  this project's edge-runtime container is missing, it runs `supabase stop && supabase start` for this project only.
  `npm run verify`'s preflight does not start anything: it refuses with "npm run db:start", which does.
- **R2. After work, the session stops its own stack** with `npm run db:stop` (`scripts/docker-idle/stop.sh`), and
  only when no agent, test or ship-check is running. The script first runs `docker image prune -af` while this
  stack's containers still exist, so its own images stay. Old versions and a stopped project's images go. Images are
  a download cache, and a later start pulls them again.
- **R3. Last one out quits OrbStack.** After stopping, if `docker ps -q` is empty, the script quits OrbStack.
- **R4. A scheduled job that needs Docker starts OrbStack itself**, and its image is pinned.
  `scripts/backup-schedule/run-backup.sh` checks Docker only once a backup is due, so the nightly no-op leaves OrbStack
  off. After a weekly backup OrbStack stays up, and the next `db:stop` quits it. RekoHub's backup quits OrbStack itself
  when it started it. `supabase db dump` uses `public.ecr.aws/supabase/postgres:<supabase/.temp/postgres-version>`.
  A created, never-started container `finhub-backup-pin` on it keeps the image through any prune, and `db:stop`
  recreates it when the version changes. RekoHub keeps `rekohub-backup-pin` the same way.
- **R5. Never `docker system prune`, never `--volumes`** (the volumes hold the local databases), **never `docker
  container prune`, and never `docker rm` of a container another project owns.**

**Why.** Measured on 2026-11-13: 31 containers across both projects, about 7.4 GB of RAM in OrbStack, near-zero CPU
when idle, and 18.5 GB of images no container used. Nothing in production depends on the local stack. Before this,
a stopped stack failed the `pretest` with "not running" (two ship-check attempts that morning). The edge-runtime
filter, `supabase_edge_runtime_`, also matched RekoHub's container whenever RekoHub's stack ran, so the env check
read the wrong project. It is now `^supabase_edge_runtime_FinHubClaude$`.

**Cost and reversal.** The first test after a stop waits about 30–60 s for the stack (plus OrbStack's start), and a
pruned image is downloaded again on the next start. Reversal: set `db:start`/`db:stop` back to `supabase start`/`stop`
in `package.json` and remove ship-check's first `node scripts/test-env/index.ts`.
