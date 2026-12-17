# #129 B4b part 2, round 3 — verifier verdict

**No.** Commit `9a5055e` closes the named Drobne-line, membership-insert and counted-side-insert holes, including the row-lock race. The four edit RPCs and `budget_create_plan` still pass. However, the brief also asks whether **any member path to a plan the pure code cannot read remains**. Two do: a side can disappear entirely, and a replacement line can have no monthly amounts. Both failing regression tests are retained. These are inherited B1 admission gaps, not regressions introduced by this commit, and not outsider access-control bypasses.

## Criteria and events

References without a directory are under `tests/budget-b4b2/`. These are the round-3 events, rather than a claim to have verified the epic's unbuilt screens.

| Requirement / event | Verdict | Executed evidence |
|---|---|---|
| Member category-line DELETE keeps placement for an active counted category (§4.4). | **satisfied** | `round2-invariants.test.ts`: `DELETE only category line on wydatki...` and `...przychody...`; `DELETE only membership...`; `hand move...` validates the replacement. |
| Member Drobne-line DELETE cannot leave members without their line. | **satisfied** | `round3-invariants.test.ts`: `Drobne DELETE with remaining members is BU062 and rolls back months and logs`; `round3-races.test.ts`: `member COMMIT refuses Drobne DELETE with existing members`. |
| Member membership DELETE keeps placement. | **satisfied** | `round2-invariants.test.ts`: `DELETE only membership: deferred BU062; a replacement zero line in the same transaction passes`. |
| Member membership INSERT requires the Drobne line at the final state, including retired members. | **satisfied** | `round3-invariants.test.ts`: `membership INSERT without Drobne line is BU062, retired=false/true`; `round3-races.test.ts`: `member COMMIT refuses a category-to-Drobne move without any Drobne line`. |
| Membership INSERT locks the Drobne line against concurrent DELETE. | **satisfied** | `round3-races.test.ts`: `Drobne DELETE holds row first: loser BU062, never orphaned members` and `membership commit holds SHARE first: loser BU062, never orphaned members`. Both observe `pg_blocking_pids`, then exercise real COMMIT. Outcomes are exactly `['committed','BU062']`. Removing FOR SHARE makes the test fail. |
| Member counted-side INSERT cannot create an active counted category without placement. | **satisfied** | `round3-invariants.test.ts`: `wydatki/przychody side INSERT new/replacing outside without placement is deferred BU062` (four cases). |
| Member outside → counted side UPDATE requires placement. | **satisfied** | `round2-invariants.test.ts`: `side outside → wydatki/przychody without placement: deferred BU062; invoker RPC repairs it`. |
| Checks remain deferred, accepting legal replacements and transient memberships. | **satisfied** | `round3-invariants.test.ts`: `Drobne DELETE with new Drobne/category lines/no members ends legal`; `membership INSERT then DELETE does not require a Drobne line when own line is restored`; `side INSERT wydatki/przychody followed by line in same transaction passes`. The resulting plans are fed to all 12 months and next-year prefill. |
| Every edit RPC and plan creation remains usable by a member. | **satisfied** | `round3-invariants.test.ts`: `all four edit RPCs including both Drobne directions survive deferred checking`; `budget_create_plan ends readable with Drobne=false/true`. Checks are explicitly flushed. Existing `edits.test.ts` covers all ten edit paths after approval and unchanged baseline; `rpc.test.ts`, `actions.test.ts` cover the member/aal1/outsider/anon/service-role gates. |
| INSERT side guards still enforce Wydatki-only refunded lines and memberships. | **satisfied** | Existing `round2-invariants.test.ts` four `INSERT refunded/drobne on przychody/poza_planem` cases; existing `rpc.test.ts` direct/RPC side-rule cases. |
| Only the member row event queues BU062; postgres keeps repair access, and RESET ROLE cannot evade an already queued check. | **satisfied** | `round2-invariants.test.ts`: `postgres repair/import...`, `WHEN runs at the member row event...`, `security-definer context really bypasses WHEN...`. The actual definer writers are only `budget_add_category_to_plans` and `budget_restore_category_in_plans`, trigger functions with no application-role EXECUTE privilege. Budget `pg_policies` are inventoried by `rpc.test.ts`; no new access policy appears in this commit. |
| No member path leaves a stored plan unreadable by the pure month code (§4.3, §4.4, brief's whole-set question). | **not satisfied** | The two assertions below fail. |

## Remaining member paths

### High: DELETE can remove a category's side entirely

`round3-invariants.test.ts` → `deleting an outside side must not make a categorized piece unreadable`.

Start with a complete plan. As a provisioned aal2 member, call `budget_set_side(..., 'poza_planem')`, delete that category's line, then delete its side row. `SET CONSTRAINTS budget_category_needs_placement IMMEDIATE` succeeds. The category remains active; a counted categorized piece still needs its side, even when its intended side was outside the plan. Passing the stored plan and an invented 123-grosz DBIT piece to `budgetMonthView` throws `budget: category … has no side in the plan` instead of producing a readable month.

The FK prevents deleting a side **while a line or membership references it**, not deleting the last side after those references are gone. Section 6 returns when the side row is absent; there is no side-DELETE obligation to keep or restore it. This test does not demand that a temporary delete inside a replacement transaction fail; it demands refusal or a readable final state. No claim is made that the separate prefill loader's side fallback throws in this case.

### High: line replacement can discard all twelve months

`round3-invariants.test.ts` → `replacing a category line without its twelve months must not commit an unreadable plan`.

Start with a complete twelve-month category line. As the member, delete it and insert a new `category` line for the same plan/category, without monthly rows. The old months cascade away. BU062 sees the replacement **line** and accepts the final state. `budgetMonthView` then throws `budget: a line has 12 months, got 0`, even for an otherwise empty month.

Spec §4.4 says each line has an amount for **each month**. This does not require a particular repair mechanism: refusal or automatic completion would both satisfy the test. The test does not assert that member INSERT should be banned; a line plus all twelve months in one transaction is separately a passing control.

Both probes force deferred validation inside transactions that are then rolled back, including on assertion failure. No broken plan is left behind.

## Every earlier fixture move

All three test claims survive; **no assertion was changed**.

1. `tests/budget-b1/budget-b1-http-concurrency.test.ts` `beforeEach`: add a Drobne line and its 12 zero months to fixture plan 2091. The membership POST still inserts the same active free category and must return 201. Its SELECT/PATCH/DELETE assertions and all caller cases are unchanged.
2. Same file, `budget_category_sides member` setup only: retire `f.noSideCategory`, the POST target. The POST still inserts the original **wydatki** side, not a substituted outside-side payload, and must return 201. This proves a member's INSERT privilege on a valid target; it no longer requires an active counted orphan. SELECT/PATCH/DELETE still address the original `freeCategory` row.
3. `tests/budget-b1/budget-b1-races.test.ts` `beforeEach`: add that plan's Drobne line and 12 zero months. The contenders still insert a category line or membership for the same `freeCategory`; neither contender's statements nor either outcome assertion changed. Both insertion orders retain the original expected winner and BU003/BU004 loser.

The shared B1 `support.ts` was deliberately **not changed**: `budget-b1-db.test.ts` also tests the successful first Drobne-line INSERT and its duplicate refusal. Adding the line globally would change that test's precondition. Other HTTP/race cases use row keys or category-filtered counts; the added unkeyed Drobne line does not replace their targets or change their claims. All B1 tests pass after these setup-only moves.

Within B4b2, `support.ts` only refines `planView`'s TypeScript return type to retain the mode/refund fields it already reads. No fixture data, query, assertion or implementation behavior changes there.

## Mutations

Only a **schema-only clone**, `budget_b4b2_r2_mutation` on local port 54322, and a throwaway source directory outside the repository were mutated. Every selected unmutated baseline passed before the mutation. The clone and source copy were removed in `finally`.

| Mutation | Test that catches it | Result |
|---|---|---|
| Omit membership INSERT event, retaining DELETE. | `membership INSERT without Drobne line is BU062` | caught by refusal assertion |
| Omit counted-side INSERT event, retaining UPDATE. | `side INSERT replacing outside without placement is deferred BU062` | caught by refusal assertion |
| Return immediately for a null-category Drobne-line DELETE. | `Drobne DELETE with remaining members...` | caught by refusal assertion |
| Remove the membership check's `FOR SHARE`. | `membership commit holds SHARE first...` | caught by observed-lock assertion; the bad interleaving otherwise allows both commits |
| Make the line-DELETE constraint initially immediate. | `Drobne DELETE with new Drobne ends legal` | caught by premature BU062 during the legitimate replacement |

Verbatim final mutation-run output:

```text
CAUGHT omit membership INSERT event -> membership INSERT without Drobne line is BU062
CAUGHT omit counted side INSERT event -> side INSERT replacing outside without placement is deferred BU062
CAUGHT omit Drobne DELETE obligation -> Drobne DELETE with remaining members
CAUGHT omit membership FOR SHARE lock -> membership commit holds SHARE
CAUGHT make line DELETE obligation immediate -> Drobne DELETE with new Drobne ends legal
5/5 round-3 mutations caught by test failures; every selected unmutated baseline passed.
```

## Independent runs and real output

The reported starting numbers were re-derived, not accepted from /cto. Before any fixture changes, `npm test -- budget-b1 budget-b4b2` reproduced **442 passed / 3 failed**, with exactly the two HTTP POSTs and Drobne-first race named in the brief. After the setup moves and 22 new probes, the same command produced **465 passed / 2 failed**; only the two retained whole-set attacks fail. No unrelated failure was observed in that targeted run.

Verbatim baseline tail:

```text
 ❯ tests/budget-b1/budget-b1-races.test.ts:53:27


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯


 Test Files  2 failed | 9 passed (11)
      Tests  3 failed | 442 passed (445)
   Start at  11:52:18
   Duration  14.30s (transform 136ms, setup 0ms, import 468ms, tests 13.09s, environment 0ms)


```

`npm run check` exited **1**: **2 failed / 3946 passed / 1 skipped**, across 237 files. Typecheck passed. Lint had no errors and the existing unused `_raw` warning in `tests/split-s2/figures.test.ts:156`. The two new unreadable-state assertions are the only full-suite failures. No implementation, dependency or configuration file was changed.

`npm run check` tail, verbatim:

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b4b2/round3-invariants.test.ts > round 3 wider member end-state attacks > deleting an outside side must not make a categorized piece unreadable
AssertionError: expected [Function] to not throw an error but 'Error: budget: category 4049e94b-ffc8…' was thrown

- Expected:
undefined

+ Received:
"Error: budget: category 4049e94b-ffc8-41c4-9167-4538634534b3 has no side in the plan"

 ❯ readable tests/budget-b4b2/round3-invariants.test.ts:37:83
     35|     merchantDisplay: 'Invented merchant', descriptionRaw: null, catego…
     36|   for (let month = 1; month <= 12; month++)
     37|     expect(() => budgetMonthView({ plan, month, rows, pins: [], flags:…
       |                                                                                   ^
     38|   expect(() => prefillPlan({ year: plan.year + 1, today: warsawDate(ne…
     39|     categories: plan.categories.map(c => ({ id: c.id, side: plan.sides…
 ❯ tests/budget-b4b2/round3-invariants.test.ts:150:26
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/budget-b4b2/round3-invariants.test.ts > round 3 wider member end-state attacks > replacing a category line without its twelve months must not commit an unreadable plan
AssertionError: expected [Function] to not throw an error but 'Error: budget: a line has 12 months, …' was thrown

- Expected:
undefined

+ Received:
"Error: budget: a line has 12 months, got 0"

 ❯ readable tests/budget-b4b2/round3-invariants.test.ts:37:83
     35|     merchantDisplay: 'Invented merchant', descriptionRaw: null, catego…
     36|   for (let month = 1; month <= 12; month++)
     37|     expect(() => budgetMonthView({ plan, month, rows, pins: [], flags:…
       |                                                                                   ^
     38|   expect(() => prefillPlan({ year: plan.year + 1, today: warsawDate(ne…
     39|     categories: plan.categories.map(c => ({ id: c.id, side: plan.sides…
 ❯ tests/budget-b4b2/round3-invariants.test.ts:159:26
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed | 236 passed (237)
      Tests  2 failed | 3946 passed | 1 skipped (3949)
   Start at  11:56:56
   Duration  219.96s (transform 1.74s, setup 0ms, import 5.79s, tests 199.22s, environment 9ms)

```

The earlier boundary mutations were independently re-run too (`node tests/budget-b4b2/round2-mutate.mjs`), not credited from the previous verdict. These cover both BEFORE INSERT side guards, category-line DELETE, membership DELETE, side UPDATE, owner-repair bypass, deferral, and both action error mappings. Verbatim output:

```text
CAUGHT omit refunded INSERT guard -> round2-invariants.test.ts / INSERT refunded on przychody
CAUGHT omit Drobne INSERT guard -> round2-invariants.test.ts / INSERT drobne on przychody
CAUGHT omit category-line DELETE check -> round2-invariants.test.ts / DELETE only category line on wydatki
CAUGHT omit membership DELETE check -> round2-invariants.test.ts / DELETE only membership
CAUGHT omit side UPDATE check -> round2-invariants.test.ts / side outside → wydatki
CAUGHT check owner repairs too -> round2-invariants.test.ts / postgres repair/import
CAUGHT make placement check immediate -> round2-invariants.test.ts / hand move:
CAUGHT drop BU062 invalid mapping -> actions.test.ts / member: BU062
CAUGHT drop deadlock retry mapping -> actions.test.ts / member: 40P01
9/9 mutations caught; every selected unmutated baseline passed.

```

## Migration replay, cleanup and limits

`npm run db:reset` exited 0 and replayed the complete local migration chain, including `20261024140000_budget_edits.sql`. Final reset output, verbatim:

```text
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

After the reset, `npm test -- budget-b1 budget-b4b2` reproduced exactly the same two assertion failures (all named round-3 event and RPC checks still pass). Tail, verbatim:

```text


 Test Files  1 failed | 12 passed (13)
      Tests  2 failed | 465 passed (467)
   Start at  12:02:43
   Duration  14.28s (transform 137ms, setup 0ms, import 501ms, tests 12.92s, environment 0ms)

```

The SQL invariant probes always roll back. Committed HTTP/concurrency probes explicitly restore their public snapshot and delete invented users. Mutation databases/source copies are removed in `finally`. The local stack was reset after the full suite, then the post-reset targeted tests cleaned up their own fixtures. A final dynamic count over **every** public table and `auth.users` confirms only migration seeds remain, not invented balances, transactions, plans, categories, membership or activity rows. Verbatim output:

```text
BEGIN
CREATE TABLE
DO
 public_tables | nonempty_public_tables | public_rows 
---------------+------------------------+-------------
            40 |                      2 |           4
(1 row)

    tablename     | rows 
------------------+------
 manual_items     |    3
 pairing_settings |    1
(2 rows)

 auth_users 
------------
          0
(1 row)

 mutation_databases 
--------------------
                  0
(1 row)

ROLLBACK
```

The four seed rows are the three `manual_items` definitions and singleton `pairing_settings`; every other public table is empty. No production, real bank API, forbidden local export directory or real financial file was accessed. Browser/UI and production performance are outside this round and were not checked. Nothing here claims the entire epic is complete.

## Unrequested work

No unrequested implementation change found in `9a5055e`: only the requested section-6 guard/event/locking changes and accompanying migration comments. The two remaining B1 direct-write admissions are the reported defects, not new features. Verifier edits are confined to `tests/budget-b4b2/` and the three authorized setup moves in the earlier B1 tests; no failing assertion was weakened or removed, and no dependency was added.

Does this step meet its criteria? **No.**
