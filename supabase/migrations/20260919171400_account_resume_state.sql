-- Per-account resume state for a broken transaction page chain, for step 1.4
-- of .ai/specs/2026-09-16-eb-sync-and-history-import.md (AC40): "WHEN a page
-- chain fails part-way, the system shall persist the continuation key it had
-- reached, and the next run for that connection shall resume from it rather
-- than restart the chain."
--
-- Lives on public.accounts, not public.bank_connections. §7.1's pagination
-- is per account (GET /accounts/{uid}/transactions,
-- spike/eb/eb.py:816-843), so a connection with three accounts runs three
-- independent chains in one sync run. One continuation key per connection
-- could not express "account 2 is mid-chain, account 3 has not started" —
-- it would force every account on a connection to resume, or restart,
-- together.
--
-- Both columns are nullable and are always written together, never one
-- without the other: every page request sends `date_from` and
-- `continuation_key` together (spike/eb/eb.py:822-825), and the fetch
-- window moves between runs (spec §7.1: the widest window on a connection's
-- first run, a 7-day overlap on every run after). A continuation key stored
-- without the date_from it was issued against could not be replayed
-- correctly by a later run — the bank would be asked to continue a chain
-- against a window it was never given.
--
-- Cleared together (both back to null) when an account's chain completes
-- naturally in a run. Set together (both non-null) when a run ends that
-- account's chain early — a page fetch or raw-payload write failure, or the
-- 500-page safety ceiling (spike/eb/eb.py:841-843) — to the continuation
-- key and date_from the chain had last durably reached. The check
-- constraint below makes "one set, one null" impossible rather than merely
-- a convention the application code has to remember.
alter table public.accounts
  add column resume_continuation_key text,
  add column resume_date_from date;

alter table public.accounts
  add constraint accounts_resume_state_paired
  check ((resume_continuation_key is null) = (resume_date_from is null));

-- No privilege change needed. These are new columns on an existing table,
-- not a new table: public.accounts already carries
-- `grant select, insert, update, delete ... to authenticated, service_role`
-- from the initial migration (20260918210515_initial_schema.sql), and this
-- schema never uses column-level grants, so that existing table-level grant
-- already covers reading and writing the two columns added here.
