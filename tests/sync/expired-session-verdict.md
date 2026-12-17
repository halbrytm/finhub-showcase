# Expired bank session — independent verification

Target: `a035ef76`; pre-change control: `9f0bdf79`. Date: 2026-12-04.
Scope: the supplied X1–X8 criteria and `.ai/review/expired-session-impl.md`; no separate feature spec.
Only files under `tests/` changed. No implementation repair, dependency, production access or bank API call.

## Verdicts

| Criterion | Verdict | Evidence |
| --- | --- | --- |
| X1 all request kinds | **satisfied** | `expired-session.test.ts`: three `rejects once, records failure, stops this connection, continues next` tests assert one port call, `http_401`, connection failures, failed finish, and exclusion from successful ids. `expired-session-db.test.ts`: three `X1/X5 real HTTP` tests prove the actual balances/booked/hold I/O carries the body, persists rejected, and does not advance the prior watermark. |
| X2 stop only that connection; retain stored pages | **satisfied** | The three X1/X2 tests use two accounts and a second connection of the same bank. They forbid every subsequent request for the rejected connection and require all three request kinds for the second connection. `booked page 0 remains durable when page 1 expires` retains both the successful raw page and refusal, counts one successful page, and forbids sibling work. |
| X3 narrow detection; other failures unchanged | **satisfied** | 42 negative run-level cases (14 variants × three kinds), plus successful-body control. They check no status write, original failure status/recording, 429 stopping, advisory hold errors and sibling continuation. All 43 also pass against the pre-change orchestration in the disposable-copy control. |
| X4 active-only real port | **satisfied** | `expired-session-db.test.ts`: `X4 actual port` executes the actual private function declarations compiled from `sync/index.ts` with a real supabase-js local client. Active changes; expired, rejected and a different active id retain their full snapshots including `xmin`. Repeated rejection is also unchanged. Removing either SQL filter is caught by mutation. |
| X5 next run skips rejected | **satisfied** | Actual `listActiveConnections` excludes rejected/expired rows of the same bank, including an explicit rejected-id query. Real HTTP tests run again after each of the three refusal kinds: no additional HTTP request, zero newly claimed accesses, total access count remains one. |
| X6 screen functions | **satisfied** | `expired-session.test.ts`: `a status produced by runSync reads expired / odrzucona / fallback-1, despite future consent` calls the three existing pure functions and asserts the exact requested results. |
| X7 re-authorisation | **satisfied** | Two new `expired-session X7` cases in `tests/bootstrap/fix-48-reauth.test.ts`: rejected old row, hash and legacy-name matching, reused account id, new uid/connection, cleared resume state, carried watermark, new active status and old rejected row retained. Whole file: 29 passed. |
| X8 required filters green | **not satisfied** | `sync`: 769 passed; `eb`: 96 passed; `holds`: 286 passed; final `health`: 572 passed. **`bootstrap`: 151 passed, 1 failed.** Existing test at `tests/bootstrap/bootstrap-end-to-end.test.ts:386` requires 90 days; actual output says 150. The same assertion fails against the pre-change bootstrap dependency closure. The failing test remains unchanged. |

New acceptance coverage: 64 tests in the two new files plus two bootstrap tests. Typecheck and lint are green.

## Finding and class-wide search

**Existing stale consent-length expectation blocks X8.** This implementation does not introduce it.
`HEAD~1` already requests 150 for Orbita, while the existing refusal test still asserts 90 (and the 89.9–90.1 interval).
The mutation harness reproduces that exact assertion with pre-change `consent.ts`; the bootstrap script and test are unchanged from the parent commit.

Search:

```text
git grep -n -E 'Orbita.*90|90.*Orbita|89\.9|90\.1' -- tests
```

All hits:
- `tests/bootstrap/bootstrap-end-to-end.test.ts:374,386,389,390`: the one stale test (name, output expectation, lower and upper requested-days bounds). Failure preserved; all four instances need to be considered together.
- `tests/bootstrap/ac36-consent-and-status.test.ts:13`: historical **granted** 90 days, not the current requested length; safe. Its current requested-length assertion at line 102 already expects 150 and passes.

Broader `git grep -n -E '90|89\.9' -- tests/bootstrap` review:
- `ac36-consent-and-status.test.ts:11,13,16`: historical grant/request examples; `:116,118,122,128`: explicit `requestedValidUntil(..., 90)` arithmetic fixtures, not a per-bank policy; safe.
- `ac43-refusal.test.ts:8`: history; `:234`: stale explanatory comment saying 180/90 live in the table; `:238`: forbids hard-coding 90 in the script, still a valid centralisation check. No second failing assertion.
- `bootstrap-end-to-end.test.ts:209`: bank-granted 90 despite asking Lazur for 180, safe.
- `fix-48-reauth.test.ts:318,327`: port 54390, unrelated.
- `jwt.test.ts:125`: invented malformed-key base64, unrelated.

Response-class inventory:

```text
git grep -n -E 'isExpiredSessionResponse|sessionRejected|balancesStop' -- supabase/functions/_shared/eb/syncRun.ts
git grep -n -E 'EXPIRED_SESSION|status: "rejected"|markConnectionRejected' -- supabase/functions scripts ':!scripts/verify'
```

There are three detection sites (`syncRun.ts:796,994,1196`) and one status-port call (`:1349`), wired at `sync/index.ts:214` to the only new writer (`:805–811`). All three sites have positive/negative, deadline and post-response storage-fault tests. The new writer has both id and active-state guards tested against Postgres. Consent comments and the predicate's own match are the other search hits. No new SQL definer or migration is introduced, so no new inherited `finhub.*` trust surface exists in this diff.

## Adversarial checks and mutations

Passing adversarial cases: very first request expires; two accounts stop immediately; a second same-bank connection continues; middle booked page fails without losing page 0; network-error retry ends in 401; all three kinds return a body exactly at the deadline; raw storage or failure recording throws after 401; future consent still gives expired health; inactive and unrelated rows cannot be changed.

`node tests/sync/expired-session-mutations.mjs`: **12/12 caught**, only in a disposable copy outside the repository. The unmodified copy passed first. Full verbatim output is in [expired-session-mutation-output.txt](expired-session-mutation-output.txt).

| Mutation | Test that caught it |
| --- | --- |
| Disable detector | X1 `rejects once` |
| Treat every object-body 401 as expired | X3 `narrow` |
| Also accept 403 | X3 `403` |
| Omit status-port call | X1 `rejects once` |
| Remove booked detection | X1 booked |
| Remove hold detection | X1 hold |
| Continue balances work after refusal | X2 balances, forbidden subsequent account request |
| Treat hold refusal as advisory | X1 hold, expected failed but got completed |
| Hide final retry answer | Retry-401 tests |
| Remove active-state SQL guard | X4 snapshot including inactive state/xmin |
| Remove id SQL guard | X4 other active row snapshot |
| List rejected rows as active | X5 actual list |

The first mutation-harness attempt lacked the copied `scripts/run-sync/run.ts` dependency; it stopped before mutations. The final harness includes it, confirms the exact parent bootstrap failure, and catches all 12 mutations. No failed check was called a caught mutation on setup error.

## Test changes and cleanup

Required recording no-op (`vi.fn`) added to these 12 existing `SyncRunPorts` fixtures:

- `tests/iskra-1/orchestration.test.ts`
- `tests/sync/balances.test.ts`
- `tests/sync/consent-expiry.test.ts`
- `tests/sync/deadline-unit.test.ts`
- `tests/sync/eb-fetch.test.ts`
- `tests/sync/fix-53-54-55.test.ts`
- `tests/sync/lazur-early-stop.test.ts`
- `tests/sync/retry-264.test.ts`
- `tests/sync/sync-balances-172.test.ts`
- `tests/sync/sync-errors-endpoint.test.ts`
- `tests/sync/sync-isolation.test.ts`
- `tests/sync/sync-run.test.ts`

No existing expectation was weakened or deleted. New tests were corrected to consume the actual Edge response shape (which does not expose runId/successfulConnectionIds); run-level assertions still cover successful ids and the DB assertion covers the watermark. The first harness cleanup tried deleting an undefined run id and left four synthetic runs. Their exact ids/timestamps were identified and explicitly deleted. This contamination caused the first `health` failure (newest run was one of those four). With the fixtures removed, the unchanged health filter passed. The corrected harness snapshots run ids before each test and cleans up afterwards, including empty-outcome runs. Final fixture-table counts are zero (output below). No real-data claim is inferred from this local check.

The local Edge runtime was restarted before testing. Database fixtures use explicit cleanup, not transaction rollback; mutation copies are removed in `finally`. The local stack is stopped after work.

## Unrequested work and limits

- No unrequested application change found in the implementation commit: no UI, bootstrap, retry policy, deadline rule, migration or notification-code edit. `pageChain.ts` and `balances.ts` were not changed; their existing result bodies are read at the orchestration layer.
- The 150-day Orbita change belongs to the preceding commit; its stale test/comment is reported, not repaired here.
- The production observation in the brief was **not independently re-measured**: doing so would require production/raw financial data access, forbidden here. I read the stated observation in `docs/bank-behaviour.md` and used exactly the supplied synthetic body. Tests establish handling of that body, not empirical bank behaviour.
- No UI was changed or browser-only criterion requested; no browser test or Modern Web Guidance was applicable. No full unfiltered `npm test`, build or deployment was run.

## Verbatim command output

### npm test -- tests/sync/expired-session

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/sync/expired-session


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  2 passed (2)
      Tests  64 passed (64)
   Start at  11:02:17
   Duration  1.72s (transform 109ms, setup 0ms, import 294ms, tests 1.30s, environment 0ms)
```

### npm test -- sync

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run sync


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  43 passed (43)
      Tests  769 passed (769)
   Start at  10:55:07
   Duration  247.78s (transform 441ms, setup 0ms, import 1.45s, tests 243.51s, environment 2ms)
```

### npm test -- eb

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run eb


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  1 passed (1)
      Tests  96 passed (96)
   Start at  10:59:15
   Duration  12.10s (transform 99ms, setup 0ms, import 135ms, tests 11.87s, environment 0ms)
```

### npm test -- holds

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run holds


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  21 passed (21)
      Tests  286 passed (286)
   Start at  10:59:28
   Duration  8.88s (transform 212ms, setup 0ms, import 503ms, tests 7.09s, environment 1ms)
```

### npm test -- health — initial contaminated run

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run health


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/health/polaczenia-loader.test.ts (2 tests | 1 failed) 1110ms
     × counts a bank row and a pending hold inside the window, nothing else; inflects 1, 2 and 5 39ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/health/polaczenia-loader.test.ts > AC11 Ostatnia — visible bank rows inserted inside the last run's window > counts a bank row and a pending hold inside the window, nothing else; inflects 1, 2 and 5
AssertionError: expected 1796378043544 to be 1791867600000 // Object.is equality

- Expected
+ Received

- 1791867600000
+ 1796378043544

 ❯ line tests/health/polaczenia-loader.test.ts:91:75
     89|     const line = async () => {
     90|       const { lastRun } = await loadConnectionsData();
     91|       expect(lastRun?.startedAt && new Date(lastRun.startedAt).getTime…
       |                                                                           ^
     92|       return lastRunLine({ startedAt: lastRun!.startedAt, newBankRows:…
     93|     };
 ❯ tests/health/polaczenia-loader.test.ts:94:12

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 11 passed (12)
      Tests  1 failed | 571 passed (572)
   Start at  10:59:37
   Duration  4.20s (transform 144ms, setup 0ms, import 364ms, tests 3.07s, environment 0ms)
```

### npm test -- health — after explicit cleanup, assertions unchanged

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run health


 RUN  v4.1.12 /path/to/finhub


 Test Files  12 passed (12)
      Tests  572 passed (572)
   Start at  11:00:51
   Duration  4.19s (transform 154ms, setup 0ms, import 383ms, tests 3.10s, environment 0ms)
```

### npm test -- bootstrap

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run bootstrap


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/bootstrap/bootstrap-end-to-end.test.ts (40 tests | 1 failed) 3837ms
     × reports the 90 days it asked Orbita for — not the other bank's length 74ms
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/bootstrap/bootstrap-end-to-end.test.ts > AC43 — a refusal is reported with the length requested, and nothing is retried > reports the 90 days it asked Orbita for — not the other bank's length
AssertionError: Orbita's requested length is 90 days (§7.2): expected 'Docelowa baza danych: postgresql://po…' to match /\b90\b/

- Expected:
/\b90\b/

+ Received:
"Docelowa baza danych: postgresql://postgres:***@127.0.0.1:54322/postgres
Bank: Orbita (PL), żądana zgoda: 150 dni

Otwórz ten adres w przeglądarce i zaloguj się w banku:

  https://bank.invalid/authorize?state=4b5cd991-f766-4152-9a33-c1f736476811

Po zatwierdzeniu dostępu w banku wklej tutaj pełny adres przekierowania: 
Bank odmówił autoryzacji. Bank: Orbita, błąd: invalid_request, żądana długość zgody: 150 dni. Nie ponawiam z inną wartością.
"

 ❯ tests/bootstrap/bootstrap-end-to-end.test.ts:386:70
    384|       expect(result.exitCode, describeRun(result)).toBe(1);
    385|       expect(output).toContain("invalid_request");
    386|       expect(output, "Orbita's requested length is 90 days (§7.2)").t…
       |                                                                      ^
    387|       expect(output, "180 is Lazur's length and must not appear here")…
    388|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 6 passed (7)
      Tests  1 failed | 151 passed (152)
   Start at  10:59:42
   Duration  10.73s (transform 92ms, setup 0ms, import 189ms, tests 10.12s, environment 0ms)
```

### npm test -- tests/bootstrap/fix-48-reauth.test.ts

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/bootstrap/fix-48-reauth.test.ts


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  1 passed (1)
      Tests  29 passed (29)
   Start at  11:02:19
   Duration  3.31s (transform 31ms, setup 0ms, import 52ms, tests 3.16s, environment 0ms)
```

### npm run typecheck

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

### npm run lint -- --quiet

```text

> finhub@0.1.0 lint
> eslint --quiet
```

### Local fixture-table cleanup check

```text
    fixture_table    | rows 
---------------------+------
 bank_connections    |    0
 accounts            |    0
 connection_accesses |    0
 raw_payloads        |    0
 sync_runs           |    0
(5 rows)
```

Does this step meet its criteria? No.
