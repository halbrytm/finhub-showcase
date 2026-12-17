# #124 Budżet B2 — independent verification

## Verdict: no

Only `tests/budget-b2/` was changed. No implementation, migration, configuration, dependency or spec was changed.
No production operation, bank call, real household export or credential file was used.

## Findings

1. **AC9 not satisfied — service_role reads the baseline without a member/session.**
   `supabase/migrations/20261024110000_budget_approval.sql:123` grants SELECT to `service_role`, which bypasses RLS. The
   direct-SQL test, with empty JWT claims, reads all 103 fixture baseline rows. Both approval paths
   are correctly refused. The earlier implementation brief explicitly requested this SELECT grant;
   the verification brief explicitly refuses it, and spec AC9 requires membership plus TOTP.
   This is a contract conflict to resolve, not a reason to mark the criterion satisfied.
2. **AC4 not satisfied — an approved plan with an empty baseline can be deleted by postgres.**
   A valid empty draft can be approved with confirmed count 0. No baseline row is produced, so the
   baseline's NO ACTION foreign key (`20261024110000_budget_approval.sql:74`) cannot protect the plan. A subsequent owner DELETE succeeds.
   No test disables constraints or triggers to produce this state. A populated baseline does protect
   its plan from deletion, and baseline UPDATE/DELETE/TRUNCATE guards work for all tested roles.

## Criteria — quotations from spec §5

> **AC3.** WHEN a member approves a draft, the system shall set its status to *zatwierdzony*.

> **AC4.** WHILE a plan is approved, the system shall show for every month the baseline planned expenses and inflows
> stored at approval, whatever is later edited, added, moved, deleted, re-sided or retired.

> **AC6.** IF a plan is approved, THEN the system shall not offer approval again.

> **AC7.** WHEN a member approves a plan with suggestions not kept, the system shall state their number and leave them
> out of the plan.

> **AC9.** IF a caller is not a household member with a TOTP-passed session, THEN the system shall neither return nor
> change any budget data, pin, flag or side.

> **AC42.** WHEN any plan amount, side, Drobne membership, item, pin or flag is changed, or a plan approved, the system
> shall record who did it and when in the activity log.

The §11 task split and verification brief bind the scope below. Screens, stating the number on screen,
not offering the approval control again, and baseline display/loading are not claimed as verified.

| Criterion in B2's scope | Verdict | Test evidence (names in `approval.test.ts` or `races.test.ts`) |
|---|---|---|
| AC3 | **satisfied** | `either member approves a draft; server stamps, count and no stored request`; `direct request works and duplicate multirow requests roll back the entire approval`. Approving member, timestamp, final status, return count and empty request table checked. |
| AC4 stored side | **not satisfied** | `even an approved empty plan cannot be deleted` fails: refusal expected true, got false. Passing: `12-month side invariant and every source identity, including retired/refunded/Drobne/duplicate months`; `baseline survives each edit/add/move/delete/re-side/retirement and copied identity rename`; role-specific immutability tests; numeric boundaries; concurrent multirow plan snapshot test. |
| AC6 database | **satisfied** | `second approval refuses without changing snapshot or approval audit`; `two concurrent approvals have exactly one winner and one final baseline`; duplicate multirow request test. One concurrent winner, loser BU022, one status audit entry. |
| AC7 database | **satisfied** | Five `wrong/null confirmed count` tests; two sequential `changed suggestion count` tests; two concurrent keep/unkeep tests; `approval discards only the chosen plan suggestions`. Incorrect confirmation gives BU023; no partial item/payment/refund deletion, baseline, approval or deletion audit remains. |
| AC9 baseline/approve | **not satisfied** | `role matrix: service_role baseline read and both approval paths` fails. Other role cases pass, as do `direct status bypass and baseline inserts refused; live policies and definer allow-list`. Only authenticated-executable definer is `is_household_member()`; anon cannot execute any public function. |
| AC42 approval | **satisfied** | `approval and cascaded item/payment/refund/pin deletions record approving member and time`. Three approval field entries and deletions for two suggestions, six payments, two refunds and a pin; approving second member as actor. Pin seeded through the supported owner carry marker because normal member pinning to a suggestion is correctly forbidden. |

## Role table

SQL role changes use `tests/rls/support.ts`; all users and amounts are invented. “No rows” is RLS
refusal to disclose, not an SQL exception. In the matrix the RPC approves a separate empty draft;
the following direct request is intentionally a duplicate for members. The separate direct-request
test also demonstrates successful approval with a populated baseline.

| Caller | Baseline SELECT | Approve RPC | Direct request INSERT |
|---|---|---|---|
| Member aal2 | 103 rows | allowed | BU022 (already approved) |
| Second member aal2 | 103 rows | allowed | BU022 (already approved) |
| Member aal1 | 0 rows | 42501 | 42501 |
| Non-member aal2 | 0 rows | 42501 | 42501 |
| anon, no claims | 42501 | 42501 | 42501 |
| service_role, no claims | **103 rows — violation** | 42501 | 42501 |
| authenticated, no claims | 0 rows | 42501 | 42501 |

For anon, member aal2 and service_role, all baseline UPDATE/DELETE/TRUNCATE and populated-plan DELETE
attempts are refused. For postgres, baseline UPDATE/DELETE/TRUNCATE produce BU020 and populated-plan
DELETE is refused by the foreign key. Its **empty approved-plan DELETE succeeds**. Owner SELECT is
used for fixture inspection and invariant checks; the claimless application session above is
`authenticated`, not an owner maintenance session.

Live `pg_policies` lists exactly B2's baseline SELECT and request INSERT policies, each using
`is_household_member()`; no claim is made about policies not enumerated by that test.

## Independent invariant and adversarial cases

The test reads the exact inserted current plan into `Plan`, calls `budgetMonthView` before approval,
then independently signs and sums baseline rows by month/side. All 24 month/side comparisons match.
It additionally checks each stored line/refund amount and the item name/kind/category/payment
identity; equal totals cannot hide swapped lines. The sample has **103 rows**: 72 line, 24 line-refund,
6 item-payment, 1 item-refund. None belongs to the discarded suggestions or excluded lines.

Adversarial cases exercised:

- Retired category with twelve zero amounts but nonzero refunds: neither amounts nor refunds copied.
- Retired category with nonzero amounts: retained. Active zero and negative-amount lines: retained.
- Refunded line on Przychody: refunds stay on that side. A stored poza_planem line is excluded.
- Drobne with a member re-sided to Przychody: stored Drobne remains Wydatki.
- Two payments in January for one item: both copied, not overwritten or deduplicated.
- Positive and negative 15-digit stored money boundaries: exact strings copied, no float loss.
- Subsequent amount/refund edit, category add, payment month move, item rename, item deletion,
  category re-side, retirement, and Drobne membership move: every baseline row remains identical.
- Wrong counts -1, 0, 1, 3 and NULL, unknown/null plan IDs, stale counts after sequential and concurrent
  keep/unkeep, duplicate requests in a single statement, and another year's suggestion: refusal or
  isolation as required, without partial approval.
- Two queued concurrent approvers: PostgreSQL lock waits observed, exactly one success.
- Category creation through `add_category` completes while approval holds the plan row lock.
- A concurrent atomic line/payment/refund edit cannot freeze a mixture of old and new versions.
  A test-only temporary-schema trigger pauses the first baseline tuple after snapshot acquisition;
  the trigger and helper are removed in `finally`. No stored data is altered by that hook.

## Mutation testing

All mutations ran on **a disposable local database**, `budget_b2_mutation`, not on the repository's
SQL or ordinary test database. Schema SQL copies and logs lived in `/tmp/b2-mutations/`. Original
function bodies/triggers were restored in `finally` after each mutation. Controls on the completed
clone reproduced the same two genuine failures and 30 passes before the later three tests were added.

The first clone lacked `unaccent`; its two audit mutation failures were infrastructure failures and
were **not** counted. The extension and migration-defined pairing-settings seed were installed and
all mutations rerun. The initial four-INSERT mutation survived the first snapshot test: a relation
lock paused before snapshot acquisition, so it did not force the necessary interleaving. The test
was strengthened with the tuple-stage advisory gate; the rerun catches the mixed baseline
`[1000, 12110, 830]`, which is neither committed version. No failing expectation was weakened.

| Mutation | Test detecting it | Observed failure |
|---|---|---|
| Wrong approved_by | AC3 member stamp | Actual actor differs from approving second member |
| Remove trigger membership gate | aal1 role matrix | Approval allowed instead of 42501 |
| Remove confirmed-count check | Wrong count 1 | Approval allowed instead of BU023 |
| Permit second approval | AC6 second approval | Allowed instead of BU022 |
| Refunds forced onto Wydatki | 12-month/source invariant | Przychody refund-side assertion false |
| Include retired-zero line | 12-month/source invariant | 127 baseline rows instead of 103 |
| Disable UPDATE/DELETE guard | postgres immutability | Mutation succeeds instead of refusal |
| Disable TRUNCATE guard | postgres immutability | TRUNCATE succeeds instead of refusal |
| Disable approval log trigger | AC42 | No three approval field entries |
| Disable cascade pin log | AC42 | No pin deletion entry |
| Change NO KEY UPDATE to FOR UPDATE | concurrent add_category | Category call reaches statement timeout waiting on incompatible lock |
| Four separate snapshot INSERTs | concurrent multirow plan edit | Mixed old line/new payments and refund |

All 12 corrected mutation runs fail their targeted tests. No mutation uses the two already-red tests
as its detection target. The ordinary database's approval code was never mutated.

## Unrequested work and limits

No unrequested implementation changes found in the B2 migration. The request table, error codes,
constraints, trigger design and B5b pagination note were explicitly requested in its implementation
brief. The contradictory service_role SELECT permission is finding 1, not a bonus or hidden waiver.
B1 and B3a are dependencies, not re-accepted wholesale here. No screen/browser claim is made.

Cleanup uses `snapshotPublic` (replica-mode restoration, including audit rows), plus `dropUsers` for
invented auth users/memberships. Rolled-back tests use savepoints for expected refusals. Final reset
and counts below independently establish the database is empty of household/test data; migration
seed rows are retained.

## Command evidence

An early full-suite attempt accidentally overlapped another ordinary-database test invocation. Its
results are invalid as regression evidence and were discarded. The database was reset again; the
final targeted run and full `npm run check` below ran **sequentially**, followed by another reset.
Mutation tests used a different database and had already finished before that sequence.

### Final isolated B2 suite — exit 1 (33 passed, 2 failed)

`npm test -- budget-b2 --disableConsoleIntercept`

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run budget-b2 --disableConsoleIntercept


 RUN  v4.1.12 /path/to/finhub

month | view expenses | baseline expenses | view inflows | baseline inflows
1 | 5241 | 5241 | 2187 | 2187
2 | 9874 | 9874 | 3766 | 3766
3 | 14811 | 14811 | 5649 | 5649
4 | 19748 | 19748 | 7532 | 7532
5 | 24685 | 24685 | 9415 | 9415
6 | 29622 | 29622 | 11298 | 11298
7 | 34559 | 34559 | 13181 | 13181
8 | 39496 | 39496 | 15064 | 15064
9 | 44433 | 44433 | 16947 | 16947
10 | 49370 | 49370 | 18830 | 18830
11 | 54307 | 54307 | 20713 | 20713
12 | 60068 | 60068 | 23503 | 23503
role-read member rows=103
role-path member rpc allowed
role-path member request BU022
role-read second rows=103
role-path second rpc allowed
role-path second request BU022
role-read aal1 rows=0
role-path aal1 rpc 42501
role-path aal1 request 42501
role-read outsider rows=0
role-path outsider rpc 42501
role-path outsider request 42501
role-read anon 42501
role-path anon rpc 42501
role-path anon request 42501
role-read service_role rows=103
role-path service_role rpc 42501
role-path service_role request 42501
role-read claimless rows=0
role-path claimless rpc 42501
role-path claimless request 42501
B2 pg_policies [{"tablename":"budget_approve_requests","policyname":"budget_approve_requests_insert","qual":null,"with_check":"is_household_member()"},{"tablename":"budget_baseline","policyname":"budget_baseline_select","qual":"is_household_member()","with_check":null}]
 ❯ tests/budget-b2/approval.test.ts (30 tests | 2 failed) 2114ms
     × AC4: even an approved empty plan cannot be deleted 65ms
     × AC9 role matrix: service_role baseline read and both approval paths 68ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b2/approval.test.ts > #124 approval acceptance > AC4: even an approved empty plan cannot be deleted
AssertionError: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ tests/budget-b2/approval.test.ts:115:101
    113|       await tx`select public.budget_approve(${p!.id},0)`;
    114|       await becomeOwner(tx);
    115|       expect((await attempt(tx,sp=>sp`delete from public.budget_plans …
       |                                                                                                     ^
    116|     });
    117|   });
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ tests/budget-b2/approval.test.ts:110:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/budget-b2/approval.test.ts > #124 approval acceptance > AC9 role matrix: service_role baseline read and both approval paths
AssertionError: service_role must not read baseline unless aal2 member: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ tests/budget-b2/approval.test.ts:219:115
    217|         await become(tx,role,id,identity==='aal1'?'aal1':'aal2');
    218|         const read=await attempt(tx,sp=>sp`select * from public.budget…
    219|         expect.soft(read.refused || read.rows.length===0,`${identity} …
       |                                                                                                                   ^
    220|         console.log('role-read',identity,read.code??`rows=${read.rows.…
    221|         for(const direct of [false,true]) {
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/budget-b2/approval.test.ts:213:7

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed | 1 passed (2)
      Tests  2 failed | 33 passed (35)
   Start at  21:43:06
   Duration  2.84s (transform 40ms, setup 0ms, import 88ms, tests 2.63s, environment 0ms)

```

### Corrected mutation harness — exit 0; each of 12 targeted test commands exits 1

`python3 tests/budget-b2/mutations.py` — verbatim captured output (per-run tails):

```text
wrong-approver: exit=1

 ❯ tests/budget-b2/approval.test.ts:20:66
     18|       expect((await approve(tx, f, 2, f.second))[0]!.discarded).toBe(2…
     19|       const [p] = await tx`select status,approved_at,approved_by from …
     20|       expect(p!.status).toBe('approved'); expect(p!.approved_by).toBe(…
       |                                                                  ^
     21|       expect(p!.approved_at).toEqual(start!.time);
     22|       await becomeOwner(tx);
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ tests/budget-b2/approval.test.ts:16:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

member-gate-removed: exit=1
    173|           console.log('role-path',identity,direct?'request':'rpc',resu…
    174|           // First member path approves, second path must reject dupli…
    175|           expect(result.code).toBe(member?(direct?'BU022':null):'42501…
       |                               ^
    176|         }
    177|       });
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/budget-b2/approval.test.ts:163:7

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

count-check-removed: exit=1

 ❯ tests/budget-b2/approval.test.ts:117:97
    115|     await sql.begin(async tx=>{
    116|       await become(tx,'authenticated',f.member);
    117|       expect((await attempt(tx,sp=>sp`select public.budget_approve(${f…
       |                                                                                                 ^
    118|       await becomeOwner(tx);
    119|       expect(await tx`select * from public.budget_items where plan_id=…
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ tests/budget-b2/approval.test.ts:115:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

second-approval-allowed: exit=1

 ❯ tests/budget-b2/approval.test.ts:107:90
    105|     await sql.begin(async tx=>{
    106|       await become(tx,'authenticated',f.second);
    107|       expect((await attempt(tx,sp=>sp`select public.budget_approve(${f…
       |                                                                                          ^
    108|     });
    109|     expect(await baseline(sql,f)).toEqual(before);
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ tests/budget-b2/approval.test.ts:105:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

refund-on-wrong-side: exit=1

- true
+ false

 ❯ tests/budget-b2/approval.test.ts:35:114
     33|     expect(rows.filter(r=>r.category_id===f.cats[2] || r.category_id==…
     34|     expect(rows.filter(r=>r.category_id===f.cats[1] && r.source==='lin…
     35|     expect(rows.filter(r=>r.category_id===f.cats[1] && r.source==='lin…
       |                                                                                                                  ^
     36|     expect(rows.filter(r=>r.line_kind==='drobne').every(r=>r.side==='w…
     37|     expect(rows.filter(r=>r.item_id===f.items[0] && r.source==='item_p…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

retired-zero-included: exit=1

- 103
+ 127

 ❯ tests/budget-b2/approval.test.ts:32:18
     30|     const rows = await baseline(sql, f);
     31|     // Six counted lines (including zero and negative), two refund lin…
     32|     expect(rows).toHaveLength(103);
       |                  ^
     33|     expect(rows.filter(r=>r.category_id===f.cats[2] || r.category_id==…
     34|     expect(rows.filter(r=>r.category_id===f.cats[1] && r.source==='lin…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

baseline-row-guard-disabled: exit=1
     87|           (sp: typeof tx)=>sp`truncate public.budget_baseline`,
     88|           (sp: typeof tx)=>sp`delete from public.budget_plans where id…
     89|         ]) expect((await attempt(tx,op)).refused).toBe(true);
       |                                                   ^
     90|       });
     91|     });
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/budget-b2/approval.test.ts:82:7

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

baseline-truncate-guard-disabled: exit=1
     87|           (sp: typeof tx)=>sp`truncate public.budget_baseline`,
     88|           (sp: typeof tx)=>sp`delete from public.budget_plans where id…
     89|         ]) expect((await attempt(tx,op)).refused).toBe(true);
       |                                                   ^
     90|       });
     91|     });
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/budget-b2/approval.test.ts:82:7

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

approval-log-disabled: exit=1
-   "status",
- ]
+ []

 ❯ tests/budget-b2/approval.test.ts:147:45
    145|     const logs=await sql`select * from public.activity_log where actor…
    146|     const approval=logs.filter(l=>l.entity==='budget_plan' && l.entity…
    147|     expect(approval.map(l=>l.field).sort()).toEqual(['approved_at','ap…
       |                                             ^
    148|     expect(approval.find(l=>l.field==='status')!.new_value).toBe('appr…
    149|     expect(approval.find(l=>l.field==='approved_by')!.new_value).toBe(…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

cascade-pin-log-disabled: exit=1

- 1
+ 0

 ❯ tests/budget-b2/approval.test.ts:152:111
    150|     for (const [entity,id] of [['budget_item',f.items[2]],['budget_ite…
    151|       ...f.payments.slice(6).map(id=>['budget_item_payment',id]), ...f…
    152|       expect(logs.filter(l=>l.entity===entity && l.entity_id===id && l…
       |                                                                                                               ^
    153|     }
    154|     expect(logs.every(l=>l.actor===f.second && new Date(l.at).getTime(…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

strong-plan-lock: exit=1
 ❯ Socket.data node_modules/postgres/src/connection.js:324:9
 ❯ cachedError node_modules/postgres/src/query.js:170:23
 ❯ new Query node_modules/postgres/src/query.js:36:24
 ❯ sql node_modules/postgres/src/index.js:112:11
 ❯ tests/budget-b2/races.test.ts:85:15
     83|     await sql.begin(async tx=>{
     84|       await tx`set local statement_timeout='3s'`; await become(tx,'aut…
     85|       await tx`select public.add_category('Invented B2 race','neutral'…
       |               ^
     86|     });
     87|   } finally {g.release();await g.done;}

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

four-snapshot-inserts: exit=1
      830,
+   ],
  ]

 ❯ tests/budget-b2/races.test.ts:130:46
    128|   const payment=rows.filter(r=>r.source==='item_payment').reduce((n,r)…
    129|   const refund=rows.filter(r=>r.source==='item_refund').reduce((n,r)=>…
    130|   expect([[1000,1211,83],[10000,12110,830]]).toContainEqual([line,paym…
       |                                              ^
    131| });
    132|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

```

### Clean sequential `npm run check` — exit 1

Typecheck passes; lint passes with the existing unused `_raw` warning in `tests/split-s2/figures.test.ts`.
The complete suite reports **2 failed, 3685 passed, 1 skipped; 218 of 219 files pass**. Both failures
are the B2 findings above. The implementer's reported `speed-114` failure did not reproduce in this clean run.

Verbatim first 21 lines and final 110 lines:

```text

> finhub@0.1.0 check
> npm run typecheck && npm run lint && npm run test


> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)


```

```text

stdout | tests/budget-b2/approval.test.ts > #124 approval acceptance > AC9 role matrix: service_role baseline read and both approval paths
role-path service_role rpc 42501

stdout | tests/budget-b2/approval.test.ts > #124 approval acceptance > AC9 role matrix: service_role baseline read and both approval paths
role-path service_role request 42501

 ❯ tests/budget-b2/approval.test.ts (30 tests | 2 failed) 2537ms
     × AC4: even an approved empty plan cannot be deleted 78ms
     × AC9 role matrix: service_role baseline read and both approval paths 84ms
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b2/approval.test.ts > #124 approval acceptance > AC4: even an approved empty plan cannot be deleted
AssertionError: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ tests/budget-b2/approval.test.ts:115:101
    113|       await tx`select public.budget_approve(${p!.id},0)`;
    114|       await becomeOwner(tx);
    115|       expect((await attempt(tx,sp=>sp`delete from public.budget_plans …
       |                                                                                                     ^
    116|     });
    117|   });
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ tests/budget-b2/approval.test.ts:110:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/budget-b2/approval.test.ts > #124 approval acceptance > AC9 role matrix: service_role baseline read and both approval paths
AssertionError: service_role must not read baseline unless aal2 member: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ tests/budget-b2/approval.test.ts:219:115
    217|         await become(tx,role,id,identity==='aal1'?'aal1':'aal2');
    218|         const read=await attempt(tx,sp=>sp`select * from public.budget…
    219|         expect.soft(read.refused || read.rows.length===0,`${identity} …
       |                                                                                                                   ^
    220|         console.log('role-read',identity,read.code??`rows=${read.rows.…
    221|         for(const direct of [false,true]) {
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/budget-b2/approval.test.ts:213:7

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed | 218 passed (219)
      Tests  2 failed | 3685 passed | 1 skipped (3688)
   Start at  21:43:18
   Duration  181.09s (transform 1.20s, setup 0ms, import 4.54s, tests 163.17s, environment 8ms)

```

### Final `npm run db:reset` — exit 0, complete output

```text

> finhub@0.1.0 db:reset
> supabase db reset

Resetting local database...
Recreating database...
Initialising schema...
Seeding globals from roles.sql...
Applying migration 20260918210515_initial_schema.sql...
Applying migration 20260919162115_connection_access_budget.sql...
Applying migration 20260919171400_account_resume_state.sql...
Applying migration 20260919180500_raw_payloads_http_status.sql...
Applying migration 20260920181559_balances_reference_date_nullable.sql...
Applying migration 20260921103000_backups_table.sql...
Applying migration 20260921120000_sync_runs_status_check.sql...
Applying migration 20260922132000_future_public_table_defaults.sql...
Applying migration 20260923090000_sync_runs_status_nothing_synced.sql...
Applying migration 20260923110000_scheduled_sync.sql...
Applying migration 20260929150000_local_time_schedule.sql...
Applying migration 20260929180000_merchant_source_and_settings.sql...
Applying migration 20260930120000_household_member_requires_aal2.sql...
Applying migration 20260930130000_household_members_select_requires_aal2.sql...
Applying migration 20260930150000_transactions_paging_and_excluded_from_totals.sql...
Applying migration 20260930170000_activity_log.sql...
Applying migration 20260930180000_categories_color_group.sql...
Applying migration 20260930190000_pick_and_undo.sql...
Applying migration 20261001100000_transactions_origin_and_cash_rows.sql...
Applying migration 20261001110000_activity_log_cash_rows.sql...
Applying migration 20261001120000_closed_months_and_month_lock.sql...
Applying migration 20261001130000_card_holds.sql...
Applying migration 20261001140000_visibility_in_job1_rpcs.sql...
Applying migration 20261001150000_visibility_pending_holds.sql...
Applying migration 20261001160000_transactions_inserted_at.sql...
Applying migration 20261002100000_job2_seen_state.sql...
Applying migration 20261002110000_job2_cleared_on_transaction_update.sql...
Applying migration 20261002120000_job2_transaction_comments.sql...
Applying migration 20261002130000_job2_set_excluded.sql...
Applying migration 20261002140000_job2_set_excluded_noop.sql...
Applying migration 20261003100000_job3_banner_dismissals.sql...
Applying migration 20261003110000_job4_categories.sql...
Applying migration 20261003120000_job4_merchant_rpcs.sql...
Applying migration 20261003130000_job5_carries.sql...
Applying migration 20261003140000_job5_job2_carries.sql...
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
Restarting containers...
Finished supabase db reset on branch budget-db.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

### Sequential command exit statuses

```text
targeted_exit=1 check_exit=1 final_reset_exit=0
```

### Post-reset local database counts — exit 0

The final reset also removed the disposable database: an attempted subsequent DROP reported
`database "budget_b2_mutation" does not exist`; the explicit catalog check below confirms its absence.
Only the three migration-seeded manual items and singleton pairing-settings row remain.

```text
CREATE TABLE
DO
        table_name        | row_count 
--------------------------+-----------
 account_uploads          |         0
 accounts                 |         0
 activity_log             |         0
 backups                  |         0
 balances                 |         0
 bank_connections         |         0
 banner_dismissals        |         0
 budget_approve_requests  |         0
 budget_baseline          |         0
 budget_category_sides    |         0
 budget_drobne_members    |         0
 budget_item_payments     |         0
 budget_item_refunds      |         0
 budget_items             |         0
 budget_line_months       |         0
 budget_lines             |         0
 budget_one_offs          |         0
 budget_pins              |         0
 budget_plans             |         0
 categories               |         0
 closed_months            |         0
 connection_accesses      |         0
 household_members        |         0
 manual_balances          |         0
 manual_items             |         3
 member_profiles          |         0
 member_seen              |         0
 merchant_categories      |         0
 merchant_settings        |         0
 pairing_settings         |         1
 raw_payloads             |         0
 split_save_requests      |         0
 sync_runs                |         0
 transaction_cleared      |         0
 transaction_comments     |         0
 transaction_pair_breaks  |         0
 transaction_pair_members |         0
 transaction_pairs        |         0
 transaction_split_parts  |         0
 transactions             |         0
(40 rows)

 auth_users 
------------
          0
(1 row)

 b2_mutation_databases 
-----------------------
                     0
(1 row)

 b2_test_triggers 
------------------
                0
(1 row)

```

Does this step meet its criteria: no.
