# Verification — #172, round 1

Reviewed commit `258d47a75260e4bfca1f5cc16aa115c5351b310a`. Implementation was written by Claude; this verifier changed only `tests/`. Contract: B1–B4 in `.ai/review/sync-balances-172-impl.md`, clarified by `.ai/review/sync-balances-172.md`. Also read AGENTS.md, known traps, B5, the sync spec's AC4/AC18/AC19, and #154 D2.

## Finding: B3 / AC18 is violated

**A balances 429 no longer ends its connection if raw persistence or failure recording throws.**

`supabase/functions/_shared/eb/syncRun.ts:735–751` awaits both operations **before** setting `rateLimited` and breaking at `:752–762`. Either rejection jumps to the new catch (`:773–795`), which continues into the booked chain without preserving the already-received terminal response. This is a regression, not an inferred risk: the two terminal-429 tests fail on #172 and pass against the pre-#172 implementation in an outside-repository copy.

Failing assertion: `tests/sync/sync-balances-172.test.ts:177` expects exactly `["balances:uid-1"]` among bank calls. Actual calls include account 1's booked chain and account 2's balances/booked chain. When failure recording throws, both accounts' HOLD requests also run. With the raw-store fake throwing on every store, the subsequent booked chains throw too, so their hold stages are skipped for that separate reason — not because the 429 stopped the connection.

The raw-store case also loses the original `http_429` reason from the outcome (the throw precedes its append); that diagnostic loss was possible before #172 too — the new regression is continuing afterward. The recorder case retains `http_429` and appends `unexpected_error`, but still makes forbidden further calls. Preserve terminal control flow independently of fallible bookkeeping. No implementation repair was made by this verifier.

## Per-criterion verdicts

| Criterion | Verdict | Evidence |
|---|---|---|
| B1 | **satisfied** | `sync-balances-172.test.ts` eight fetch/raw-store/parse/balances-store cases across first and last accounts of the only connection; exact balances endpoint and `unexpected_error` in both record calls and outcomes; failed status, no successful connection, one access and one finish. Three non-Error thrown values cannot supply arbitrary codes/messages. |
| B2 | **satisfied** | Same eight cases require both booked fetches, sibling balances store, both HOLD fetches, pending-pool reads and pairing-stage reads. `eb-fetch.test.ts` adds a real Edge malformed-balances response on the first account actually processed, checking both booked/HOLD chains and durable raw/outcome/last_error records. Existing two-connection tests retain the other connection's completion. |
| B3 | **not satisfied** | Two terminal-429 tests fail at `sync-balances-172.test.ts:177`. Ordinary returned failures, normal 429, deadline, and raw-before-parse are separately covered by existing suites and the new tests; they do not excuse the failing combination. |
| B4 | **satisfied** | Only local stack and invented in-process bank stub used. No production or real bank access, no deployment. The owner deploys the **`sync` Edge Function**, only after the defect is fixed and rechecked. This does not claim that a deployment occurred. |

## Adversarial checks

- First and last account of the only connection: all four throwing boundaries retain both booked and hold stages; failed status survives sibling success.
- Parse after raw storage succeeded versus fetch throw before any response: raw presence/absence checked; malformed amount is stored verbatim but never reaches the balance-store port. The real Edge test retains its malformed raw body too.
- Raw-before-parse: a getter checks that asynchronous raw persistence completed before parsing reads the response. An early parse cannot hide its failed assertion in the implementation's catch: the test separately requires the parse event after the raw-completion event.
- Throwing `null`, a string, and an object with private-looking `code`/`message`: only the fixed `unexpected_error` is recorded, never arbitrary properties.
- `recordConnectionFailure` throws for a returned 503: the outcome retains two different errors (`http_503`, then `unexpected_error`) at the same endpoint, but only one connection outcome, one access, one finish, and a failed boolean status. Both accounts still run.
- **Double-count analysis:** no extra failed connection or health alarm count is introduced by those two diagnostic entries. `evaluateHealth` (`_shared/health/freshness.ts:214–225`) maps newest connections to bank health and uses boolean `some`, not outcome failure counts. Searching `src/` and `supabase/functions/` for `connection_outcomes` found only the writer (`sync/index.ts:1555`). The recorder updates one `bank_connections.last_error` (`:1461–1474`), so a successful retry overwrites the specific 503 label with the generic recorder-failure label. That is reduced diagnostic specificity, not a doubled connection/health count. **The 429 combination is harmful:** it bypasses AC18, as demonstrated above.
- Deadline-cut balances plus a throwing failure recorder: no cut/untouched account hold stage starts; `time_budget` remains recorded.
- A thrown transaction-page write/resume/normalisation error remains outside the new balances boundary. Those existing tests were not rewritten.

## Every existing-test rewrite

1. `sync-run.test.ts`, “continues to the second connection when the first throws in a database write”: keeps the balances-store throw and all other-connection/failed-status assertions; adds the failed account's booked fetch and exact failure-record assertion; first outcome changes from zero pages/no window/`unknown` to one page/a started window/its balances endpoint.
2. `sync-isolation.test.ts`, parameterised “isolates timeout failure in either order”: its fetchBalances throw now requires the bad account's booked fetch, one page and a window, and the balances endpoint; both orderings and good-connection success remain.
3. Same parameterised test, “isolates write failure in either order”: same changes for its balance-store throw. The 429/5xx/network variants fail in the transactions chain, so their existing expectations remain unchanged.
4. `sync-isolation.test.ts`, real Edge “a thrown database write failure on one connection does not prevent the other's transaction”: **retains the original account-deletion fixture unchanged**. Adds the bad account's subsequent booked request and two durably stored pages. Requires the first outcome failure to name the balances endpoint; B2 now reaches the deleted account's transaction chain, so its subsequent, distinct `unresolvable_account` error must also remain in the outcome and becomes `last_error`. Good-connection transaction persistence and sync-time advancement, and bad-connection sync-time preservation remain. The newly reachable chain failure is not hidden by restoring the deleted account.

New files/tests: the port-only `sync-balances-172.test.ts` and the real-Edge parse test in existing `eb-fetch.test.ts`. No e2e test, dependency, implementation, migration or configuration was added.

## Mutations (outside the repository only)

Copied `_shared`, the new port test and Vitest config into `/private/tmp/finhub-172-mutations-nwr7z51l`; symlinked the existing dependencies. No install and no database access. For each mutation, restored the original copy before editing. Executed:

```text
node <repo>/node_modules/vitest/vitest.mjs run tests/sync/sync-balances-172.test.ts -t '#172 B1/B2'
```

The B1/B2 group includes its AC4 and recorder-adversarial tests. The already-known failing terminal-429 group was deliberately excluded from these comparisons so a pre-existing red could not count as killing a mutation.

| Mutation | Result | Catching tests |
|---|---|---|
| Unmodified copy | 13 passed, 3 skipped | Control |
| Restore pre-#172 syncRun | 13 failed, 3 skipped | All isolation/endpoint/recorder tests |
| Record `unknown` instead of balances endpoint in new catch | 13 failed, 3 skipped | Exact outcome and record endpoints |
| Add balance-failed account to thrown-chain hold-skip set | 13 failed, 3 skipped | Hold page counts / both hold-stage event assertions |
| Continue the account loop from balances catch, skipping its booked chain | 13 failed, 3 skipped | Booked page counts and booked-fetch assertions |
| Set `connectionFailed = false` in balances catch | 9 failed, 4 passed, 3 skipped | Eight throw matrix cases and recorder case: failed status / successful-connection exclusion |
| Parse successful balances before awaiting raw store | 3 failed, 10 passed, 3 skipped | Both malformed-parse cases and raw-before-parse getter |

Also ran the terminal group against the old implementation:

```text
node node_modules/vitest/vitest.mjs run tests/sync/sync-balances-172.test.ts -t '#172 B3'
```

Verbatim control output follows with the other command evidence.

## Scope and environment

- `git show 258d47a` has one implementation file (`syncRun.ts`) plus the verifier brief. No unrequested implementation feature found. Catching failure-recorder rejections broadens that path's behavior; its significant terminal-control consequence is reported above, not treated as a bonus.
- Existing untracked `.ai/cloud/product-audit.md` and `.ai/design/shots-*` paths were present at entry and left untouched.
- The database was initially empty for connections/accounts/transactions/runs. Port tests have no I/O. Real Edge fixtures use explicit cleanup, not a rollback, because the Edge Function commits independently. Final empty-table checks and actual command results are recorded below.
- Restarted the local stack successfully before Edge verification. No live credential directory, bank export directory or prohibited financial file was opened. No commit, push or deploy.

## Actual command evidence

The first full sync run had **301 passed / 3 failed**. Two failures are the implementation defect above. The third was this verifier's test error: it expected `successfulConnectionIds` in the HTTP JSON, although `sync/index.ts:352–359` intentionally returns only status/pages/outcomes/accesses. Corrected that assertion to the actual HTTP contract; the same B1 exclusion requirement is still proved by the unchanged persisted `last_successful_sync_at = null` assertion (and explicitly by the port tests). No implementation assertion was relaxed, no failing test was deleted. All 287 pre-existing sync tests passed in that run. The final rerun of all four changed suites has **162 passed / 2 failed**, only the two AC18 regressions. The other 11 sync suites were not rerun after this test-only assertion correction; the complete first run is included rather than represented as an all-green final run.

Typecheck exits 0; lint exits 0 with two existing warnings outside changed files. `git diff --check` exits 0. Local restart exit code: 0. Initial attempt to run npm tests in the sandbox could not access the Docker socket; reran with approved local-Docker access rather than treating that permission error as an implementation failure.

### Full sync command — first run (exit 1)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/sync


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
 ❯ tests/sync/sync-balances-172.test.ts (16 tests | 2 failed) 9ms
     × 429 still stops all bank calls after a raw store throw 2ms
     × 429 still stops all bank calls after a failure recorder throw 0ms
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
 ❯ tests/sync/eb-fetch.test.ts (95 tests | 1 failed) 10046ms
     × #172 B1/B2: a real balances parse throw keeps both accounts' booked and hold chains 88ms
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/sync/eb-fetch.test.ts > D1.4-C, D1.4-A and D1.4-I — real Edge Function boundary > #172 B1/B2: a real balances parse throw keeps both accounts' booked and hold chains
AssertionError: expected { status: 'failed', …(3) } to match object { status: 'failed', …(3) }
(1 matching property omitted from actual)

- Expected
+ Received

  {
    "accessesClaimed": 1,
    "pagesFetched": 2,
    "status": "failed",
-   "successfulConnectionIds": [],
  }

 ❯ tests/sync/eb-fetch.test.ts:788:20
    786|     const result = await response.json();
    787|     const runId = await rememberNewestRun();
    788|     expect(result).toMatchObject({ status: "failed", pagesFetched: 2, …
       |                    ^
    789|     expect(stubRequests.map(({ path }) => path)).toHaveLength(4);
    790|     for (const uid of uids) {

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯

 FAIL  tests/sync/sync-balances-172.test.ts > #172 B3 — terminal balances refusals still stop the connection when bookkeeping throws > 429 still stops all bank calls after a raw store throw
AssertionError: expected [ 'balances:uid-1', …(3) ] to deeply equal [ 'balances:uid-1' ]

- Expected
+ Received

  [
    "balances:uid-1",
+   "booked:uid-1",
+   "balances:uid-2",
+   "booked:uid-2",
  ]

 ❯ tests/sync/sync-balances-172.test.ts:177:80
    175|     else f.ports.recordConnectionFailure = async () => { throw new Err…
    176|     const result = await runSync(f.ports);
    177|     expect(f.events.filter((event) => /^(balances|booked|hold):/.test(…
       |                                                                                ^
    178|     expect(result.status).toBe("failed");
    179|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯

 FAIL  tests/sync/sync-balances-172.test.ts > #172 B3 — terminal balances refusals still stop the connection when bookkeeping throws > 429 still stops all bank calls after a failure recorder throw
AssertionError: expected [ 'balances:uid-1', …(5) ] to deeply equal [ 'balances:uid-1' ]

- Expected
+ Received

  [
    "balances:uid-1",
+   "booked:uid-1",
+   "balances:uid-2",
+   "booked:uid-2",
+   "hold:uid-1",
+   "hold:uid-2",
  ]

 ❯ tests/sync/sync-balances-172.test.ts:177:80
    175|     else f.ports.recordConnectionFailure = async () => { throw new Err…
    176|     const result = await runSync(f.ports);
    177|     expect(f.events.filter((event) => /^(balances|booked|hold):/.test(…
       |                                                                                ^
    178|     expect(result.status).toBe("failed");
    179|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯


 Test Files  2 failed | 13 passed (15)
      Tests  3 failed | 301 passed (304)
   Start at  01:15:39
   Duration  192.01s (transform 182ms, setup 0ms, import 414ms, tests 190.61s, environment 1ms)
```

### Final changed-suite rerun (exit 1)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/sync/eb-fetch.test.ts tests/sync/sync-run.test.ts tests/sync/sync-isolation.test.ts tests/sync/sync-balances-172.test.ts


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
 ❯ tests/sync/sync-balances-172.test.ts (16 tests | 2 failed) 10ms
     × 429 still stops all bank calls after a raw store throw 2ms
     × 429 still stops all bank calls after a failure recorder throw 0ms
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/sync/sync-balances-172.test.ts > #172 B3 — terminal balances refusals still stop the connection when bookkeeping throws > 429 still stops all bank calls after a raw store throw
AssertionError: expected [ 'balances:uid-1', …(3) ] to deeply equal [ 'balances:uid-1' ]

- Expected
+ Received

  [
    "balances:uid-1",
+   "booked:uid-1",
+   "balances:uid-2",
+   "booked:uid-2",
  ]

 ❯ tests/sync/sync-balances-172.test.ts:177:80
    175|     else f.ports.recordConnectionFailure = async () => { throw new Err…
    176|     const result = await runSync(f.ports);
    177|     expect(f.events.filter((event) => /^(balances|booked|hold):/.test(…
       |                                                                                ^
    178|     expect(result.status).toBe("failed");
    179|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/sync/sync-balances-172.test.ts > #172 B3 — terminal balances refusals still stop the connection when bookkeeping throws > 429 still stops all bank calls after a failure recorder throw
AssertionError: expected [ 'balances:uid-1', …(5) ] to deeply equal [ 'balances:uid-1' ]

- Expected
+ Received

  [
    "balances:uid-1",
+   "booked:uid-1",
+   "balances:uid-2",
+   "booked:uid-2",
+   "hold:uid-1",
+   "hold:uid-2",
  ]

 ❯ tests/sync/sync-balances-172.test.ts:177:80
    175|     else f.ports.recordConnectionFailure = async () => { throw new Err…
    176|     const result = await runSync(f.ports);
    177|     expect(f.events.filter((event) => /^(balances|booked|hold):/.test(…
       |                                                                                ^
    178|     expect(result.status).toBe("failed");
    179|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed | 3 passed (4)
      Tests  2 failed | 162 passed (164)
   Start at  01:19:03
   Duration  16.36s (transform 112ms, setup 0ms, import 200ms, tests 15.88s, environment 0ms)
```

### Pre-#172 terminal regression control (exit 0)

```text

 RUN  v4.1.12 /private/tmp/finhub-172-mutations-nwr7z51l


 Test Files  1 passed (1)
      Tests  3 passed | 13 skipped (16)
   Start at  01:16:40
   Duration  106ms (transform 33ms, setup 0ms, import 43ms, tests 2ms, environment 0ms)
```

### Unmodified-copy B1/B2 control (exit 0)

```text

 RUN  v4.1.12 /private/tmp/finhub-172-mutations-nwr7z51l


 Test Files  1 passed (1)
      Tests  13 passed | 3 skipped (16)
   Start at  01:16:03
   Duration  107ms (transform 34ms, setup 0ms, import 43ms, tests 7ms, environment 0ms)
```

### Final typecheck (exit 0)

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

### Lint (exit 0)

```text

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/push-p4/decide.test.ts
  311:21  warning  '_closed' is assigned a value but never used  @typescript-eslint/no-unused-vars

/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 2 problems (0 errors, 2 warnings)
```

### Final explicit-cleanup check (exit 0)

```text
 connections | accounts | transactions | balances | raw_payloads | accesses | runs 
-------------+----------+--------------+----------+--------------+----------+------
           0 |        0 |            0 |        0 |            0 |        0 |    0
(1 row)
```

### Mutation output summary (verbatim excerpts)


restore-pre-172 (exit 1):

```text
 Test Files  1 failed (1)
      Tests  13 failed | 3 skipped (16)
```

wrong-endpoint (exit 1):

```text
 Test Files  1 failed (1)
      Tests  13 failed | 3 skipped (16)
```

skip-holds (exit 1):

```text
 Test Files  1 failed (1)
      Tests  13 failed | 3 skipped (16)
```

skip-booked-chain (exit 1):

```text
 Test Files  1 failed (1)
      Tests  13 failed | 3 skipped (16)
```

report-success (exit 1):

```text
 Test Files  1 failed (1)
      Tests  9 failed | 4 passed | 3 skipped (16)
```

parse-before-raw (exit 1):

```text
 Test Files  1 failed (1)
      Tests  3 failed | 10 passed | 3 skipped (16)
```

Does this step meet its criteria? No.
