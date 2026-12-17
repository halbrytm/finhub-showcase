-- balances.reference_date becomes nullable, for step 1.6 of
-- .ai/specs/2026-09-16-eb-sync-and-history-import.md (D1.6-A).
--
-- AC33 says the sync shall store the latest balance "with the date the bank
-- reported it" — and the bank does not always report one. Measured against
-- three real balance responses (.ai/review/1.6-balances.md, "Ground /cto
-- already measured", item 3): `reference_date` was null on all four Lazur
-- balances and a date string on the single Orbita one. Writing today's
-- date into this column when the bank sent none would record, as the
-- bank's own word, a date the bank never gave — in a finance app where
-- "stan na <dzisiejsza data>" is a claim the owner will believe.
-- `fetched_at` (default now()) already and honestly answers "when did we
-- ask"; this column answers only "what did the bank say", including when
-- the answer is "nothing".
--
-- No existing rows to worry about: the local database is empty (AGENTS.md
-- → Status) and no other environment has a schema yet.
alter table public.balances
  alter column reference_date drop not null;

-- No privilege or RLS change needed: this only loosens a `not null`
-- constraint on an existing column of an already-covered table
-- (supabase/migrations/20260918210515_initial_schema.sql grants and
-- policies on public.balances are unaffected by a column's nullability).
