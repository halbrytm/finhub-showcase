# Verification — #127 Budget B5a, round 1

**Verdict: no.** Verified tree: implementation `e17bbf5` plus signed-line change `fe3b44c`, brief `869bff4`. Three failing tests, 65 passing. No implementation changes.

## Finding: accepted safe inputs can produce the wrong signed amount

At `pieces.ts:179`, `month.ts:373`, and `month.ts:409`, Number accumulators lose precision when an intermediate sum exceeds the safe-integer range. Eleven positive/negative pairs of **999999999999999** grosze plus **1** grosz mathematically sum to **1**. Every individual input is safe and within B1's permitted line range; the final result is also safe. Current results: **−1** in the original order, **2** in reverse order. This is not a request to return an unrepresentable final number.

Affects base net, line actual, actual expenses, planned expenses, and Drobne actual. Tests retain both orderings for net/planned totals and verify individual Drobne members before the aggregate. An independent BigInt addition also returned 1 in both orders.

## Per-criterion verdicts

All verdicts are limited to B5a's pure/data portion. No screen, loader, baseline, item progress/status, access-control or database verdict is implied. Quotes below are verbatim from spec §5 (line wrapping collapsed).

| Criterion | Verdict | Proving/failing test (full names below) |
|---|---|---|
| AC8 | satisfied | suggestions change no planned figure |
| AC12 | satisfied | outside categories have no line or unpinned actual |
| AC16 | **not satisfied** | integer net stays exact after large DBIT/CRDT cancellation — fails |
| AC22 | **not satisfied** | Drobne sums cancelling members exactly — fails |
| AC27 | satisfied | retired line survives nonzero amount in month 1 / 12 |
| AC28 | satisfied | all-zero retired wydatki / przychody line disappears |
| AC40 (data) | satisfied | flagged expenses appear in one-offs AND outside |
| AC49 (figures) | **not satisfied** | signed planned lines cancel exactly — fails |
| AC50 | satisfied (placement/counting) | complete-month reconciliation, split placements, cross-side pins and truth table |
| AC51 (list) | satisfied | zero/negative line, Drobne, retired and flag placement cases |
| AC52 (count) | satisfied | counted uncategorised pieces only; mixed and empty cases |

### AC8 — satisfied

> WHILE an item is a suggestion, the system shall leave it out of every planned figure.

`AC8/AC49 suggestions change no planned figure; keeping adds only this month's payments/refunds`

### AC12 — satisfied

> The system shall not show a *poza planem* category as a line.

`AC12 outside categories have no line or unpinned actual even with stored nonzero line rows`

### AC16 — not satisfied

> The system shall compute a line's actual in m as the base net of its categories in m minus the pieces it lists in „Spoza planu”.

`AC16/AC49 integer net stays exact after large DBIT/CRDT cancellation with a safe final result`: expected **1**, received **−1** for base net and line actual.

### AC22 — not satisfied

> The system shall compute Drobne's actual as the sum of its members' actuals.

`AC22 Drobne sums cancelling members exactly, with a safe one-grosz final actual`: individual members are correct; aggregate expected **1**, received **−1**.

### AC27 — satisfied

> WHEN a category with a non-zero amount in the current plan is retired, the system shall keep its line to the year's end.

`AC27 retired line survives a nonzero amount in month 1, even if viewed month is zero` and the month 12 case. Uses a negative nonzero amount.

### AC28 — satisfied

> WHEN a category with no amount in the current plan is retired, the system shall stop showing its line.

`AC28/AC51 all-zero retired wydatki line disappears and both directions are outside` and the `przychody` case; with and without stored zero line rows.

### AC40 — satisfied (data)

> WHEN a member flags a *Wydatki* piece, the system shall show it under its category as „jednorazowe” and in „Spoza planu”.

`AC40/AC51 flagged expenses appear in category one-offs AND outside once, not line actual`; Drobne test also verifies the parent line key.

### AC49 — not satisfied (figures)

> The month screen shall show planned and actual expenses and inflows for m as defined in 4.8.

`AC49 signed planned lines cancel exactly, irrespective of addition order`: expected **1**, received **−1**, or **2** after reversing; first precision test also fails for actual expenses.

### AC50 — satisfied (placement/counting)

> The system shall count every counted *Wydatki* or *Przychody* piece in m exactly once in the month's actual expenses or inflows.

`AC50 complete month reconciles lines + one-offs + outside + pins without double-counting mirrored one-offs`; `AC50 split remainder pinned, one part flagged and one plain: three keys and three placements`; cross-side/another-year pin test; 18 truth-table cases. Numeric precision defects are recorded under AC16/AC22/AC49.

### AC51 — satisfied (list)

> The month screen shall list in „Spoza planu” the pieces 4.8 names, and no others.

`AC16/AC49/AC51 zero amount removes DBIT only; negative amount and negative refund remain valid`; zero-Drobne, retired, flagged-expense and flagged-income cases; `AC51 retired without line includes flagged and pinned pieces once, excludes poza-planem retired categories`.

### AC52 — satisfied (count)

> The month screen shall show the number of uncategorised pieces in m.

`AC52 counts only counted uncategorised pieces of the asked month, not money or all rows`; mixed-currency count and empty-input cases.

## Adversarial checks

- Passed: split remainder pin + flagged part + plain part, stable part keys despite changed amount/order, recategorised unsplit remainder pin, outside-totals splits.
- Passed: zero/negative line amounts and negative refunds; both B1 extrema; negative line is **not** a zero line; fractional/nonfinite/unsafe inputs still refused.
- **Failed:** signed aggregate cancellation at valid B1 boundaries; exact result 1 grosz becomes −1 or 2.
- Passed: zero Drobne DBIT placement and CRDT retention; member ordering and individual actuals, positive and negative nets.
- Passed: retired current-plan nonzero amount in January/December keeps the line even when June is zero; all-zero retired lines disappear for both sides.
- Passed: cross-side pins, pins to an absent 2028 item, and pins retained after a category changes to poza planem.
- Passed: flagged Przychody leaves line actual, remains in inflows, is a category one-off, never enters Spoza planu.
- Passed: counted foreign rows suppress all figures, including pinned/flagged/uncategorised/poza-planem rows; excluded/own-transfer/paired/next-month foreign rows do not.
- Passed: resolvedDate June 30 / July 1 and year boundaries; annual buckets and base nets; supplied hold counts (ListRow has no status, so no loader behaviour was claimed).
- Passed: duplicate pins and pin+flag throw; duplicate flags do not duplicate pieces; unknown marks create nothing; zero transaction amount and empty input.
- Reconciliation: 14 eligible pieces have 14 distinct detail keys, expenses 3620 + inflows 3100 = 6720. One-off expenses are mirrored in Spoza planu by specification, so their keys are deduplicated for this sum, not counted twice. A pinned retired piece remains in Spoza planu under §4.8's literal third clause, which has no pin exception.

First test run: one fixture arithmetic assertion incorrectly expected 3120. Direct independent debit/credit re-addition gave 3620, matching the detailed component sum. The mistaken expected number and corresponding combined sum were corrected; no implementation failure was removed or weakened. The subsequent three precision failures remain.

## Mutation checks (outside the repository)

Copy: `/private/tmp/finhub-b5a-mutations-_b4a4uhf`; sources were restored after each mutation. The untouched acceptance-only control passed 65/65. The already-failing precision tests were deliberately excluded from mutation runs so they could not falsely kill a mutant. All 17 mutations caused new failing assertions in the previously green acceptance file. No repository implementation file was edited.

Verbatim mutation output (first two catching tests per mutation):

```text
untouched control: exit 0; 0 failed, 65 passed
suggestions included: exit 1; 1 failed, 64 passed
  B5a acceptance — spec §4 and §5, no I/O AC8/AC49 suggestions change no planned figure; keeping adds only this month's payments/refunds
outside category stored line shown: exit 1; 1 failed, 64 passed
  B5a acceptance — spec §4 and §5, no I/O AC12 outside categories have no line or unpinned actual even with stored nonzero line rows
outside-totals rows counted: exit 1; 7 failed, 58 passed
  B5a acceptance — spec §4 and §5, no I/O AC16 base nets exclude pins, flags, excluded, own transfers and paired rows; sides set direction
  B5a acceptance — spec §4 and §5, no I/O AC50 complete month reconciles lines + one-offs + outside + pins without double-counting mirrored one-offs
expense net direction inverted: exit 1; 29 failed, 36 passed
  B5a acceptance — spec §4 and §5, no I/O AC12 outside categories have no line or unpinned actual even with stored nonzero line rows
  B5a acceptance — spec §4 and §5, no I/O AC16 base nets exclude pins, flags, excluded, own transfers and paired rows; sides set direction
flags leak into base net: exit 1; 1 failed, 64 passed
  B5a acceptance — spec §4 and §5, no I/O AC16 base nets exclude pins, flags, excluded, own transfers and paired rows; sides set direction
retirement looks only at June: exit 1; 2 failed, 63 passed
  B5a acceptance — spec §4 and §5, no I/O AC27 retired line survives a nonzero amount in month 1, even if viewed month is zero
  B5a acceptance — spec §4 and §5, no I/O AC27 retired line survives a nonzero amount in month 12, even if viewed month is zero
Drobne uses first member only: exit 1; 3 failed, 62 passed
  B5a acceptance — spec §4 and §5, no I/O AC22 Drobne sums member actuals, lists each member, and excludes their flagged/pinned pieces
  B5a acceptance — spec §4 and §5, no I/O AC22/AC51 a zero Drobne line moves its members' DBITs, but keeps each CRDT in its own actual
negative amounts treated as zero lines: exit 1; 1 failed, 64 passed
  B5a acceptance — spec §4 and §5, no I/O AC16/AC49/AC51 zero amount removes DBIT only; negative amount and negative refund remain valid
zero-line refunds moved outside: exit 1; 5 failed, 60 passed
  B5a acceptance — spec §4 and §5, no I/O AC16/AC49/AC51 zero amount removes DBIT only; negative amount and negative refund remain valid
  B5a acceptance — spec §4 and §5, no I/O AC22/AC51 a zero Drobne line moves its members' DBITs, but keeps each CRDT in its own actual
flagged income appears outside: exit 1; 2 failed, 63 passed
  B5a acceptance — spec §4 and §5, no I/O AC16/AC49/AC51 flagged income is a one-off, not line actual and never outside
  B5a acceptance — spec §4 and §5, no I/O AC50 complete month reconciles lines + one-offs + outside + pins without double-counting mirrored one-offs
pinned actual counted by category side: exit 1; 12 failed, 53 passed
  B5a acceptance — spec §4 and §5, no I/O AC12 outside categories have no line or unpinned actual even with stored nonzero line rows
  B5a acceptance — spec §4 and §5, no I/O AC50 split remainder pinned, one part flagged and one plain: three keys and three placements
split remainder key uses category: exit 1; 2 failed, 63 passed
  B5a acceptance — spec §4 and §5, no I/O AC50 split remainder pinned, one part flagged and one plain: three keys and three placements
  B5a adversarial contracts part identity is stable across amount/order changes; an unsplit recategorisation keeps its remainder pin
duplicate pins silently accepted: exit 1; 1 failed, 64 passed
  B5a adversarial contracts duplicate pins or simultaneous pin/flag fail loudly, not double-count or silently choose one
pin and flag silently accepted: exit 1; 1 failed, 64 passed
  B5a adversarial contracts duplicate pins or simultaneous pin/flag fail loudly, not double-count or silently choose one
uncategorised count includes all pieces: exit 1; 5 failed, 60 passed
  B5a acceptance — spec §4 and §5, no I/O AC52 counts only counted uncategorised pieces of the asked month, not money or all rows
  B5a adversarial contracts counted foreign plain row suppresses all figures, but preserves count
signed-line change reverted: exit 1; 4 failed, 61 passed
  B5a acceptance — spec §4 and §5, no I/O AC16/AC49/AC51 zero amount removes DBIT only; negative amount and negative refund remain valid
  B5a acceptance — spec §4 and §5, no I/O AC27 retired line survives a nonzero amount in month 1, even if viewed month is zero
currency blocker removed: exit 1; 5 failed, 60 passed
  B5a adversarial contracts counted foreign plain row suppresses all figures, but preserves count
  B5a adversarial contracts counted foreign pinned row suppresses all figures, but preserves count
COPY AND LOGS: /private/tmp/finhub-b5a-mutations-_b4a4uhf
```

## Validation — verbatim output

`npx vitest run tests/budget-b5a` — exit 1:

```text

 RUN  v4.1.11 /path/to/finhub

 ❯ tests/budget-b5a/precision.test.ts (3 tests | 3 failed) 5ms
   × AC16/AC49 integer net stays exact after large DBIT/CRDT cancellation with a safe final result 4ms
   × AC49 signed planned lines cancel exactly, irrespective of addition order 1ms
   × AC22 Drobne sums cancelling members exactly, with a safe one-grosz final actual 0ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b5a/precision.test.ts > AC16/AC49 integer net stays exact after large DBIT/CRDT cancellation with a safe final result
AssertionError: expected -1 to be 1 // Object.is equality

- Expected
+ Received

- 1
+ -1

 ❯ tests/budget-b5a/precision.test.ts:22:46
     20|   if (!(nets instanceof Map)) throw new Error("PLN inputs must have ba…
     21|   // Independent exact oracle: 11 equal DBIT/CRDT pairs cancel, leavin…
     22|   expect.soft(nets.get("expense")?.netMinor).toBe(1);
       |                                              ^
     23|   const f = figures({ rows });
     24|   expect.soft(f.expenseLines[0]?.actualMinor).toBe(1);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/7]⎯

 FAIL  tests/budget-b5a/precision.test.ts > AC16/AC49 integer net stays exact after large DBIT/CRDT cancellation with a safe final result
AssertionError: expected -1 to be 1 // Object.is equality

- Expected
+ Received

- 1
+ -1

 ❯ tests/budget-b5a/precision.test.ts:24:47
     22|   expect.soft(nets.get("expense")?.netMinor).toBe(1);
     23|   const f = figures({ rows });
     24|   expect.soft(f.expenseLines[0]?.actualMinor).toBe(1);
       |                                               ^
     25|   expect.soft(f.actualExpensesMinor).toBe(1);
     26|   expect.soft(figures({ rows: [...rows].reverse() }).actualExpensesMin…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/7]⎯

 FAIL  tests/budget-b5a/precision.test.ts > AC16/AC49 integer net stays exact after large DBIT/CRDT cancellation with a safe final result
AssertionError: expected -1 to be 1 // Object.is equality

- Expected
+ Received

- 1
+ -1

 ❯ tests/budget-b5a/precision.test.ts:25:38
     23|   const f = figures({ rows });
     24|   expect.soft(f.expenseLines[0]?.actualMinor).toBe(1);
     25|   expect.soft(f.actualExpensesMinor).toBe(1);
       |                                      ^
     26|   expect.soft(figures({ rows: [...rows].reverse() }).actualExpensesMin…
     27| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/7]⎯

 FAIL  tests/budget-b5a/precision.test.ts > AC16/AC49 integer net stays exact after large DBIT/CRDT cancellation with a safe final result
AssertionError: expected 2 to be 1 // Object.is equality

- Expected
+ Received

- 1
+ 2

 ❯ tests/budget-b5a/precision.test.ts:26:75
     24|   expect.soft(f.expenseLines[0]?.actualMinor).toBe(1);
     25|   expect.soft(f.actualExpensesMinor).toBe(1);
     26|   expect.soft(figures({ rows: [...rows].reverse() }).actualExpensesMin…
       |                                                                           ^
     27| });
     28|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/7]⎯

 FAIL  tests/budget-b5a/precision.test.ts > AC49 signed planned lines cancel exactly, irrespective of addition order
AssertionError: expected -1 to be 1 // Object.is equality

- Expected
+ Received

- 1
+ -1

 ❯ tests/budget-b5a/precision.test.ts:34:84
     32|   const lines = amounts.map((amount, i) => line(`c-${i}`, amount));
     33|   // Eleven +large/-large pairs and +1: planned expenses must be 1, no…
     34|   expect.soft(figures({ plan: plan(categories, { lines }) }).plannedEx…
       |                                                                                    ^
     35|   expect.soft(figures({ plan: plan(categories, { lines: [...lines].rev…
     36| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/7]⎯

 FAIL  tests/budget-b5a/precision.test.ts > AC49 signed planned lines cancel exactly, irrespective of addition order
AssertionError: expected 2 to be 1 // Object.is equality

- Expected
+ Received

- 1
+ 2

 ❯ tests/budget-b5a/precision.test.ts:35:106
     33|   // Eleven +large/-large pairs and +1: planned expenses must be 1, no…
     34|   expect.soft(figures({ plan: plan(categories, { lines }) }).plannedEx…
     35|   expect.soft(figures({ plan: plan(categories, { lines: [...lines].rev…
       |                                                                                                          ^
     36| });
     37|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[6/7]⎯

 FAIL  tests/budget-b5a/precision.test.ts > AC22 Drobne sums cancelling members exactly, with a safe one-grosz final actual
AssertionError: expected -1 to be 1 // Object.is equality

- Expected
+ Received

- 1
+ -1

 ❯ tests/budget-b5a/precision.test.ts:46:42
     44|   // Each member is exact on its own; cancellation of 11 pairs leaves …
     45|   expect(f.expenseLines[0]?.members?.map(m => m.actualMinor)).toEqual(…
     46|   expect(f.expenseLines[0]?.actualMinor).toBe(1);
       |                                          ^
     47| });
     48|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[7/7]⎯


 Test Files  1 failed | 1 passed (2)
      Tests  3 failed | 65 passed (68)
   Start at  19:58:49
   Duration  178ms (transform 33ms, setup 0ms, import 47ms, tests 12ms, environment 0ms)
```

`npm run typecheck` — exit 0:

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

`npm run lint` — exit 0, 0 errors and one existing warning outside this task:

```text

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)
```

`npx vitest run tests/month/net-regression.test.ts tests/split-s2/figures.test.ts tests/list-1-shared-filters` — exit 0, independently re-derived the claimed 53 passes:

```text

 RUN  v4.1.11 /path/to/finhub


 Test Files  3 passed (3)
      Tests  53 passed (53)
   Start at  19:57:30
   Duration  572ms (transform 75ms, setup 0ms, import 108ms, tests 257ms, environment 0ms)
```

## Scope and environment

- Only `tests/budget-b5a/` was added: fixtures, 65 acceptance/contract tests, three precision tests, and this report.
- Database untouched: no connections or writes, so no rollback/cleanup needed. No bank API, network, credentials, exports or real fixture values used; no dependency added.
- Did not run `npm test`/pretest, full database suites, build or e2e: this is explicitly a pure step.
- Unrequested work found: none beyond auxiliary input-contract checks (duplicate/malformed plan refusal, date validation and annual helper functions) supporting the pure API. No screens, migrations, loader or item statuses added. The top-level `types.ts` comment still says money is unsigned in every input, contradicting its corrected signed `LineMonth` documentation; documentation inconsistency only.

Does this step meet its criteria? No.
