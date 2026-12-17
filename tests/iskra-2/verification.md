# #157 Iskra-2 — independent verification

Scope: `.ai/specs/2026-10-25-iskra-sync.md` AC2a, AC4, AC5 and the verifier brief's additional checks.
Implementation reviewed: `07ef217`; checkout initially clean at `d53b60e`.
No implementation, configuration, dependency, migration or existing Lazur test was changed.

## Finding

**AC2a is not satisfied for a blank first remittance.**

`tests/iskra-2/mapper.test.ts` → `blank or absent first remittance "   \\t\\n" yields null merchant, never an empty key`
fails: expected `{merchantDisplay: null, merchantKey: null, merchantSource: null}`, received a whitespace display,
`merchantKey: ""`, and `merchantSource: "description"`. `withoutMerchantCount` also stays zero instead of one
(the earlier assertion stops this case before the count assertion).

The Iskra wrapper reaches `lazur.ts:230–234`, which passes the untrimmed description to
`transaction.ts:214–215`. `finaliseMerchant` checks `.length > 0`, then the key transformation trims it to `""`.
This is inherited from the shared mapper, but the new Iskra path still violates the brief's explicit blank-remittance
requirement. The failing test is retained. No implementation repair was made.

Direct invocation of `normaliseIngPage` on that invented whitespace fixture independently returned:

```json
{"merchantDisplay":"   \t\n","merchantKey":"","merchantSource":"description","withoutMerchantCount":0}
```

## Per-criterion verdict

| Criterion | Verdict | Evidence |
| --- | --- | --- |
| AC2a: Iskra mapper; stable recurring merchant keys and null for blank/absent description | **Not satisfied** | `tests/iskra-2/mapper.test.ts`: `three recurring charge shapes keep one exact key each across months, without merging different charges` passes; six blank/absent cases include the whitespace failure above. Complete measured-row, date fallback, inclusive January floor, duplicate-reference and empty-page checks pass. |
| AC4: pair Lazur outgoing / Iskra incoming by number and exclude both from totals | **Satisfied** | `tests/iskra-2/sync.test.ts`: `pairs by number with evidence on %s; expenses remain and Iskra never requests HOLD` passes for `both`, `Iskra only`, and `Lazur only`. Each invokes the real local Edge Function and checks persisted number evidence, exactly one pair/two members, the member-session Miesiąc loader's paired flags, and totals excluding the transfer. Existing `tests/sosna-79/pair-totals.test.ts` covers pair exclusion across totals. |
| AC5: outgoing Iskra instalment and insurance count as expenses | **Satisfied** | The same three real-sync cases persist unsigned DBIT amounts 12345 and 678, load the actual member's Miesiąc data and obtain expenses/remainder −13023, income 0. Both charge rows remain unpaired and the view's figures are available. Replaying the pages preserves four rows and one pair. |

## Additional required checks

- **Lazur unchanged:** the existing `tests/normalise-lazur.test.ts` was untouched and passed.
  `node tests/iskra-2/mutations.mjs` independently loads the pre-change Lazur implementation from `07ef217^`,
  and compares serialized complete outputs/errors with today's mapper for 247 synthetic cases: **247 byte-identical**.
  The matrix covers directions (including invalid), BOOK/HOLD/PDNG/null status, empty/missing/whitespace/two-line
  remittance, direction-specific counterparties, duplicate entries, date fallback/floor, missing reference and malformed amounts.
- **Lazur still accepts HOLD:** `Lazur still accepts HOLD with null booking_date and preserves the entire output`
  asserts the complete output, not merely its length. In the real-sync cases, a Lazur HOLD request is also a positive
  control for the enabled HOLD stage.
- **Iskra BOOK-only:** `drops well-formed HOLD and PDNG rows, retaining only BOOK` passes, as do six non-BOOK cases
  with deliberately malformed fields to prove the status filter precedes validation.
- **No Iskra HOLD request:** all three real-sync cases assert this across both runs, while observing the Lazur request.
- **Null value_date:** complete unit output and stored CRDT assertions pass; dates resolve from transaction_date,
  falling back to booking_date, rather than value_date.
- **Numbers:** the `AC4: %s takes the direction's number from other.identification, not the owner's side` cases pass
  for DBIT/CRDT, including spaced bare Polish account digits normalized to `PL` + 26 digits. Real sync also verifies
  both stored directions and pairing when only one side has evidence.
- **Malformed-row labels:** eight `malformed BOOK row %j names Iskra, not Lazur` cases pass (missing dates/reference,
  invalid direction, missing amount, negative/overprecision/unsafe-integer amount, missing currency).

## Expected existing-test change

Only `tests/iskra-1/sync.test.ts` was changed among existing tests. Its first case now asserts:

- the scheduled never-synced Iskra request still starts at `2026-01-01`;
- a real synthetic Iskra-shaped row is returned by the local stub and stored with its expected amount, direction,
  merchant key and null value date;
- the connection and run complete, with a successful watermark and no last error;
- the unrelated Orbita connection still completes and both use one access.

Reason: its previous assertion that `mapperFor(Iskra)` throws intentionally encoded the pre-Iskra-2 state. The small
stub-page map and its reset are plumbing needed to prove storage instead of accepting an empty-page success.
No other existing test assertion was changed or removed.

## Adversarial cases

- Three different charge skeletons across two months: one exact key per charge, three distinct keys overall — pass.
- Missing/null/empty-array/empty-string/null-element first remittance — pass; whitespace-only — **fail**.
- Empty pages, non-object rows, duplicate entry references, exact `2026-01-01` floor and `2025-12-31` exclusion — pass.
- Non-BOOK malformed rows dropped before amount/date validation — pass.
- Wrong account side deliberately populated; direction chooses the proper counterparty — pass.
- Either transfer side alone supplies number evidence; no category or manual-exclusion workaround — pass.
- Repeated real sync pages do not create duplicate rows or pairs — pass.
- Negative, overprecision and unsafe integer amounts fail explicitly with Iskra-labelled errors — pass.

## Mutations

Only throwaway copies outside the repository were mutated. Each mutation ran against a targeted test selection
whose unmutated baseline first passed; the expected whitespace failure was not used to claim a mutation kill.
Temporary copies were removed in `finally`. All six mutations failed assertions:

```text
Lazur before/after: 247/247 byte-identical JSON outcomes (including errors).
CAUGHT: Iskra accepts HOLD — drops well-formed
CAUGHT: Iskra mislabeled Lazur — malformed BOOK
CAUGHT: Digits no longer collapse — three recurring
CAUGHT: Counterparty numbers discarded — AC4:
CAUGHT: Lazur loses HOLD — Lazur still accepts
CAUGHT: Null value_date becomes empty string — preserves the complete
```

## Executed validation (verbatim)

`npm test -- tests/iskra-1/sync.test.ts tests/iskra-2/sync.test.ts tests/normalise-lazur.test.ts` — exit 0; tail:

```text
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  3 passed (3)
      Tests  48 passed (48)
   Start at  15:17:31
   Duration  4.15s (transform 98ms, setup 0ms, import 187ms, tests 3.75s, environment 0ms)

```

`npm test -- iskra-2` — exit 1; tail:

```text


 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 29 passed (30)
   Start at  15:28:46
   Duration  2.61s (transform 93ms, setup 0ms, import 146ms, tests 2.31s, environment 0ms)

```

`npm run check` — exit 1. Typecheck passed; lint completed with two existing warnings (`tests/push-p4/decide.test.ts:311` and `tests/split-s2/figures.test.ts:156`). The only test failure is the new whitespace case. Tail verbatim:

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/iskra-2/mapper.test.ts > Iskra-2 AC2a independent row contract > blank or absent first remittance "   \t\n" yields null merchant, never an empty key
AssertionError: expected { Object (accountId, entryReference, ...) } to match object { merchantDisplay: null, …(2) }
(14 matching properties omitted from actual)

- Expected
+ Received

  {
-   "merchantDisplay": null,
-   "merchantKey": null,
-   "merchantSource": null,
+   "merchantDisplay": "   	
+ ",
+   "merchantKey": "",
+   "merchantSource": "description",
  }

 ❯ tests/iskra-2/mapper.test.ts:27:36
     25|     const result = map([ingRow({ remittance_information: remittance })…
     26|     expect(result.transactions).toHaveLength(1);
     27|     expect(result.transactions[0]).toMatchObject({ merchantDisplay: nu…
       |                                    ^
     28|     expect(result.withoutMerchantCount).toBe(1);
     29|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 300 passed (301)
      Tests  1 failed | 5305 passed | 1 skipped (5307)
   Start at  15:19:18
   Duration  473.76s (transform 2.13s, setup 0ms, import 7.35s, tests 447.86s, environment 11ms)

```

## Cleanup and safety

No real exports or credentials were read, and no real bank API was contacted. Tests use the local test-env bank
stub on port 54390. No browser tests or dependencies were added.

The real-sync tests commit fixtures because the Edge Function uses another database connection. New tests restore
public-table snapshots after each case, explicitly delete their invented auth user/membership after the suite,
and restore the original public snapshot. The existing Iskra-1 file retains its explicit FK-ordered cleanup.

Post-full-suite inspection found 437 orphaned audit rows, while users, connections, accounts, transactions,
categories and pairs were already empty. I explicitly deleted that local test residue under a guard requiring
empty household data. Initial preflight does not count activity_log, so these rows are not attributed specifically
to this task. A final assertion enumerated **every public table**, requiring zero rows except the three manual-item
migration seeds and pairing's singleton. It also verified the seed names, disabled/null-window pairing settings,
and zero auth users. Final SQL output:

```text
NOTICE:  Every non-seed public table is empty.
DO
 manual_seed_matches | pairing_restored | users_empty 
---------------------+------------------+-------------
 t                   | t                | t
(1 row)

```

## Unrequested work / other findings

- No unrequested implementation work found: the implementation diff is limited to the four normalisation files
  named in the brief. Existing tests changed only in the expressly authorized Iskra-1 first-case update and its stub
  plumbing. New files are verifier tests, invented fixtures, the copy-only mutation runner and this report, all under `tests/`.
- Existing full-suite audit-log residue and the two existing lint warnings are noted above; no unrelated test was repaired.
- Actual Iskra bank data, measurement percentages and production behaviour were not re-probed. Verification uses
  only the published row-layout shapes and invented values, as required.

Does this step meet its criteria? **No.**
