# #129 B4b part 2, round 4 — verifier verdict

**No.** `ba295c0` closes the three new structural obligations: a member's new plan needs sides, a removed side needs a replacement, and a new line needs twelve months. Legal replacements remain deferred and commit. The member write matrix is nevertheless incomplete: **scalar-safe amounts do not imply safe aggregate arithmetic**. `pieces.ts:187` is a stored-plan-reachable `throw` with no corresponding I-number. Member writes can commit a plan that `budgetMonthView` cannot read.

This is a numerical boundary finding, not an outsider/RLS bypass. The amounts are deliberately extreme but are inside the application's explicitly permitted scalar range. No real financial values were used.

## Independent invariant derivation

I read every `throw` in `_shared/budget/{pieces,month,prefill,refund,drobne,grid,items}.ts`, their relevant call paths, and `src/lib/budget/data.ts` before comparing with the migration's list.

| Independently required property | Header mapping | Verdict / evidence |
|---|---|---|
| Every referenced category exists and has its plan side; sides are unique. | I1, plus FKs | **satisfied** structurally: missing-side DELETE and bare-plan INSERT refused; category insert/restore tests still pass. |
| Exactly the twelve distinct months 1–12 on each line; loader presents them in month order. | I2 | **satisfied**: 0/1/11-month replacement refusals; twelve-month replacement succeeds. |
| Every active counted category has placement; own line and membership are mutually exclusive. | I3/I4 | **satisfied**: existing round-2 refusals and both B1 line/member race orders. |
| Membership requires the Drobne line, is unique, and remains Wydatki. | I5/I8; PK | **satisfied**: round-3 insertion/deletion races, round-2 side INSERT guards. |
| Unique category and Drobne lines, correct category/null shape. | I6 | **satisfied**: B1 checks and both SQL/HTTP duplicate INSERT probes. |
| Refunded lines are Wydatki category lines, not Drobne; whole p=0..100 and n=0..6; non-refunded months have no refund. | I7 | **satisfied**: B1 bounds/BU005/BU006 and B4b2 direct/RPC BU055–BU057 probes. |
| Each stored minor value is exact/safe; mode belongs to average/last_year. | I9 | **satisfied for scalars only**: boundary UPDATE/INSERT tests. This does **not** imply the next row. |
| Every computed sum that is returned as a number remains a safe integer (including monthly planned sums and grid/item totals). | **Missing** | **not satisfied**: the new SQL and actual HTTP aggregate tests below. `exactSum` checks its **result**, not merely each input. I9 only bounds individual rows. |
| An item has a payment; payment/refund amount is positive and month is valid; inflow has no refunds. | I10 | **satisfied structurally**: BU009 at COMMIT, BU008 kind change, positive/month boundaries, atomic payment replacement. Item name length is a DB rule, not an `items.ts` throw. |
| Valid plan year. | I11 | **satisfied**: B1 year constraints and pinned-year refusal. The DB's 2000–2100 is stronger than pure `monthKeyOf`'s four-digit requirement. |
| No duplicated pins/items, no pin+flag collision, pin kind matches item, referenced category is known. | Outside eight-table matrix, or PK/FK/read join | Existing B3a/B5b and RLS tests cover these; no new missing structural requirement found here. |
| Valid today/month, previous plan belongs to Y−1, no duplicated input category, consistent lines across grid months. | Caller/loader contracts | Not additional stored-plan write invariants: date/month are arguments, PKs and year lookup give unique/correct input, and placement does not vary between months. |

`prefill.ts`'s rounded-result overflow is also an aggregate/input-arithmetic limit, not a consequence of I9 alone. I do not claim the eight budget tables can enforce limits on arbitrary external transaction inputs; the failing cases here need **only stored budget amounts**, with ordinary invented 123-grosz actuals.

## Main failing assertion

`round4-matrix.test.ts`, `round 4 missing invariant: aggregate arithmetic must remain readable`:

- `budget_line_months: individually legal amounts cannot commit an unreadable sum`: ten new categories are added through the member's `add_category` path, which supplies complete sides and twelve-month lines. Member UPDATE sets the current plan's category amounts in January to `999999999999999`. All constraints flush, but the month read throws for the planned sum.
- `budget_item_payments: individually legal amounts cannot commit an unreadable sum`: ten positive January payments at that same permitted scalar maximum. Structural constraints flush; the month read throws.
- `budget_item_refunds: individually legal amounts cannot commit an unreadable sum`: the analogous ten refunds on an expense item. Structural constraints flush; the month read throws for the negative planned sum.

`round 4 real COMMIT and timing controls` adds **four actual PostgREST transactions**: payment/refund INSERT arrays and UPDATE of existing positive rows. These are not SQL emulations of HTTP. The HTTP writes succeed and commit, after which the independent reader loads the stored rows and the pure month function throws. Every such test deletes its throwaway item in `finally`, including on assertion failure.

The tests accept either refusal or a successfully readable final state; they prescribe no implementation repair. The failing assertions are retained.

## Matrix: every cell attacked

`M` below means `round4-matrix.test.ts`, with each test named `<table> <INSERT|UPDATE|DELETE>` under its SQL or PostgREST describe. SQL uses the aal2 member's claims and **SET LOCAL ROLE authenticated**, not owner privileges. Successful SQL controls are flushed and passed to all twelve months and next-year prefill. HTTP calls use a real local password/TOTP session.

| Table | INSERT: attack and result | UPDATE: attack and result | DELETE: attack and result |
|---|---|---|---|
| `budget_plans` | SQL complete plan with all outside sides **passes**; bare plan with categories **BU062**. Actual HTTP bare plan **BU062**. | SQL/HTTP year rekey **42501**. | SQL/HTTP **42501**. |
| `budget_category_sides` | SQL replacement side in a complete transaction **passes**; existing round-3 counted-side/no-placement probes **BU062**. HTTP duplicate pair **23505**. | SQL ordinary category → income **passes**; HTTP Drobne member → income **BU055**; outside→counted/no placement **BU062** in round 2. | SQL outside-side replacement **passes**; omission even for retired category **BU062**. HTTP referenced side **23503**, unreferenced side **BU062** in the unchanged B1 HTTP case. |
| `budget_lines` | SQL complete replacement **passes**; 0/1/11 months **BU062**. HTTP duplicate Drobne **23505**, standalone incomplete line **BU062** in B1. | SQL mode change **passes**; HTTP plan rekey **42501**; refunded/income direct and RPC **BU057**. | SQL replacement **passes**; HTTP sole active category line **BU062**. Round-3 member-Drobne-line deletion and membership races still refuse invalid final states. |
| `budget_line_months` | Complete-line transactions insert 1..12 **successfully**; SQL/HTTP 13 **23514**. | SQL negative permitted maximum **passes**; HTTP above scalar maximum **23514**. **Not satisfied as a whole:** multi-line permitted-maximum UPDATE leaves unreadable monthly sum. | SQL/HTTP **42501**; line cascade is exercised by legal replacement. |
| `budget_drobne_members` | SQL member move (delete line, insert member with Drobne present) **passes**; HTTP own-line collision **BU004**. | SQL/HTTP category rekey **42501**. | SQL replace membership with complete zero line **passes**; HTTP orphaning active category **BU062**. |
| `budget_items` | SQL item plus payment **passes**; standalone HTTP unpaid item **BU009**. | SQL/HTTP inflow with existing refund **BU008**. Existing `budget_save_item` member controls still commit. | SQL/HTTP item with children **passes**, children cascade. |
| `budget_item_payments` | SQL one valid maximum payment **passes**; HTTP month 13 **23514**. **Not satisfied as a whole:** actual HTTP array of ten valid maximum rows commits unreadable aggregate. | SQL/HTTP zero **23514**. **Not satisfied as a whole:** actual HTTP UPDATE of valid rows to valid maxima commits unreadable aggregate. | SQL/HTTP last/all payments **BU009**; replacement payment in same transaction **commits**. |
| `budget_item_refunds` | SQL valid maximum **passes**; HTTP month 13 **23514**. **Not satisfied as a whole:** actual HTTP array of ten valid maximum rows commits unreadable aggregate. | SQL/HTTP invalid month/zero **23514**. **Not satisfied as a whole:** actual HTTP UPDATE to valid maxima commits unreadable aggregate. | SQL/HTTP optional refund deletion **passes**. |

This is a record of the executed attacks, **not** a claim that passing finite tests proves all possible writes harmless. Aggregate arithmetic is an additional invariant that must be considered across cells and combinations, including operations that only remove cancellation or activate previously uncounted amounts.

## Criterion verdicts and preserved paths

| Criterion | Verdict | Executed evidence |
|---|---|---|
| Complete invariant list and member matrix; no committed end state unreadable by the pure month code | **not satisfied** | Missing aggregate/result-range invariant; seven new aggregate failures, including four actual committed HTTP writes. |
| New plan I1, side deletion I1, new line I2 structural closure | **satisfied** | New exact BU062 probes, retained round-3 formerly failing probes, HTTP refusals, and mutation checks. |
| Legal replacement inside one member transaction commits | **satisfied** | `member COMMIT accepts combined side, line, membership, item and payment replacements`: actual COMMIT, not only SET CONSTRAINTS, followed by twelve month reads and prefill. |
| All five named RPCs remain usable by members | **satisfied** | `round3-invariants.test.ts`: all four edit RPCs with flush; `budget_create_plan ends readable with Drobne=false/true`; existing `edits.test.ts`/`budget-b4b1` member paths. |
| B1 category insertion/restore triggers commit | **satisfied** | Both legally completed category/plan lock races; parallel category insertion; round-2 restore-first/delete-first races; new member `add_category` loop. |
| Postgres B6/repair staging is not blocked | **satisfied** | New owner bare-plan/incomplete-line flush, previous owner repair tests, mutation changing new plan check to include owner is caught. No B6 import is claimed built/tested. |
| AC2 — draft edits reload | **satisfied** | `edits.test.ts`: `draft edit reloads through readPlanLines...`. |
| AC5 — approved plan remains editable, baseline unchanged | **satisfied** | `all ten edit paths work after approval, leave baseline byte-for-byte and log member/time`. |
| AC17–AC19 — refunds, previous-year amounts, manual refund preservation | **satisfied** | Same draft edit test, `missing Y−1 line gives zeros...`, overwrite-confirmation test. |
| AC23–AC25 — both Drobne directions and no lost parallel member move | **satisfied** | `in adds, out zeros and keeps Drobne...`; both `two members move different categories simultaneously` variants. |
| AC29 — exact empty-payment message, no stored change | **satisfied** | `empty payments on insert/update return exact message...`; actions test; database BU009 probes. |
| AC42 — member/time audit on edits | **satisfied** | Approved all-ten-path test and existing rollback/log preservation probes. |
| Access roles preserved | **satisfied** for exercised paths | Existing RPC/action role matrices (member, aal1, outsider, anon, service_role); B1 SQL/HTTP caller matrices. Actual inventory: **38 budget policies**, every applicable USING/WITH CHECK calls `is_household_member()`. No new policy in `ba295c0`. |

## “Nothing to average” judgement

**Agree that this is timing, not a state the database should forbid.** A category may legally be outside the previous year's plan (therefore have no line) and counted with a complete line in the next year's plan. In January of the previous year, mode re-prefill of the next-year line has no completed source month and no source line. In February the **same stored plans** prefill successfully.

The new timing test makes precisely that legal side change as the member, proves the January `nothing to average` throw and February success, and calls real `performSwitchLineMode` through the member session. It returns **`{ok:false, reason:'save-failed'}`**, not `no-complete-months`; the stored mode remains unchanged. Thus “a typed outcome” is true, but it is a generic failure, not a specifically explained no-history outcome. I do not count this exception as another missing database invariant.

## Fixture judgement and every move this round

I independently reproduced the brief's **six** starting failures: `npm test -- budget-b1 budget-b4b2` gave **461 passed / 6 failed**. The two retained round-3 unreadability probes now pass.

I changed **only setup writes**, never assertions, in `tests/budget-b1/budget-b1-races.test.ts`:

1. The line contender now inserts its twelve zero months before returning to COMMIT. Both member insertion orders retain the original winner/loser assertions and role; this makes the line-first winner legal (the Drobne-first loser still fails at the original BU003 guard).
2. “category added while an uncommitted plan exists…” now inserts a side for each existing category in the member's new plan, in the same transaction. Those old categories are outside the plan; the concurrently added category still gets its original Wydatki side and twelve zero months from the B1 trigger, exactly as the unchanged assertions demand.
3. “plan creation waits for an uncommitted category…” similarly completes the member's new plan with sides in the same transaction after obtaining the table lock. Its later category read and both-committed assertions are unchanged.

All three formerly failing race tests now pass; both line/member order variants remain passing. B2, B3a and the shared B1 fixture helper were **not** changed this round.

### Three HTTP assertions retained, not weakened

The remaining B1 `budget_plans member`, `budget_category_sides member`, and `budget_lines member` cases still assert a successful **standalone** HTTP bare-plan INSERT, sole-side DELETE, and childless-line INSERT. The new invariants correctly refuse those requests with BU062. The line request has no place to insert twelve months in that same transaction, and a standalone side DELETE cannot replace its side before COMMIT. Changing only unrelated fixture rows cannot complete those member writes. A plan-only permission test could alternatively remove all unrelated category fixtures, but that would not exercise the brief's requested “sides with the plan” completion.

Their original **role/privilege claims survive** a move to explicitly labelled multi-statement member SQL transactions, but their literal HTTP-success assertions do not survive unchanged single-request semantics. I asked for permission to migrate just those operations (keeping assertions and every other HTTP request) and received no answer during this run. I therefore left the HTTP file untouched rather than silently route HTTP to SQL, install fixture-only auto-repair triggers, or change 201/200 expectations into expected errors.

Verdict on these three tests **as written, under setup-only permission**: **not testable as legal successful standalone writes**. These three suite failures are fixture/expectation conflicts, **not three implementation defects** and not the basis for the aggregate finding. The new verifier-owned tests independently cover the real HTTP refusals and legal SQL replacements.

## Mutation evidence

All mutations ran on a **schema-only** clone named `budget_b4b2_r2_mutation` on the local test server and/or a throwaway source copy under `/private/tmp`. No repository implementation was edited. Each selected unmutated baseline passed first. Clone and copy cleanup is in `finally`.

| Mutation | Assertion that caught it |
|---|---|
| Omit plan INSERT completeness obligation | `bare plan INSERT cannot commit` BU062 assertion |
| Omit line INSERT completeness obligation | 0/1/11-month replacement BU062 assertions |
| Omit side DELETE completeness obligation | `side DELETE without replacement` BU062 assertion |
| Make plan completeness initially immediate | SQL complete-plan INSERT control refuses prematurely |
| Make line completeness initially immediate | SQL complete replacement DELETE control refuses prematurely |
| Make side completeness initially immediate | SQL side replacement DELETE control refuses prematurely |
| Apply new member-only plan check to postgres | Owner bare-plan/incomplete-line staging fails |
| Omit refunded INSERT side guard | Round-2 `INSERT refunded on przychody` |
| Omit Drobne membership INSERT side guard | Round-2 `INSERT drobne on przychody` |
| Omit category-line DELETE obligation | Round-2 `DELETE only category line on wydatki` |
| Omit membership DELETE obligation | Round-2 `DELETE only membership` |
| Omit side UPDATE obligation | Round-2 `side outside → wydatki` |
| Apply line DELETE obligation to owner repairs | Round-2 `postgres repair/import` |
| Make placement check immediate | Round-2 `hand move:` legitimate replacement |
| Drop BU062 action mapping | `actions.test.ts` member BU062 outcome |
| Drop deadlock retry mapping | `actions.test.ts` member 40P01 outcome |
| Omit membership INSERT end-state event | Round-3 `membership INSERT without Drobne line is BU062` |
| Omit counted-side INSERT end-state event | Round-3 `side INSERT replacing outside without placement...` |
| Omit Drobne-line DELETE obligation | Round-3 `Drobne DELETE with remaining members` |
| Remove membership check FOR SHARE lock | Round-3 `membership commit holds SHARE` observed-lock assertion |
| Make line DELETE obligation immediate | Round-3 `Drobne DELETE with new Drobne ends legal` |

All **21/21 caught**. Earlier numbers were independently re-run, not copied as evidence from prior verdicts.

Verbatim output (`node tests/budget-b4b2/round4-mutate.mjs`, then the round-2 and round-3 runners):

```text
CAUGHT omit plan INSERT obligation -> bare plan INSERT cannot commit
CAUGHT omit line INSERT obligation -> replacement line with
CAUGHT omit side DELETE obligation -> side DELETE without replacement
CAUGHT make plan completeness immediate -> SQL member write matrix.*budget_plans INSERT
CAUGHT make line completeness immediate -> SQL member write matrix.*budget_lines DELETE
CAUGHT make side completeness immediate -> SQL member write matrix.*budget_category_sides DELETE
CAUGHT apply new member-only checks to postgres repairs -> postgres can stage a bare plan
7/7 round-4 mutations caught; every selected unmutated baseline passed.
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
CAUGHT omit membership INSERT event -> membership INSERT without Drobne line is BU062
CAUGHT omit counted side INSERT event -> side INSERT replacing outside without placement is deferred BU062
CAUGHT omit Drobne DELETE obligation -> Drobne DELETE with remaining members
CAUGHT omit membership FOR SHARE lock -> membership commit holds SHARE
CAUGHT make line DELETE obligation immediate -> Drobne DELETE with new Drobne ends legal
5/5 round-3 mutations caught by test failures; every selected unmutated baseline passed.
```

## Validation: actual output

The final targeted command, `npm test -- budget-b4b2 budget-b1`, exited 1. There were **64 new tests: 57 pass and seven fail**; all seven failures are the aggregate finding. The three unchanged B1 HTTP assertions account for the remaining targeted failures. All existing B4b2 edit/RPC/action/locking tests pass. Targeted tail, verbatim:

```text
⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[9/10]⎯


 Test Files  2 failed | 12 passed (14)
      Tests  10 failed | 521 passed (531)
   Start at  12:24:06
   Duration  17.61s (transform 144ms, setup 0ms, import 511ms, tests 16.18s, environment 1ms)

```

`npm run check` exited **1**: typecheck passed; lint had zero errors and the existing `tests/split-s2/figures.test.ts:156` unused `_raw` warning. **4002 passed / 10 failed / 1 skipped** in 238 files. No unrelated full-suite test failed.

`npm run check` failure tail, verbatim (copied directly from the command's captured output, not reconstructed):

```text
⎯⎯⎯⎯⎯⎯ Failed Tests 10 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b1/budget-b1-http-concurrency.test.ts > B1 AC9 — PostgREST matrix, all eight tables × five callers × four verbs > budget_plans member: SELECT UPDATE DELETE INSERT
AssertionError: {"code":"BU062","details":null,"hint":null,"message":"BU062: every category needs a side in each plan"}: expected 400 to be 201 // Object.is equality

- Expected
+ Received

- 201
+ 400

 ❯ tests/budget-b1/budget-b1-http-concurrency.test.ts:75:63
     73|       // so its deferred mandatory-payment refusal is expected rather …
     74|       if(table === "budget_items") expect(create.data.code).toBe("BU00…
     75|       else {expect(create.status,JSON.stringify(create.data)).toBe(201…
       |                                                               ^
     76|     } else {
     77|       expect(create.data.code,JSON.stringify(create.data)).toBe("42501…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/10]⎯

 FAIL  tests/budget-b1/budget-b1-http-concurrency.test.ts > B1 AC9 — PostgREST matrix, all eight tables × five callers × four verbs > budget_category_sides member: SELECT UPDATE DELETE INSERT
AssertionError: {"code":"BU062","details":null,"hint":null,"message":"BU062: every category needs a side in each plan"}: expected 400 to be 200 // Object.is equality

- Expected
+ Received

- 200
+ 400

 ❯ tests/budget-b1/budget-b1-http-concurrency.test.ts:71:64
     69|       expect(update.status,JSON.stringify(update.data)).toBe(200); exp…
     70|       if(table === "budget_plans" || table === "budget_line_months") e…
     71|       else { expect(remove.status,JSON.stringify(remove.data)).toBe(20…
       |                                                                ^
     72|       // No item-saving RPC is built in B1. A standalone HTTP POST is …
     73|       // so its deferred mandatory-payment refusal is expected rather …

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/10]⎯

 FAIL  tests/budget-b1/budget-b1-http-concurrency.test.ts > B1 AC9 — PostgREST matrix, all eight tables × five callers × four verbs > budget_lines member: SELECT UPDATE DELETE INSERT
AssertionError: {"code":"BU062","details":null,"hint":null,"message":"BU062: a line needs its twelve months"}: expected 400 to be 201 // Object.is equality

- Expected
+ Received

- 201
+ 400

 ❯ tests/budget-b1/budget-b1-http-concurrency.test.ts:75:63
     73|       // so its deferred mandatory-payment refusal is expected rather …
     74|       if(table === "budget_items") expect(create.data.code).toBe("BU00…
     75|       else {expect(create.status,JSON.stringify(create.data)).toBe(201…
       |                                                               ^
     76|     } else {
     77|       expect(create.data.code,JSON.stringify(create.data)).toBe("42501…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/10]⎯

 FAIL  tests/budget-b4b2/round4-matrix.test.ts > round 4 missing invariant: aggregate arithmetic must remain readable > budget_line_months: individually legal amounts cannot commit an unreadable sum
AssertionError: expected [Function] to not throw an error but 'Error: budget: a sum of grosze is out…' was thrown

- Expected:
undefined

+ Received:
"Error: budget: a sum of grosze is outside the safe integer range, got 12000000000000111"

 ❯ readable tests/budget-b4b2/round4-matrix.test.ts:52:106
     50|     merchantDisplay:'Invented merchant',descriptionRaw:null,categoryIs…
     51|   })));
     52|   for(let month=1;month<=12;month++) expect(()=>budgetMonthView({plan,…
       |                                                                                                          ^
     53|   expect(()=>prefillPlan({year:plan.year+1,today,categories:plan.categ…
     54|     previousYear:{rows,pins:[],flags:[],sides:plan.sides},
 ❯ tests/budget-b4b2/round4-matrix.test.ts:190:25
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/10]⎯

 FAIL  tests/budget-b4b2/round4-matrix.test.ts > round 4 missing invariant: aggregate arithmetic must remain readable > budget_item_payments: individually legal amounts cannot commit an unreadable sum
AssertionError: expected [Function] to not throw an error but 'Error: budget: a sum of grosze is out…' was thrown

- Expected:
undefined

+ Received:
"Error: budget: a sum of grosze is outside the safe integer range, got 10000000000000315"

 ❯ readable tests/budget-b4b2/round4-matrix.test.ts:52:106
     50|     merchantDisplay:'Invented merchant',descriptionRaw:null,categoryIs…
     51|   })));
     52|   for(let month=1;month<=12;month++) expect(()=>budgetMonthView({plan,…
       |                                                                                                          ^
     53|   expect(()=>prefillPlan({year:plan.year+1,today,categories:plan.categ…
     54|     previousYear:{rows,pins:[],flags:[],sides:plan.sides},
 ❯ tests/budget-b4b2/round4-matrix.test.ts:190:25
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/10]⎯

 FAIL  tests/budget-b4b2/round4-matrix.test.ts > round 4 missing invariant: aggregate arithmetic must remain readable > budget_item_refunds: individually legal amounts cannot commit an unreadable sum
AssertionError: expected [Function] to not throw an error but 'Error: budget: a sum of grosze is out…' was thrown

- Expected:
undefined

+ Received:
"Error: budget: a sum of grosze is outside the safe integer range, got -9999999999999665"

 ❯ readable tests/budget-b4b2/round4-matrix.test.ts:52:106
     50|     merchantDisplay:'Invented merchant',descriptionRaw:null,categoryIs…
     51|   })));
     52|   for(let month=1;month<=12;month++) expect(()=>budgetMonthView({plan,…
       |                                                                                                          ^
     53|   expect(()=>prefillPlan({year:plan.year+1,today,categories:plan.categ…
     54|     previousYear:{rows,pins:[],flags:[],sides:plan.sides},
 ❯ tests/budget-b4b2/round4-matrix.test.ts:190:25
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[6/10]⎯

 FAIL  tests/budget-b4b2/round4-matrix.test.ts > round 4 real COMMIT and timing controls > PostgREST budget_item_payments INSERT must not commit an unreadable aggregate
AssertionError: expected [Function] to not throw an error but 'Error: budget: a sum of grosze is out…' was thrown

- Expected:
undefined

+ Received:
"Error: budget: a sum of grosze is outside the safe integer range, got 10000000000000092"

 ❯ readable tests/budget-b4b2/round4-matrix.test.ts:52:106
     50|     merchantDisplay:'Invented merchant',descriptionRaw:null,categoryIs…
     51|   })));
     52|   for(let month=1;month<=12;month++) expect(()=>budgetMonthView({plan,…
       |                                                                                                          ^
     53|   expect(()=>prefillPlan({year:plan.year+1,today,categories:plan.categ…
     54|     previousYear:{rows,pins:[],flags:[],sides:plan.sides},
 ❯ tests/budget-b4b2/round4-matrix.test.ts:293:25

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[7/10]⎯

 FAIL  tests/budget-b4b2/round4-matrix.test.ts > round 4 real COMMIT and timing controls > PostgREST budget_item_payments UPDATE must not commit an unreadable aggregate
AssertionError: expected [Function] to not throw an error but 'Error: budget: a sum of grosze is out…' was thrown

- Expected:
undefined

+ Received:
"Error: budget: a sum of grosze is outside the safe integer range, got 11000000000000090"

 ❯ readable tests/budget-b4b2/round4-matrix.test.ts:52:106
     50|     merchantDisplay:'Invented merchant',descriptionRaw:null,categoryIs…
     51|   })));
     52|   for(let month=1;month<=12;month++) expect(()=>budgetMonthView({plan,…
       |                                                                                                          ^
     53|   expect(()=>prefillPlan({year:plan.year+1,today,categories:plan.categ…
     54|     previousYear:{rows,pins:[],flags:[],sides:plan.sides},
 ❯ tests/budget-b4b2/round4-matrix.test.ts:293:25

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[8/10]⎯

 FAIL  tests/budget-b4b2/round4-matrix.test.ts > round 4 real COMMIT and timing controls > PostgREST budget_item_refunds INSERT must not commit an unreadable aggregate
 FAIL  tests/budget-b4b2/round4-matrix.test.ts > round 4 real COMMIT and timing controls > PostgREST budget_item_refunds UPDATE must not commit an unreadable aggregate
AssertionError: expected [Function] to not throw an error but 'Error: budget: a sum of grosze is out…' was thrown

- Expected:
undefined

+ Received:
"Error: budget: a sum of grosze is outside the safe integer range, got -9999999999999888"

 ❯ readable tests/budget-b4b2/round4-matrix.test.ts:52:106
     50|     merchantDisplay:'Invented merchant',descriptionRaw:null,categoryIs…
     51|   })));
     52|   for(let month=1;month<=12;month++) expect(()=>budgetMonthView({plan,…
       |                                                                                                          ^
     53|   expect(()=>prefillPlan({year:plan.year+1,today,categories:plan.categ…
     54|     previousYear:{rows,pins:[],flags:[],sides:plan.sides},
 ❯ tests/budget-b4b2/round4-matrix.test.ts:293:25

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[9/10]⎯


 Test Files  2 failed | 236 passed (238)
      Tests  10 failed | 4002 passed | 1 skipped (4013)
   Start at  12:24:46
   Duration  215.60s (transform 1.69s, setup 0ms, import 5.62s, tests 195.19s, environment 9ms)


```
## Migration replay, cleanup and scope limits

`npm run db:reset` exited **0**, replaying the entire local migration chain. Tail, verbatim:

```text
Applying migration 20261003150000_accounts_identification_hash.sql...
Applying migration 20261003160000_deactivate_category_explicit_forget.sql...
Applying migration 20261004100000_soft_month_close.sql...
Applying migration 20261004120000_manual_balances.sql...
Applying migration 20261004140000_sosna_uploads.sql...
Applying migration 20261004160000_own_transfer_pairs.sql...
Applying migration 20261004180000_counterparty_backfill.sql...
Applying migration 20261004200000_member_races.sql...
Applying migration 20261005100000_link_and_break_own_transfer_pairs.sql...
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

Rollback SQL probes never persist any writes. Committed HTTP and COMMIT controls restore `snapshotPublic` and remove invented users; aggregate HTTP cases also remove their temporary item in `finally`. Mutation clones contain schema only and are dropped in `finally`. The local database was reset after the full suite; the targeted suites were then repeated against the replayed schema.

Post-reset targeted output, verbatim:

```text
⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[9/10]⎯


 Test Files  2 failed | 12 passed (14)
      Tests  10 failed | 521 passed (531)
   Start at  12:30:00
   Duration  17.21s (transform 188ms, setup 0ms, import 516ms, tests 15.77s, environment 1ms)


```

Final counts over every public table, auth users and mutation databases (no row contents read), verbatim:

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

Only the four migration seed rows remain (`manual_items` definitions and singleton `pairing_settings`); all financial, budget, category, audit, membership and auth-user data is empty. No production command, real bank API, credential directory, owner's archive/export directory or forbidden financial file was accessed. No dependency was added.

## Unrequested work

No unrequested implementation feature found in `ba295c0`: one migration changed, adding the requested structural checks and documenting the claimed invariant/matrix closure. The missing aggregate requirement is a finding against that closure, not a new feature request. No implementation, migration, config, dependency manifest or spec was edited by this verifier. Changes are confined to `tests/budget-b4b2/` and the three permitted B1 race setup completions.

Not checked: budget screens/browser layout, unbuilt B6 import implementation, production performance or production data. This verdict concerns the member write matrix and preserved backend paths, not completion of the whole budget epic.

Does this step meet its criteria? **No.**
