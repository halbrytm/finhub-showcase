# #147 P1 verification — commit f8ddb0b

Verifier: fresh Codex session. Implementation untouched; added files only under `tests/push-p1/`.
Read AGENTS.md, the migration header, the named spec sections and the implementation brief.

## Findings

1. **AC5a is not satisfied by the owner-run sender.** `scripts/notify-test/index.ts:149–158` loads
   subscriptions once. The listener deletes the device row and awaits the committed DELETE before
   answering the first request with 201. The script then makes **four further requests** to that
   deleted device. This is not an already-in-flight request. Failing test:
   `AC5a: deletion confirmed between test examples prevents later sends to that device` (expected
   1 request, got 5).
2. **AC21 is not satisfied during a running, unforced test send.** The switch is checked only at
   `scripts/notify-test/index.ts:139–145`. The listener commits `enabled=false` before answering
   the first request; **four further requests** follow while the switch is off. Failing test:
   `AC21: switching off between test examples prevents later unforced sends` (expected 1, got 5).
   Initial switch-off refusal and the explicit `--force-test` exception both pass.

## Per-check verdicts

| Check | Verdict | Evidence (test names, abbreviated only where parameterized) |
|---|---|---|
| RFC 8291 interoperability | Satisfied | `Appendix A / §5 published ciphertext decrypts to the published plaintext`; `independently decrypts 1 B`, `1024 B`, `3993 B; wire fits 4096 B` |
| Fresh sender key and salt | Satisfied | `uses a fresh salt AND sender ECDH key for every message` (8 messages, both sets independently unique) |
| Malformed keys, wire limit, authenticated encryption | Satisfied | `refuses over-limit input and malformed/off-curve keys; authenticates ciphertext` |
| RFC 8292 VAPID | Satisfied | `RFC 8292 VAPID: independent ES256 verification, origin aud, 12h exp, mailto sub and k` |
| Visible, bounded JSON payload | Satisfied | `payload is visible Polish JSON, relative path, and byte-limited (including UTF-8)` |
| AC7 table/role/operation matrix | Satisfied | All 96 `AC7 <table> × <role> × <operation>` cases: 4 tables (including private switch), 6 caller states, 4 operations; explicit own/cross-member assertions |
| Column grants and all push policies | Satisfied | `column grants match the sender/member contract, with no public/anon privileges`; actual `pg_policies` enumerated (3/3/1/0 policies), every policy predicate checked |
| Effective settings, members only, AC8 defaults | Satisfied | `effective settings: members only, defaults for absent row, stored false/mode/threshold preserved` (removed member and outsider excluded) |
| Definer functions / global switch access | Satisfied | `both definer functions refused to members/anon; service reads switch on, off and missing fail-closed` |
| §6 once guard | Satisfied | `§6 once guard: duplicate triple rejected, distinct user/kind/key allowed; blanks/unknown kinds refused`; duplicate is SQLSTATE 23505, empty/whitespace/unknown kinds 23514, ON CONFLICT inserts zero |
| AC6; 5xx kept; deleted before run / gone during run | Satisfied | `AC6 / AC5a: 404/410 delete once; 201/202 stamp success; 5xx/429/413 kept; other member and pre-deleted endpoint never sent`; rerun never revisits gone endpoints |
| AC5a for deletion between examples | **Not satisfied** | Failing assertion above, 5 requests instead of 1 |
| AC21 initially off / explicit force | Satisfied | `AC21 switch off refuses with zero sends; --force-test explicitly overrides it` |
| AC21 switched off between examples | **Not satisfied** | Failing assertion above, 5 requests instead of 1 |
| Key script secrecy, 0600, no overwrite | Satisfied | `key generation writes valid P-256 JWK 0600, prints public only, refuses overwrite`; blank override refuses rather than using real home |
| Test script counts only / targeted member | Satisfied | Local-listener test checks all 8 output lines are counts, no endpoint, subscription auth/key or response-body canary; `refuses a non-member and requires explicit DB URL and --user before any send` |
| §12 test command, five examples | Satisfied locally | Local listener independently decrypts five distinct TEST examples with FinHub title and app-relative targets; no ledger writes |
| §12 actual iPhone receipt/tap/disable | Not testable here | No real push service was contacted; physical-device/manual pass requires the owner and P2. Not represented as automated proof |

## Independent standard check

Fetched the primary RFC text, not a library's implementation:
[RFC 8291 §5 and Appendix A](https://www.rfc-editor.org/rfc/rfc8291.txt) and
[RFC 8292 §2–3](https://www.rfc-editor.org/rfc/rfc8292.txt).

There is **no fixed-sender-key/salt test seam**. No deterministic byte-for-byte product encryption
claim is made. Instead, the allowed alternative was used: an independent Node/OpenSSL receiver
(`createECDH`, explicit HMAC extract/expand, `createDecipheriv`) is first validated against the
published ciphertext/plaintext, then decrypts product output with the RFC receiver key. It does
not import product encoding/derivation helpers and does not use Web Crypto. It checks the header,
record bound, final delimiter and authentication tag. The 3993-byte plaintext limit produces a
4096-byte request body (RFC 8291 §4); 3994 bytes are refused. JWT signatures are independently
verified with Node's `verify`, including the raw ES256 signature encoding and advertised key.

## Adversarial cases

- Cross-member read, update, insert, delete and reassignment; aal1 member; authenticated outsider;
  anon; sender privileges on every column: passed. Refusals checked as 42501, not arbitrary errors.
- Missing settings and stored false values; membership removed while settings remain: passed.
- Switch false, true and missing: passed; switch turning false after request one: failed as above.
- Duplicate occurrences, ON CONFLICT, empty and whitespace-only keys, unknown kind: passed.
- Exact payload boundary, UTF-8 oversize, empty visible text, external/ambiguous paths, malformed
  and off-curve P-256 keys, ciphertext corruption: passed.
- 404/410 early stop and persisted deletion; second invocation; 500/429/413 retained; 302 not
  followed; another member and pre-deleted device untouched: passed.
- Deletion committed during first response, before the next send: failed as above.
- Key path with a quote; pre-existing key preserved byte-for-byte; blank override: passed.

## Scope and security observations

- **An SSRF-capable path already exists in P1**, not only P3: a member can store an arbitrary
  http(s) endpoint, and the owner-run CLI fetches it with VAPID authorization from the owner's
  machine. The loopback listener proves this capability; redirects are correctly not followed.
  The stated P3 host allowlist decision does not itself constrain this CLI. No real internal or
  external target was probed. This is noted as requested, not silently treated as fixed.
- No screen, worker, sync integration, scheduler, dependency, or production change appeared in
  the commit. Additional guardrails beyond the named ACs: strict endpoint/key shape checks,
  visible-body/app-relative-path validation, immutable member subscription columns, and a
  PLN-only threshold currency column (consistent with AGENTS.md's money convention).
- The large-spend TEST example targets `/transakcje`, not a specific transaction's details, and
  the month-ready TEST example targets `/miesiac` without a month. These are delivery examples,
  **not evidence of §4.2 tap-target correctness**; that remains unverified with P2/manual testing.
- No implementer-reported figures were trusted. Counts and boundaries above were re-derived.

## Test harness and cleanup

The first test execution uncovered a verifier harness bug: the two-argument postgres helper
constructed the wrong identifier. It was corrected to its documented dotted identifier form;
no implementation assertion was weakened or removed. Type errors in the new tests were also
corrected before final validation. An initial sandboxed `npm test` attempt could not access the
Docker socket; the real tests ran with approved local-stack access.

Database tests use rolled-back transactions/savepoints. CLI fixtures must be committed for the
child process to see them; their invented auth users are deleted in `finally`, cascading push
rows. The global switch is restored to its original state. Every key path and child HOME is a
throwaway directory, removed afterwards. Secrets are never printed; assertions concerning the
private scalar compare booleans so a failure cannot dump it. Only loopback push HTTP was used.

## Mutations made and caught

Repeatable command: `bash tests/push-p1/mutations.sh`. All selected targets passed before mutation.
Source mutations were made only in a temporary copy outside the repository. Database mutants
changed the SELECT policy / unique constraint only inside always-rolled-back transactions;
the post-run catalogue query confirms restoration. No baseline failing test was used as a
negative control.

| Mutation | Test catching it |
|---|---|
| Final delimiter 0x02 → 0x01 | All three independent receiver round trips |
| Random salt → constant zero salt | Fresh salt AND sender key test |
| JWT aud origin → full endpoint URL | Independent VAPID claims test |
| Stop classifying 404 as gone | Local listener AC6 / AC5a test |
| Private key file 0600 → 0644 | Key generation secrecy/mode/no-overwrite test |
| SELECT policy loses own-user predicate | MemberA SELECT matrix test sees 2 instead of 1 |
| Drop unique once constraint | Once-guard test no longer receives 23505 |

```text
Unmutated targets: exit 0
delimiter: exit 1
 FAIL  tests/push-p1/crypto.test.ts > RFC 8291 independent interoperability > independently decrypts 1 B; wire fits 4096 B
 FAIL  tests/push-p1/crypto.test.ts > RFC 8291 independent interoperability > independently decrypts 1024 B; wire fits 4096 B
 FAIL  tests/push-p1/crypto.test.ts > RFC 8291 independent interoperability > independently decrypts 3993 B; wire fits 4096 B
Error: invalid final delimiter
 Test Files  1 failed (1)
      Tests  3 failed | 6 skipped (9)
fixed-salt: exit 1
 FAIL  tests/push-p1/crypto.test.ts > RFC 8291 independent interoperability > uses a fresh salt AND sender ECDH key for every message
AssertionError: expected 1 to be 8 // Object.is equality
 Test Files  1 failed (1)
      Tests  1 failed | 8 skipped (9)
jwt-aud: exit 1
 FAIL  tests/push-p1/crypto.test.ts > RFC 8292 VAPID: independent ES256 verification, origin aud, 12h exp, mailto sub and k
AssertionError: expected { …(3) } to deeply equal { …(3) }
 Test Files  1 failed (1)
      Tests  1 failed | 8 skipped (9)
gone-404: exit 1
 FAIL  tests/push-p1/scripts.test.ts > AC6 / AC5a: 404/410 delete once; 201/202 stamp success; 5xx/429/413 kept; other member and pre-deleted endpoint never sent
AssertionError: expected [ { path: '/404/owner', …(2) }, …(4) ] to have a length of 1 but got 5
 Test Files  1 failed (1)
      Tests  1 failed | 6 skipped (7)
key-mode: exit 1
 FAIL  tests/push-p1/scripts.test.ts > key generation writes valid P-256 JWK 0600, prints public only, refuses overwrite
AssertionError: expected 420 to be 384 // Object.is equality
 Test Files  1 failed (1)
      Tests  1 failed | 6 skipped (7)
cross-member: exit 1
 FAIL  tests/push-p1/database.test.ts > AC7 push_subscriptions × memberA × select
AssertionError: expected 2 to be 1 // Object.is equality
 Test Files  1 failed (1)
      Tests  1 failed | 100 skipped (101)
once: exit 1
 FAIL  tests/push-p1/database.test.ts > §6 once guard: duplicate triple rejected, distinct user/kind/key allowed; blanks/unknown kinds refused
AssertionError: expected null to be '23505' // Object.is equality
 Test Files  1 failed (1)
      Tests  1 failed | 100 skipped (101)
All 7 mutants caught; source copy removed on exit; DB mutations rolled back.
```

## Verbatim focused test output

`npm test -- push-p1` — exit 1:

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run push-p1


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/push-p1/scripts.test.ts (7 tests | 2 failed) 1277ms
   × AC5a: deletion confirmed between test examples prevents later sends to that device 141ms
   × AC21: switching off between test examples prevents later unforced sends 144ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/push-p1/scripts.test.ts > AC5a: deletion confirmed between test examples prevents later sends to that device
AssertionError: only the first request precedes the confirmed deletion: expected [ { …(3) }, { …(3) }, { …(3) }, …(2) ] to have a length of 1 but got 5

- Expected
+ Received

- 1
+ 5

 ❯ tests/push-p1/scripts.test.ts:171:74
    169|   expect(result.code).toBe(0);
    170|   expect((await sql`select * from public.push_subscriptions where user…
    171|   expect(seen, 'only the first request precedes the confirmed deletion…
       |                                                                          ^
    172| }, async (path,user) => {
    173|   if (path === '/201/delete-between') await sql`delete from public.pus…
 ❯ withListener tests/push-p1/scripts.test.ts:99:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/push-p1/scripts.test.ts > AC21: switching off between test examples prevents later unforced sends
AssertionError: only the first request precedes the confirmed global switch-off: expected [ …(5) ] to have a length of 1 but got 5

- Expected
+ Received

- 1
+ 5

 ❯ tests/push-p1/scripts.test.ts:180:83
    178|   await subscribe(user,`${base}/201/off-between`);
    179|   await run('scripts/notify-test/index.ts',['--user',user]);
    180|   expect(seen, 'only the first request precedes the confirmed global s…
       |                                                                                   ^
    181| }, async path => {
    182|   if (path === '/201/off-between') await sql`update private.notify_set…
 ❯ withListener tests/push-p1/scripts.test.ts:99:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed | 2 passed (3)
      Tests  2 failed | 115 passed (117)
   Start at  00:04:26
   Duration  1.91s (transform 31ms, setup 0ms, import 63ms, tests 1.67s, environment 0ms)

```

## Full validation

`npm run check` — exit 1, only the two retained verifier failures. Typecheck passes;
lint has 0 errors and one existing unused-variable warning in `tests/split-s2/figures.test.ts:156`.
The full run has 4419 passing tests, 2 failing tests, 1 skipped test. Verbatim tail:

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/push-p1/scripts.test.ts > AC5a: deletion confirmed between test examples prevents later sends to that device
AssertionError: only the first request precedes the confirmed deletion: expected [ { …(3) }, { …(3) }, { …(3) }, …(2) ] to have a length of 1 but got 5

- Expected
+ Received

- 1
+ 5

 ❯ tests/push-p1/scripts.test.ts:171:74
    169|   expect(result.code).toBe(0);
    170|   expect((await sql`select * from public.push_subscriptions where user…
    171|   expect(seen, 'only the first request precedes the confirmed deletion…
       |                                                                          ^
    172| }, async (path,user) => {
    173|   if (path === '/201/delete-between') await sql`delete from public.pus…
 ❯ withListener tests/push-p1/scripts.test.ts:99:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/push-p1/scripts.test.ts > AC21: switching off between test examples prevents later unforced sends
AssertionError: only the first request precedes the confirmed global switch-off: expected [ …(5) ] to have a length of 1 but got 5

- Expected
+ Received

- 1
+ 5

 ❯ tests/push-p1/scripts.test.ts:180:83
    178|   await subscribe(user,`${base}/201/off-between`);
    179|   await run('scripts/notify-test/index.ts',['--user',user]);
    180|   expect(seen, 'only the first request precedes the confirmed global s…
       |                                                                                   ^
    181| }, async path => {
    182|   if (path === '/201/off-between') await sql`update private.notify_set…
 ❯ withListener tests/push-p1/scripts.test.ts:99:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed | 254 passed (255)
      Tests  2 failed | 4419 passed | 1 skipped (4422)
   Start at  00:05:11
   Duration  238.46s (transform 1.55s, setup 0ms, import 5.77s, tests 216.70s, environment 9ms)

```

## Post-run local database check (verbatim)

```text
auth.users=0
household_members=0
accounts=0
transactions=0
push_subscriptions=0
notification_settings=0
notification_sent=0
global_switch=false
once_constraint=1
push_subscriptions_select_own=((user_id = auth.uid()) AND is_household_member())
```

## Final empty-state restoration

A counts-only sweep after validation found 433 audit rows, plus the migration-seeded three
`manual_items` and one `pairing_settings` row. No baseline audit-row count was captured, so their
origin is not claimed. To satisfy the brief's empty-local-database requirement, ran **local-only**
`npm run db:reset` successfully; this independently replayed the complete migration chain through
`20261025110000_push_notifications.sql`. The standard migration seed rows are intentional; all
household/device/settings/ledger fixtures and audit rows are gone. No production command ran.

Reset tail, verbatim:

```text
Applying migration 20261024140000_budget_edits.sql...
Applying migration 20261025100000_pairs_pending_holds.sql...
Applying migration 20261025110000_push_notifications.sql...
Restarting containers...
Finished supabase db reset on branch budget-db.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

Final counts and catalogue checks, verbatim:

```text
auth.users=0
household_members=0
accounts=0
transactions=0
activity_log=0
push_subscriptions=0
notification_settings=0
notification_sent=0
global_switch=false
once_constraint=1
push_subscriptions_select_own=((user_id = auth.uid()) AND is_household_member())
```

Does this step meet its criteria? **No.**
