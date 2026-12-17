# #126 B3b verifier report

Verified 2026-10-23 on branch `work/11-verify-b3b`, starting at `b008215`.
Fresh verifier session; implementation was written by another agent. Changes are confined to
`tests/budget-b3b/`. No implementation, migration, dependency, configuration, or other test file changed.

## Binding criteria, quoted from spec §5

> **AC14.** WHEN a pinned unsplit transaction is split, the system shall keep the pin on its remainder.

> **AC15.** WHEN a split is redone without a pinned part, the system shall remove that part's pin and log it.

> **AC35.** WHEN a pinned or flagged pending hold pairs with its booked row, the system shall move the pin or flag to the
> booked row's remainder piece.

§11 refines AC35: copied part → same copied category; otherwise → remainder; existing target pin **or** flag
wins; marks move regardless of the carry switch. It also requires surviving split-part pins to remain.

§8 binds disappearing pieces to deletion **and logging**, and expired holds to cleanup once no longer pairable.
§4.5 says: “An expired hold keeps them while it can still pair; when it no longer can, they go.”

## Per-criterion verdicts

Test names below refer to `carries.test.ts` unless another file is named. Each parameterized cell runs for both
pins and flags; source tests exercise actual `authenticated`/`service_role` SQL roles.

| Criterion | Verdict | Evidence |
|---|---|---|
| AC14 | **satisfied** | `AC14 pin: unsplit mark stays on remainder through split, redo and unsplit`; the flag equivalent also passes. Whole mark row (including id, actor and time) stays identical through all three saves; no delete log. |
| AC15 + §11 survivors | **satisfied** | `AC15 pin: redo deletes and logs C, preserves D with its original stamp` and flag equivalent: removed C, surviving D with a changed amount, different editing member, one manual deletion log, repeat save without duplicate log. |
| AC35 + §11 carry | **satisfied** | Twenty part-target cases; eight target-wins cases; four same-target collision cases. Id, actor/time and item preserved on movement; source `hold` on update/delete logs; hold has no mark afterwards; repeated pairing has no extra writes/logs. |
| §8 disappearing pieces, amount change | **satisfied** | `§8 sync/cash amount …`: two part marks plus remainder pin, total parts 300; 301 retains all, 300/299/0 drop parts only. Both mark deletes logged once, `app`/null actor for service sync, `manual`/editing member for cash. |
| §8 deleted transaction | **satisfied** | `§8 transaction deletion cascades both marks and logs each once`. |
| §4.5 + §8 expiry | **satisfied** | `expiry-and-races.test.ts`: strict purchase-boundary RPC (expired only, both tables, idempotent, null boundary no-op, source restored); actual sync removes old expired and newly expired marks and preserves boundary/recent marks. Boundary candidate still pairs and carries its retained mark. |
| Failing cleanup must not fail sync | **satisfied** | `§4.5 failing cleanup RPC leaves sync completed, retains mark, next sync retries successfully`: revoke cleanup execution temporarily; HTTP and stored run remain completed; restore grant, next run removes/logs mark. |
| Concurrency and access constraints | **satisfied** | Two `AC35 concurrency carry=…` cases confirm a real PostgreSQL blocking lock with `pg_blocking_pids`, then BU010 for the member pin after pairing commits. `grants:` checks service-only cleanup/pair, definer/search_path, shared mark-table ownership, denied trigger execution and no public service-executable function setting `finhub.split_save`. |

No in-scope acceptance criterion was left “not testable”. The `holdsEnabled` gate was inspected in source;
HTTP tests exercise the enabled runtime. They do not claim to have restarted a disabled-holds runtime.
“Never raises” was tested for valid pairing inputs including duplicate calls and every adverse target below;
existing invalid-argument errors (22023) remain outside that promise.

## Carry table: independently measured

| Case | Pin outcome | Flag outcome |
|---|---|---|
| Hold part C, eligible split copy | booked C | booked C |
| Carry switch off | booked remainder | booked remainder |
| Booked manual category | booked remainder | booked remainder |
| Booked own split, including its own C | booked remainder; own split kept | same |
| Parts total 100; booked 99, 100 or 0 | booked remainder, no copied C | same |
| Booked uncategorised, switch off | booked remainder (no BU013) | same |
| Booked excluded, copy allowed | copied C, mark retained outside totals | same |
| Different booked currency | booked remainder | booked remainder |
| Remainder target already pinned, switch on/off | target unchanged; incoming deleted/logged | same |
| Remainder target already flagged, switch on/off | target unchanged; incoming deleted/logged | same |
| Hold remainder plus C both fall to remainder, switch off | remainder mark wins, C mark deleted/logged | all four pin/flag combinations passed |
| Repeat pair, same ids | no extra writes/logs | no extra writes/logs |
| Concurrent pin after pair starts | actual wait, then BU010 | pin concurrency exercised with switch on and off |

No BU012, 23505, deadlock or timeout occurred on the unmodified implementation.

## Independent function comparison and scope

Extracted each replacement function and its latest previous version from migrations, then compared actual
PL/pgSQL bodies (not the implementer's measurements):

```text
apply_split_save_request body: 15 added, 0 removed
pair_hold body: 56 added, 0 removed
drop_split_on_amount_change body: 9 added, 0 removed
```

The amount-change declaration is `create or replace function` instead of `create function`; its body loses no
line. Reviewed the sync diff independently: one import, the guarded isolated cleanup call after `runSync`, and
an updated carry comment. No unrequested product behavior found. B4b part 1's migration is present on this branch
as disclosed by the brief; it is not re-verified or credited to B3b here.

## Mutation checks on an outside copy

`mutations.py` writes broken function definitions under `/tmp/finhub-b3b-mutations/` and applies them only to
local `budget_b3b_mutation`, never the ordinary `postgres` test database or repository SQL. Each definition/grant
is restored in `finally`. The clone uses schema-only `pg_dump` for auth/public/private, preserving object grants;
owner/default-privilege statements are omitted because local postgres cannot become Supabase's internal auth
owners. Public functions/tables remain owned together by postgres, verified by the same grant test. Extensions
pgcrypto, uuid-ossp, pg_trgm and unaccent are installed in `extensions`; carry/pairing settings are invented seeds.

The initial copy lacked unaccent and consequently failed fixture insertion. An initial mutation invocation against
that incomplete copy is **not evidence** and is discarded. After provisioning the extension, unmodified baselines
passed (46 carry tests, plus expiry RPC and both concurrency tests), then all ten mutations failed on their intended
assertions. The harness now requires those baselines before running mutations.

| Deliberate mutation | Tests catching it | Observed failure |
|---|---|---|
| Leave vanished split marks | AC15 pin/flag | extra C mark remains |
| Delete surviving split marks too | AC15 pin/flag | D missing |
| Gate marks on old carry switch | switch-off part/collision cases | marks remain on paired hold |
| Treat booked own C as copied C | own-C cases | target part differs from remainder |
| Skip target collision check | target-wins/collision cases | 23505 or BU012 |
| Remove unconditional marker | uncategorised booked cases | BU013 |
| Keep vanished flags on amount drop | amount 300/299/0, both writers | flag remains |
| Wrong deletion log source | sync/cash 300 | source differs from app/manual |
| Expiry uses <= boundary | expiry RPC | 4 deletions instead of 2 |
| Grant service split-trigger execution | grants test | service execution unexpectedly true |

Mutation command output excerpts below are verbatim; full individual logs were captured outside the repository.

```text
Unmodified clone carries: exit=0
Unmodified clone expiry-and-races: exit=0
split-leaves-vanished-marks: exit=1
 Test Files  1 failed (1)
      Tests  2 failed | 44 skipped (46)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3b/carries.test.ts > AC15 pin: redo deletes and logs C, preserves D with its original stamp
AssertionError: expected [ { kind: 'pin', …(6) }, …(1) ] to deeply equal [ { kind: 'pin', …(6) } ]
 FAIL  tests/budget-b3b/carries.test.ts > AC15 flag: redo deletes and logs C, preserves D with its original stamp
AssertionError: expected [ { kind: 'flag', …(6) }, …(1) ] to deeply equal [ { kind: 'flag', …(6) } ]
split-deletes-survivors: exit=1
 Test Files  1 failed (1)
      Tests  2 failed | 44 skipped (46)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3b/carries.test.ts > AC15 pin: redo deletes and logs C, preserves D with its original stamp
AssertionError: expected [] to deeply equal [ { kind: 'pin', …(6) } ]
 FAIL  tests/budget-b3b/carries.test.ts > AC15 flag: redo deletes and logs C, preserves D with its original stamp
AssertionError: expected [] to deeply equal [ { kind: 'flag', …(6) } ]
marks-respect-old-carry-switch: exit=1
 Test Files  1 failed (1)
      Tests  6 failed | 40 skipped (46)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 6 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3b/carries.test.ts > AC35 pin part C → remainder: off; twice is harmless
AssertionError: expected [ { kind: 'pin', …(6) } ] to deeply equal []
 FAIL  tests/budget-b3b/carries.test.ts > AC35 flag part C → remainder: off; twice is harmless
AssertionError: expected [ { kind: 'flag', …(6) } ] to deeply equal []
 FAIL  tests/budget-b3b/carries.test.ts > AC35 off: remainder pin and part pin collide at remainder, no BU012/23505
AssertionError: expected [ { kind: 'pin', …(6) }, …(1) ] to deeply equal []
 FAIL  tests/budget-b3b/carries.test.ts > AC35 off: remainder pin and part flag collide at remainder, no BU012/23505
AssertionError: expected [ { kind: 'pin', …(6) }, …(1) ] to deeply equal []
 FAIL  tests/budget-b3b/carries.test.ts > AC35 off: remainder flag and part pin collide at remainder, no BU012/23505
AssertionError: expected [ { kind: 'flag', …(6) }, …(1) ] to deeply equal []
 FAIL  tests/budget-b3b/carries.test.ts > AC35 off: remainder flag and part flag collide at remainder, no BU012/23505
AssertionError: expected [ { kind: 'flag', …(6) }, …(1) ] to deeply equal []
mistake-booked-own-part-for-copy: exit=1
 Test Files  1 failed (1)
      Tests  2 failed | 44 skipped (46)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3b/carries.test.ts > AC35 pin part C → remainder: own C; twice is harmless
AssertionError: expected [ { kind: 'pin', …(6) } ] to deeply equal [ { kind: 'pin', …(6) } ]
 FAIL  tests/budget-b3b/carries.test.ts > AC35 flag part C → remainder: own C; twice is harmless
AssertionError: expected [ { kind: 'flag', …(6) } ] to deeply equal [ { kind: 'flag', …(6) } ]
no-target-collision-check: exit=1
 Test Files  1 failed (1)
      Tests  12 failed | 34 skipped (46)
⎯⎯⎯⎯⎯⎯ Failed Tests 12 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3b/carries.test.ts > AC35 remainder carry=true, pin vs target pin: target wins, loser deleted and logged
 FAIL  tests/budget-b3b/carries.test.ts > AC35 remainder carry=false, pin vs target pin: target wins, loser deleted and logged
 FAIL  tests/budget-b3b/carries.test.ts > AC35 off: remainder pin and part pin collide at remainder, no BU012/23505
PostgresError: duplicate key value violates unique constraint "budget_pins_piece_key"
 FAIL  tests/budget-b3b/carries.test.ts > AC35 remainder carry=true, pin vs target flag: target wins, loser deleted and logged
 FAIL  tests/budget-b3b/carries.test.ts > AC35 remainder carry=false, pin vs target flag: target wins, loser deleted and logged
 FAIL  tests/budget-b3b/carries.test.ts > AC35 off: remainder flag and part pin collide at remainder, no BU012/23505
PostgresError: BU012: the piece is already flagged
 FAIL  tests/budget-b3b/carries.test.ts > AC35 remainder carry=true, flag vs target pin: target wins, loser deleted and logged
 FAIL  tests/budget-b3b/carries.test.ts > AC35 remainder carry=false, flag vs target pin: target wins, loser deleted and logged
 FAIL  tests/budget-b3b/carries.test.ts > AC35 off: remainder pin and part flag collide at remainder, no BU012/23505
PostgresError: BU012: the piece is already pinned
 FAIL  tests/budget-b3b/carries.test.ts > AC35 remainder carry=true, flag vs target flag: target wins, loser deleted and logged
 FAIL  tests/budget-b3b/carries.test.ts > AC35 remainder carry=false, flag vs target flag: target wins, loser deleted and logged
 FAIL  tests/budget-b3b/carries.test.ts > AC35 off: remainder flag and part flag collide at remainder, no BU012/23505
PostgresError: duplicate key value violates unique constraint "budget_one_offs_piece_key"
no-unconditional-carry-marker: exit=1
 Test Files  1 failed (1)
      Tests  2 failed | 44 skipped (46)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3b/carries.test.ts > AC35 pin part C → remainder: uncategorised; twice is harmless
 FAIL  tests/budget-b3b/carries.test.ts > AC35 flag part C → remainder: uncategorised; twice is harmless
PostgresError: BU013: the piece has no category
amount-keeps-vanished-flags: exit=1
 Test Files  1 failed (1)
      Tests  6 failed | 2 passed | 38 skipped (46)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 6 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3b/carries.test.ts > §8 sync amount 300: only vanished pieces deleted; correct actor/source
AssertionError: expected [ { kind: 'pin', …(6) }, …(1) ] to deeply equal [ { kind: 'pin', …(6) } ]
 FAIL  tests/budget-b3b/carries.test.ts > §8 sync amount 299: only vanished pieces deleted; correct actor/source
AssertionError: expected [ { kind: 'pin', …(6) }, …(1) ] to deeply equal [ { kind: 'pin', …(6) } ]
 FAIL  tests/budget-b3b/carries.test.ts > §8 sync amount 0: only vanished pieces deleted; correct actor/source
AssertionError: expected [ { kind: 'pin', …(6) }, …(1) ] to deeply equal [ { kind: 'pin', …(6) } ]
 FAIL  tests/budget-b3b/carries.test.ts > §8 cash amount 300: only vanished pieces deleted; correct actor/source
AssertionError: expected [ { kind: 'pin', …(6) }, …(1) ] to deeply equal [ { kind: 'pin', …(6) } ]
 FAIL  tests/budget-b3b/carries.test.ts > §8 cash amount 299: only vanished pieces deleted; correct actor/source
AssertionError: expected [ { kind: 'pin', …(6) }, …(1) ] to deeply equal [ { kind: 'pin', …(6) } ]
 FAIL  tests/budget-b3b/carries.test.ts > §8 cash amount 0: only vanished pieces deleted; correct actor/source
AssertionError: expected [ { kind: 'pin', …(6) }, …(1) ] to deeply equal [ { kind: 'pin', …(6) } ]
amount-wrong-log-source: exit=1
 Test Files  1 failed (1)
      Tests  2 failed | 44 skipped (46)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3b/carries.test.ts > §8 sync amount 300: only vanished pieces deleted; correct actor/source
AssertionError: expected { actor: null, …(6) } to match object { actor: null, source: 'app' }
 FAIL  tests/budget-b3b/carries.test.ts > §8 cash amount 300: only vanished pieces deleted; correct actor/source
AssertionError: expected { …(7) } to match object { …(2) }
expiry-inclusive-boundary: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 4 skipped (5)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3b/expiry-and-races.test.ts > §4.5 expiry RPC: strict purchase boundary, expired only, both tables, app log and idempotence
AssertionError: expected 4 to be 2 // Object.is equality
service-can-call-split-trigger: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 45 skipped (46)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3b/carries.test.ts > grants: cleanup only service; no service-executable function sets split_save; owners/search paths safe
AssertionError: expected { prosecdef: true, …(4) } to match object { prosecdef: true, …(3) }
```

## Commands and actual output

`npm run db:restart` completed successfully before testing. Its local credential-bearing status payload is
intentionally omitted. Initial `npm run db:reset` applied B3b (absent in the starting database) and completed.

First focused run: 46/46 passed. After adding expiry/race/HTTP tests, this is the actual complete focused output:

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run budget-b3b


 RUN  v4.1.12 /Users/second/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  2 passed (2)
      Tests  51 passed (51)
   Start at  22:04:48
   Duration  4.64s (transform 31ms, setup 0ms, import 86ms, tests 4.44s, environment 0ms)

```

An initial typecheck caught a missing array type in the new verifier test; it was corrected without changing
expectations. The completed full check, regression follow-up and final reset outputs follow below.
