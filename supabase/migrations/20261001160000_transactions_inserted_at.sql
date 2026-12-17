-- Job 5 step 1.4 (round 2): `transactions.inserted_at`, pulled forward from
-- job 2 (.ai/specs/2026-09-29-job2-stay-current.md §6.1) because job 5's
-- pairing rule needs it now. Spec job 5 §4.1 / AC3: a booked row is a pairing
-- target when it was INSERTED within the last 3 days, and the booking date is
-- not the insertion time (a bank can book a row dated four days back that the
-- sync first sees today).
--
-- Exactly §6.1's definition: `timestamptz not null default now()`, existing
-- rows backfilled to the migration instant (PostgreSQL evaluates the default
-- once for the `add column`, so every existing row gets the same instant).
-- The sync's upsert never writes it (`toUpsertRow` lists its columns and this
-- is not one), so on a conflict it keeps the value of the first insert. The
-- only permitted rewriter is job 5's `pair_hold()` carry (§6.1's exception),
-- which does not exist while the carries are off.
--
-- FOR JOB 2: this column is already here. Job 2's step 1.1 must not add it
-- again; if its migration still says `add column inserted_at` it should say
-- `add column if not exists` or omit the column and keep its guard test.
-- Existing grants on `public.transactions` already cover a new column.

alter table public.transactions
  add column inserted_at timestamptz not null default now();
