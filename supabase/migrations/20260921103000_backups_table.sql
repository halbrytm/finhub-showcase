-- public.backups — the record PB4 (.ai/review/production-backup.md) needs:
-- one row per successful production backup, so the app can show the
-- backup's age beside the last-sync timestamp (docs/decisions.md,
-- 2026-09-18) and so a backup that silently stops running is visible as a
-- row that stops appearing, rather than as nothing at all.
--
-- Written out of band, like household_members (D-A): the only writer is
-- scripts/production-backup/'s own `supabase db query` call, which runs as
-- `postgres` via the Management API and so is unaffected by RLS or by the
-- privileges below either way. Those exist for the same reason every other
-- table's do — an application role gets nothing by default (docs/decisions.md,
-- 2026-09-19, "every future public table starts closed to anon") and this
-- migration is explicit about `authenticated` and `service_role` too, rather
-- than relying on that default for two of three roles.
--
-- This migration adds the table everywhere it is replayed (local, and any
-- future staging project) but reaching the production project is a
-- separate, manual step (`.ai/review/production-backup.md`) — until then,
-- scripts/production-backup/ must fail clearly on a missing table rather
-- than silently recording nothing (PB4), which is why the insert there is
-- not wrapped in anything that would swallow that error.

create table public.backups (
  id uuid not null default gen_random_uuid() primary key,
  -- When the backup ran (PB4). Not "when the row was inserted" in spirit —
  -- both are set by the same script run, moments apart — but named after
  -- what it means to a reader, matching sync_runs.started_at.
  ran_at timestamptz not null default now(),
  -- The file this row describes, for correlating with the destination
  -- directory. A file name carries no real data (PB7 explicitly allows
  -- printing one) — it is this tool's own generated timestamp, never
  -- anything read from a bank or a user.
  file_name text not null,
  -- The encrypted file's size on disk, in bytes — what PB4 calls "the
  -- encrypted size in bytes". Never the plaintext size, which this tool
  -- never has as a single number (the dump is never materialised whole).
  encrypted_size_bytes bigint not null check (encrypted_size_bytes >= 0),
  -- Per-table row counts the dump covered — "the row counts it covered"
  -- (PB4) — derived by scripts/production-backup/'s own read-back
  -- verification (PB2), the same pass that proves the file decrypts and
  -- decompresses to a complete dump. A JSON object of table name to row
  -- count, e.g. {"transactions": 1239, "accounts": 2, ...}; never a value
  -- from inside any row.
  row_counts jsonb not null
);

alter table public.backups enable row level security;

-- Full-table read for any household member (matches sync_runs, not
-- household_members' own "own row only" — a backup is a household-wide
-- operational fact, not a per-user one).
create policy backups_select on public.backups
  for select to authenticated using (public.is_household_member());
-- No insert, update or delete policy: this table is written out of band by
-- the backup script (see header comment), never by an application role.

revoke all on table public.backups from anon, authenticated, service_role;
grant select on table public.backups to authenticated;
