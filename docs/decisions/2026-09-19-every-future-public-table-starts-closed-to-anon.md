# 2026-09-19 — Every future `public` table starts closed to `anon`

**Decision.** `alter default privileges for role postgres in schema public revoke all on tables from
anon`, in the step 1.3 migration.

**Why.** Supabase grants ALL on every *newly created* `public` table to `anon`, `authenticated`,
`service_role` and `postgres`. Step 1.1's nine tables each carry an explicit revoke block, so
nothing was ever exposed — but that only protects the tables whose migration remembered to include
one. Verified against the running database in both directions on 2026-09-19: before the statement a
freshly created table is granted to all four roles; after it, `anon` is absent and the other three
are unchanged.

**What it does not close.** `authenticated` and `service_role` still receive the default grant on
future tables, so a migration that adds a table and forgets `enable row level security` still hands
it to any provisioned user. Closing those two as well would make a forgotten grant fail loudly
instead of over-granting silently; it is queued in `.ai/handoff.md` rather than taken here, because
it belongs in its own verified change and not bolted onto a step that is already verified.

→ ZASADA: bezpieczna wartość domyślna bije nawet najstaranniejszą listę kontrolną, bo lista działa
  tylko wtedy, gdy ktoś o niej pamięta.
