#!/usr/bin/env bash
# Checks the three conditions a verifier run needs before verify.sh starts one (handoff, /cto 2026-10-08):
#   1. the working tree is clean outside .ai/ — the verifier must read exactly the committed step;
#   2. the local test database is empty — some tests assert on table-wide counts (AGENTS.md → Status);
#   3. the edge runtime is newer than every file under supabase/functions/ — `db:reset` does not reload
#      an edited function, so the tests would read stale code (AGENTS.md → Commands, db:restart).
# It refuses with the command that fixes each, also when Docker does not answer, a container is stopped or the
# database cannot be queried (2 and 3 need all three). The one exception is 3 (#202, 2026-10-30): a stale running edge
# runtime is restarted here (`npm run db:restart`, which keeps the database) when nothing else is wrong, because three
# verifier runs on 2026-10-29 were refused for it alone and the fix is always the same command. A stopped edge runtime
# is refused, not restarted.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
problems=()

dirty=$(git status --porcelain -- . ':(exclude).ai' | head -20)
if [ -n "$dirty" ]; then
  problems+=("The working tree has changes outside .ai/; commit or stash them first:"$'\n'"$dirty")
fi

db=supabase_db_FinHubClaude
docker_up=true
# `docker info` is asked only when an inspect fails: it tells an unreachable daemon from a missing container.
if ! db_running=$(docker inspect -f '{{.State.Running}}' "$db" 2>/dev/null); then
  if docker info >/dev/null 2>&1; then
    problems+=("The local database container ($db) is not running: npm run db:start (npm run db:restart if the rest of the stack is up)")
  else
    docker_up=false
    problems+=("Docker (OrbStack) is not running: npm run db:start starts it (if that times out with the OrbStack app open: orb start)")
  fi
elif [ "$db_running" != "true" ]; then
  # Not db:start: it looks only at the edge runtime, so it would not revive a stopped database alone.
  problems+=("The local database container ($db) is stopped: npm run db:restart")
elif ! counts=$(docker exec "$db" psql -v ON_ERROR_STOP=1 -U postgres -d postgres -At -c \
  "select (select count(*) from public.transactions) + (select count(*) from public.categories)
        + (select count(*) from public.budget_plans) + (select count(*) from auth.users)" 2>/dev/null); then
  problems+=("The local database ($db) could not be queried: npm run db:reset, and npm run db:restart if that fails")
elif [ "$counts" != "0" ]; then
  problems+=("The local test database is not empty ($counts rows in transactions, categories, budget_plans, auth.users): npm run db:reset")
fi

edge=supabase_edge_runtime_FinHubClaude
if $docker_up && edge_running=$(docker inspect -f '{{.State.Running}}' "$edge" 2>/dev/null); then
  if [ "$edge_running" != "true" ]; then
    problems+=("The edge runtime container ($edge) is stopped: npm run db:restart")
  elif ! started=$(docker inspect -f '{{.State.StartedAt}}' "$edge" 2>/dev/null); then
    problems+=("The edge runtime container ($edge) could not be inspected: npm run db:restart")
  else
    # Compared in milliseconds: a whole-second reference (touch -d) misjudges a file written earlier in
    # the same second as the start (verifier, 2026-10-24).
    newest=$(node -e '
      const fs = require("node:fs"), path = require("node:path");
      const started = Date.parse(process.argv[1]);
      const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : []);
      const hit = walk("supabase/functions").find((f) => fs.statSync(f).mtimeMs > started);
      if (hit) console.log(hit);
    ' "$started")
    if [ -n "$newest" ]; then
      if [ ${#problems[@]} -eq 0 ]; then
        echo "Preflight: supabase/functions/ changed after the edge runtime started ($newest); restarting the local stack." >&2
        npm run db:restart >&2
      else
        problems+=("supabase/functions/ changed after the edge runtime started ($newest): npm run db:restart")
      fi
    fi
  fi
fi

if [ ${#problems[@]} -gt 0 ]; then
  echo "Preflight refused the verifier run:" >&2
  for p in "${problems[@]}"; do echo "- $p" >&2; done
  exit 1
fi
echo "Preflight: tree clean outside .ai/, test database empty, edge runtime current."
