# #189 / audit F7 — independent verification

Verifier: Codex, separate from the implementer. Date: 2026-10-29.
Reviewed implementation commit `87d8340` (parent `a10bcef`); combined-tree HEAD `7b50240`.
Read AGENTS.md, the implementation/verification briefs, known traps, budget spec §4.5/§4.8/§4.10,
D39 and B7's refund-carry contract. Only `tests/audit-f7/` was changed. No implementation fixes.

## Acceptance criteria

Test references below are in `loader.test.ts` in this directory.

| Criterion | Verdict | Evidence |
|---|---|---|
| Z1 | **Satisfied** | `Z1/Z4: no-refund expense and inflow carry…` checks January through December 2027, both item kinds, own-year payment amounts/status and actual ZALEGŁE screen rows. `Z3/Z4: refund-in-month…` covers an overdue item with refunds. The exact Warsaw New Year and draft-plan tests also pass. |
| Z2 | **Satisfied** | `partial payment remains overdue…`: one grosz still owed stays overdue; manual mark removes it, reopening restores it, full payment removes it. `suggestions, realised and Y−2 items never leak…`: suggestions, realised items, Y−2 and four non-current months excluded. `planned and in-progress own-year controls…`: genuine planned/in-progress states are not overdue in December, nor carried to a non-current January; they become overdue at New Year. |
| Z3 | **Satisfied** | All 35 existing B7 tests passed. New `refund-in-month…` checks payment/refund overlap, full refund progress and overdue refunds on an already paid item; `historical no-pin refund month…` checks the pre-existing no-plan/historical refund path independently of the new carry. |
| Z4 | **Satisfied** | `no-refund expense and inflow carry…` compares the **entire** month view, baseline, transaction month and screen model with/without prior-year overdue items for all 12 months, removing only the two expected new ZALEGŁE rows from the comparison. It includes an approved current plan, current-year item, actual debit/credit, line refunds and uncategorised row. `refund-in-month…` overlaps refund, pin and overdue selection and asserts unique IDs. |
| Z5 | **Satisfied** | Diff: `src/lib/budget/month.ts:95–97,151,171–172`: one conditional, ordered, paged previous-plan item read; no new per-item read. `bounded small read…`: 3 prior items, 15 requests/3 levels, exactly one prior-item query. `1001st item`: all 1001 returned, exactly two prior-item pages and eleven 100-ID batches per existing progress table, 56 requests/4 levels. |

**Z2 reachability clarification:** with the same status rule and positive payments confined to an item's own year,
a kept Y−1 item at a current month of Y cannot still be `planowana` or `w_trakcie`: every payment month has passed,
so any unpaid balance is `zalegla`; otherwise it is `zrealizowana`. The test establishes those statuses while they
are reachable in December and checks the boundary transition. No impossible fixture or fake status implementation
was used. Refund-based listing remains permitted by Z3 even when a payment is realised.

## Adversarial checks

- January **and every later month**, including December: no-refund overdue expenses/inflows persist.
- Exactly **one grosz unpaid**, full payment, hand-realise, reopen: expected presence/absence.
- No previous-year plan; previous-year plan still draft; no current-year plan: no failure, correct loader data.
- Suggestion, realised item, Y−2 item: not carried. Non-current January/June/August/December: not carried.
- Planned/in-progress December controls: no ZALEGŁE; New Year changes their status to overdue.
- **2026-12-31 22:59:59.999Z → 23:00:00.000Z**: January becomes current exactly at Warsaw midnight,
  while UTC is still in 2026.
- Current-month pin plus current refund plus overdue payment/refund: one item, not duplicate inputs/rows.
- Paid item with an outstanding prior-year refund: existing overdue-refund carry survives.
- Historical no-pin refund with no current plan: existing refund-only path survives.
- 1001 previous-year items: no silent row-cap truncation; bounded, ordered pages and batched progress reads.

These are Vitest tests, not e2e; no browser is required to check the data or screen model.
No new RLS policy or database write behavior was introduced by the implementation. Existing loader access-control
regressions are also included in the combined-tree full suite; this review does not claim a new audit of every policy.

## Mutation testing

`node tests/audit-f7/mutate.mjs` copies `month.ts`/`assemble.ts` into a throwaway directory outside the repository,
checks that the unmodified copies pass, then changes one defect at a time. It never edits source in this repository
or mutates the database schema. The temporary directory is removed in `finally`.

All nine mutations were caught by assertions (not import/setup errors). Verbatim output is in `mutations.log`.

```text
External-copy baseline: Tests  10 passed (10)
Z1 omit no-refund reach-back: CAUGHT
FAIL  tests/audit-f7/loader.test.ts > #189 audit F7 carry across New Year > Z1/Z4: no-refund expense and inflow carry in every current month, with all figures and other sections unchanged
AssertionError: expected undefined to match object { status: 'zalegla', …(4) }
Z1 limit carry to January: CAUGHT
FAIL  tests/audit-f7/loader.test.ts > #189 audit F7 carry across New Year > Z1/Z4: no-refund expense and inflow carry in every current month, with all figures and other sections unchanged
AssertionError: expected undefined to match object { status: 'zalegla', …(4) }
Z2 lose manual-realised embed: CAUGHT
FAIL  tests/audit-f7/loader.test.ts > #189 audit F7 carry across New Year > Z1/Z2: partial payment remains overdue, full payment and hand-realised remove it; unmark restores it
AssertionError: expected [ Array(1) ] to not include 'f2d8c694-56c7-418b-8d54-a1655c428f91'
Z2/Z5 read previous items on non-current months: CAUGHT
FAIL  tests/audit-f7/loader.test.ts > #189 audit F7 carry across New Year > Z2: suggestions, realised and Y−2 items never leak; non-current months do not carry overdue payments
AssertionError: expected [ { table: 'budget_items', …(3) } ] to have a length of +0 but got 1
Z3 remove existing refund carry: CAUGHT
FAIL  tests/audit-f7/loader.test.ts > #189 audit F7 carry across New Year > Z3: historical no-pin refund month survives when the new current-month carry is off
AssertionError: expected [] to deeply equal [ Array(1) ]
Z4 duplicate an item from two selection paths: CAUGHT
FAIL  tests/audit-f7/loader.test.ts > #189 audit F7 carry across New Year > Z3/Z4: refund-in-month, overdue-refund and overdue-payment/pin overlap remain single rows
Error: budget: item 32b0f8b3-d4ec-42d0-a005-377dec694dc7 is given twice
Z4 count previous payments in this year: CAUGHT
FAIL  tests/audit-f7/loader.test.ts > #189 audit F7 carry across New Year > Z1/Z4: no-refund expense and inflow carry in every current month, with all figures and other sections unchanged
AssertionError: expected { year: 2027, month: 1, …(2) } to deeply equal { year: 2027, month: 1, …(2) }
Z5 silently truncate at 1000: CAUGHT
FAIL  tests/audit-f7/loader.test.ts > #189 audit F7 carry across New Year > Z5: one additional paged item read, no per-item request, including the 1001st item
AssertionError: expected [ …(1000) ] to deeply equal [ …(1001) ]
Z5 introduce N+1 progress reads: CAUGHT
FAIL  tests/audit-f7/loader.test.ts > #189 audit F7 carry across New Year > Z5: bounded small read adds one query and batches progress, not a request per item
AssertionError: expected [ …(23) ] to have a length of 15 but got 23
Mutations caught: 9/9
```

## Scope and limitations

- **Unrequested implementation work:** none found. Target commit changes only the requested loader behavior,
  its explanatory comments and its implementation brief. No schema, layout/copy or dependency change.
- **Non-blocking documentation drift:** `src/lib/budget/month.ts:35–36` still says that a no-current-plan read
  loads previous refunds alone; `src/lib/budget/assemble.ts`'s `BudgetMonthData.items` comment likewise describes
  only refund-based previous-year loading. Current-month no-plan loading now also includes overdue-payment items.
  I did not edit those comments (verifier changes tests only).
- Production deployment, the pre-2027 deadline and browser layout were **not** verified. No production access,
  real bank request, credential-directory read, new dependency, staging, commit or push was performed.
- `clock()` replaces only zero-argument `new Date()` construction, leaving `Date.now()` real for session/TOTP
  handling. The 2027 boundary is explicit because it is the defect's dated acceptance case, not a hard-coded e2e date.
- Initial fixture errors are preserved in `first.log` and `tests.log`: `BU009` required inserting bulk items and their
  payments atomically; `BU005` required marking the test line as refunded before assigning its invented refund.
  These were fixture corrections. No failing acceptance assertion was weakened or deleted.

## Commands and verbatim output

`npm test -- audit-f7 budget-b7` — exit **0** (10 F7 tests + 35 existing B7 tests).

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run audit-f7 budget-b7


 RUN  v4.1.12 /path/to/finhub

{"scenario":"B7-no-plan-refund","requests":10,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_item_refunds":2,"budget_pins":1,"budget_item_payments":1}}
{"scenario":"B7-no-plan-no-refund-this-month","requests":6,"rounds":2,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":1,"budget_item_refunds":1}}
{"scenario":"B7-draft-refund","requests":14,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_item_refunds":2,"budget_pins":1,"budget_item_payments":1}}
{"scenario":"B7-approved-refund","requests":15,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_baseline":1,"budget_item_refunds":2,"budget_pins":1,"budget_item_payments":1}}
{"scenario":"F7-three-prior-items","requests":15,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":2,"budget_item_refunds":2,"budget_pins":1,"budget_item_payments":1}}
{"scenario":"F7-1001-prior-items","requests":56,"rounds":4,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":12,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":3,"budget_item_refunds":12,"budget_pins":11,"budget_item_payments":11}}

 Test Files  6 passed (6)
      Tests  45 passed (45)
   Start at  19:55:58
   Duration  8.79s (transform 143ms, setup 0ms, import 284ms, tests 8.11s, environment 0ms)

```

`npm run check` — exit **0** on the combined tree; independently run here, not inherited from /cto.
Full output: `check.log`. Verbatim typecheck/lint output and suite tail:

```text

> finhub@0.1.0 check
> npm run typecheck && npm run lint && npm run test


> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/push-p4/decide.test.ts
  311:21  warning  '_closed' is assigned a value but never used  @typescript-eslint/no-unused-vars

/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 2 problems (0 errors, 2 warnings)


 Test Files  364 passed (364)
      Tests  6224 passed | 1 skipped (6225)
   Start at  19:45:12
   Duration  619.13s (transform 2.67s, setup 0ms, import 9.47s, tests 586.68s, environment 13ms)

```

The two lint warnings are in unchanged `tests/push-p4/decide.test.ts:311` and
`tests/split-s2/figures.test.ts:156`; there are zero lint errors. One existing test is skipped;
this pass does not claim to verify that skipped test. `git diff --check` also exited 0.

## Database cleanup and an existing suite-hygiene finding

F7 scenarios use `snapshotPublic` before the file and restore it before each case and after the file;
invented users/memberships are explicitly removed. Fixtures are committed for real PostgREST visibility,
not rolled back, so this is **snapshot restore plus explicit cleanup**, not transaction rollback.

Before the first test, users, plans, bank connections and transactions were all zero. I did not separately
count the initial activity log, so I cannot certify an exact before/after comparison of that table.

**Additional finding:** after the otherwise-green full suite, 433 activity rows remained, all timestamped
18:50:02–18:55:09 UTC inside this suite's recorded run (18:45:12–18:55:32 UTC). Users, accounts, connections,
transactions and all budget counts checked were already zero. These rows were not left by the F7 test file's
snapshot restore; the subsequent focused run preserved the same 433 rows. I removed only the full-suite-window
activity rows via the local Docker database, in a committed cleanup transaction (`cleanup.sql`, `cleanup.log`).
No implementation was changed to hide the cleanup issue.

Verbatim cleanup result:

```text
BEGIN
 full_suite_fixture_logs_removed 
---------------------------------
                             433
(1 row)

COMMIT
```

Final counts (`docker exec supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1 …`), verbatim:

```text
 users | members | connections | accounts | transactions | activity 
-------+---------+-------------+----------+--------------+----------
     0 |       0 |           0 |        0 |            0 |        0
(1 row)

 plans | items | payments | refunds | pins | realised | baseline 
-------+-------+----------+---------+------+----------+----------
     0 |     0 |        0 |       0 |    0 |        0 |        0
(1 row)

```

Does this step meet its criteria? **Yes.**
