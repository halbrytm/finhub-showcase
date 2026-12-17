# #147 P1 — round 2 verification

Fresh Codex verifier; checked `9b91700` (repository HEAD `d2665a9`). Implementation unchanged.
Read AGENTS.md, the original and round-2 briefs, round-1 verdict/tests/report, the push spec,
the migration header, and the two changed implementation files. No bank or real push service
was contacted; no real financial data or credential directories were read.

## Finding

**The allowlist does not meet the brief's “no whitespace” requirement.**
`supabase/functions/_shared/notify/hosts.ts:57` checks only leading/trailing whitespace.
`new URL()` then normalizes internal tabs/CR/LF, and accepts a literal space in a path.
`isAllowedPushEndpoint()` returns **true**, where the criterion requires **false**, for:

- `https://web.\tpush.apple.com/token`
- `https://web.push.apple.com/to\nken`
- `https://web.push.apple.com/to\rken`
- `https://web.push.apple.com/two tokens`
- `http://127.0.0.1:54999/to\tken` with that exact loopback origin explicitly allowed

All five failing assertions are retained in `hosts.test.ts`, in
`allowlist refuses whitespace anywhere, also for extras`.
This is a failure of the exported/reusable allowlist's input contract, **not a demonstrated SSRF
bypass in the current CLI**: the existing database endpoint constraint independently forbids
whitespace (`20261025110000_push_notifications.sql:89`). The helper itself does not.

## Per-check verdicts

| Check | Verdict | Evidence |
|---|---|---|
| AC5a, confirmed deletion between examples | **Satisfied** | Original `AC5a: deletion confirmed between test examples prevents later sends to that device`: one request only; committed deletion completes before first response |
| AC5a, explicit force cannot resurrect deleted device | **Satisfied** | New `AC5a: deletion with --force-test still prevents later sends` |
| AC21, confirmed switch-off between examples | **Satisfied** | Original `AC21: switching off between test examples prevents later unforced sends`: one request only |
| AC21, all devices stop; partial result and failure exit | **Satisfied** | New `AC21: mid-run switch-off stops all devices and reports partial counts without data`: two devices, one request, exit 1, sent count 1 |
| AC21, missing switch fails closed mid-run | **Satisfied** | New `AC21: switch row disappearing mid-run fails closed` |
| Initially off; explicit force exception | **Satisfied** | Original `AC21 switch off refuses with zero sends; --force-test explicitly overrides it` |
| Apple subdomains only, https, default port | **Satisfied** | `hosts.test.ts`: valid single/multiple labels, explicit 443, case-insensitive host; apex, suffix spoof, unrelated services, malformed labels, http/ftp and 444 refused |
| No credentials | **Satisfied** | `hosts.test.ts`: username/password and username-only Apple endpoints; credentialed extra-origin endpoint refused |
| No whitespace | **Not satisfied** | Five failures above: `expected true to be false` |
| Exact extra origins (http only by explicit opt-in) | **Satisfied** | `extra bare origin is accepted exactly`, `extra origin cannot widen host, scheme, port or credentials`; IPv4/IPv6 extras; unlisted loopback CLI test; original successful listener tests explicitly list their origin |
| Malformed env refused before DB work | **Satisfied** | All 15 `malformed extras refused before any DB connection, without echo` cases; a fake PostgreSQL-wire listener records zero connections. Three valid/unset positive controls prove it detects database connections |
| Nothing echoed | **Satisfied for exercised paths** | Counts-only assertions; denied endpoint/path/query canaries absent; malformed env hostname/token/credential canaries absent; fake database refusal details hidden |
| Original AC6, AC7/RLS, once guard, crypto, key protection | **Satisfied on re-run** | Existing `scripts.test.ts`, `database.test.ts`, `crypto.test.ts` retained and run in full |
| Real iPhone receipt/tap/disable | **Not testable here** | Remains the owner/manual/P2 pass from round 1; no physical device or external push service used |

## Changed tests (explicitly permitted change)

Added `FINHUB_NOTIFY_EXTRA_HOSTS: base` to the child-process environment in precisely the four
existing sending tests named below; every prior assertion remains unchanged:

1. `AC6 / AC5a: 404/410 delete once; 201/202 stamp success; 5xx/429/413 kept; other member and pre-deleted endpoint never sent` (both invocations).
2. `AC21 switch off refuses with zero sends; --force-test explicitly overrides it` (both invocations).
3. `AC5a: deletion confirmed between test examples prevents later sends to that device`.
4. `AC21: switching off between test examples prevents later unforced sends`.

Also annotated the existing environment factory as `NodeJS.ProcessEnv` to typecheck the new
environment property. Added four adversarial CLI tests to `scripts.test.ts`, 57 pure allowlist
cases in `hosts.test.ts`, 18 fake-database CLI cases in `hosts-cli.test.ts`, and the repeatable
`mutations-round2.sh`. No assertion was removed, weakened, or changed to match implementation.

## Adversarial checks

- Deleted subscriptions with and without force: no later send. Mid-run global off halts all
  devices, not just one; a missing switch also halts. Passed.
- Bare Apple apex, lookalike suffixes, invalid labels, non-default ports, plaintext/other protocols,
  credentials, unrelated push providers and metadata/loopback addresses without opt-in: refused.
- Exact-origin extras cannot widen scheme, host or port; an extra cannot authorize credentials.
- Empty/wildcard/scheme-less/non-http origins, paths, slash suffixes, query, fragment, credentials,
  empty comma entries and a mixed valid/invalid list: refused before database connections.
- Endpoint/query, response-body, key and malformed-env canaries: absent from script output.
- Internal whitespace in trusted/extra endpoints: **failed**, as documented above.

## Mutations

`bash tests/push-p1/mutations-round2.sh` copies only the needed source/tests/config into a
throwaway directory outside the repository, symlinks installed dependencies, and removes the
copy on exit. No dependency added. No implementation in the repository was modified.
All mutation targets first passed unmutated (189 passed; the seven whitespace cases were
excluded **only from this mutation positive control**, never from the required full runs).

| Mutation | Test that caught it |
|---|---|
| Skip per-send switch refusal | Original AC21 mid-run test sees five requests instead of one |
| Skip per-send subscription-presence refusal | Original AC5a mid-run test sees five requests instead of one |
| Skip CLI allowlist entirely | New unlisted-loopback test sees sends instead of invalid-subscription count |
| Remove https restriction | Plain-http and ftp Apple cases |
| Remove default-port restriction | Apple port 444 case |
| Remove credential restriction | Apple username/password and credentialed-extra cases |
| Allow bare Apple apex | Bare `push.apple.com` case |
| Match extras by hostname only | Wrong port and wrong scheme cases |
| Bypass malformed-env validation | All 15 malformed-env CLI cases reach the fake DB refusal instead of the env refusal |


## Scope

The round-2 implementation diff contains only the requested sender re-checks and host allowlist,
including the explicit extra-origin override and partial-count/failure status on mid-run switch-off.
No unrequested screen, migration, dependency, sync/scheduler integration or production change appeared.
The original round-1 report and mutation script remain untouched.

## Execution notes

An initial sandboxed attempt could not bind a loopback listener (`listen EPERM`) or access Docker.
The actual required focused/full runs used approved local-stack access. Fixed a verifier-harness
listen-error cleanup path and environment TypeScript annotations; no product expectation changed.
Recreated the local test containers with `npm run db:restart` before the full check, as AGENTS.md
requires after changes under `supabase/functions/`. Test fixtures use invented values only.

## Verbatim mutation output

```text
Unmutated targets (known whitespace reds excluded): exit 0
stale-switch: exit 1
 FAIL  tests/push-p1/scripts.test.ts > AC21: switching off between test examples prevents later unforced sends
AssertionError: only the first request precedes the confirmed global switch-off: expected [ …(5) ] to have a length of 1 but got 5
 Test Files  1 failed (1)
      Tests  1 failed | 10 skipped (11)
stale-subscription: exit 1
 FAIL  tests/push-p1/scripts.test.ts > AC5a: deletion confirmed between test examples prevents later sends to that device
AssertionError: only the first request precedes the confirmed deletion: expected [ { …(3) }, { …(3) }, { …(3) }, …(2) ] to have a length of 1 but got 5
 Test Files  1 failed (1)
      Tests  1 failed | 10 skipped (11)
skip-allowlist: exit 1
 FAIL  tests/push-p1/scripts.test.ts > allowlist: unlisted loopback is not contacted, mutated, or echoed even with --force-test
AssertionError: expected 'Subskrypcje: 1\nWysłane: 5\nUsunięte …' to contain 'Nieprawidłowe lub niedozwolone subskr…'
 Test Files  1 failed (1)
      Tests  1 failed | 10 skipped (11)
allow-http: exit 1
 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses non-service/malformed URL: http://web.push.apple.com/token
 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses non-service/malformed URL: ftp://web.push.apple.com/token
AssertionError: expected true to be false // Object.is equality
 Test Files  1 failed (1)
      Tests  2 failed | 21 passed | 34 skipped (57)
allow-port: exit 1
 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses non-service/malformed URL: https://web.push.apple.com:444/token
AssertionError: expected true to be false // Object.is equality
 Test Files  1 failed (1)
      Tests  1 failed | 22 passed | 34 skipped (57)
allow-credentials: exit 1
 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses non-service/malformed URL: https://u:p@web.push.apple.com/token
 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses non-service/malformed URL: https://u@web.push.apple.com/token
AssertionError: expected true to be false // Object.is equality
 FAIL  tests/push-p1/hosts.test.ts > extra origin cannot widen host, scheme, port or credentials: http://u:p@127.0.0.1:54999/token
AssertionError: expected true to be false // Object.is equality
 Test Files  1 failed (1)
      Tests  3 failed | 26 passed | 28 skipped (57)
allow-apex: exit 1
 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses non-service/malformed URL: https://push.apple.com/token
AssertionError: expected true to be false // Object.is equality
 Test Files  1 failed (1)
      Tests  1 failed | 22 passed | 34 skipped (57)
widen-extra-port: exit 1
 FAIL  tests/push-p1/hosts.test.ts > extra origin cannot widen host, scheme, port or credentials: http://127.0.0.1:54998/token
 FAIL  tests/push-p1/hosts.test.ts > extra origin cannot widen host, scheme, port or credentials: https://127.0.0.1:54999/token
AssertionError: expected true to be false // Object.is equality
 Test Files  1 failed (1)
      Tests  2 failed | 4 passed | 51 skipped (57)
env-after-db: exit 1
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: ""
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: " "
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: "*"
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: "*.push.apple.com"
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: "ENV-CANARY.invalid"
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: "//ENV-CANARY.invalid"
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: "ftp://ENV-CANARY.invalid"
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: "https://ENV-CANARY.invalid/path"
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: "https://ENV-CANARY.invalid/"
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: "https://ENV-CANARY.invalid?token=TOKEN-CANARY"
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: "https://ENV-CANARY.invalid#TOKEN-CANARY"
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: "https://USER-CANARY:PASS-CANARY@example.invalid"
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: "https://example.invalid,"
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: ",https://example.invalid"
 FAIL  tests/push-p1/hosts-cli.test.ts > malformed extras refused before any DB connection, without echo: "http://127.0.0.1:54999,https://ENV-CANARY.invalid/path"
AssertionError: expected 'Wysyłka testowa przerwana; szczegóły …' to contain 'FINHUB_NOTIFY_EXTRA_HOSTS:'
 Test Files  1 failed (1)
      Tests  15 failed | 3 skipped (18)
All 9 round-2 mutants caught; temporary source copy removed on exit.
```

## Required focused suite

`npm test -- push-p1` — exit **1**, final run after type fixes and the full check:

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run push-p1


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/push-p1/hosts.test.ts (57 tests | 5 failed) 6ms
   × allowlist refuses whitespace anywhere, also for extras: "https://web.\tpush.apple.com/token" 3ms
   × allowlist refuses whitespace anywhere, also for extras: "https://web.push.apple.com/to\nken" 0ms
   × allowlist refuses whitespace anywhere, also for extras: "https://web.push.apple.com/to\rken" 0ms
   × allowlist refuses whitespace anywhere, also for extras: "https://web.push.apple.com/two tokens" 0ms
   × allowlist refuses whitespace anywhere, also for extras: "http://127.0.0.1:54999/to\tken" 0ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 5 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses whitespace anywhere, also for extras: "https://web.\tpush.apple.com/token"
 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses whitespace anywhere, also for extras: "https://web.push.apple.com/to\nken"
 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses whitespace anywhere, also for extras: "https://web.push.apple.com/to\rken"
 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses whitespace anywhere, also for extras: "https://web.push.apple.com/two tokens"
 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses whitespace anywhere, also for extras: "http://127.0.0.1:54999/to\tken"
AssertionError: expected true to be false // Object.is equality

- Expected
+ Received

- false
+ true

 ❯ tests/push-p1/hosts.test.ts:51:71
     49|   'http://127.0.0.1:54999/to\tken',
     50| ])('allowlist refuses whitespace anywhere, also for extras: %j', endpo…
     51|   expect(isAllowedPushEndpoint(endpoint, ['http://127.0.0.1:54999'])).…
       |                                                                       ^
     52| });
     53|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/5]⎯


 Test Files  1 failed | 4 passed (5)
      Tests  5 failed | 191 passed (196)
   Start at  00:31:45
   Duration  3.69s (transform 34ms, setup 0ms, import 77ms, tests 3.31s, environment 0ms)

```

## Full validation

`npm run check` — exit **1**. Typecheck passed; lint had zero errors and the existing
`tests/split-s2/figures.test.ts:156` unused-variable warning. All five failures are the
retained allowlist-whitespace assertions; 4495 passed and one skipped. Verbatim final tail:

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 5 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses whitespace anywhere, also for extras: "https://web.\tpush.apple.com/token"
 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses whitespace anywhere, also for extras: "https://web.push.apple.com/to\nken"
 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses whitespace anywhere, also for extras: "https://web.push.apple.com/to\rken"
 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses whitespace anywhere, also for extras: "https://web.push.apple.com/two tokens"
 FAIL  tests/push-p1/hosts.test.ts > allowlist refuses whitespace anywhere, also for extras: "http://127.0.0.1:54999/to\tken"
AssertionError: expected true to be false // Object.is equality

- Expected
+ Received

- false
+ true

 ❯ tests/push-p1/hosts.test.ts:51:71
     49|   'http://127.0.0.1:54999/to\tken',
     50| ])('allowlist refuses whitespace anywhere, also for extras: %j', endpo…
     51|   expect(isAllowedPushEndpoint(endpoint, ['http://127.0.0.1:54999'])).…
       |                                                                       ^
     52| });
     53|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/5]⎯


 Test Files  1 failed | 256 passed (257)
      Tests  5 failed | 4495 passed | 1 skipped (4501)
   Start at  00:27:43
   Duration  237.91s (transform 1.38s, setup 0ms, import 5.48s, tests 216.46s, environment 10ms)

```

## Database cleanup

Baseline counts before testing were `auth.users=0`, `transactions=0`, `activity_log=0`,
`switch=false`. Push DB tests roll back transactions/savepoints. CLI tests commit invented
fixtures for the child process and delete their auth users in `finally` (cascading device rows);
the switch is restored in `afterAll`. Throwaway key/HOME directories and mutation copies are
removed. After the full suite, counts-only inspection found residual audit rows, so local-only
`npm run db:reset` replays migrations and restores empty household state. No production command
ran. Pre-reset output, verbatim:

```text
auth.users=0
transactions=0
activity_log=433
push_subscriptions=0
switch=false
```

Reset tail (exit 0), verbatim:

```text
Applying migration 20261024120000_budget_pin_carries.sql...
Applying migration 20261024130000_budget_create.sql...
Applying migration 20261024140000_budget_edits.sql...
Applying migration 20261025100000_pairs_pending_holds.sql...
Applying migration 20261025110000_push_notifications.sql...
Restarting containers...
Finished supabase db reset on branch budget-db.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

Final all-table counts and endpoint constraint, verbatim (only standard migration seed rows
remain: manual items, pairing settings and the two private switches):

```text
NOTICE:  private.carry_settings=1
NOTICE:  private.notify_settings=1
NOTICE:  private.one_time_passes=0
NOTICE:  public.account_uploads=0
NOTICE:  public.accounts=0
NOTICE:  public.activity_log=0
NOTICE:  public.backups=0
NOTICE:  public.balances=0
NOTICE:  public.bank_connections=0
NOTICE:  public.banner_dismissals=0
NOTICE:  public.budget_approve_requests=0
NOTICE:  public.budget_baseline=0
NOTICE:  public.budget_category_sides=0
NOTICE:  public.budget_drobne_members=0
NOTICE:  public.budget_item_payments=0
NOTICE:  public.budget_item_refunds=0
NOTICE:  public.budget_items=0
NOTICE:  public.budget_line_months=0
NOTICE:  public.budget_lines=0
NOTICE:  public.budget_one_offs=0
NOTICE:  public.budget_pins=0
NOTICE:  public.budget_plans=0
NOTICE:  public.categories=0
NOTICE:  public.closed_months=0
NOTICE:  public.connection_accesses=0
NOTICE:  public.household_members=0
NOTICE:  public.manual_balances=0
NOTICE:  public.manual_items=3
NOTICE:  public.member_profiles=0
NOTICE:  public.member_seen=0
NOTICE:  public.merchant_categories=0
NOTICE:  public.merchant_settings=0
NOTICE:  public.notification_sent=0
NOTICE:  public.notification_settings=0
NOTICE:  public.pairing_settings=1
NOTICE:  public.push_subscriptions=0
NOTICE:  public.raw_payloads=0
NOTICE:  public.split_save_requests=0
NOTICE:  public.sync_runs=0
NOTICE:  public.transaction_cleared=0
NOTICE:  public.transaction_comments=0
NOTICE:  public.transaction_pair_breaks=0
NOTICE:  public.transaction_pair_members=0
NOTICE:  public.transaction_pairs=0
NOTICE:  public.transaction_split_parts=0
NOTICE:  public.transactions=0
DO
auth.users=0
global_switch=false
endpoint_constraint=CHECK ((endpoint ~ '^https?://[^[:space:]]+$'::text))
```

Does this step meet its criteria? **No.**
