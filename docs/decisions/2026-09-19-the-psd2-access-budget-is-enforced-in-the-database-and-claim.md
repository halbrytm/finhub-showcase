# 2026-09-19 — The PSD2 access budget is enforced in the database, and claimed before the bank is called

**Decision.** AC15's four-accesses-per-connection-per-24-hours ceiling is one `security definer` SQL
function, `public.claim_connection_access`, over a dedicated ledger table
`public.connection_accesses`. There is no TypeScript copy of the rule. The function locks the
`bank_connections` row with `for update`, counts accesses strictly inside the rolling 24 hours, and
either records the access and allows the run or refuses and writes nothing. No role holds `insert`,
`update` or `delete` on the ledger; the only writer is the function.

**Why the database and not `supabase/functions/_shared/`.** `AGENTS.md` puts domain logic in
`_shared` so one copy of a computation over payloads serves Deno and Node. This is not that: it is a
data-integrity constraint over stored rows. In TypeScript it would be advisory — the six-hourly
pg_cron run and the AC35 local trigger can arrive together, and under read committed two callers
each doing count-then-insert both see four and both proceed. Measured, not argued: with the lock
removed on a copy, two concurrent claims against a connection with three used accesses both
succeeded and the ledger ended at five. Five is exactly the number PSD2 forbids and this step
exists to prevent. `AGENTS.md` now carries the exception.

**Why the access is claimed before the first call to the bank, not after a successful run.** Cost,
accepted: a run that dies before it reaches the bank still burns one of four. The alternative is
unbounded — a crash loop would hammer the bank with the counter permanently reading zero. AC15 says
"one access per connection per run", not per *successful* run.

**The contract the lock imposes on every future caller.** `for update` holds the connection row
until the **caller's** transaction ends, not until the function returns. A sync that claims inside
the same transaction as a multi-minute page fetch holds `bank_connections` locked for that whole
fetch, and the bootstrap's re-authorisation sweep (entry below) would block on it while the owner
watches a hung script. Steps 1.4 and 1.7 must claim in their own short transaction, commit, then
fetch. This is a comment in the migration and a line in `.ai/handoff.md`; nothing enforces it, and
nothing can until a caller exists.

**Why the function stays in schema `public`.** `public` is what PostgREST exposes as an HTTP API, so
a schema it does not expose would be real defence in depth. Rejected for now: the only threat it
removes is our own future mistake of granting `execute` to `authenticated` — which a test now
catches — and reaching the function already requires the `service_role` key, whose holder can read
every transaction directly anyway. An unexposed schema would also pre-empt the undecided question of
how the Deno Edge Function reaches the database at step 1.4. Revisit when that is decided.

**What is NOT covered.** AC15's first clause — "one access per connection per run regardless of how
many pages that run fetches" — is a property of the caller, and there is no caller yet. It is not
satisfied by this step and is queued for 1.4/1.7.

→ ZASADA: reguła, której złamanie kosztuje naprawdę, musi mieszkać tam, gdzie da się ją wymusić,
  a nie tam, gdzie wygodnie ją czytać. W kodzie aplikacji jest sugestią; w bazie jest prawem.
