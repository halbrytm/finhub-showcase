-- sync_runs.status gains a fifth value, for step 1.8 of
-- .ai/specs/2026-09-16-eb-sync-and-history-import.md (AC44,
-- docs/decisions.md, 2026-09-23).
--
-- Replaces the check constraint 20260921120000_sync_runs_status_check.sql
-- added at step 1.7. That constraint's own comment defined `completed` as
-- "the run finished and no connection in it failed" — which the first
-- production run showed was wrong: it skipped its only connection (a
-- stale `expired` one) and reported `completed, pages=0, accesses=0`, a
-- shape indistinguishable from a healthy run on a schedule, indefinitely.
--
-- The corrected vocabulary (AC44): `failed` is unchanged — any connection
-- failing still wins, exactly as before. `nothing_synced` is new: the run
-- finished with no connection failed AND no connection synced
-- successfully — none were considered, or every one was refused by the
-- access budget. `completed` now means what it should have from the
-- start: no failure, and at least one connection synced successfully.
-- `running` and `abandoned` are unchanged from step 1.7.
--
-- A `check` constraint, not only a TypeScript union, for the same reason
-- as step 1.7's own version (AGENTS.md; docs/decisions.md, 2026-09-19): a
-- vocabulary whose violation must be impossible lives in the database.
--
-- No existing rows to worry about: the local database is empty (AGENTS.md
-- -> Status), and 'nothing_synced' is a strict addition to a vocabulary
-- every prior write already stayed inside.
alter table public.sync_runs
  drop constraint sync_runs_status_check;

alter table public.sync_runs
  add constraint sync_runs_status_check
  check (status in ('running', 'completed', 'failed', 'abandoned', 'nothing_synced'));

-- No privilege or RLS change needed: replacing a check constraint on an
-- already-covered table (20260918210515_initial_schema.sql's grants and
-- policies on public.sync_runs are unaffected).
