# 2026-09-19 — The sync is an Edge Function that refuses every caller but itself

**Decision.** The sync runs as a Supabase Edge Function using
`npm:@supabase/supabase-js@2.116.0`, pinned exactly in the import specifier and imported only in
`supabase/functions/sync/index.ts`. It is not in `package.json`: Deno resolves `npm:` itself and no
Node code imports it. Before anything else, the function compares the caller's bearer token against
the service-role key, in constant time, and answers `403` to anyone else.

**Why supabase-js rather than a direct Postgres client.** Every call it makes is its own
immediately committed request, which makes step 1.3's caller contract — claim the access in a short
transaction, commit, then fetch — true by construction rather than by a comment somebody has to
remember. A pooled Postgres client would have left the door open to wrapping a claim and a
multi-minute fetch in one transaction, which holds `for update` on the connection row for the whole
fetch and hangs the owner's re-authorisation script.

**Why the caller check exists, measured rather than assumed.** An Edge Function that builds a
service-role client acts for whoever reaches its URL — the caller's own identity is never consulted.
`/cto` probed the local stack on 2026-09-19: a request carrying only the **legacy anon JWT**, which
is public and ships to every browser, reached a service-role-backed function and received a
privileged answer. (The newer `sb_publishable_…` form was refused by the gateway before reaching the
function, as were a missing header and a malformed token — so the exposure is narrower than "any
public key", and entirely real.) §7.1 says the sync is not called by the browser; nothing enforced
that. Without the check, anyone who opens the app could spend all four daily PSD2 accesses and lock
the household out of its own data for 24 hours — no data stolen, just the application quietly
stopping.

**Cost.** The check is a shared-secret comparison, so it is only as good as the service-role key,
and it will need revisiting if the project ever moves to the newer key format where the legacy
`SUPABASE_SERVICE_ROLE_KEY` may not be injected. It fails closed — no key, no access — which is the
right direction to fail.

→ ZASADA: usługa, która uwierzytelnia się sama, wykonuje polecenia każdego, kto zna jej adres.
  Jeśli nie sprawdza, *kto* dzwoni, to nie ma kontroli dostępu — ma tylko nieznany adres.
