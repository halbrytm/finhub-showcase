# Lazur early stop — independent verification

Verified commit `a467c5b2e48acb21f1c82bd255832642cc3c57d2`, 2026-11-20.
Read AGENTS.md, the owner-provided acceptance brief, `.ai/review/lazur-early-stop-impl.md`,
`docs/bank-behaviour.md`'s named section, and the implementation commit (`git diff` was empty).
Only test files were changed; this report lives under `tests/` to honour the verifier boundary.

## Verdict by criterion

`unit` below means `tests/sync/lazur-early-stop.test.ts`.
`HTTP` means the added test at `tests/sync/eb-fetch.test.ts:3044`.

| Criterion | Verdict | Evidence |
|---|---|---|
| E1 stop | satisfied | unit:81 stores exactly pages 0–2; unit:98 proves connection success, no failure and final null/null write; HTTP proves persisted state. |
| E2 doubt | satisfied | unit:142 parameterised missing/null/invalid dates, empty/missing/non-array transactions and invalid entries; unit:149 runs the entire doubtful sequence to natural end. Equality and a newer row at the end do not stop. |
| E3 store first | satisfied | unit:167 blocks an async store and asserts the predicate cannot inspect the body first; unit:187–225 cover failed HTTP, failed first/third page stores, and a normalisation throw. HTTP joins all four normalised rows to the three stored pages, including the stopping page. |
| E4 resume/first run | satisfied | unit:230 uses stored 2030-02-01 rather than recomputed 2030-03-01; unit:243 independently expects 2028-03-10 (730-day first-run window), including equality on its first page. |
| E5 unchanged scope/requests | satisfied | unit:254 covers Orbita, Iskra, an unknown bank and four near-miss Lazur labels; unit:263 covers omitted/false opt-in; unit:267 fetches all old-looking hold pages. Every request retains its booked/resume/first-run/hold date_from. |
| E6 counts | not testable as written in full | Unit and HTTP prove run/connection `pages_fetched = 3`, exactly three requests/raw pages, and the correct window metadata. However `windows[]` has no page-count field: its contract is `{endpoint,date_from,resumed}` (`syncRun.ts:277`). Requiring its entry to report a page count conflicts with the implementation brief's “no new … recorded field”. Clarification was requested; this is not rounded up to satisfied. |
| E7 required suites | satisfied | `npm test -- sync`: 41 files / 705 tests; `npm test -- eb`: 1 file / 96 tests; `npm test -- holds`: 21 files / 286 tests. All exit 0. |

No implementation defect was found in the specified stopping behaviour. The unresolved E6 wording is the acceptance blocker.
If “the connection's window entry” means the existing connection outcome's `pages_fetched`, all of E6's intended counting behaviour is demonstrated, but that interpretation has not been silently substituted for the written criterion.

## Adversarial checks

- Wholly older page zero: one fetch/store, completed, null/null, no error.
- Straddling page and equality: keep fetching; stop only after the next wholly older page.
- Missing/null/garbage/numeric/unpadded/timestamp date values and impossible calendar dates: keep fetching.
- Valid leap-day, month and year boundaries: stop correctly.
- Invalid dateFrom: no early stop.
- The newest row positioned last on a page: no early stop.
- transaction_date/value_date cannot substitute for missing booking_date.
- A failed HTTP response with an old-looking body remains a failure and preserves its resume key.
- Both returned store failure and thrown post-raw-store normalisation failure cannot report completion.
- Exact bank-name matching and the old-looking hold chain are exercised, not inferred from the booked path.
- 48 new unit cases and one new real local HTTP/database test passed. No browser test was needed.

## Mechanism search / scope audit

Ran:

```sh
git grep -nE 'isPageWhollyOlderThan|stopWhenPageWhollyOlder|runAccountPageChain\(' -- supabase/functions
git grep -n 'runAccountPageChain\|parseContinuationKey' -- supabase/functions scripts ':!scripts/owner-sql/*'
```

All relevant executable hits:

- `transactions.ts:119`: the single early-stop predicate.
- `pageChain.ts:17,175,276`: import, definition and opt-in evaluation after awaited storage; covered by E1–E3 tests.
- `syncRun.ts:941,1004`: booked call and exact `institutionName === "Lazur"` opt-in; covered by E1/E4/E5.
- `syncRun.ts:1132`: hold call does not opt in; covered by unit:267.
- `transactions.ts:89` and `pageChain.ts:271`: existing continuation-key parsing unchanged.
- `scripts/iskra-probe/index.ts:409` and `scripts/pending-probe/index.ts:623` parse continuation keys themselves;
  unchanged probe paths, outside the requested sync optimisation. Neither script was executed.

Other hits are imports, type declarations and comments. No additional stop path was found.
The sync's known failure mechanisms (HTTP refusal, raw-store refusal, post-raw-store throw, resume-window drift)
were applied to the new early-stop path. No SQL/RLS/definer implementation changed.

## Mutation checks

Copied `_shared`, the new unit test and Vitest configuration to a temporary directory outside the repository,
symlinked existing dependencies, and ran Vitest there. No dependency was added and repository implementation
files were never mutated. The unmodified copy passed all 48 cases. Each mutation was applied alone, then reset.

| Mutation | Tests that caught it | Failed tests |
|---|---|---:|
| Disable early completion (`nextKey === null` only) | E1 exact three pages, page zero, calendar boundaries, E4 windows | 10 |
| Stop on any older row instead of every row | E1 straddle; E2 missing/invalid/equal/newer entry cases | 25 |
| Treat equality as older (`>` rather than `>=`) | E1 straddle; E2 equality; E4 first run | 9 |
| Enable stop for every bank | All seven E5 non-Lazur/near-miss labels | 7 |
| Accept regex-shaped impossible dates without calendar validation | E2 invalid calendar dates/window | 7 |
| Read the date predicate before awaiting storage | E3 async store: “date predicate must not read the body before durable storage: expected false to be true” | 1 |
| Opt the hold chain into early stop | E5 old-looking hold chain | 1 |
| Recompute the stored resume window | E4 stored-window test | 1 |
| Add a phantom page to early-stop count | E1 exact count/page zero and calendar count assertions | 6 |

Verbatim mutation-run summary (extracted from the actual runner output):

```text
baseline: exit 0
      Tests  48 passed (48)
disabled-stop: exit 1
      Tests  10 failed | 38 passed (48)
any-instead-of-every: exit 1
      Tests  25 failed | 23 passed (48)
equal-is-older: exit 1
      Tests  9 failed | 39 passed (48)
all-banks-enabled: exit 1
      Tests  7 failed | 41 passed (48)
invalid-calendar-accepted: exit 1
      Tests  7 failed | 41 passed (48)
predicate-before-storage: exit 1
      Tests  1 failed | 47 passed (48)
hold-stop-enabled: exit 1
      Tests  1 failed | 47 passed (48)
recomputed-resume-window: exit 1
      Tests  1 failed | 47 passed (48)
overcount: exit 1
      Tests  6 failed | 42 passed (48)
Survivors: []
```

## Boundaries, cleanup and unrequested work

- The real-bank ordering and real 16+3-page/request-savings measurement could not be independently re-derived:
  no bank/Enable Banking request or production/raw-data read was allowed. I read its SQL query, not its real results.
  The synthetic pages independently demonstrate the requested stop rule, not actual bank behaviour or timing.
- The integration test uses the existing local stub and explicit `afterEach` cleanup of committed fixtures;
  unit tests have no database I/O. No real bank host, credentials directory or real exports were accessed.
- Final read-only query against `supabase_db_FinHubClaude` showed zero rows in accounts, bank_connections,
  connection_accesses, raw_payloads, sync_runs and transactions. No cleanup deletes outside fixture helpers were run.
- The initial sandboxed `npm test` could not access the local Docker socket. The permitted rerun succeeded.
- The local stack was restarted before `eb` and `holds`, and stopped after testing as AGENTS.md requires.
- `tsc --noEmit --pretty false`, ESLint on both changed test files, and `git diff --check` passed (no output).
- Unrequested implementation work: none found. No schema, window, retry, deadline, hold or entry-point changes.
- Full unfiltered `npm test` was not requested or run; the four exact requested filters are below.

## Verbatim test output

### `npm test -- lazur-early-stop` — exit 0

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run lazur-early-stop


 RUN  v4.1.12 /path/to/finhub


 Test Files  1 passed (1)
      Tests  48 passed (48)
   Start at  18:18:55
   Duration  141ms (transform 34ms, setup 0ms, import 44ms, tests 8ms, environment 0ms)

```

### `npm test -- sync` — exit 0

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run sync


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  41 passed (41)
      Tests  705 passed (705)
   Start at  18:15:51
   Duration  244.20s (transform 376ms, setup 0ms, import 1.21s, tests 240.37s, environment 2ms)

```

### `npm test -- eb` — exit 0

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run eb


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  1 passed (1)
      Tests  96 passed (96)
   Start at  18:20:54
   Duration  12.36s (transform 90ms, setup 0ms, import 128ms, tests 12.17s, environment 0ms)

```

### `npm test -- holds` — exit 0

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run holds


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.2.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  21 passed (21)
      Tests  286 passed (286)
   Start at  18:21:07
   Duration  8.08s (transform 218ms, setup 0ms, import 498ms, tests 6.36s, environment 1ms)

```

Does this step meet its criteria? no.
