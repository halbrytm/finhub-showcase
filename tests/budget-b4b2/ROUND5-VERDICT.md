# #129 B4b part 2 — round 5 verification

Scope: `5b66633`, I12, and the owner's three explicitly authorised B1 expectation changes. No implementation, migration, configuration, dependency or spec was changed.

## Per-criterion verdicts

| Criterion | Verdict | Evidence |
|---|---|---|
| B1 member bare-plan POST: HTTP 400 / BU062, I1 | satisfied | `budget-b1-http-concurrency.test.ts` → `budget_plans member: SELECT UPDATE DELETE INSERT` |
| B1 member only-side DELETE: HTTP 400 / BU062, I1 | satisfied | Same file → `budget_category_sides member: SELECT UPDATE DELETE INSERT` |
| B1 member childless-line POST: HTTP 400 / BU062, I2 | satisfied | Same file → `budget_lines member: SELECT UPDATE DELETE INSERT` |
| Every other B1 matrix cell remains unchanged | satisfied | The complete 40-row caller/table matrix passes; the diff below adds only those three branches and comments. No setup or other assertion changed. |
| I12 absolute whole-plan bound, inclusive at 2^53−1 | satisfied | `round5-total.test.ts` → `exact 2^53-1 with all four sources, signs, months and suggestions commits and remains readable`; four `<source>: one grosz beyond the absolute bound refuses BU062` tests |
| Deferred final-state constraint, not an intermediate-state prohibition | satisfied | `deferred intermediate overflow may be replaced by a legal final state` |
| Two members cannot concurrently raise one plan past the bound | satisfied | `round 5 two distinct members raising one plan: advisory wait then BU062, never write skew` observes an actual ungranted advisory lock in `pg_locks`, then one COMMIT and one BU062; independently recomputes the final total as MAX−40. |
| Advisory lock does not obstruct B2 approval's snapshot race | satisfied | Existing, unchanged `budget-b2/races.test.ts` → `AC4: concurrent multirow plan edit never freezes a mixed line/payment/refund version`; replacing the advisory lock by a plan-row lock makes this test fail with 57014. |
| postgres repair access remains available | satisfied | `postgres can stage over-bound repair rows without queuing I12` flushes all constraints with an independently measured MAX+1 total. |
| budget_create_plan still works; cost independently measured | satisfied | `round 5 measured 80-line / 360-payment rewrite: member checks vs postgres, RPC creation still succeeds` actually commits the rewritten plan and the 80-line RPC creation; checks the latter's 960 persisted months. Measurements below, not an assumed latency SLA. |

## Independent bounding argument

Let T be the sum of the absolute values of all stored line amounts/refunds and the positive item payments/refunds of one plan. A month planned figure is a signed sum of a subset of those terms. Expanding the grid's monthly, yearly, net and cumulative-net figures gives signed sums over disjoint stored terms: neither nested totals nor successive months introduce a second copy of a term. Therefore each result's magnitude is at most T. Item planned/due/refund totals are subsets. A Drobne move combines two distinct stored line amounts; `refundOf` uses bigint and a 0–100% multiplier, so its magnitude cannot exceed the source amount.

I independently checked `month.ts`, `grid.ts`, `items.ts`, `drobne.ts`, `refund.ts`, `pieces.ts` and `prefill.ts`. Prefill is not a sum of the grid's stored total: its stored-row inputs are read individually; averages/rounding use bigint, and an inherited Drobne line is read as a whole, not duplicated once per member. Scalar I9 keeps those individual rounded values far below the safe-integer boundary. The new bound does not promise to bound transaction-derived actuals or `actual − planned`; these are expressly excluded in the header. The baseline is summed independently, never added to the current plan. I found no missing stored-term sum in that argument.

Concurrency evidence here is for READ COMMITTED, the migration's explicitly stated PostgREST isolation. It is not a claim about arbitrary SQL isolation levels or future write paths.

## Adversarial cases

- Exact inclusive boundary is really committed, not merely checked inside a transaction later rolled back.
- Negative line amounts and negative line refunds cancel in the planned net but both consume T; payment/refund rows span months and include a suggestion. The independent bigint total catches signed-net, per-month and suggestion-exclusion shortcuts.
- Increasing each of the four sources by one grosz is refused separately, with BU062 and unchanged T.
- A temporary over-bound state followed by a compensating decrease is accepted at the final constraint flush.
- The committed two-member race updates different physical line-month rows; it cannot pass merely because ordinary row locking serialised both UPDATEs. The observed wait is specifically advisory.
- The exact-boundary reader invokes all twelve month views, the full grid and an item's progress/due/refund-status code, without transactions that could mask planned arithmetic.
- The earlier round-4 aggregate SQL and real HTTP INSERT/UPDATE regressions remain in the full suite, unchanged.

## Three B1 expectation changes — exact diff

```diff
diff --git a/tests/budget-b1/budget-b1-http-concurrency.test.ts b/tests/budget-b1/budget-b1-http-concurrency.test.ts
index 76a80ab..5f0effd 100644
--- a/tests/budget-b1/budget-b1-http-concurrency.test.ts
+++ b/tests/budget-b1/budget-b1-http-concurrency.test.ts
@@ -68,10 +68,16 @@ describe("B1 AC9 — PostgREST matrix, all eight tables × five callers × four
     if(role === "member") {
       expect(update.status,JSON.stringify(update.data)).toBe(200); expect(update.data).toHaveLength(1);
       if(table === "budget_plans" || table === "budget_line_months") expect(remove.data.code).toBe("42501");
+      // I1: a standalone DELETE cannot leave the category without its only side.
+      else if(table === "budget_category_sides") { expect(remove.status).toBe(400); expect(remove.data.code).toBe("BU062"); }
       else { expect(remove.status,JSON.stringify(remove.data)).toBe(200); expect(remove.data).toHaveLength(1); }
       // No item-saving RPC is built in B1. A standalone HTTP POST is a whole transaction,
       // so its deferred mandatory-payment refusal is expected rather than bypassed.
       if(table === "budget_items") expect(create.data.code).toBe("BU009");
+      // I1: a standalone bare-plan POST cannot omit the categories' sides.
+      else if(table === "budget_plans") { expect(create.status).toBe(400); expect(create.data.code).toBe("BU062"); }
+      // I2: a standalone childless line POST cannot omit its twelve months.
+      else if(table === "budget_lines") { expect(create.status).toBe(400); expect(create.data.code).toBe("BU062"); }
       else {expect(create.status,JSON.stringify(create.data)).toBe(201); expect(create.data).toHaveLength(1);}
     } else {
       expect(create.data.code,JSON.stringify(create.data)).toBe("42501");
```

## Mutations

`node tests/budget-b4b2/round5-mutate.mjs` clones public/auth **schema only** into a disposable local database, copies source/tests under `/private/tmp`, proves each selected unmutated control passes, then mutates only the clone. Both clone and source copy are deleted in `finally`. The real local test database's implementation is untouched.

Twelve mutations were caught: omit the line-month/payment/refund UPDATE check (three); signed instead of absolute line sum; omit line refunds; omit item payments; omit item refunds; loosen the bound by one; reject equality; remove the advisory lock; apply I12 to postgres repairs; replace the advisory lock with a plan-row lock. The first plan-row mutation run hit Vitest's 5-second timeout; the rerun gave the clone 15 seconds and exposed the database refusal as assertion `expected '57014' to be null`, rather than counting a harness timeout as proof.

Verbatim mutation output:

```text
 FAIL  tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > line amount: one grosz beyond the absolute bound refuses BU062
AssertionError: expected null to be 'BU062' // Object.is equality
CAUGHT omit budget_line_months UPDATE check
 FAIL  tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > item payment: one grosz beyond the absolute bound refuses BU062
AssertionError: expected null to be 'BU062' // Object.is equality
CAUGHT omit budget_item_payments UPDATE check
 FAIL  tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > item refund: one grosz beyond the absolute bound refuses BU062
AssertionError: expected null to be 'BU062' // Object.is equality
CAUGHT omit budget_item_refunds UPDATE check
 FAIL  tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > line amount: one grosz beyond the absolute bound refuses BU062
AssertionError: expected null to be 'BU062' // Object.is equality
CAUGHT signed rather than absolute line sum
 FAIL  tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > line refund: one grosz beyond the absolute bound refuses BU062
AssertionError: expected null to be 'BU062' // Object.is equality
CAUGHT omit line refunds
 FAIL  tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > item payment: one grosz beyond the absolute bound refuses BU062
AssertionError: expected null to be 'BU062' // Object.is equality
CAUGHT omit item payments
 FAIL  tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > item refund: one grosz beyond the absolute bound refuses BU062
AssertionError: expected null to be 'BU062' // Object.is equality
CAUGHT omit item refunds
 FAIL  tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > line amount: one grosz beyond the absolute bound refuses BU062
 FAIL  tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > line refund: one grosz beyond the absolute bound refuses BU062
 FAIL  tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > item payment: one grosz beyond the absolute bound refuses BU062
 FAIL  tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > item refund: one grosz beyond the absolute bound refuses BU062
AssertionError: expected null to be 'BU062' // Object.is equality
CAUGHT loosen bound by one
 FAIL  tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > exact 2^53-1 with all four sources, signs, months and suggestions commits and remains readable
PostgresError: BU062: a plan's amounts must add up to at most 9007199254740991 grosze
CAUGHT reject equality
 FAIL  tests/budget-b4b2/round5-total.test.ts > round 5 two distinct members raising one plan: advisory wait then BU062, never write skew
AssertionError: Observed the second member waiting on a real advisory lock: expected false to be true // Object.is equality
CAUGHT remove advisory lock
 FAIL  tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > postgres can stage over-bound repair rows without queuing I12
PostgresError: BU062: a plan's amounts must add up to at most 9007199254740991 grosze
CAUGHT apply I12 to postgres repairs
 FAIL  tests/budget-b2/races.test.ts > AC4: concurrent multirow plan edit never freezes a mixed line/payment/refund version
AssertionError: expected '57014' to be null
CAUGHT plan-row lock blocks B2 approval race
12/12 round-5 mutations caught; all selected unmutated controls passed.

```

## Final focused run and independent cost measurement

Command (exit 0):
`npx vitest run tests/budget-b4b2/round5-total.test.ts tests/budget-b1/budget-b1-http-concurrency.test.ts tests/budget-b2/races.test.ts --reporter=verbose`

Selected verbatim output (the other 37 B1 rows and other four B2 races also passed):

```text
 ✓ tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > exact 2^53-1 with all four sources, signs, months and suggestions commits and remains readable 133ms
 ✓ tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > line amount: one grosz beyond the absolute bound refuses BU062 97ms
 ✓ tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > line refund: one grosz beyond the absolute bound refuses BU062 94ms
 ✓ tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > item payment: one grosz beyond the absolute bound refuses BU062 91ms
 ✓ tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > item refund: one grosz beyond the absolute bound refuses BU062 92ms
 ✓ tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > deferred intermediate overflow may be replaced by a legal final state 89ms
 ✓ tests/budget-b4b2/round5-total.test.ts > round 5 I12 absolute whole-plan bound > postgres can stage over-bound repair rows without queuing I12 89ms
 ✓ tests/budget-b4b2/round5-total.test.ts > round 5 two distinct members raising one plan: advisory wait then BU062, never write skew 113ms
stdout | tests/budget-b4b2/round5-total.test.ts > round 5 measured 80-line / 360-payment rewrite: member checks vs postgres, RPC creation still succeeds
I12 80-line budget_create_plan + COMMIT: 224.1 ms
stdout | tests/budget-b4b2/round5-total.test.ts > round 5 measured 80-line / 360-payment rewrite: member checks vs postgres, RPC creation still succeeds
I12 COMMIT 1320 queued checks, ms (3 runs): member=340.7,369.2,394.1 postgres=2.4,2.3,2.3
 ✓ tests/budget-b4b2/round5-total.test.ts > round 5 measured 80-line / 360-payment rewrite: member checks vs postgres, RPC creation still succeeds 1990ms
 ✓ tests/budget-b1/budget-b1-http-concurrency.test.ts > B1 AC9 — PostgREST matrix, all eight tables × five callers × four verbs > budget_plans member: SELECT UPDATE DELETE INSERT 35ms
 ✓ tests/budget-b1/budget-b1-http-concurrency.test.ts > B1 AC9 — PostgREST matrix, all eight tables × five callers × four verbs > budget_category_sides member: SELECT UPDATE DELETE INSERT 26ms
 ✓ tests/budget-b1/budget-b1-http-concurrency.test.ts > B1 AC9 — PostgREST matrix, all eight tables × five callers × four verbs > budget_lines member: SELECT UPDATE DELETE INSERT 25ms
 ✓ tests/budget-b2/races.test.ts > AC4: concurrent multirow plan edit never freezes a mixed line/payment/refund version 199ms
 Test Files  3 passed (3)
      Tests  56 passed (56)
   Start at  13:57:24
   Duration  6.43s (transform 52ms, setup 0ms, import 121ms, tests 6.09s, environment 0ms)
```

These are actual COMMIT round trips: the timer starts after the 960 line-month and 360 payment UPDATEs finish and stops when `sql.begin` resolves, including deferred checks and commit. The three member times are 340.7/369.2/394.1 ms, versus postgres 2.4/2.3/2.3 ms; the separate 80-line create RPC plus COMMIT is 224.1 ms. This independently supports the claimed order of magnitude, not the exact handed-down 355/1.8-ms pair. There is no acceptance latency threshold to infer from those numbers. Three runs also do not establish production p95.

## npm run check — verbatim tail

Command: `npm run check` (exit 0).

```text
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  241 passed (241)
      Tests  4041 passed | 1 skipped (4042)
   Start at  13:52:36
   Duration  231.83s (transform 1.68s, setup 0ms, import 5.65s, tests 211.25s, environment 9ms)

```

Typecheck passed. Lint had no errors: the existing `tests/split-s2/figures.test.ts:156` unused `_raw` warning, plus an unused import in my new test which I removed. After that removal, the final three changed/new test/code files passed targeted ESLint with no output (exit 0), and the final focused run above passed. The first sandboxed focused invocation could not connect to localhost (EPERM); the real focused/full runs used approved local-stack access. No production or bank endpoint was contacted.

## Unrequested work and cleanup

- No unrequested implementation work found in `5b66633`; it changes only the I12 migration implementation and its documentation/matrix.
- No earlier fixture was moved in this round. The six-line B1 diff is the only change to earlier tests.
- New probes use invented values. Scalar/deferred probes roll back; committed boundary/race/cost probes restore `snapshotPublic` and explicitly delete their invented users.
- The full suite's accumulated local fixtures/audit rows were subsequently removed by a local `npm run db:reset`; the schema-only mutation database and `/private/tmp` source copy were deleted. Final emptiness evidence follows.

Local reset tail (exit 0):

```text
Applying migration 20261009100000_split_transactions.sql...
Applying migration 20261009110000_split_owner_write.sql...
Applying migration 20261009120000_split_pending_holds.sql...
Applying migration 20261014100000_list_search.sql...
Applying migration 20261023100000_budget_plans.sql...
Applying migration 20261024100000_budget_pins.sql...
Applying migration 20261024110000_budget_approval.sql...
Applying migration 20261024120000_budget_pin_carries.sql...
Applying migration 20261024130000_budget_create.sql...
Applying migration 20261024140000_budget_edits.sql...
Restarting containers...
Finished supabase db reset on branch budget-db.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

Final query enumerated **every** public table and printed only nonempty counts; it also explicitly counted users, plans, audit rows and the mutation database. Only the migration seeds remain:

```text
NOTICE:  nonempty public table: manual_items = 3
NOTICE:  nonempty public table: pairing_settings = 1
DO
 auth_users | budget_plans | activity_log | mutation_databases 
------------+--------------+--------------+--------------------
          0 |            0 |            0 |                  0
(1 row)

```

Does this step meet its criteria? **Yes.**
