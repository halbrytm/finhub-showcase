#!/usr/bin/env bash
# `npm run db:stop` — Docker on demand (owner, 2026-11-13; docs/decisions/2026-11-13-docker-on-demand.md).
# Run after work, when no agent, test or ship-check is running. In order:
#   1. keep FinHub's backup image: a created, never-started container `finhub-backup-pin` on the postgres image
#      `supabase db dump` uses (public.ecr.aws/supabase/postgres:<supabase/.temp/postgres-version>), recreated when
#      the version changes — otherwise another project's prune deletes it and the nightly backup re-downloads it;
#   2. `docker image prune -af` while this project's containers still exist, so its own images stay; old versions
#      and the images of any stopped stack go (they are a download cache — a later start pulls them again);
#   3. `supabase stop` — this project's stack only; volumes (the local database) are kept;
#   4. quit OrbStack when no container is running any more (another project's running stack keeps it up).
# Never `docker system prune`, `--volumes`, `docker container prune`, or `docker rm` of another project's
# container (the `*-backup-pin` containers belong to their project). Agreed with RekoHub's /cto the same day.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

if ! docker info >/dev/null 2>&1; then
  echo "db:stop: Docker (OrbStack) is not running — nothing to stop."
  exit 0
fi

pin=finhub-backup-pin
if [ -f supabase/.temp/postgres-version ]; then
  image="public.ecr.aws/supabase/postgres:$(tr -d '[:space:]' < supabase/.temp/postgres-version)"
  current=$(docker inspect -f '{{.Config.Image}}' "$pin" 2>/dev/null || true)
  if [ "$current" != "$image" ]; then
    [ -n "$current" ] && docker rm "$pin" >/dev/null
    docker create --name "$pin" "$image" >/dev/null
    echo "db:stop: $pin now holds $image."
  fi
else
  echo "db:stop: no supabase/.temp/postgres-version (project not linked) — backup image not pinned."
fi

echo "db:stop: removing images no container uses."
docker image prune -af | tail -n 1

supabase stop

if [ -z "$(docker ps -q)" ]; then
  osascript -e 'quit app "OrbStack"' >/dev/null 2>&1 || true
  echo "db:stop: no container running — OrbStack quit."
else
  echo "db:stop: other containers are still running — OrbStack stays up."
fi
