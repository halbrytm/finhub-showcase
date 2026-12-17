# #130 B5b part 2 — verifier report

Verified on `work/16-verify-b5b2` (based on `budget-db`), implementation merge `39ce98c`, 2026-10-24. Role: fresh verifier;
implementation was not changed. Only `tests/budget-b5b2/` was added.

## Criteria quoted from spec §5

> **AC4.** WHILE a plan is approved, the system shall show for every month the baseline planned expenses and inflows
> stored at approval, whatever is later edited, added, moved, deleted, re-sided or retired.

> **AC54.** WHILE the plan is approved, the month screen shall show the baseline's planned expenses and inflows for m.

> **AC55.** The month screen shall list items with a pinned piece in m, including items of another year's plan.

> **AC56.** The month screen shall render its figures within 1 s median of 10 opens in the production build, measured by
> the e2e timing method of `.ai/review/speed-measure-2026-10-14.md` [/cto confirms the method can run in CI].

§11 binds this task: B5b verifies session-client request counts and serial levels; E1 owns the production timing gate.
The original AC56 rendering target is **not testable here**: this step adds no screen and deploys nothing.
No production timing satisfaction is claimed.

## Per-criterion verdict

Test names below are in `loader.test.ts` unless `assembly.test.ts` is named.

| Criterion | Verdict for this step | Evidence |
|---|---|---|
| AC4 (read side) | satisfied | `AC4/AC54: all twelve frozen month baselines survive edits, additions, moves, deletion, re-siding and retirement`: independently calculated frozen totals for all twelve months, before and after changing current rows; current figures change independently. `assembly.test.ts`: `baseline source signs and frozen sides are summed without current identities, including negative resolved amounts`. |
| AC54 (data) | satisfied | Same baseline test and `AC4/AC54 pagination: 1001 baseline item sources are preserved and current suggestion amounts remain absent`; only the selected plan and month contribute. |
| AC55 | satisfied | `AC55: foreign-year item, every pinned month/year, DBIT and CRDT, with progress from stored payments/refunds`; next-year item appears solely through a month pin, progress includes prior-year and next-year pins. Also both large pagination/chunk tests. |
| AC56 (B5b §11 loader portion) | satisfied | Nine scenarios below assert exact real HTTP request counts and serial rounds. Conditional-level test also asserts the tables in each level, including parallel cleared/comment reads. |
| AC56 (original production rendering target) | not testable as written in this step | Deferred explicitly to E1 by §11; requires the screen and production measurement of ten opens. |
| §8 holds/disappearing and outside-totals pieces | satisfied for loader reads | `§8 holds, splits, flags and exclusions: exactly loadMonth rows, invisible holds out and progress drops outside totals`; `a pinned booked row becoming an own-transfer pair counts nowhere without losing its pin`. Pending hold counts; expired/paired holds are invisible; excluded and paired pieces contribute no progress while stored pins remain. Cleanup/carry writes are outside this step. |
| §8 no plan | satisfied | `§8 no plan: empty state, no figures, and exactly five parallel reads`; `draft: current stored amounts and no baseline, with empty id sets skipped`. |
| §8 mixed currencies | satisfied | `§8 counted non-PLN hides all figures/baseline; excluded foreign currency does not`: exact mixed-currencies object and null baseline; excluded EUR does not suppress PLN figures. |

## Independently measured requests

All reads use a real local Supabase member session through the server-client mock boundary used by `tests/speed-114/`.
Fetch forwards real responses, receives their bodies, then releases parallel batches together after a 30 ms window.
This counts dependencies without mistaking different endpoint latencies for serial dependencies. It does not measure
production latency. Authentication setup and the screen's membership gate are outside these counts.

| Scenario | Requests | Serial rounds |
|---|---:|---:|
| No plan | 5 | 1 |
| Empty draft | 9 | 2 |
| Approved, current rows edited, two current items, no month transactions | 14 | 3 |
| Item of next year's plan pinned in m, with pins across years | 15 | 3 |
| Three fresh/commented rows pinned to one item | 17 | 4 |
| 1,005 month rows; 101 pinned items; split pinned across item-ID chunks | 40 | 4 |
| One item with 1,001 pins, payments and refunds | 19 | 4 |
| 1,004 baseline sources and 1,002 current payments | 16 | 5 |
| A pinned booked transaction later paired | 16 | 4 |

The fifth round in the baseline scenario is permitted by the loader's documented full-page exception: both the
baseline stage and later payments stage require a second 1,000-row page. The normal stages remain bounded by four;
requests grow by 100-ID chunks and 1,000-row pages, not one call per item/transaction. The cross-chunk test asserts
one split remainder contributes 7 and the other chunk's part contributes 3, without duplicate transaction expansion.

## Adversarial checks

- Complete month read is compared with `loadMonth(m)` for pending, expired and paired holds, split rows, flags,
  excluded rows, own-transfer pairs and the 1,005-row scenario.
- A next-year item has 6,000 spent and 400 refunded from pins spanning three years; only 1,000 contributes to m.
- A pin on an expired hold contributes nothing; excluding a pending pinned hold lowers progress from 800 to 300.
- Pairing a pinned booked row drops its 700 progress to zero and preserves its pin.
- Retired nonzero category line and retired Drobne member retain their metadata/actuals without throwing.
- Descending embedded month order is sorted by month; eleven months and duplicate/missing months are refused.
- Empty ID sets cause no pin/flag/item-history calls. Invalid month keys are refused before network access.
- Current-month overdue payments/refunds appear; suggestions and unscheduled future items do not.
- Real aal1 household member and real aal2 nonmember receive no plan, figures, rows, categories or accounts.

Initial runs exposed fixture setup errors, not implementation failures: split requests lacked member claims; the
own-transfer fixture needed separate accounts, a configured pairing window and one transaction for pair+members.
These setup paths were corrected without weakening any assertion or removing any test. The final focused suite passes.

## Mutations

`node tests/budget-b5b2/mutate.mjs` changes only temporary source copies outside the repository. The copy's unmutated
baseline passes all twenty tests. Twelve deliberate defects are each caught by a named test; output is reproduced below.

## Scope and limitations

The implementation diff contains only `src/lib/budget/month.ts` and `src/lib/budget/assemble.ts`. No unrequested
feature, screen, write path, dependency, migration or pure-function change was found. Sparse-line refusal and the
inherited account-row cap refusal implement the brief's requirement to avoid silent partial reads.

Every focused scenario restores every public table from a pre-test snapshot, removes its invented auth users and
memberships, and closes SQL connections. The final local reset and counts are recorded below. No bank API, real data
path, credential directory, deployment, commit or push was used.

## Validation environment

The initial `npm run check` used a stale local schema: querying `pg_trigger` returned zero
`budget_category_needs_placement` triggers, while the checked-in migration declares three.
It reported 23 failures (3 files); this is recorded as an environment finding, not loader evidence.
I replayed the migration chain with `npm run db:reset` (exit 0), confirmed all three triggers exist,
then repeated the external-copy baseline, all twelve mutations, the focused suite and the full check.
The output below is from that current-schema verification.

The wrapper-only variables `FINHUB_CTO_VENDOR`, `FINHUB_VERIFIER_VENDOR` and
`FINHUB_ALLOW_SAME_MODEL_ROLES` were unset for `npm run check`, avoiding leakage into the wrapper's own routing tests.

## Verbatim focused test output

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/budget-b5b2 --reporter=verbose


 RUN  v4.1.12 /Users/second/finhub

{"scenario":"no-plan","requests":5,"rounds":1,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":1}}
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > §8 no plan: empty state, no figures, and exactly five parallel reads 93ms
{"scenario":"draft-empty","requests":9,"rounds":2,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":1,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1}}
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > draft: current stored amounts and no baseline, with empty id sets skipped 145ms
{"scenario":"approved-edited","requests":14,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_baseline":1,"budget_pins":1,"budget_item_payments":1,"budget_item_refunds":1}}
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > AC4/AC54: all twelve frozen month baselines survive edits, additions, moves, deletion, re-siding and retirement 1560ms
{"scenario":"foreign-year-pins","requests":15,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_pins":2,"budget_one_offs":1,"budget_item_payments":1,"budget_item_refunds":1}}
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > AC55: foreign-year item, every pinned month/year, DBIT and CRDT, with progress from stored payments/refunds 276ms
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > §8 holds, splits, flags and exclusions: exactly loadMonth rows, invisible holds out and progress drops outside totals 114ms
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > §8 counted non-PLN hides all figures/baseline; excluded foreign currency does not 76ms
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > retired category line and retired Drobne member are assembled from month categories 70ms
{"scenario":"conditional-second-level","requests":17,"rounds":4,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"member_profiles":1,"transaction_cleared":1,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_pins":2,"budget_one_offs":1,"budget_item_payments":1,"budget_item_refunds":1}}
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > AC56 conditional second level: cleared ids and comment authors stay parallel, never per row 208ms
{"scenario":"1005-transactions-101-items-cross-chunk-split","requests":40,"rounds":4,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":4,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_pins":13,"budget_one_offs":11,"budget_item_payments":2,"budget_item_refunds":2}}
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > AC55/AC56: 1005 month transactions, 101 pinned items, a split crossing 100-id item chunks; complete and deduplicated 551ms
{"scenario":"1001-progress-rows","requests":19,"rounds":4,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":3,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_pins":3,"budget_one_offs":1,"budget_item_payments":2,"budget_item_refunds":2}}
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > AC55: 1001 pins/payments/refunds on one item are paged beyond the PostgREST cap 427ms
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > RLS: aal1-member receives no household data or figures 80ms
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > RLS: aal2-nonmember receives no household data or figures 75ms
{"scenario":"1004-baseline-sources","requests":16,"rounds":5,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_baseline":2,"budget_pins":1,"budget_item_payments":2,"budget_item_refunds":1}}
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > AC4/AC54 pagination: 1001 baseline item sources are preserved and current suggestion amounts remain absent 314ms
{"scenario":"paired-booked-pin","requests":16,"rounds":4,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"transaction_pairs":1,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_pins":2,"budget_one_offs":1,"budget_item_payments":1,"budget_item_refunds":1}}
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > a pinned booked row becoming an own-transfer pair counts nowhere without losing its pin 290ms
 ✓ tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > invalid month is refused before any session request 79ms
 ✓ tests/budget-b5b2/assembly.test.ts > #130 pure row assembly boundaries > out-of-order embedded months are selected by month number; inputs stay unchanged 2ms
 ✓ tests/budget-b5b2/assembly.test.ts > #130 pure row assembly boundaries > fewer than twelve stored months is refused instead of showing a partial plan 0ms
 ✓ tests/budget-b5b2/assembly.test.ts > #130 pure row assembly boundaries > twelve rows with a duplicate month and a missing month is refused 0ms
 ✓ tests/budget-b5b2/assembly.test.ts > #130 pure row assembly boundaries > baseline source signs and frozen sides are summed without current identities, including negative resolved amounts 0ms
 ✓ tests/budget-b5b2/assembly.test.ts > #130 pure row assembly boundaries > current month lists overdue payments and refunds, excludes suggestions and unscheduled future items 0ms

 Test Files  2 passed (2)
      Tests  20 passed (20)
   Start at  12:15:38
   Duration  5.70s (transform 62ms, setup 0ms, import 104ms, tests 5.49s, environment 0ms)

```

## Verbatim mutation output

```text
External-copy baseline: Tests  20 passed (20)
baseline-from-current: CAUGHT | FAIL  tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > AC4/AC54: all twelve frozen month baselines survive edits, additions, moves, deletion, re-siding and retirement
AssertionError: expected { plannedExpensesMinor: +0, …(1) } to deeply equal { plannedExpensesMinor: 39995, …(1) }
baseline-refunds-added: CAUGHT | FAIL  tests/budget-b5b2/assembly.test.ts > #130 pure row assembly boundaries > baseline source signs and frozen sides are summed without current identities, including negative resolved amounts
AssertionError: expected { plannedExpensesMinor: 1540, …(1) } to deeply equal { plannedExpensesMinor: 1060, …(1) }
baseline-on-mixed-currency: CAUGHT | FAIL  tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > §8 counted non-PLN hides all figures/baseline; excluded foreign currency does not
AssertionError: expected { plannedExpensesMinor: 40012, …(1) } to be null
foreign-items-omitted: CAUGHT | FAIL  tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > AC55: foreign-year item, every pinned month/year, DBIT and CRDT, with progress from stored payments/refunds
AssertionError: expected 2 to be 3 // Object.is equality
only-month-progress: CAUGHT | FAIL  tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > AC55: foreign-year item, every pinned month/year, DBIT and CRDT, with progress from stored payments/refunds
AssertionError: expected { Object (planYear, item, ...) } to match object { planYear: 2027, …(5) }
expired-holds-in-progress: CAUGHT | FAIL  tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > §8 holds, splits, flags and exclusions: exactly loadMonth rows, invisible holds out and progress drops outside totals
AssertionError: expected { kind: 'wydatek', …(4) } to match object { spentMinor: 800 }
page-cap-silently-accepted: CAUGHT | FAIL  tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > AC55: 1001 pins/payments/refunds on one item are paged beyond the PostgREST cap
AssertionError: expected 3 to be 4 // Object.is equality
N-plus-one-id-queries: CAUGHT | FAIL  tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > AC56 conditional second level: cleared ids and comment authors stay parallel, never per row
AssertionError: expected [ …(21) ] to have a length of 17 but got 21
deduplication-removed: CAUGHT | FAIL  tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > AC55/AC56: 1005 month transactions, 101 pinned items, a split crossing 100-id item chunks; complete and deduplicated
Error: budget: piece c9268c1e-6bda-45e6-a5fa-41dc35bf462c is among the rows twice
retired-categories-omitted: CAUGHT | FAIL  tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > retired category line and retired Drobne member are assembled from month categories
Error: budget: category 17da079a-1e1f-4155-898b-d2b854be9bd6 is unknown
embedded-month-order-trusted: CAUGHT | FAIL  tests/budget-b5b2/assembly.test.ts > #130 pure row assembly boundaries > out-of-order embedded months are selected by month number; inputs stay unchanged
Error: budget: a stored line must have January through December
draft-shown-as-no-plan: CAUGHT | FAIL  tests/budget-b5b2/loader.test.ts > #130 B5b2 month loader acceptance through real session HTTP > draft: current stored amounts and no baseline, with empty id sets skipped
AssertionError: expected 'no-plan' to be 'draft' // Object.is equality
Mutations caught: 12/12
```

## Full check result

Current-schema command (exit **1**):

```sh
env -u FINHUB_CTO_VENDOR -u FINHUB_VERIFIER_VENDOR -u FINHUB_ALLOW_SAME_MODEL_ROLES npm run check
```

Typecheck passed. Lint passed with the existing `tests/split-s2/figures.test.ts:156` unused-variable warning.
The suite reported **6 failed, 3940 passed, 1 skipped (3947)** across **3 failed, 234 passed files (237)**.
No failure is in this step's tests. These are precisely the failures identified in the brief:

- `tests/budget-b1/budget-b1-http-concurrency.test.ts:66`: `budget_category_sides member` and
  `budget_drobne_members member` expected 201, received 400 (BU062).
- `tests/budget-b1/budget-b1-races.test.ts:53`: Drobne-first race expected `committed, BU003`,
  received `BU062, committed`.
- `tests/speed-114/outputs.test.ts:95`: expected no new IDs, received one.
- `tests/speed-114/outputs.test.ts:199`: expected changedCount 0, received 2.
- `tests/speed-114/outputs.test.ts:221`: expected two filtered rows, received three.

The speed output file does not import the budget loader. These existing failures remain unresolved;
the full check is **not green**. No tests outside this step were changed.

### Verbatim check tail (last 100 lines)

```text
+ Received

- 201
+ 400

 ❯ tests/budget-b1/budget-b1-http-concurrency.test.ts:66:63
     64|       // so its deferred mandatory-payment refusal is expected rather …
     65|       if(table === "budget_items") expect(create.data.code).toBe("BU00…
     66|       else {expect(create.status,JSON.stringify(create.data)).toBe(201…
       |                                                               ^
     67|     } else {
     68|       expect(create.data.code,JSON.stringify(create.data)).toBe("42501…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/6]⎯

 FAIL  tests/budget-b1/budget-b1-races.test.ts > B1 concurrent writes — actual two-session lock contention > exactly one of category line and Drobne survives (Drobne first)
AssertionError: expected [ 'BU062', 'committed' ] to deeply equal [ 'committed', 'BU003' ]

- Expected
+ Received

  [
+   "BU062",
    "committed",
-   "BU003",
  ]

 ❯ tests/budget-b1/budget-b1-races.test.ts:53:27


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/6]⎯

 FAIL  tests/speed-114/outputs.test.ts > #114 AC4 — Home's open_app dependency and preserved new rule > uses the returned opening baseline: fresh rows appear once, then clear at the next later successful sync
AssertionError: expected [ Array(1) ] to deeply equal []

- Expected
+ Received

- []
+ [
+   "202ed6a2-4e82-4d22-a010-75619b7366fb",
+ ]

 ❯ tests/speed-114/outputs.test.ts:95:32
     93|     await sql`update public.bank_connections set last_successful_sync_…
     94|     const second = await loadHome();
     95|     expect(second.data.newIds).toEqual([]);
       |                                ^
     96|     expect(second.recent.map((row) => row.id).sort()).toEqual([old, fr…
     97|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/6]⎯

 FAIL  tests/speed-114/outputs.test.ts > #114 AC1 — manual histories and independent expected figures > Miesiąc keeps fixed income/expense/refund arithmetic in both an open and closed month, and the previous month stays separate
AssertionError: expected 2 to be +0 // Object.is equality

- Expected
+ Received

- 0
+ 2

 ❯ tests/speed-114/outputs.test.ts:199:33
    197|     const closedView = buildMiesiac(closed, selected, new Date());
    198|     expect(closed.closed).toBe(true);
    199|     expect(closed.changedCount).toBe(0);
       |                                 ^
    200|     expect(closed.month.rows).toEqual(open.month.rows);
    201|     expect(closed.previous.rows).toEqual(open.previous.rows);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/6]⎯

 FAIL  tests/speed-114/outputs.test.ts > #114 AC1 — manual histories and independent expected figures > changed/gap filters cannot leak new ids from broader cleared lookups or share clears across members
AssertionError: expected [ …(3) ] to deeply equal [ …(2) ]

- Expected
+ Received

  [
    "a0b2d566-6558-471d-9475-c663e649e236",
    "56910c43-7cc1-45e9-af43-a29acf271e23",
+   "3caa58d9-4b33-4895-8f89-e191401aa470",
  ]

 ❯ tests/speed-114/outputs.test.ts:221:48
    219|     await sql`insert into public.transaction_cleared (user_id, transac…
    220|     const filtered = await loadMonth(previous, { changedAfterClose: tr…
    221|     expect(filtered.rows.map((row) => row.id)).toEqual([cleared, kept]…
       |                                                ^
    222|     expect(filtered.newIds).toEqual([kept]);
    223|     expect(filtered.newIds).not.toContain(outside);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[6/6]⎯


 Test Files  3 failed | 234 passed (237)
      Tests  6 failed | 3940 passed | 1 skipped (3947)
   Start at  12:16:03
   Duration  210.45s (transform 1.52s, setup 0ms, import 5.20s, tests 192.82s, environment 8ms)

```

## Cleanup

Final `npm run db:reset` exited **0**, replaying the checked-in migration chain. Tail:

```text
Applying migration 20261014100000_list_search.sql...
Applying migration 20261023100000_budget_plans.sql...
Applying migration 20261024100000_budget_pins.sql...
Applying migration 20261024110000_budget_approval.sql...
Applying migration 20261024120000_budget_pin_carries.sql...
Applying migration 20261024130000_budget_create.sql...
Applying migration 20261024140000_budget_edits.sql...
Restarting containers...
Finished supabase db reset on branch work/16-verify-b5b2.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

Final counts from the local Docker database (`psql -v ON_ERROR_STOP=1`):

```text
 users | members | connections | accounts | transactions | plans | items | pins | flags | baseline | activity 
-------+---------+-------------+----------+--------------+-------+-------+------+-------+----------+----------
     0 |       0 |           0 |        0 |            0 |     0 |     0 |    0 |     0 |        0 |        0
(1 row)

```

The database is empty of household/budget data and test users. Only seeded lookup/settings rows remain.

Does this step meet its criteria? **Yes.**
