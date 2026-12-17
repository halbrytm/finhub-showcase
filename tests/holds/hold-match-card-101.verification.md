# #101 — verifier report

Verified merged implementation `343be87` and /cto tests `457690b` on main (`e00411a`).
Only files under `tests/` were edited. No application, migration, configuration or dependency changes.

## Per-criterion verdicts

| Criterion | Verdict | Evidence |
|---|---|---|
| C1 | **Satisfied** | `tests/sync/eb-fetch.test.ts`, `hold-match-card-101 — real Edge Function regression`: DBIT and CRDT transfer-only delivery leaves the hold pending. The actual stored counterparty number is asserted, not merely the stub payload. Both-direction BBAN fixtures and an IBAN fixture pass through the real Edge Function, mapper, stored pools and matcher. Transfers remain unpaired and visible through the app's shared visibility filter and actual PostgREST. |
| C2 | **Satisfied** | The same tests: a later card booking pairs despite the same-key stored transfer; a simultaneous hold + card + transfer delivery also pairs the card. `hold-match-card-101.test.ts` checks multiple transfers, both row orders and transfers ineligible for receiving pairs. |
| C3 | **Satisfied** | Existing holds/sync suites: 416/416 passed; final complete suite passes. The 18 new pure cases cover inclusive 0–3 days across leap day, -1/+4 days, empty input, duplicate candidates and blank/nonblank whitespace. Real Edge tests verify idempotent replay and recently expired holds with purchases 3 and 4 days ago. An external differential test compares 5,000 invented card-only pools against the pre-101 matcher and finds identical results. Expiry uses the **existing seven-day purchase-date proxy**, unchanged, as documented in the earlier hold-sync brief; see the verifier-error disclosure below. |
| C4 | **Satisfied** | `git diff --exit-code 343be87^ HEAD -- supabase/migrations` exits 0. The implementer changed only `_shared/holds/match.ts` and `sync/index.ts`; the latter changes only the pool interface, selected column and booked mapping. `pairHold` and every migration defining `pair_hold` are unchanged. No schema mutation was performed during verification. |

## Commands and verbatim output tails

Local Supabase was restarted to load the merged Edge Function. `npm run db:restart` exited 0.
The pretest gate confirmed its EB environment points at the in-process test stub; no real bank was called.

### Pure regression tests

`npx vitest run tests/holds/hold-match-card-101.test.ts`:

```text


 Test Files  1 passed (1)
      Tests  18 passed (18)
   Start at  22:18:14
   Duration  82ms (transform 13ms, setup 0ms, import 18ms, tests 3ms, environment 0ms)

```

### Real Edge Function regression tests

`npm test -- tests/sync/eb-fetch.test.ts -t hold-match-card-101`:

```text
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]

 Test Files  1 passed (1)
      Tests  4 passed | 85 skipped (89)
   Start at  22:24:51
   Duration  1.24s (transform 74ms, setup 0ms, import 98ms, tests 1.08s, environment 0ms)

```

### Existing holds and sync suites

`npm test -- tests/holds tests/sync`:

```text
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]

 Test Files  24 passed (24)
      Tests  416 passed (416)
   Start at  22:19:05
   Duration  37.72s (transform 155ms, setup 0ms, import 426ms, tests 35.78s, environment 1ms)

```

### Independent pre-101 card-only comparison

Temporary copy outside the repository; the before-module was obtained with `git show 343be87^:supabase/functions/_shared/holds/match.ts`. No implementation file in the repository was changed.

```text


 Test Files  1 passed (1)
      Tests  1 passed (1)
   Start at  22:21:49
   Duration  116ms (transform 12ms, setup 0ms, import 17ms, tests 38ms, environment 0ms)

```

### Final full validation

`npm run check` exited **0**. Typecheck passed; lint had zero errors and the existing unused `_raw` warning in `tests/split-s2/figures.test.ts:156:88`. The complete Vitest total is **2,438 passed, 1 skipped, 2,439 tests in 164 files**.

```text

> finhub@0.1.0 check
> npm run typecheck && npm run lint && npm run test


> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)


```

```text

 Test Files  164 passed (164)
      Tests  2438 passed | 1 skipped (2439)
   Start at  22:25:17
   Duration  146.45s (transform 764ms, setup 0ms, import 2.96s, tests 133.44s, environment 6ms)

```

## Verifier error: initial expiry probe and first full-check failure

The first added expiry probe incorrectly interpreted “expired within three days” as “purchased within three days.” Both holds in that probe had expired only one run earlier. Its expectation that the four-day-old purchase must stay expired was **not a valid implication of C3** and is not evidence of an implementation defect.

Independent historical evidence: `.ai/archive/review/job5-1.4-hold-sync.md`, decision 2 explicitly selects a seven-day purchase-date proxy because there is no `expired_at` column. `git diff 343be87^ HEAD -- supabase/functions/_shared/holds/window.ts` is empty. C3 asks for the prior behavior to remain unchanged, not for a new expiry-age implementation.

The same test/scenario was retained and corrected to assert **exactly two pairs and both exact booked targets**, rather than the erroneous one-pair expectation. No pre-existing assertion was changed and no failing test was deleted. This is correction of the verifier's mistaken requirement, not relaxation of an implementation criterion. The failed output and first full-run total are retained here:

```text

 FAIL  tests/sync/eb-fetch.test.ts > hold-match-card-101 — C3 expired-hold boundary through Edge > a hold at the 3-day purchase boundary repairs after expiry; a 4-day-old expired hold stays expired
AssertionError: expected { Object (pages_fetched, failures, ...) } to match object { Object (paired, expired, ...) }
(2 matching properties omitted from actual)

- Expected
+ Received

  {
    "expired": 0,
    "failures": [],
-   "paired": 1,
+   "paired": 2,
  }

 ❯ tests/sync/eb-fetch.test.ts:2822:40
    2820|     const repaired = await categoriseCallConnection(connectionId);
    2821|     expect(repaired.response.status).toBe(200);
    2822|     expect(holdOutcome(repaired.body)).toMatchObject({ paired: 1, expi…
       |                                        ^
    2823|     const rows = new Map((await holdRows(connectionId)).map(row => [ro…
    2824|     expect(rows.size).toBe(4);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 163 passed (164)
      Tests  1 failed | 2437 passed | 1 skipped (2439)
   Start at  22:21:30
   Duration  148.87s (transform 783ms, setup 0ms, import 2.94s, tests 135.92s, environment 6ms)

```

True elapsed time since expiry was not independently measured: the database does not store it. This verification establishes preservation of the previously documented proxy, not that the proxy equals true expiry age. I asked about the conflicting shorthand; absent a response, C3's explicit “unchanged” requirement governs.

## Mutations: temporary copy only

All five deliberate mutations failed the new pure regression suite. The unmodified control passed 18/18. The Edge container and repository implementation were never mutated.

| Mutation | Tests that caught it | Actual outcome |
|---|---|---|
| Remove counterparty exclusion | Nonblank transfer cases; multiple transfers cannot block | 6 failed, 12 passed |
| Treat every non-null value as a transfer, including blank text | Empty, space, tab/newline and Unicode whitespace cases | 4 failed, 14 passed |
| Reject transfers only after uniqueness counting | Nonblank transfer + card and multiple-transfer cases | 6 failed, 12 passed |
| Narrow the inclusive window from 3 days to 2 | Leap-day upper endpoint and card-at-three-days cases | 12 failed, 6 passed |
| Remove reverse-side uniqueness | Duplicate-hold case | 1 failed, 17 passed |

Verbatim mutation result lines:

allow-transfers:

```text
 Test Files  1 failed (1)
      Tests  6 failed | 12 passed (18)
```

reject-empty-and-whitespace:

```text
 Test Files  1 failed (1)
      Tests  4 failed | 14 passed (18)
```

only-reject-transfers-after-counting:

```text
 Test Files  1 failed (1)
      Tests  6 failed | 12 passed (18)
```

narrow-window-to-two-days:

```text
 Test Files  1 failed (1)
      Tests  12 failed | 6 passed (18)
```

omit-reverse-uniqueness:

```text
 Test Files  1 failed (1)
      Tests  1 failed | 17 passed (18)
```

## Adversarial coverage

- Both debit and credit counterparty sides; BBAN and IBAN input; same-day transfer followed by next-day card: passed.
- Transfer-only hold stays pending; transfer remains visible before and after the card pair: passed.
- Simultaneous transfer/card delivery and opposite input ordering: passed.
- Nonblank strings including `"0"`, padded numbers, newline-surrounded text and zero-width space: excluded, passed.
- Null, empty, spaces, tabs/newlines, NBSP, em space and BOM: eligible, passed.
- Multiple transfers, ineligible transfers, duplicate cards and duplicate holds: passed.
- Empty pools, leap-day/month boundary and exact window endpoints: passed.
- Re-delivery does not recreate or alter the pair or hide the transfer: passed.
- Recent expiry repair: passed under the existing documented proxy; the erroneous purchase-age exclusion probe is disclosed above.

## Scope and cleanup

**Unrequested implementation:** none found in `343be87`. Orbita's null counterparty numbers and the absence of an origin filter remain explicitly out of scope. No correction of the existing production pair was attempted.

**Other finding:** the existing complete suites left 1,070 activity-log entries despite cleaning their household fixtures. All 1,070 were timestamped after this verification's first test; none predated it. I explicitly deleted only those entries in the local test database in a committed cleanup transaction. This cleanup deficiency is not a #101 implementation change. The three manual item names and one pairing-settings row are migration defaults and were preserved.

Edge fixtures were explicitly deleted by the existing `afterEach` cleanup; transaction-based fixtures were rolled back. Final row counts are below. There are no transactions, balances, connections, users, raw payloads or log entries left.

```text
account_uploads=0
accounts=0
activity_log=0
backups=0
balances=0
bank_connections=0
banner_dismissals=0
categories=0
closed_months=0
connection_accesses=0
household_members=0
manual_balances=0
manual_items=3
member_profiles=0
member_seen=0
merchant_categories=0
merchant_settings=0
pairing_settings=1
raw_payloads=0
split_save_requests=0
sync_runs=0
transaction_cleared=0
transaction_comments=0
transaction_pair_breaks=0
transaction_pair_members=0
transaction_pairs=0
transaction_split_parts=0
transactions=0
auth.users=0
```

No real financial data or live credentials were opened. Production bank-behaviour measurements were not re-derived: doing so would require the prohibited real-data access. All behavioral evidence here comes from invented fixtures. No production deployment or production SQL was run.

Does this step meet its criteria — yes.
