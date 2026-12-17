# Verification — #130 Budget B5b, part 1

**Verdict: yes, for the pure/data scope of this brief only.** Reviewed implementation: `3f07df5`,
`supabase/functions/_shared/budget/items.ts`. No implementation changes were made.

68 new Vitest cases pass; the unchanged B5a/B4a suites add 134 passing cases: **202/202**.
31 independent mutations on a throwaway copy outside the repository were all caught by failing tests.
Typecheck passes. Lint exits 0 with one warning in untouched `tests/split-s2/figures.test.ts`.

Only `tests/budget-b5b1/` was added. All fixtures are invented. No database was opened or changed,
so no transaction/cleanup was needed. No bank, credentials, exports, real financial data, dependencies,
production operations, browser, or network were used. Temporary mutation copies were removed in `finally`.

## Binding criteria, quoted from spec §5

**AC36.**
> WHEN Σ DBIT of a *wydatek* item's pinned pieces reaches Σ its payments, the system shall show it
> *zrealizowana*, and shall keep it so when a refund is pinned.

**AC37.**
> WHILE an item is not *zrealizowana* and its spent (received) is below Σ its payments in months before the
> current month, the system shall show it *zaległa*.

**AC38.**
> WHILE an item's pinned CRDT is below its refunds planned in months before the current month, the system
> shall show *zwrot zaległy*.

**AC39.**
> The system shall list an item's pinned pieces on the item screen.

**AC55.**
> The month screen shall list items with a pinned piece in m, including items of another year's plan.

Expectations come from these criteria, §4.5's progress/first-match order, §4.8's month membership,
§8's missing/outside-total rules and the brief's binding readings, not from copying implementation branches.
AC39/AC55 verdicts below cover returned data only, not the screens. The absent `.ai/cloud/budget-b5b1.md`
could not be read; the local review brief and the user-supplied brief contain the binding readings.

## Per-criterion verdicts

Test paths below are relative to `tests/budget-b5b1/`; names are exact apart from Vitest's parameter expansion.

| Criterion / binding rule | Verdict | Proving tests |
|---|---|---|
| AC36 | satisfied | `progress.test.ts`: `AC36 DBIT=%i compares inclusively to ALL payments, not the due subset (%s)` (999/1000/1001 against 1000); `AC36 a refund larger than all spending never reverses completion`; `CRDT alone is progress (w trakcie), never expense completion`. |
| AC37 | satisfied | `progress.test.ts`: `%s due threshold is strict and precedes w trakcie` (both kinds); `month %i: its payments are not before today on either first or last day` (all 12 months, leap year); `December of last year's plan is due in January, January of a later plan is not`; `wpływ CRDT %i minus DBIT %i = %i (%s)`. |
| AC38 | satisfied | `progress.test.ts`: `spent %i and overdue payment %i gives %s AND refund overdue` (all four statuses); `pinned CRDT %i compares strictly to summed past refunds (overdue=%s)` (149/150/151 against 150); `refund due month excludes today, wraps years, and is never due in a future plan`; `pieces.test.ts`: `outside or missing refunds cannot satisfy AC38; dropping a counted pin lowers progress`. |
| AC39 (data) | satisfied | `pieces.test.ts`: `a split extra and remainder belong to different items without counting the whole row`; `AC39 list is complete and stable under row, pin and split-embed reordering`; `piece payload keeps resolved date, direction, currency and merchant without changing input`. |
| AC55 (data), including §4.8 payment/refund/overdue membership | satisfied | `month.test.ts`: `payment-only, refund-only and pin-only membership is a union, never duplicates`; `same month number of another plan year is NOT a payment or refund in the shown year`; `AC55 cross-year pins use resolved calendar year/month, not the item's year`; `today's list includes ALL overdue items and refunds across plan years, even completed expenses`; `a historical/future shown month never changes statuses evaluated as of today`; `split part and remainder each bring their own item into the month list`. |
| §4.5 status order, inflow net | satisfied | `progress.test.ts`: inclusive completion tests, due-threshold tests, `no counted pins is planowana; an unpinned transaction does not start progress`, CRDT-only test, inflow cases including −400, and `a negative received is below even an empty due sum (zero), not clamped to zero`. |
| §8 rows 1, 2, 4 (counting only) | satisfied | `pieces.test.ts`: `a missing transaction, vanished split part, and expired removed hold count nowhere`; `%s pin contributes no progress, no w trakcie and no month membership`; `%s excludes ALL pinned split pieces, not just the remainder` (excluded, paired, own transfer); `outside or missing refunds cannot satisfy AC38; dropping a counted pin lowers progress`. |
| AC8 binding suggestion reading | satisfied | `progress.test.ts`: `AC8 a %s suggestion is never shown or given a status` (both kinds); `month.test.ts`: `AC8 suggestions stay absent for every membership route, both kinds and other plan years`. |

No in-scope criterion is untestable as written. Persistence/removal/logging of marks, expiry decisions, loader reads,
RLS/auth, actual Warsaw-date acquisition, rendering and performance are **not checked**: this part only consumes
explicit rows, items, pins and `today`. §8 verification simulates pieces already absent/outside totals; it does not
claim the B3b removal/carry code works. No verdict on part 2 or the complete epic is implied.

## Adversarial cases and outcomes

- **Calendar boundaries:** first and last day of all 12 months (including February 29); a payment becomes due only
  the following month. December 2026 becomes due on January 1, 2027; January 2028 is not due in December 2027. Pass.
- **Independent thresholds:** repeated payments/refunds in one month sum; one grosz below, equal and above thresholds;
  refund larger than spending; all four statuses with refund overdue; current-month refunds not yet overdue. Pass.
- **Inflows:** CRDT−DBIT, including reversals outweighing credits. Negative received is below an empty due sum (0),
  so the literal first-match rule can mark even a future-plan inflow overdue; it is not clamped. Pass.
- **Piece identity:** extra part and remainder pinned to separate items; several parts of one transaction in one
  item's list; unsplit recategorisation; a subsequent split leaves a null-part pin on only the remainder; vanished
  part does not fall back to the remainder. Pass.
- **Outside totals/missing:** excluded, paired, own-transfer, removed transaction/hold/part; both directions and all
  split pieces; no progress, no refund credit, no `w_trakcie`, no pin-only month entry. Pass.
- **Month list:** empty input, union without duplicates, payment/refund own year, pins to both older and newer plans,
  same month number in a different year, resolved dates, all overdue statuses on today's month only, unchanged
  statuses when viewing past/future months, caller item order. Pass.
- **Suggestions:** absent on item view and all month-list membership routes, including pins and overdue cases. Pass.
- **Duplicate pins:** same item, another item and missing piece all refuse with `pinned twice`; both entry points
  tested. Distinct parts of the same transaction remain legal. A pin/item kind mismatch refuses. Pass.
- **Currency:** counted foreign pin returns `mixed-currencies` and null statuses but remains listed; an unrelated,
  outside-totals or missing pin does not poison PLN progress; null statuses do not create overdue membership. Pass.
- **Money exactness:** 15-digit credits, a one-grosz credit at an unsafe intermediate peak, then cancelling debits
  return exactly 1 grosz; an unrepresentable final sum throws instead of rounding. Pass. The floating-accumulation
  mutation fails the one-grosz test. While preparing this probe, its small-credit identifier was changed to sort
  before debits: otherwise floating arithmetic could accidentally pass after cancellation. Expectations unchanged.
- **Purity/stability:** frozen inputs, repeated calls, reversed rows/pins/split embed; complete piece list and stable
  keys/order, fields preserved. Pass.

## Unrequested work present

The implementation commit adds only `items.ts`, with no screens, loader, I/O, dependencies or unrelated changes.
Beyond the requested computation, it defensively validates dates, plan years, payment/refund amounts/months,
nonempty payments, no refunds on inflows, duplicate item IDs, duplicate row/piece input and safe monetary sums.
These checks duplicate some already-owned write constraints (AC29/AC30); their UI messages/persistence are not
accepted here. Currency null-status behaviour and pin/item kind mismatch are declared implementer decisions in
the brief and tested as such, not promoted into new product criteria. Duplicate pins are an explicitly documented
input refusal. No other unrelated feature appeared.

## Validation — verbatim output

The following commands were actually run against the unchanged implementation. The prior `/cto` claims about
typecheck and B5a/B4a were independently re-derived, not taken from their older verdict files.

`npx vitest run tests/budget-b5b1 tests/budget-b5a tests/budget-b4a` — exit 0:

```text

 RUN  v4.1.12 /path/to/finhub


 Test Files  8 passed (8)
      Tests  202 passed (202)
   Start at  22:02:28
   Duration  699ms (transform 66ms, setup 0ms, import 129ms, tests 68ms, environment 0ms)

```

`npm run typecheck` — exit 0, tail (complete output):

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

`npm run lint` — exit 0, tail (complete output):

```text

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)

```

## Mutations — verbatim output

`node tests/budget-b5b1/mutate.mjs` — exit 0. Each mutation is applied separately to the external temporary copy, then reverted. A mutation counts as caught only when a named Vitest test fails, not when tooling fails to start. No mutants survived.

```text
Temporary-copy baseline: Tests  68 passed (68)
completion-exclusive: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > today's list includes ALL overdue items and refunds across plan years, even completed expenses
refund-reverses-completion: CAUGHT | FAIL  tests/budget-b5b1/pieces.test.ts > AC39 counted pinned pieces; §8 disappeared/outside totals > outside or missing refunds cannot satisfy AC38; dropping a counted pin lowers progress
refund-sums-debits: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > today's list includes ALL overdue items and refunds across plan years, even completed expenses
inflow-reversed: CAUGHT | FAIL  tests/budget-b5b1/pieces.test.ts > documented input refusals and currency policy (not new product ACs) > inflow cancellation stays exact even when intermediate sums exceed safe integers
current-month-already-due: CAUGHT | FAIL  tests/budget-b5b1/pieces.test.ts > AC39 counted pinned pieces; §8 disappeared/outside totals > excludedFromTotals pin contributes no progress, no w trakcie and no month membership
ignore-plan-year-in-due: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > today's list includes ALL overdue items and refunds across plan years, even completed expenses
all-payments-due: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > payment-only, refund-only and pin-only membership is a union, never duplicates
overdue-inclusive: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > payment-only, refund-only and pin-only membership is a union, never duplicates
refund-overdue-inclusive: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > payment-only, refund-only and pin-only membership is a union, never duplicates
completed-hides-refund-overdue: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > today's list includes ALL overdue items and refunds across plan years, even completed expenses
no-in-progress-status: CAUGHT | FAIL  tests/budget-b5b1/pieces.test.ts > AC39 counted pinned pieces; §8 disappeared/outside totals > a split extra and remainder belong to different items without counting the whole row
outside-totals-still-count: CAUGHT | FAIL  tests/budget-b5b1/pieces.test.ts > AC39 counted pinned pieces; §8 disappeared/outside totals > excludedFromTotals pin contributes no progress, no w trakcie and no month membership
vanished-part-falls-back-to-remainder: CAUGHT | FAIL  tests/budget-b5b1/pieces.test.ts > AC39 counted pinned pieces; §8 disappeared/outside totals > a missing transaction, vanished split part, and expired removed hold count nowhere
do-not-expand-splits: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > split part and remainder each bring their own item into the month list
ignore-part-identity: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > split part and remainder each bring their own item into the month list
no-stable-piece-sort: CAUGHT | FAIL  tests/budget-b5b1/pieces.test.ts > AC39 counted pinned pieces; §8 disappeared/outside totals > AC39 list is complete and stable under row, pin and split-embed reordering
sum-foreign-currencies: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > foreign pinned items remain listed but have null statuses and no false overdue membership
allow-duplicate-pins: CAUGHT | FAIL  tests/budget-b5b1/pieces.test.ts > documented input refusals and currency policy (not new product ACs) > two pins on one piece throw: same item
allow-kind-mismatch: CAUGHT | FAIL  tests/budget-b5b1/pieces.test.ts > documented input refusals and currency policy (not new product ACs) > pin naming a different kind than its item throws instead of miscounting
show-item-suggestion: CAUGHT | FAIL  tests/budget-b5b1/progress.test.ts > AC36 expense progress and first-match statuses (§4.5) > AC8 a wydatek suggestion is never shown or given a status
list-month-suggestions: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > AC8 suggestions stay absent for every membership route, both kinds and other plan years
ignore-planned-year: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > same month number of another plan year is NOT a payment or refund in the shown year
omit-refund-month-membership: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > payment-only, refund-only and pin-only membership is a union, never duplicates
omit-cross-year-pins: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > AC55 cross-year pins use resolved calendar year/month, not the item's year
pin-date-ignores-year: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > AC55 cross-year pins use resolved calendar year/month, not the item's year
omit-overdue-month-items: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > today's list includes ALL overdue items and refunds across plan years, even completed expenses
omit-refund-overdue-month-items: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > today's list includes ALL overdue items and refunds across plan years, even completed expenses
overdue-in-every-shown-month: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > same month number of another plan year is NOT a payment or refund in the shown year
current-month-ignores-year: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > today's list includes ALL overdue items and refunds across plan years, even completed expenses
statuses-as-of-viewed-month: CAUGHT | FAIL  tests/budget-b5b1/month.test.ts > AC55 month item list (§4.8) > a historical/future shown month never changes statuses evaluated as of today
floating-money-accumulation: CAUGHT | FAIL  tests/budget-b5b1/pieces.test.ts > documented input refusals and currency policy (not new product ACs) > inflow cancellation stays exact even when intermediate sums exceed safe integers
Mutations caught: 31/31
```

Does this step meet its criteria: yes.
