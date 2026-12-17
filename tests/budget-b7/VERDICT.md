# Budżet B7 (#165) — independent verification, 2026-10-28

Scope: `verify/budget-b7` at `d75a6f8`; read the spec, cloud decisions and merge diff independently.
Implementation was not changed. No dependency added, no commit, no real financial records or bank API accessed.

## Findings

1. **The merged E1 screen-data adapter still counts refunds by month number, ignoring their year (AC30a, D-2, D-3).**
   `src/lib/budget/screen.ts:301,314,324–325,337–352` contains the old year/month assumptions instead of
   consuming `refund-year.ts`. This is data/formatting code already used by E1, not a request to build another screen.
   Three ordinary-value assertions fail in `screen-refunds.test.ts`:
   - `AC30a E1 item-month figure in Y excludes a same-month-number refund in Y+1`: a 100 zł payment in June Y,
     refunded 30 zł in June Y+1, is shown as „w czerwcu −70” instead of −100.
   - `AC30a/§4.10 E1 prior-year item shows its planned refund this month, not a zero pinned figure`: the planned
     30 zł refund is replaced by „z −100”, while the left label says zero was pinned in the month.
   - `D-3 E1 overdue refund figure excludes future-year refunds even if the month number is earlier`: 10 zł due
     in May Y plus 90 zł not due until May Y+1 is shown in June Y as „+100 zł” overdue, instead of +10 zł.

2. **Overdue cross-year refunds disappear from the current month (§4.8, D-3 integration).**
   `src/lib/budget/month.ts:141–147` selects previous-plan items only if a refund falls in the displayed month.
   An expense paid in full last year, with a refund due last month and no pin this month, is omitted entirely.
   Pure `itemView` correctly says `zrealizowana` and `refundOverdue: true`; the loader never supplies the item.
   Preserved failure: `loader.test.ts` → `§4.8/D-3 current month still lists an overdue prior-year refund after its planned month`.

3. **Cross-plan refunds break B4b's readable-state money bound (AC30a).**
   `check_budget_plan_total()` (`20261024140000_budget_edits.sql:1303–1367`) bounds each source plan separately.
   B7 now sums refunds from Y−1 with Y, without extending that protection. An authenticated member can write
   nine next-year January refunds of 999999999999999 grosze in Y−1 and a January line of −999999999999999
   grosze in Y. Each plan passes all deferred constraints. January's expenses then overflow the safe integer
   range and `budgetMonthView` throws instead of returning the month's figure. The fixture includes a
   789-grosz payment in Y; the resulting sum is −9999999999999201. No rounding or silent corruption occurs;
   the problem is an accepted end state that cannot be read.
   Preserved failure: `db.test.ts` → `AC30a/B4b committed member amounts remain readable when refunds are combined across plans`.

## Per-criterion verdicts

Test paths below are relative to `tests/budget-b7/`.

| Criterion | Verdict | Evidence (test names) |
|---|---|---|
| AC30 amended | **Satisfied** | `db.test.ts`: `AC30 RPC rejects zero/negative amounts and out-of-range months/years atomically`; both `D-1 … negative/Y+2 offsets reject…` tests; existing B1 insert/update amount/month matrix retained. |
| AC30a | **Not satisfied** | Normal figures pass `refund-year.test.ts`: `AC30a every calendar-year grid figure excludes next-year refunds and counts them once next year`; real month/baseline reads pass `loader.test.ts`: `AC30a draft and approved months subtract prior-year refunds once; baseline stays final`. The existing E1 adapter fails ordinary-value year placement (finding 1); the boundary-money assertion in finding 3 also fails. No-plan listing/progress is supplied (see §4.10); `view` remains null, so this check proves the item data, not a no-plan aggregate expense figure. |
| AC30b | **Satisfied** | `db.test.ts`: `AC30b/D-2 baseline matches refundYear across both years, excludes suggestions and is final after edits/deletion`; real HTTP loader baseline test above. Approval order is Y+1 then Y; copied names, kind, side and category are asserted. |
| AC30c | **Satisfied** | `db.test.ts`: `AC30c create and expense-to-inflow save discard supplied refunds, including next-year rows`; `loader.test.ts`: `AC30/30c action saves cross-year refunds, then drops them on an inflow save; invalid year does not write`. |
| §4.10 picker and no-plan list | **Satisfied** | `loader.test.ts`: `§4.10 E3 loadPickerItems offers current/next and only previous expenses with a refund this year`; `§4.10 no-plan month lists exactly previous-year refund items and keeps all progress; 10 reads/3 levels`. Tests use the actual merged E3 loader; current-year suggestions remain separately identifiable. |
| D-1 database enforcement, every writer | **Satisfied** | Both `D-1 member/postgres…` tests cover insert/update offsets −32768, −1, 2, 32767; January/December in both allowed years and duplicates accepted. Inflow inserts and reassignment rejected. RLS test confirms anon/service_role/outsider/aal1 cannot insert. |
| D-2 single year rule; SQL agrees | **Not satisfied** | `refund-year.test.ts`: `D-2 resolved year: omitted and zero stay in Y, one reaches Y+1; invalid offsets reject`; SQL baseline values tested against the independent expected year mapping. The helper, SQL baseline, pure month/grid/items, month loader and merged E3 wrapper agree; prefill copies the offset. But E1's existing `screen.ts` still derives refund membership and due months from the item year/month number itself. Three failing adapter assertions demonstrate that the promised single rule is not used by every figure. |
| D-3 complete progress and overdue as of today | **Not satisfied end-to-end** | `refund-year.test.ts`: `D-3 progress keeps every refund; overdue changes at the month boundary in the resolved year` passes (future January not overdue in December or January, overdue in February). The current-month loader omits an overdue prior-year item (finding 2); E1's adapter also includes future refunds in the overdue amount (finding 1). |
| D-4 absent previous plan/items | **Satisfied** | Three `db.test.ts` tests: `D-4 approval succeeds with no-previous-plan / no-refunds / same-year-only and stores no foreign refunds`. |

## Regression and adversarial coverage

- Migration compatibility: `migration.test.ts` reconstructs the pre-B7 schema in a rolled-back transaction from
  the actual preceding function definitions, seeds an invented approved 2026 plan (all refunds in 2026), and
  applies the actual forward migration. All original refund columns, every frozen baseline column, twelve-month
  grid/month/net/cumulative figures and progress are unchanged; `year_offset` becomes 0. No production import read.
- Full migration chain applied from zero with `npm run db:reset` (local only), including B7.
- B4b line recomputation is unchanged by the implementation diff. Existing persisted-refund tests cover Y−1
  reach-back, half-up rounding, hand-edited months and Y+1's own delay; the budget regression suite is rerun.
- AC48: `AC48 suggestions shift both refund years one year on without mutating the source` and
  `AC48 stored yearOffset survives readItems → prefill → create RPC → readItems` pass. Suggestions do not count
  in the grid or leak from the previous year into approval's baseline.
- RLS: the refund table's four policies were listed from `pg_policies`; each has the membership predicate.
  New-column reads/inserts and changed RPCs are tested as member/aal1/outsider/anon/service_role. Changed
  invoker RPCs and private definer trigger functions retain their original execute grants and empty search path.
- Activity log: `AC42 year-offset changes log the member, old/new values, insert and delete` passes.
- Calendar boundaries, duplicate months, both allowed years, rejected updates, RPC atomicity, both household
  members, and deletion/editing after final approval are covered. No browser tests added: these are data contracts.

## Loader call-count measurement

The existing B5b tests still hold for their fixtures (no previous-year plan): no plan 5 requests / 1 level;
empty draft 9/2; conditional transaction metadata 17/4; 1005 transactions/101 items 40/4;
1001 progress rows 19/4; 1004 baseline sources 16/5. Those are new observed test outputs, not adopted figures.

B7 necessarily changes the path when a previous-year plan exists. The tests measure real local HTTP batches:

| Fixture (one previous-year expense, no current-month transactions) | Requests / serial levels |
|---|---|
| No Y plan, refund in displayed month | 10 / 3 |
| No Y plan, no refund in displayed month | 6 / 2 |
| Draft Y plan, refund in displayed month | 14 / 3 |
| Approved Y plan, refund in displayed month | 15 / 3 |

These are request/round assertions, not a claim about production wall-clock latency.

## Changed existing tests

No supplied list of old-bound failures was present in either brief. Independently, the entire original budget
suite was green: 47 files, 1129 tests. None actually rejected a refund encoded with `yearOffset: 1` — the new
field was simply absent from those fixtures. No failure was deleted or weakened. Three tests were strengthened:

1. `tests/budget-b1/budget-b1-db.test.ts`, `accepts 1 and 12, positive 1 and 15-digit amounts, duplicate months`:
   add acceptance of offsets 1 in January and December and update to offset 1. Month 13 remains correctly rejected:
   the month stays 1–12 and the year is a separate offset.
2. `tests/budget-b4a/prefill.test.ts`, `AC48 copies every item…`: give a refund `yearOffset: 1` so equality and
   non-aliasing now cover it.
3. `tests/budget-b4b2/edits.test.ts`, `empty payments on insert/update…`: switching to inflow supplies a
   next-year refund instead of an empty array; saving must still succeed and store none (AC30c).

During new-test authoring, one reassignment probe expected BU007 for a member changing `item_id`; B1's pinned-field
rule instead correctly refuses it with 42501. The test now requires that precise refusal for the member and BU007
for postgres. This was a mistaken test expectation, not an implementation finding.

## Mutations

`node tests/budget-b7/mutate.mjs` changes only an external temporary source tree and a disposable local,
schema-only database `budget_b7_copy` (no household/auth data copied). Both are removed in `finally`.
Passing probes have their own clean-copy baseline; the preserved genuine failures are not used to count kills.
The mutation harness's initial clone needed pg_trgm/unaccent/pgcrypto/uuid-ossp and the referenced private schema;
those setup errors were corrected and are not counted as kills.

| Criterion | Mutation | Test caught it |
|---|---|---|
| AC30 | Accept year offset 2 | D-1 member bounds |
| AC30a | Ignore offset, count next-year refund in original year | AC30a calendar-year grid |
| AC30b | Drop previous-year items from baseline | AC30b/D-2 baseline |
| AC30c | Save supplied refunds on an inflow | AC30c successful-save assertion |
| §4.10 no-plan | Stop immediately when current plan absent | §4.10 no-plan month |
| §4.10 picker | Drop previous-year eligibility in merged E3 loader | §4.10 E3 loadPickerItems |
| D-1 | Disable the refund guard trigger | D-1 postgres inflow refusal |
| D-2 | Add an extra year to resolved year | D-2 resolved year |
| D-3 | Date overdue refunds in the item's year instead of resolved year | D-3 overdue boundary |
| D-4 | Fail approval when previous plan absent | D-4 no-previous-plan |
| AC48 regression | Drop offset while copying suggestions | AC48 suggestions |

All 11 mutations caught. No implementation file in the repository was mutated.

## Unrequested work

No unrequested product functionality found in the implementation/merge diff. Exporting `readItems` and the
amount-row assembly refactor support the required offset propagation. E3's separate suggestions were explicitly
preserved by the merge brief. Two unrelated untracked briefs (`.ai/review/budget-e2.impl.md` and
`.ai/review/budget-e4.impl.md`) appeared during verification; left untouched and not attributed to B7.

## Verbatim evidence


### Original budget suite, before verifier additions

```text
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  47 passed (47)
      Tests  1129 passed (1129)
   Start at  10:50:06
   Duration  55.25s (transform 419ms, setup 0ms, import 1.37s, tests 50.98s, environment 2ms)
```

### Full migration-chain reset, exit 0

```text
Applying migration 20261023100000_budget_plans.sql...
Applying migration 20261024100000_budget_pins.sql...
Applying migration 20261024110000_budget_approval.sql...
Applying migration 20261024120000_budget_pin_carries.sql...
Applying migration 20261024130000_budget_create.sql...
Applying migration 20261024140000_budget_edits.sql...
Applying migration 20261025100000_pairs_pending_holds.sql...
Applying migration 20261025110000_push_notifications.sql...
Applying migration 20261025120000_transactions_imported_data_guard.sql...
Applying migration 20261025130000_categories_counts_in_totals.sql...
Applying migration 20261025140000_pairs_outside_totals.sql...
Applying migration 20261025150000_notification_settings_mine.sql...
Applying migration 20261025160000_notify_checks_schedule.sql...
Applying migration 20261025170000_notify_checks_checklist_reads.sql...
Applying migration 20261025180000_notify_large_spend_since.sql...
Applying migration 20261027120000_merchant_retro.sql...
Applying migration 20261027130000_budget_refunds_next_year.sql...
Restarting containers...
Finished supabase db reset on branch verify/budget-b7.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

### Final new-path HTTP measurements

```text
{"scenario":"B7-no-plan-refund","requests":10,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_item_refunds":2,"budget_pins":1,"budget_item_payments":1}}
{"scenario":"B7-no-plan-no-refund-this-month","requests":6,"rounds":2,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":1,"budget_item_refunds":1}}
{"scenario":"B7-draft-refund","requests":14,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_item_refunds":2,"budget_pins":1,"budget_item_payments":1}}
{"scenario":"B7-approved-refund","requests":15,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_baseline":1,"budget_item_refunds":2,"budget_pins":1,"budget_item_payments":1}}
```

### npm run check — typecheck and lint output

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
```

### npm run check — final tail, exit 1

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 5 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b7/db.test.ts > B7 stored refund criteria > AC30a/B4b committed member amounts remain readable when refunds are combined across plans
AssertionError: A legal member-written state must be readable, not crash on adding prior-year refunds: expected [Function] to not throw an error but 'Error: budget: a sum of grosze is out…' was thrown

- Expected:
undefined

+ Received:
"Error: budget: a sum of grosze is outside the safe integer range, got -9999999999999201"

 ❯ tests/budget-b7/db.test.ts:104:171

 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/5]⎯

 FAIL  tests/budget-b7/loader.test.ts > B7 refund reads through member HTTP > §4.8/D-3 current month still lists an overdue prior-year refund after its planned month
AssertionError: §4.8: current month includes overdue refunds, not just refunds scheduled this month: expected undefined to match object { status: 'zrealizowana', …(1) }

- Expected:
{
  "refundOverdue": true,
  "status": "zrealizowana",
}

+ Received:
undefined

 ❯ tests/budget-b7/loader.test.ts:47:136
     45|     await pin(sql,paid,f.id);
     46|     const data=await loadBudgetMonth(current);
     47|     expect(data.items.find(i=>i.item.id===f.id),'§4.8: current month i…
       |                                                                                                                                        ^
     48|   });
     49|   it('AC30a draft and approved months subtract prior-year refunds once…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/5]⎯

 FAIL  tests/budget-b7/screen-refunds.test.ts > AC30a E1 item-month figure in Y excludes a same-month-number refund in Y+1
AssertionError: expected 'w czerwcu −70' to contain '−100'

Expected: "−100"
Received: "w czerwcu −70"

 ❯ tests/budget-b7/screen-refunds.test.ts:16:41
     14|   const i=fixture();i.refunds=[{item_id:'invented-trip',month:6,amount…
     15|   const screen=buildBudgetScreen(data(i),plans,new Map());
     16|   expect(clean(screen.items[0]!.right)).toContain('−100');
       |                                         ^
     17| });
     18| it('AC30a/§4.10 E1 prior-year item shows its planned refund this month…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/5]⎯

 FAIL  tests/budget-b7/screen-refunds.test.ts > AC30a/§4.10 E1 prior-year item shows its planned refund this month, not a zero pinned figure
AssertionError: expected 'z −100' to contain '+30'

Expected: "+30"
Received: "z −100"

 ❯ tests/budget-b7/screen-refunds.test.ts:23:41
     21|   const screen=buildBudgetScreen(data(i),plans,new Map());
     22|   expect(screen.items).toHaveLength(1);
     23|   expect(clean(screen.items[0]!.right)).toContain('+30');
       |                                         ^
     24| });
     25| it('D-3 E1 overdue refund figure excludes future-year refunds even if …

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/5]⎯

 FAIL  tests/budget-b7/screen-refunds.test.ts > D-3 E1 overdue refund figure excludes future-year refunds even if the month number is earlier
AssertionError: expected '+100 zł' to be '+10 zł' // Object.is equality

Expected: "+10 zł"
Received: "+100 zł"

 ❯ tests/budget-b7/screen-refunds.test.ts:32:43
     30|   const screen=buildBudgetScreen(data(i),plans,new Map());
     31|   expect(screen.overdue).toHaveLength(1);
     32|   expect(clean(screen.overdue[0]!.right)).toBe('+10 zł');
       |                                           ^
     33| });
     34|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/5]⎯


 Test Files  3 failed | 319 passed (322)
      Tests  5 failed | 5491 passed | 1 skipped (5497)
   Start at  11:09:37
   Duration  514.45s (transform 2.21s, setup 0ms, import 7.87s, tests 486.90s, environment 12ms)
```

### Final mutation run, exit 0

```text
DB-copy baseline: 10 passed
AC30 allow year Y+2: CAUGHT | FAIL  tests/budget-b7/db.test.ts > B7 stored refund criteria > D-1 member: negative/Y+2 offsets reject on insert and update; both allowed years and duplicate months persist
AC30b omit previous-year baseline: CAUGHT | FAIL  tests/budget-b7/db.test.ts > B7 stored refund criteria > AC30b/D-2 baseline matches refundYear across both years, excludes suggestions and is final after edits/deletion
AC30c keep refunds on inflow: CAUGHT | FAIL  tests/budget-b7/db.test.ts > B7 stored refund criteria > AC30c create and expense-to-inflow save discard supplied refunds, including next-year rows
D-1 allow inflow refund insert: CAUGHT | FAIL  tests/budget-b7/db.test.ts > B7 stored refund criteria > D-1 postgres: negative/Y+2 offsets reject on insert and update; both allowed years and duplicate months persist
D-4 fail if previous plan missing: CAUGHT | FAIL  tests/budget-b7/db.test.ts > B7 stored refund criteria > D-4 approval succeeds with no-previous-plan and stores no foreign refunds
Source-copy baseline: 4 passed
AC30a count Y+1 refund in Y: CAUGHT | FAIL  tests/budget-b7/refund-year.test.ts > B7 pure refund-year criteria > AC30a every calendar-year grid figure excludes next-year refunds and counts them once next year
D-2 wrong resolved year: CAUGHT | FAIL  tests/budget-b7/refund-year.test.ts > B7 pure refund-year criteria > D-2 resolved year: omitted and zero stay in Y, one reaches Y+1; invalid offsets reject
D-3 overdue ignores refund year: CAUGHT | FAIL  tests/budget-b7/refund-year.test.ts > B7 pure refund-year criteria > D-3 progress keeps every refund; overdue changes at the month boundary in the resolved year
AC48 suggestions drop year offset: CAUGHT | FAIL  tests/budget-b7/refund-year.test.ts > B7 pure refund-year criteria > AC48 suggestions shift both refund years one year on without mutating the source
§4.10 no-plan loses refunds: CAUGHT | FAIL  tests/budget-b7/loader.test.ts > B7 refund reads through member HTTP > §4.10 no-plan month lists exactly previous-year refund items and keeps all progress; 10 reads/3 levels
§4.10 E3 drops previous-year refund: CAUGHT | FAIL  tests/budget-b7/loader.test.ts > B7 refund reads through member HTTP > §4.10 E3 loadPickerItems offers current/next and only previous expenses with a refund this year
Mutations caught: 11/11
```

## Cleanup

SQL and migration probes roll back. HTTP fixture files restore `snapshotPublic` and explicitly remove invented users.
The complete pre-existing suite left 866 activity-log entries; after all verification I ran a final local
`npm run db:reset` (exit 0). The database is now in its clean migration-only state: no transactions, plans,
refunds, activity entries or auth users. Only the three migration-seeded `manual_items` definitions and the
`pairing_settings` singleton remain; no balances or amounts were seeded. The mutation database was dropped.

### Final cleanup counts (counts only; no row contents)

```text
{
  "nonemptyPublicTables": [
    {
      "table": "manual_items",
      "rows": 3
    },
    {
      "table": "pairing_settings",
      "rows": 1
    }
  ],
  "authUsers": 0,
  "mutationDatabases": 0
}
```

Only `tests/` files were changed by this verifier; no commit was made.

Does this step meet its criteria? **No.**


## Round 2 — independent re-verification, 2026-10-28

Verified implementation commit `00add18`, on `559727e` (the latter adds only the two round-2 briefs).
Read `git diff 0ea3353 00add18`, the original spec/decisions and preserved tests. Only `tests/` changed;
no implementation repair, dependency, commit, production access, real financial fixture or bank request.

### Per finding

| Round-1 finding | Round-2 verdict | Evidence |
|---|---|---|
| 1. E1 adapter ignores refund year | **Fixed.** | All three preserved `screen-refunds.test.ts` assertions now pass: `AC30a E1 item-month figure in Y excludes a same-month-number refund in Y+1`; `AC30a/§4.10 E1 prior-year item shows its planned refund this month, not a zero pinned figure`; `D-3 E1 overdue refund figure excludes future-year refunds even if the month number is earlier`. |
| 2. Overdue previous-plan refund omitted | **Not fixed completely.** | Preserved `loader.test.ts` → `§4.8/D-3 current month still lists an overdue prior-year refund after its planned month` passes for an offset-1 refund due earlier this year. New `§4.8/D-3 current month lists an unpaid offset-0 refund from Y−1 even without a pin this month` fails: the item is `undefined`, rather than completed with `refundOverdue: true`. |
| 3. Accepted cross-plan state cannot be read | **Fixed in the requested boundary/write probes.** | `db.test.ts` → both `AC30a/B4b … cross-plan state is refused or committed amounts remain readable` cases; all three `previous-plan … write cannot overflow an existing next plan` cases; both `budget_create_plan with previous next-year refunds: bound + …` cases; and `I12 refund constraint trigger covers offset-only updates, stays deferred and member-only` pass. |

**Remaining failure, precisely:** `src/lib/budget/month.ts:150–151` requires an overdue refund's resolved
year to equal the displayed year. A previous-plan expense paid in full in December Y−1, with a
3,000-grosz refund due that December (`year_offset = 0`) and no pin in the current month, is therefore
never supplied to progress/status assembly. It remains unpaid and overdue today. §4.8 explicitly lists
overdue items **and refunds** on the current month; D-3 evaluates overdue against today, not just dates
within today's year. Neither restricts this to offset-1 refunds. Thus this breaks §4.8/D-3, even though
the narrower implementation-brief example passes. The failing fixture derives Y/current month from
today and works in January too. The failure is retained, not repaired.

### Year audit and the unchanged payment branch

Read every refund use in `screen.ts` and `month.ts`. Month figures and POZYCJE ordering now use
`refundFallsIn`; overdue labels/amounts and oldest-due ordering use `refundYear`. The loader's remaining
`refund.month < monthNumber` is guarded by a resolved-year comparison, so it no longer confuses two
refund years with the same month number. Its problem is the omitted earlier-year case above.

`overdueRow`'s **payment** predicate remains `planYear < currentYear || month < current`. As a standalone
predicate that is incomplete for a future year, but this branch is entered only for `status ===
"zalegla"`, computed against full year/month dates by `items.ts`. A future-plan payment cannot produce
that status; when the plan is this year the month comparison is right, and when it is earlier every
payment is due. It does not break the criteria through this path. Two added tests prove the boundary:
`D-3 payment branch cannot mark a future-plan payment overdue when its month number is earlier` and
`D-3 payment branch includes all prior-year payments, including later month numbers` both pass.

### Money-bound probes, independently derived

- The original nine-refund/negative-line fixture now raises **BU062** at the deferred-constraint flush.
  The approved rewrite permits precisely BU062, or demands a readable stored state if accepted. It
  still fails against the old bound (mutation below); it does not silently accept arbitrary errors.
- Positive control: eight refunds of 999999999999999 grosze plus one of 7199254740211, with Y's
  999999999999999-grosz absolute line and 789-grosz payment, total **9007199254740991** by independent
  bigint arithmetic. This exact-bound state passes every deferred constraint. The test reconstructs
  the reader input from stored rows, reads successfully and asserts January's expenses exactly:
  **−9007199254739413** grosze. All SQL fixtures are rolled back after the commit-equivalent flush.
- Starting from that bound, an insert of one next-year grosz in Y−1 or an amount increase of one grosz
  in Y−1 is refused with BU062; the stored rows stay unchanged and readable.
- An additional one-grosz offset-0 refund initially passes. Updating **only** `year_offset` 0→1 then
  fails with BU062; the amount is unchanged. This proves the recreated trigger actually fires on
  the new field rather than merely looking right in the migration.
- `budget_create_plan` is tested for today's Warsaw year after committing-equivalent validation of
  Y−1's near-bound next-year refunds. The exact bound succeeds and is readable; one grosz above it
  fails with BU062 and leaves no target plan. No future-year constant is used for this RPC.
- Live `pg_trigger`/`pg_get_triggerdef` assertions confirm AFTER INSERT OR UPDATE, **no column list**,
  DEFERRABLE INITIALLY DEFERRED and `WHEN (CURRENT_USER = 'authenticated'::name)`. The real forward
  migration and the compatibility test both pass; dropping `year_offset` in the latter still works.

**Lock-order review (not a load test):** the live migration's `check_budget_plan_total` loop orders
plans by year (`:555–562`) and takes the transaction-scoped advisory lock before summing. A refund
writer in existing Y−1 checks/locks Y−1 then existing Y; an own-plan writer in Y checks/locks Y. Those
two single-plan writer shapes have no inverted pair. This is per trigger invocation, not a global
lock-order guarantee for transactions that have already touched several years: a transaction may
already hold Y before a later trigger asks for Y−1, so arbitrary multi-plan writers can still
deadlock and be aborted. No concurrency/load run was performed, as allowed by the brief; concurrent
creation of a previously absent target plan was not exercised. No claim of universal deadlock or
race freedom is made.

### Per-criterion verdicts after round 2

Paths below are in `tests/budget-b7/`; these tests were rerun, not inferred from round 1.

| Criterion | Verdict | Evidence |
|---|---|---|
| AC30 | **Satisfied** | `db.test.ts`: `AC30 RPC rejects zero/negative amounts and out-of-range months/years atomically`; both `D-1 … negative/Y+2 offsets reject…` tests; retained B1 boundary matrix. |
| AC30a | **Satisfied for the scoped year-placement and readable-state findings** | `refund-year.test.ts`: `AC30a every calendar-year grid figure excludes next-year refunds and counts them once next year`; two preserved AC30a E1 tests; loader draft/approved/no-plan tests; new money-bound probes above. No-plan read still proves the item data, not an aggregate where `view` is null (same scope as round 1). |
| AC30b | **Satisfied** | `db.test.ts`: `AC30b/D-2 baseline matches refundYear across both years, excludes suggestions and is final after edits/deletion`; HTTP baseline fixture. |
| AC30c | **Satisfied** | `db.test.ts`: `AC30c create and expense-to-inflow save discard supplied refunds, including next-year rows`; loader save-action test. |
| §4.10 picker/no-plan list | **Satisfied** | Both preserved §4.10 loader tests, using the merged E3 picker and no-plan month. |
| D-1 | **Satisfied** | Member/postgres invalid-offset and inflow-refund refusal tests plus RLS/TOTP/grant tests. |
| D-2 | **Satisfied** | `refund-year.test.ts` resolved-year mapping; SQL baseline comparison; preserved screen tests and source audit above. |
| D-3 / §4.8 current overdue list | **Not satisfied** | Pure complete progress/overdue-boundary test and E1 refund amount now pass, but new offset-0 loader assertion fails with `undefined`. |
| D-4 | **Satisfied** | All three absent-previous-plan/refunds/same-year-only approval cases. |

### Changed tests and why

1. **Justified rewrite explicitly authorised in the round-2 brief:** replaced the original
   `AC30a/B4b committed member amounts remain readable when refunds are combined across plans`
   assumption that the nine-refund state must commit. Two cases now express the actual intent:
   over-bound is refused with BU062 **or** accepted and readable; at-bound **must** be accepted and
   readable. Unlike the old test's hand-written reader input, the accepted branch reads stored rows.
   No other failing expectation was weakened or removed.
2. Added three Y−1-write probes, two create-plan probes and a live trigger-definition assertion to
   `db.test.ts`. Their SQL runs inside rolled-back transactions; expected refusals use savepoints.
3. Added the failing unpaid offset-0 loader regression (real local member HTTP, invented fixture,
   `snapshotPublic` restoration and explicit invented-user deletion).
4. Added the two payment-branch boundary tests; preserved all three original E1 refund assertions.
5. Extended `mutate.mjs` with clean-copy baselines and one revert per round-2 fix. Source changes
   occur outside the repository; SQL mutations occur in disposable schema-only `budget_b7_copy`.

During authoring, typecheck caught two test-only typing errors (union narrowing and a possibly absent
clock row); both were corrected before the final check. They were not implementation findings.

### Mutations and adversarial results

All **14/14** mutations were caught: the original eleven plus one per round-2 fix. In particular:

| Fix | Mutation outside the repository | Test that caught it |
|---|---|---|
| 1 | Restore `screen.ts` from `0ea3353` | Preserved `AC30a E1 item-month figure in Y excludes a same-month-number refund in Y+1`. |
| 2 | Restore `month.ts` from `0ea3353` | Preserved `§4.8/D-3 current month still lists an overdue prior-year refund after its planned month`. The separate genuine offset-0 failure was not used as a mutation kill. |
| 3 | Replace I12 in the disposable DB with its pre-B7 definition | Rewritten `AC30a/B4b over-bound cross-plan state is refused or committed amounts remain readable`: the state is accepted and the reader throws, so the assertion fails. |

The at-bound control, +1-grosz insert/increase/offset changes, current-year plan creation, earlier-year
refund omission and future/prior-year payment boundaries are the additional adversarial cases above.
Temporary source trees and the schema-only mutation DB are removed in the harness's `finally`.

### Loader measurements and unrequested work

Newly observed whole-budget-suite request/serial-level assertions are unchanged: no plan 5/1,
empty draft 9/2, conditional metadata 17/4, 1005 transactions/101 items 40/4, 1001 progress rows 19/4,
1004 baseline sources 16/5. With a previous plan, B7 no-plan refund is 10/3, no-plan with no refund in
the selected (non-current) month 6/2, draft 14/3, approved 15/3. These counts were reproduced over real
local HTTP; no added request or serial level is present in the round-2 diff. The suite still fails
on the missing item, so unchanged counts are not a functional pass.

No unrequested product functionality found in `git diff 0ea3353 00add18`; it changes only the two
adapters and B7's money guard. The unrelated untracked E2/E4 briefs remain untouched.

### Round-2 verbatim evidence

#### Preserved tests before the authorised rewrite — exit 1

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/budget-b7


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/budget-b7/db.test.ts (11 tests | 1 failed) 207ms
     × AC30a/B4b committed member amounts remain readable when refunds are combined across plans 13ms
{"scenario":"B7-no-plan-refund","requests":10,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_item_refunds":2,"budget_pins":1,"budget_item_payments":1}}
{"scenario":"B7-no-plan-no-refund-this-month","requests":6,"rounds":2,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":1,"budget_item_refunds":1}}
{"scenario":"B7-draft-refund","requests":14,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_item_refunds":2,"budget_pins":1,"budget_item_payments":1}}
{"scenario":"B7-approved-refund","requests":15,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_baseline":1,"budget_item_refunds":2,"budget_pins":1,"budget_item_payments":1}}

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b7/db.test.ts > B7 stored refund criteria > AC30a/B4b committed member amounts remain readable when refunds are combined across plans
PostgresError: BU062: a plan's amounts must add up to at most 9007199254740991 grosze
 ❯ ErrorResponse node_modules/postgres/src/connection.js:815:30
 ❯ handle node_modules/postgres/src/connection.js:489:6
 ❯ Socket.data node_modules/postgres/src/connection.js:324:9
 ❯ cachedError node_modules/postgres/src/query.js:170:23
 ❯ new Query node_modules/postgres/src/query.js:36:24
 ❯ sql node_modules/postgres/src/index.js:112:11
 ❯ tests/budget-b7/db.test.ts:101:12


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 4 passed (5)
      Tests  1 failed | 24 passed (25)
   Start at  11:31:01
   Duration  2.54s (transform 128ms, setup 0ms, import 224ms, tests 2.02s, environment 0ms)

```

#### Forward migration-chain reset before verification — exit 0 (tail)

```text
Applying migration 20261025100000_pairs_pending_holds.sql...
Applying migration 20261025110000_push_notifications.sql...
Applying migration 20261025120000_transactions_imported_data_guard.sql...
Applying migration 20261025130000_categories_counts_in_totals.sql...
Applying migration 20261025140000_pairs_outside_totals.sql...
Applying migration 20261025150000_notification_settings_mine.sql...
Applying migration 20261025160000_notify_checks_schedule.sql...
Applying migration 20261025170000_notify_checks_checklist_reads.sql...
Applying migration 20261025180000_notify_large_spend_since.sql...
Applying migration 20261027120000_merchant_retro.sql...
Applying migration 20261027130000_budget_refunds_next_year.sql...
Restarting containers...
Finished supabase db reset on branch verify/budget-b7.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

#### Whole budget suite — `npm test -- budget`, exit 1 (failure and tail)

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b7/loader.test.ts > B7 refund reads through member HTTP > §4.8/D-3 current month lists an unpaid offset-0 refund from Y−1 even without a pin this month
AssertionError: §4.8 current month lists overdue refunds; D-3 evaluates due date against today, including an earlier year: expected undefined to match object { status: 'zrealizowana', …(3) }

- Expected:
{
  "pinnedInMonth": false,
  "plannedInMonth": false,
  "refundOverdue": true,
  "status": "zrealizowana",
}

+ Received:
undefined

 ❯ tests/budget-b7/loader.test.ts:60:8
     58|     expect(data.items.find(i=>i.item.id===f.id),
     59|       '§4.8 current month lists overdue refunds; D-3 evaluates due dat…
     60|       .toMatchObject({status:'zrealizowana',refundOverdue:true,planned…
       |        ^
     61|   });
     62|   it('AC30a draft and approved months subtract prior-year refunds once…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 52 passed (53)
      Tests  1 failed | 1185 passed (1186)
   Start at  11:33:20
   Duration  57.26s (transform 370ms, setup 0ms, import 1.38s, tests 52.60s, environment 2ms)

```

#### Mutations — `node tests/budget-b7/mutate.mjs`, exit 0

```text
DB-copy baseline: 10 passed
AC30 allow year Y+2: CAUGHT | FAIL  tests/budget-b7/db.test.ts > B7 stored refund criteria > D-1 member: negative/Y+2 offsets reject on insert and update; both allowed years and duplicate months persist
AC30b omit previous-year baseline: CAUGHT | FAIL  tests/budget-b7/db.test.ts > B7 stored refund criteria > AC30b/D-2 baseline matches refundYear across both years, excludes suggestions and is final after edits/deletion
AC30c keep refunds on inflow: CAUGHT | FAIL  tests/budget-b7/db.test.ts > B7 stored refund criteria > AC30c create and expense-to-inflow save discard supplied refunds, including next-year rows
D-1 allow inflow refund insert: CAUGHT | FAIL  tests/budget-b7/db.test.ts > B7 stored refund criteria > D-1 postgres: negative/Y+2 offsets reject on insert and update; both allowed years and duplicate months persist
D-4 fail if previous plan missing: CAUGHT | FAIL  tests/budget-b7/db.test.ts > B7 stored refund criteria > D-4 approval succeeds with no-previous-plan and stores no foreign refunds
Round-2 DB-copy baseline: 8 passed
R2 finding 3 revert cross-plan bound: CAUGHT | FAIL  tests/budget-b7/db.test.ts > B7 stored refund criteria > AC30a/B4b over-bound cross-plan state is refused or committed amounts remain readable
Source-copy baseline: 4 passed
AC30a count Y+1 refund in Y: CAUGHT | FAIL  tests/budget-b7/refund-year.test.ts > B7 pure refund-year criteria > AC30a every calendar-year grid figure excludes next-year refunds and counts them once next year
D-2 wrong resolved year: CAUGHT | FAIL  tests/budget-b7/refund-year.test.ts > B7 pure refund-year criteria > D-2 resolved year: omitted and zero stay in Y, one reaches Y+1; invalid offsets reject
D-3 overdue ignores refund year: CAUGHT | FAIL  tests/budget-b7/refund-year.test.ts > B7 pure refund-year criteria > D-3 progress keeps every refund; overdue changes at the month boundary in the resolved year
AC48 suggestions drop year offset: CAUGHT | FAIL  tests/budget-b7/refund-year.test.ts > B7 pure refund-year criteria > AC48 suggestions shift both refund years one year on without mutating the source
§4.10 no-plan loses refunds: CAUGHT | FAIL  tests/budget-b7/loader.test.ts > B7 refund reads through member HTTP > §4.10 no-plan month lists exactly previous-year refund items and keeps all progress; 10 reads/3 levels
§4.10 E3 drops previous-year refund: CAUGHT | FAIL  tests/budget-b7/loader.test.ts > B7 refund reads through member HTTP > §4.10 E3 loadPickerItems offers current/next and only previous expenses with a refund this year
R2 finding 1 revert E1 year handling: clean-copy baseline passed
R2 finding 1 revert E1 year handling: CAUGHT | FAIL  tests/budget-b7/screen-refunds.test.ts > AC30a E1 item-month figure in Y excludes a same-month-number refund in Y+1
R2 finding 2 revert overdue reach-back: clean-copy baseline passed
R2 finding 2 revert overdue reach-back: CAUGHT | FAIL  tests/budget-b7/loader.test.ts > B7 refund reads through member HTTP > §4.8/D-3 current month still lists an overdue prior-year refund after its planned month
Mutations caught: 14/14 (3 round-2 fix reverts, 11 original criteria)
```

#### `npm run check` — typecheck/lint output, verbatim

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


```

#### `npm run check` — exit 1, final tail verbatim

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b7/loader.test.ts > B7 refund reads through member HTTP > §4.8/D-3 current month lists an unpaid offset-0 refund from Y−1 even without a pin this month
AssertionError: §4.8 current month lists overdue refunds; D-3 evaluates due date against today, including an earlier year: expected undefined to match object { status: 'zrealizowana', …(3) }

- Expected:
{
  "pinnedInMonth": false,
  "plannedInMonth": false,
  "refundOverdue": true,
  "status": "zrealizowana",
}

+ Received:
undefined

 ❯ tests/budget-b7/loader.test.ts:60:8
     58|     expect(data.items.find(i=>i.item.id===f.id),
     59|       '§4.8 current month lists overdue refunds; D-3 evaluates due dat…
     60|       .toMatchObject({status:'zrealizowana',refundOverdue:true,planned…
       |        ^
     61|   });
     62|   it('AC30a draft and approved months subtract prior-year refunds once…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 321 passed (322)
      Tests  1 failed | 5505 passed | 1 skipped (5507)
   Start at  11:35:27
   Duration  527.79s (transform 2.24s, setup 0ms, import 7.79s, tests 499.99s, environment 12ms)

```

Typecheck and lint pass (two pre-existing warnings); the whole budget suite and full suite each
fail only the retained offset-0 overdue-loader assertion. Full suite: 5505 pass, 1 fail, 1 skip.

### Round-2 cleanup

SQL probes rolled back; HTTP fixtures restored public rows and explicitly removed invented users.
After the full suite, `npm run db:reset` completed with exit 0, removing all suite activity rows and
financial fixtures. Only migration-seeded definitions remain, as before verification. Counts only:

```text
NOTICE:  {"authUsers": 0, "mutationDatabases": 0, "nonemptyPublicTables": [{"rows": 3, "table": "manual_items"}, {"rows": 1, "table": "pairing_settings"}]}
DO
```

Final reset tail, verbatim:

```text
Applying migration 20261025180000_notify_large_spend_since.sql...
Applying migration 20261027120000_merchant_retro.sql...
Applying migration 20261027130000_budget_refunds_next_year.sql...
Restarting containers...
Finished supabase db reset on branch verify/budget-b7.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

Only five files under `tests/budget-b7/` were changed. No commit was made.

Does this step meet its criteria? **No.**
