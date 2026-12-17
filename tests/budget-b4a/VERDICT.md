# Verification — #128 Budget B4a, round 1

**Verdict: no.** Implementation reviewed: `38b6a3e`; brief commit: `2dc6742`.
66 new Vitest cases: **64 pass, 2 fail**. The unchanged B5a suite adds **68 passing** cases.
Only `tests/budget-b4a/` was written. No database, bank, credentials, real data, dependencies or production operations were used. No cleanup transaction was needed: no database was opened.

## Finding — inherited Drobne loses planned unfinished months

AC43 says **each line**; §4.4 explicitly defines Drobne as a line. §4.7 requires an unfinished Y−1 month to use the old plan amount where that plan has the line. This applies even when a member edited Drobne's amounts independently of its members' historical actuals (the line is editable; moving a member out also deliberately leaves its amounts unchanged).

Invented reproduction: build 2027 on `2026-03-01`; Drobne contains one category, whose complete January/February base nets are 1000/3000 grosze. The 2026 plan has a Drobne line with 5000 grosze in each month, and no separate member-category line.

- **average:** substituted series is `[1000,3000,5000×10]`; average 4500, rounded to **5000**. Implementation returns **2000** in every month.
- **last_year:** January/February correctly return 1000/3000; March–December should use **5000** but return **2000**.

Cause: `prefill.ts:401–415` reconstructs Drobne exclusively from individual member series. `seriesOf` (`:306–328`) searches only category lines; Drobne members have none, so it falls back to their complete-month averages. `previousDrobne` is used for mode/presence (`:434–435`), never for its stored amounts.

**Brief discrepancy:** `.ai/cloud/budget-b4a.md` narrows the fallback to a category's own line and separately describes summing members. That explains the implementation, but does not fulfil the binding spec's “each line” rule for an inherited Drobne line. `/cto` needs to reconcile this explicitly; these failing tests have not been weakened or deleted.

## Per-criterion verdicts

Verdicts cover only the pure/data scope named in this brief: no persistence, screen rendering or AC46 write verdict is implied.

| AC | Verdict | Tests / evidence |
|---|---|---|
| AC17 | satisfied | `refund.test.ts`: `p=%i amount=%i returns %i (half up, not away from zero)`; `agrees with an independent quotient/remainder oracle for all percentages and signs`. |
| AC18 | satisfied | `refund.test.ts`: `AC18 delay %i wraps to the correct prior-year month or zero` (all n=0–6; previous line present/absent). |
| AC19 | satisfied | `refund.test.ts`: `AC19 keeps only edited refunds after p, n and source amounts change, without mutating input`. |
| AC21 | satisfied | `grid.test.ts`: `AC21 and AC57 line rows keep all twelve amounts/refunds/nets and calendar-year totals`; `AC21 random plans agree with independent arithmetic AND every month screen planned figure`. |
| AC23 | satisfied | `refund.test.ts`: `AC23 adds each category month, not its net or annual average; supports negative amounts`. |
| AC24 | satisfied | `refund.test.ts`: `AC24 moving out keeps Drobne intact and returns twelve zeros, even after moving in`. |
| AC43 | **not satisfied** | **Fail:** `prefill.test.ts`: `AC43 AC44 inherited Drobne in average mode uses its prior plan for unfinished months` (also seasonal). Category-line base/rounding/date tests pass. |
| AC44 | **not satisfied** | **Fail:** `prefill.test.ts`: `AC43 AC44 inherited Drobne in last_year mode uses its prior plan for unfinished months`. Same-month category-line test passes. |
| AC45 | satisfied | `prefill.test.ts`: `inherits p/n and %s mode, separates DBIT and CRDT rather than applying p`; `AC45 not-complete months take old amount and old refund, not their net or formula`. |
| AC47 | satisfied | `prefill.test.ts`: `AC47 gathers only low-total Wydatki, includes negative and zero; Drobne sums rounded members`; `AC47 Drobne sums individually rounded member prefills, not rounded aggregate actuals`. |
| AC48 | satisfied | `prefill.test.ts`: `AC48 copies every item including existing suggestions, duplicate payments, refunds and empty names, without aliasing`. |
| AC57 (figures) | satisfied | `grid.test.ts`: `AC21 and AC57 line rows keep all twelve amounts/refunds/nets and calendar-year totals`; `AC57 items sum duplicate months by kind, subtract expense refunds, exclude suggestions everywhere`. |
| AC58 (figures) | satisfied | `grid.test.ts`: `AC58 month net is inflows minus expenses; cumulative runs Jan to m with no total`; empty-plan and random-plan tests. |
| §11 Y+1 | satisfied | `refund.test.ts`: `§11 changes only first n=%i unedited next-year refunds using next-year p` (all n=0–6). |

### Criteria quoted verbatim from §5

**AC17.**

> WHEN a member sets a line refunded with p and n, the system shall set refund(m) to p% × amount(m−n) in grosze, rounded half up.

**AC18.**

> WHERE m−n falls before January, the system shall take amount(m−n) from the previous year's plan, or 0 if that plan does not have the line.

**AC19.**

> WHEN a member edits one month's refund and later changes p, the system shall keep that month and recompute the others.

**AC21.**

> The system shall show a refunded line's planned amount for m as amount(m) − refund(m).

**AC23.**

> WHEN a member moves a category into Drobne, the system shall add the category's amounts to Drobne's.

**AC24.**

> WHEN a member moves a category out of Drobne, the system shall give it a line of zeros and leave Drobne's amounts unchanged.

**AC43.**

> WHEN a member creates the plan for Y, the system shall prefill each line from the base net of Y−1's complete months, using Y−1's plan amount for a month not yet complete where that plan has the line.

**AC44.**

> WHERE a line is in mode *jak w zeszłym roku*, the system shall prefill each month from the same month of Y−1.

**AC45.**

> WHEN a line Y−1's plan had refunded is prefilled, the system shall take its amount from Y−1 DBIT only and its refund row from Y−1 CRDT only, and inherit p and n.

**AC47.**

> WHEN the plan for Y is created and Y−1 has no plan, the system shall gather into Drobne every *Wydatki* category whose prefill totals under 300 zł for the year.

**AC48.**

> WHEN the plan for Y is created and Y−1 has a plan, the system shall copy each Y−1 item one year on as a suggestion.

**AC57.**

> The planning screen shall show the 12 months side by side with a calendar-year total per line.

**AC58.**

> The planning screen shall show the month's net and the cumulative net, with no year total on the cumulative row.

## Adversarial results and limits

- Refund ties at ±0.5/±1.5 grosza, every integer p=0–100 with positive/negative amounts, p=100 at ±999999999999999: pass. The positive p=44, amount=999999999999001 case expects 439999999999560; floating multiplication returns 439999999999561.
- Prefill ±5 zł ties, ±4.99 zł, a negative net, 15-digit amounts and fractional averages rounded only once: pass.
- First/last day of the current Y−1 month, empty complete months, December complete on January 1 of Y, prior line present/absent: category cases pass; inherited Drobne cases fail as above.
- Split with one pinned part, whole-row pin/flag, excluded/paired/own-transfer rows, another year's rows: pass. Only base pieces contribute, including in the refunded branch.
- Category side flips between years and refusal to refund a Przychody line: pass.
- Drobne: 240 zł prefill joins; 360 zł does not; negative/zero expenses join; income and outside-plan categories do not. Sum is of individually rounded members. Moving in/out, negative amounts and input immutability: pass.
- **Exactly 300 zł and 299.99 zł annual prefills cannot be supplied through this valid public creation path:** with no prior plan every line starts in average mode, all 12 amounts equal and rounded to 1000 grosze, so its annual total is a multiple of 12000 grosze. This is an unreachable test input, not a passing boundary assertion. The equivalent `<`→`<=` mutation survives for that reason. The reachable nearest totals on either side are exercised.
- Duplicate item payments/refunds, prior suggestions, both kinds, months 1/12 and input independence: pass. Suggestions affect none of the grid figures.
- 50 deterministic random signed plans × 12 months: grid planned figures equal both independently calculated amounts and `budgetMonthView`; nets/running sums and line year totals agree. Empty plan and refund exceeding amount: pass.
- Declared implementer policies are covered, **not promoted into new product requirements**: a complete foreign-currency month returns `mixed-currencies` and no plan; an unfinished foreign month is ignored; no complete history and no prior category line throws. The spec does not define a user-facing no-history outcome; B4b must handle that refusal.
- Initial test development found a malformed split fixture (`split` instead of `extraParts`); corrected the input shape, without changing its expected 8000-grosze base net. Initial TypeScript errors were fixture/index typing and were corrected only in tests.

## Unrequested work

No unrelated implementation files, screens, writes, dependencies or I/O appeared in the reviewed implementation commit. `checkRefund` also exposes AC20 bound checking (the DB owns AC20 already); defensive shape/safe-integer/mode validation is additional pure guard behaviour. The shared `baseGroups` extraction changes an existing B5a implementation, as declared in the brief; its 68 tests remain unchanged and green.

## Validation — verbatim output

`npx vitest run tests/budget-b4a tests/budget-b5a` — exit 1:

```text
RUN  v4.1.12 /path/to/finhub

 ❯ tests/budget-b4a/prefill.test.ts (26 tests | 2 failed) 9ms
     × AC43 AC44 inherited Drobne in average mode uses its prior plan for unfinished months 3ms
     × AC43 AC44 inherited Drobne in last_year mode uses its prior plan for unfinished months 1ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b4a/prefill.test.ts > AC47 AC48 plan assembly > AC43 AC44 inherited Drobne in average mode uses its prior plan for unfinished months
AssertionError: expected [ { amountMinor: 2000, …(3) }, …(11) ] to deeply equal [ { amountMinor: 5000, …(3) }, …(11) ]

- Expected
+ Received

  [
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
  ]

 ❯ tests/budget-b4a/prefill.test.ts:147:32
    145|       today: '2026-03-01', previousPlan: oldPlan({ lines: [oldLine(nul…
    146|     const p = planFill(c);
    147|     expect(p.lines[0]!.months).toEqual(months(mode === 'average' ? twe…
       |                                ^
    148|   });
    149|   it('AC46 data: prior membership is inherited, not reselected by size…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/budget-b4a/prefill.test.ts > AC47 AC48 plan assembly > AC43 AC44 inherited Drobne in last_year mode uses its prior plan for unfinished months
AssertionError: expected [ { amountMinor: 1000, …(3) }, …(11) ] to deeply equal [ { amountMinor: 1000, …(3) }, …(11) ]

- Expected
+ Received

@@ -10,65 +10,65 @@
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
    {
-     "amountMinor": 5000,
+     "amountMinor": 2000,
      "edited": false,
      "refundEdited": false,
      "refundMinor": 0,
    },
  ]

 ❯ tests/budget-b4a/prefill.test.ts:147:32
    145|       today: '2026-03-01', previousPlan: oldPlan({ lines: [oldLine(nul…
    146|     const p = planFill(c);
    147|     expect(p.lines[0]!.months).toEqual(months(mode === 'average' ? twe…
       |                                ^
    148|   });
    149|   it('AC46 data: prior membership is inherited, not reselected by size…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed | 4 passed (5)
      Tests  2 failed | 132 passed (134)
   Start at  21:07:42
   Duration  437ms (transform 52ms, setup 0ms, import 87ms, tests 55ms, environment 0ms)
```

`npm run typecheck` — exit 0:

```text
> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

`npm run lint` — exit 0 (one existing warning outside this step):

```text
> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)
```

## Mutation verification

Run: `node tests/budget-b4a/mutate.mjs`. The harness copies `_shared` and these tests into a throwaway temporary directory, mutates that copy only, runs Vitest, restores each mutant, and removes the directory. Repository implementation files are never edited. No dependency added.

Twenty non-equivalent mutations cause **additional** failures beyond the two existing Drobne failures; one equivalent boundary mutation survives. The log identifies an additional failing test for each caught mutation, rather than treating the pre-existing red baseline as a kill.

Verbatim output:

```text
Temporary-copy baseline: Tests  2 failed | 64 passed (66)
CAUGHT means additional failing test(s), not the two existing Drobne failures.
refund-float: CAUGHT | Tests  5 failed | 61 passed (66) | FAIL  tests/budget-b4a/refund.test.ts > AC17 refund percentage in integer grosze > p=50 amount=-1 returns 0 (half up, not away from zero)
refund-negative-ties-away: CAUGHT | Tests  5 failed | 61 passed (66) | FAIL  tests/budget-b4a/refund.test.ts > AC17 refund percentage in integer grosze > p=50 amount=-1 returns 0 (half up, not away from zero)
wrong-prior-month: CAUGHT | Tests  13 failed | 53 passed (66) | FAIL  tests/budget-b4a/refund.test.ts > AC18 AC19 and §11 resolved refund rows > AC18 delay 1 wraps to the correct prior-year month or zero
overwrite-edited-refund: CAUGHT | Tests  8 failed | 58 passed (66) | FAIL  tests/budget-b4a/refund.test.ts > AC18 AC19 and §11 resolved refund rows > AC19 keeps only edited refunds after p, n and source amounts change, without mutating input
next-year-recompute-too-far: CAUGHT | Tests  9 failed | 57 passed (66) | FAIL  tests/budget-b4a/refund.test.ts > AC18 AC19 and §11 resolved refund rows > §11 changes only first n=0 unedited next-year refunds using next-year p
drobne-subtract-on-entry: CAUGHT | Tests  4 failed | 62 passed (66) | FAIL  tests/budget-b4a/refund.test.ts > Drobne member actions > AC23 adds each category month, not its net or annual average; supports negative amounts
drobne-clear-on-exit: CAUGHT | Tests  3 failed | 63 passed (66) | FAIL  tests/budget-b4a/refund.test.ts > Drobne member actions > AC24 moving out keeps Drobne intact and returns twelve zeros, even after moving in
current-month-complete: CAUGHT | Tests  8 failed | 58 passed (66) | FAIL  tests/budget-b4a/prefill.test.ts > AC43 AC44 base net and complete months > AC43 month has not ended on 2026-03-01: use prior plan, not partial actuals
include-pinned-and-flagged: CAUGHT | Tests  5 failed | 61 passed (66) | FAIL  tests/budget-b4a/prefill.test.ts > AC43 AC44 base net and complete months > AC43 excludes pinned, flagged, outside-totals and foreign-year pieces; expands a partially pinned split
refund-prefill-from-debits: CAUGHT | Tests  5 failed | 61 passed (66) | FAIL  tests/budget-b4a/prefill.test.ts > AC45 refunded prefill > inherits p/n and average mode, separates DBIT and CRDT rather than applying p
average-eleven-months: CAUGHT | Tests  7 failed | 59 passed (66) | FAIL  tests/budget-b4a/prefill.test.ts > AC43 AC44 base net and complete months > AC43 rounds 499 DBIT to 0 once at 10 zł
prefill-ties-toward-zero: CAUGHT | Tests  8 failed | 58 passed (66) | FAIL  tests/budget-b4a/prefill.test.ts > AC43 AC44 base net and complete months > AC43 month has not ended on 2026-03-01: use prior plan, not partial actuals
round-before-average: CAUGHT | Tests  3 failed | 63 passed (66) | FAIL  tests/budget-b4a/prefill.test.ts > AC43 AC44 base net and complete months > AC43 keeps fractional fallback averages exact until final rounding (no double rounding)
ignore-new-side: CAUGHT | Tests  3 failed | 63 passed (66) | FAIL  tests/budget-b4a/prefill.test.ts > AC43 AC44 base net and complete months > AC43 uses Y orientation if a counted category changes sides between years
omit-low-total-members: CAUGHT | Tests  4 failed | 62 passed (66) | FAIL  tests/budget-b4a/prefill.test.ts > AC47 AC48 plan assembly > AC47 gathers only low-total Wydatki, includes negative and zero; Drobne sums rounded members
items-not-suggestions: CAUGHT | Tests  3 failed | 63 passed (66) | FAIL  tests/budget-b4a/prefill.test.ts > AC47 AC48 plan assembly > AC48 copies every item including existing suggestions, duplicate payments, refunds and empty names, without aliasing
count-grid-suggestions: CAUGHT | Tests  3 failed | 63 passed (66) | FAIL  tests/budget-b4a/grid.test.ts > AC21 AC57 AC58 grid figures > AC57 items sum duplicate months by kind, subtract expense refunds, exclude suggestions everywhere
reverse-month-net: CAUGHT | Tests  4 failed | 62 passed (66) | FAIL  tests/budget-b4a/grid.test.ts > AC21 AC57 AC58 grid figures > AC58 month net is inflows minus expenses; cumulative runs Jan to m with no total
omit-december-total: CAUGHT | Tests  6 failed | 60 passed (66) | FAIL  tests/budget-b4a/grid.test.ts > AC21 AC57 AC58 grid figures > AC21 and AC57 line rows keep all twelve amounts/refunds/nets and calendar-year totals
reset-cumulative-each-month: CAUGHT | Tests  4 failed | 62 passed (66) | FAIL  tests/budget-b4a/grid.test.ts > AC21 AC57 AC58 grid figures > AC58 month net is inflows minus expenses; cumulative runs Jan to m with no total
threshold-inclusive-equivalent: SURVIVED | Tests  2 failed | 64 passed (66) |
```

Does this step meet its criteria? **No.**
