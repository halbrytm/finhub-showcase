# #123 Budżet B1 — independent verification

Implementation: `edd561b`, `supabase/migrations/20261023100000_budget_plans.sql`.
Spec: `.ai/specs/2026-10-19-budget-2027.md`, §5 and binding §11.
Verifier changed only `tests/budget-b1/`; no implementation, dependency, configuration or existing test changed.

## Finding F1 — AC29 is not satisfied (owner repair path)

`AC29 owner identity repair cannot commit an item with no payment` fails, reproducibly in the full
suite and the budget suite alone. As `postgres`, in one transaction: insert an item with no payment;
UPDATE its ID to a fresh UUID; COMMIT **succeeds**. The item survives with zero payments. This uses only
ordinary INSERT/UPDATE/COMMIT and the explicitly permitted owner identity-repair route, not disabled
triggers, altered constraints, TRUNCATE, or an RLS bypass mutation.

At migration lines **1064–1073**, the deferred event keeps the inserted row's original `new.id` and returns
when that ID is absent. Lines **1085–1088** schedule an item check only on INSERT, not its owner-permitted
ID UPDATE. The old ID has disappeared, but the item has not been deleted: its new ID has no pending check.
The member ID pin blocks this particular route for members; it does not preserve the database invariant
for the owner repair path. The failing test remains unchanged. No implementation fix was made.

## Criteria (quoted from §5) and verdicts

All verdicts below concern **only the B1 database slice named in the brief**. Approval/baseline, pins/flags,
plan-creation seeding, computation, messages and screens are not being certified.

| Criterion, verbatim | Verdict | Proof (test names/groups) |
|---|---|---|
| **AC1.** The system shall hold at most one plan per calendar year. | **satisfied** | DB: `rejects duplicate year through member SQL`, `...postgres SQL`; HTTP: `AC1: duplicate year POST and pinned year PATCH are refused, no row changes`. Member year changes to occupied **and unused** years refused. |
| **AC9.** IF a caller is not a household member with a TOTP-passed session, THEN the system shall neither return nor change any budget data, pin, flag or side. | **satisfied — plan tables** | `B1 AC9 — SQL write-path matrix` (8 tables × 6 callers × 4 verbs), `B1 AC9 — PostgREST matrix...` (8 × 5 × 4); `B1 AC9 — pinned fields, direct authenticated SQL`; `no new trigger function can be executed by any application role`. Existing `household-access.test.ts` allow-list unchanged and passing. |
| **AC11.** WHEN a category is created, the system shall give it the side 4.3 names for new categories. | **satisfied** | `B1 AC11/AC26 — new categories in every draft and approved plan`, four colour/own-transfer combinations, member `add_category` or owner-only own-transfer insertion. |
| **AC20.** IF p is outside 0–100 or n outside 0–6, THEN the system shall reject it. | **satisfied** | `B1 AC20 — refund parameter bounds and completeness`: -1/101, -1/7, missing p/n and parameters on non-refunded lines rejected; 0/0 and 100/6 accepted. |
| **AC26.** WHEN a category is created while a plan exists, the system shall show it in that plan with zeros. | **satisfied — stored rows** | Same category tests assert every draft/approved plan has exactly months 1–12, zero amount/refund and false edit flags; no outside-plan line. Concurrent uncommitted-plan test also checks 12 months. |
| **AC29.** IF an item is saved with no payment, THEN the system shall reject it with „Dodaj co najmniej jedną płatność”. | **not satisfied — database refusal** | **Failing:** `AC29 owner identity repair cannot commit an item with no payment` resolves instead of rejecting with BU009 (F1). Ordinary member paths pass: `B1 AC29 — a payment is mandatory at the transaction boundary`; races `AC29 no-payment commit and last-payment-delete commit fail without SET CONSTRAINTS`, `two deferred payment deletions race at COMMIT itself; exactly one commits`. Both named constraint triggers surface BU009 with SET CONSTRAINTS. Message explicitly belongs to B4b. |
| **AC30.** IF a payment or refund has an amount not greater than zero or a month outside the plan's year, THEN the system shall reject it. | **satisfied** | `B1 AC30 — payment/refund domain`: insert and update amount -1/0/16 digits and month -1/0/13 refused; amounts 1/15 digits and months 1/12 accepted. Refund on inflow and changing a refunded expense to inflow refused, including both concurrency orderings. Months are 1–12 of the parent plan's year, not independent dates. |
| **AC42.** WHEN any plan amount, side, Drobne membership, item, pin or flag is changed, or a plan approved, the system shall record who did it and when in the activity log. | **satisfied — B1 entities** | `B1 AC42 — complete audit of the eight tables`: insert whole new row, delete whole old row, every changeable watched field's old/new values, actor/auth.uid, entity/key, manual source and current transaction time; no-op updates add no log. Category-trigger writes carry the initiating member. Owner with no request has null actor. |
| **Restore rule (§11, not §5):** “Categories are created, retired and restored in the app (`src/lib/categories/manage.ts`); a restored category's line comes back with zeros.” | **satisfied** | `retiring writes nothing to any plan; restore recreates missing lines with zeros, not Drobne`; `restore preserves an existing nonzero line and creates missing sides, but no outside-plan line`. Real `deactivate_category` / `restore_category` RPC functions used as member. |

## Write paths

Each cell lists **SELECT / INSERT / UPDATE / DELETE** in that order. `Y` = reaches the fixture row;
`0` = RLS returns/affects no rows; `!` = SQLSTATE 42501. All combinations were exercised through both SQL
and PostgREST, not inferred from grants. SQL additionally exercises `postgres` on all 32 paths.

| Table | anon | member aal2 | member aal1 | authenticated non-member aal2 | service_role | postgres SQL |
|---|---|---|---|---|---|---|
| budget_plans | !!!! | YYY! | 0!0! | 0!0! | Y!!! | YYYY |
| budget_category_sides | !!!! | YYYY | 0!00 | 0!00 | Y!!! | YYYY |
| budget_lines | !!!! | YYYY | 0!00 | 0!00 | Y!!! | YYYY |
| budget_line_months | !!!! | YYY! | 0!0! | 0!0! | Y!!! | YYYY |
| budget_drobne_members | !!!! | YYYY | 0!00 | 0!00 | Y!!! | YYYY |
| budget_items | !!!! | YY*YY | 0!00 | 0!00 | Y!!! | YYYY |
| budget_item_payments | !!!! | YYYY | 0!00 | 0!00 | Y!!! | YYYY |
| budget_item_refunds | !!!! | YYYY | 0!00 | 0!00 | Y!!! | YYYY |

`*` Item INSERT succeeds in a SQL transaction followed by its payment. Standalone member HTTP item POST
is correctly refused at commit with **BU009**, because no multi-row save RPC exists in B1. This is not a grant refusal.
For plans and Drobne memberships the accessible UPDATE in this matrix is same-value: there is no ordinary mutable
field in B1. Pinned/approval mutations were separately tested and refused.

Direct SQL as `authenticated` independently attempts **every** pinned column:

| Table | Columns changed, each refused with 42501 |
|---|---|
| budget_plans | id, year, created_at |
| budget_category_sides | plan_id, category_id |
| budget_lines | id, plan_id, kind, category_id |
| budget_line_months | line_id, month, currency |
| budget_drobne_members | plan_id, category_id |
| budget_items | id, plan_id, created_at |
| budget_item_payments | id, item_id, currency |
| budget_item_refunds | id, item_id, currency |

A forged legacy JWT role marker does not evade these guards. Member INSERT and UPDATE of each approval field
are refused; an owner-approved fixture cannot be returned to draft by the second member. Forged member creation
timestamps become now(). Owner repairs of year, approval, timestamps, identity/parent keys work when structurally
valid. Currency is PLN-only even for the owner, so there is no valid currency-change audit event to manufacture;
its insert/update refusals and member pin are tested instead. Category trigger writes work in approved plans.

## Concurrency and adversarial results

All races use separate PostgreSQL connections at READ COMMITTED. Lock-order tests hold the first transaction
open until `pg_blocking_pids` proves the other really waits (not just two sequential promises).

| Case | Observed result |
|---|---|
| category line first vs Drobne insert | first commits, second BU004; one representation remains |
| Drobne first vs category line insert | first commits, second BU003; one representation remains |
| two member payment deletes, explicit immediate constraint | first commits, second BU009; one payment remains |
| two member payment deletes, constraint still deferred until actual COMMIT | exactly one commits, the other BU009; one payment remains |
| two members add categories | both stay uncommitted until both trigger calls finish; both commit without deadlock; four lines and 48 zero months across two plans |
| plan row inserted, category added before plan commit | category waits, then both commit; new plan gets the side and 12 zero months |
| category inserted, plan created before category commit | plan waits; its next statement reads the committed category. Seeding that plan is B4b, deliberately not asserted here |
| line refund first / turning refunded off first | second is BU006 / BU005 respectively |
| item refund first / changing kind to inflow first | second is BU008 / BU007 respectively |

**Failing adversarial case:** owner INSERT-without-payment followed by ID repair and COMMIT succeeds (F1).

Other adversarial tests passed: empty/whitespace/NBSP-only names; NBSP edge trimming; 80 Unicode characters
accepted vs 81 refused on insert/update; zero and negative line amounts; ±15-digit line money and 16-digit
refusal; non-PLN money on all three tables; Drobne refunded/duplicate; category line with no category or no
side; membership with no side; exclusion checked from both tables; refund on an unrefunded line by insert/update;
nonzero refund blocks disabling, but zeroing then disabling in one transaction works; duplicate payment months
accepted; deleting an item cascades successfully; owner moving the last payment cannot strand an item;
owner deleting a referenced category is refused and the amount survives.

## Mutations: implementation copy, not repository implementation

A schema-only dump of the local `public`, `auth`, and necessary extension objects was restored in a disposable
local database `budget_b1_mutation`. Required application grants and budget-function revokes were reproduced.
The migration was copied under `/private/tmp`. Only that disposable database's copies of its functions,
constraints, policies and triggers were broken, then restored after each run. The ordinary test database and
repository migration were never mutated. Test connection override refuses any destination other than the
ordinary loopback database or this exact loopback mutation database. HTTP tests were not pointed at the copy.

| Mutation | Test that caught it | Result |
|---|---|---|
| drop year unique constraint | both `rejects duplicate year through ... SQL` | 2 failures: expected 23505, got success |
| make plan field guard SECURITY DEFINER | pinned year and approval field tests | 4 failures: guard bypass / wrong refusal code |
| replace item SELECT policy with true | item outsider and aal1 SELECT matrix cells | 2 failures: one leaked row instead of zero |
| remove refund-percent bound | refunded p=-1 and p=101 tests | 2 failures: invalid values accepted |
| disable both mandatory-payment triggers | immediate-refusal and actual-COMMIT refusal tests | 2 failures: missing BU009 / commit resolved |
| disable new-category trigger | income and ordinary new-category cases | 2 failures: missing plan sides |
| replace restore trigger body with no-op | both restore tests | 2 failures: missing zero lines |
| replace month-log auth.uid() with null | member INSERT audit test | 1 failure: wrong actor |
| remove both Drobne-or-line side locks | both ordering race tests | 2 failures: competing transaction did not wait |
| remove mandatory-payment item lock | two-member payment-delete lock race | 1 failure: competing transaction did not wait |
| remove new-category plan SHARE lock | category while plan is uncommitted | 1 failure: competing transaction did not wait |

**All eleven defects were detected.** The last three fail the explicit contention assertion; this report does
not claim that their later invariant assertions ran after that failure. Targeted mutation invocations use `-t`,
so their “skipped” counts mean unselected tests, not omitted B1 acceptance coverage.

## Scope findings and limitations

- No unrequested implementation feature found. Year/money/name bounds, currency, pinned identities, extra
  two-sided guards and log entities are requested by the implementation brief or the verification brief.
  BU001–BU009, refusal rather than coercion of non-draft inserts, and SHARE plan locks are declared decisions,
  tested rather than treated as bonuses.
- Existing `src/lib/month-lock/changes.ts` filters log reads to `entity = transaction`; budget entities do not
  enter its counted changes. No implementation repair was made.
- B2's future owner-run approval path, B4b seeding a newly created plan, 12-month completeness for arbitrary
  hand-built lines, formula correctness, UI text, and pin/flag tables are outside this task and not certified.
  The supported category-trigger path does create all 12 months.
- Guarantees tested at READ COMMITTED, as the migration explicitly promises; higher isolation levels are not
  being certified. No production/bank endpoint, real records, protected credential directory, or Edge Function
  was used by the added tests. Full-suite sync tests use their existing local stub setup.
- Early failures were verifier-harness issues: fixture category names exceeded the existing 40-character RPC
  limit; driver-decoded bigint/Date objects were compared to JSONB types; service-key requests used a
  publishable API-key header. Fixtures/transport were corrected and whole-row assertions now compare exact
  PostgreSQL JSONB, including timestamp precision. No failing implementation assertion was weakened or deleted.
- The pre-existing skipped test is `tests/categories/sprzedawcy-owner-calls-ac17-ac18.test.ts:100`.
  The pre-existing lint warning is `tests/split-s2/figures.test.ts:156`. Neither was changed.
- Another session's untracked `.ai/review/budget-b3a-impl.md` appeared during verification; untouched and not part
  of the implementation under review.

## Data hygiene

SQL fixture suites use unconditional rollback. HTTP and committed-race suites explicitly delete their invented
plans/categories/users after each test and restore a full public-table snapshot in afterAll (including audit
entries). No original data is replaced by an invented fixture. A final local `npm run db:reset` leaves the
ordinary database empty of household/test data (retaining only migration-defined manual-item/settings seeds); the disposable mutation database is dropped. Empty-table verification follows below.

## Verbatim command evidence

The final budget-only suite contains **375 tests: 374 passed, 1 failed** (264 database tests, 56
category/audit tests, 42 HTTP tests, 13 transaction/race tests). The failing test is F1.

The latest `npm run check` exits **1**: **3446 passed, 2 failed, 1 skipped (3449 total)**. Failures are F1
and the unchanged `tests/speed-114/outputs.test.ts:221` assertion (three changed-after-close rows returned
instead of the expected two). That file subsequently passed 9/9 in isolation; the differing full-suite
condition is not identified, so it remains a reported failure rather than an attributed B1 regression. Earlier complete runs passed before the additional owner-repair probe
was written. That earlier green does not erase the latest failures. Typecheck passed; lint has zero
errors and the one pre-existing warning named above. The full-suite count is re-derived, not copied
from /cto's report. Mutation baselines/output below predate the added F1 probe; the eleven deliberate
mutations were all caught independently of that new regression test.



### Budget suite: `npm test -- budget-b1` (exit 1)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run budget-b1


 RUN  v4.1.11 /path/to/finhub

 ❯ tests/budget-b1/budget-b1-races.test.ts (13 tests | 1 failed) 560ms
     × AC29 owner identity repair cannot commit an item with no payment 17ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b1/budget-b1-races.test.ts > B1 concurrent writes — actual two-session lock contention > AC29 owner identity repair cannot commit an item with no payment
AssertionError: promise resolved "undefined" instead of rejecting

- Expected:
Error {
  "message": "rejected promise",
}

+ Received:
undefined

 ❯ tests/budget-b1/budget-b1-races.test.ts:129:8
    127|       // Owner identity repair is explicitly allowed. It must not eras…
    128|       await tx`update public.budget_items set id=${crypto.randomUUID()…
    129|     })).rejects.toMatchObject({code:"BU009"});
       |        ^
    130|   });
    131|   it("AC29 no-payment commit and last-payment-delete commit fail witho…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 3 passed (4)
      Tests  1 failed | 374 passed (375)
   Start at  17:40:58
   Duration  5.03s (transform 37ms, setup 0ms, import 96ms, tests 4.68s, environment 0ms)
```

### `npm run check` head (exit 1 overall)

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


> finhub@0.1.0 pretest
> node scripts/test-env/index.ts
```

### `npm run check` tail (exit 1)

```text
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
 ❯ tests/budget-b1/budget-b1-races.test.ts (13 tests | 1 failed) 474ms
     × AC29 owner identity repair cannot commit an item with no payment 17ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b1/budget-b1-races.test.ts > B1 concurrent writes — actual two-session lock contention > AC29 owner identity repair cannot commit an item with no payment
AssertionError: promise resolved "undefined" instead of rejecting

- Expected:
Error {
  "message": "rejected promise",
}

+ Received:
undefined

 ❯ tests/budget-b1/budget-b1-races.test.ts:129:8
    127|       // Owner identity repair is explicitly allowed. It must not eras…
    128|       await tx`update public.budget_items set id=${crypto.randomUUID()…
    129|     })).rejects.toMatchObject({code:"BU009"});
       |        ^
    130|   });
    131|   it("AC29 no-payment commit and last-payment-delete commit fail witho…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/speed-114/outputs.test.ts > #114 AC1 — manual histories and independent expected figures > changed/gap filters cannot leak new ids from broader cleared lookups or share clears across members
AssertionError: expected [ …(3) ] to deeply equal [ …(2) ]

- Expected
+ Received

  [
    "74bed677-db4b-4f93-94c8-cd79dc4e3aa7",
    "8d3c8414-4adb-43dc-99d0-6095bc60d49e",
+   "e23ef955-47cf-4781-a215-8f62667e42e9",
  ]

 ❯ tests/speed-114/outputs.test.ts:221:48
    219|     await sql`insert into public.transaction_cleared (user_id, transac…
    220|     const filtered = await loadMonth(previous, { changedAfterClose: tr…
    221|     expect(filtered.rows.map((row) => row.id)).toEqual([cleared, kept]…
       |                                                ^
    222|     expect(filtered.newIds).toEqual([kept]);
    223|     expect(filtered.newIds).not.toContain(outside);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  2 failed | 207 passed (209)
      Tests  2 failed | 3446 passed | 1 skipped (3449)
   Start at  17:37:34
   Duration  182.57s (transform 1.51s, setup 0ms, import 4.78s, tests 164.90s, environment 8ms)
```

### Existing speed file in isolation: `npm test -- tests/speed-114/outputs.test.ts` (exit 0)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/speed-114/outputs.test.ts


 RUN  v4.1.11 /path/to/finhub


 Test Files  1 passed (1)
      Tests  9 passed (9)
   Start at  17:41:24
   Duration  2.15s (transform 100ms, setup 0ms, import 144ms, tests 1.94s, environment 0ms)
```

### Independent rollback-only SQL reproduction of F1

```sql
begin;
insert into public.categories(name) values ('INVENTED deferred rekey category') returning id as category_id \gset
insert into public.budget_plans(year) values (2099) returning id as plan_id \gset
insert into public.budget_items(plan_id,name,kind,category_id)
values (:'plan_id','INVENTED deferred rekey','wydatek',:'category_id') returning id as original_id \gset
update public.budget_items set id=gen_random_uuid() where id=:'original_id';
set constraints budget_items_need_payment immediate;
select i.name, count(p.id) as payments from public.budget_items i
left join public.budget_item_payments p on p.item_id=i.id
where i.plan_id=:'plan_id' group by i.id;
rollback;
```

### Independent SQL reproduction output (expected BU009 absent)

```text
BEGIN
INSERT 0 1
INSERT 0 1
INSERT 0 1
UPDATE 1
SET CONSTRAINTS
          name           | payments 
-------------------------+----------
 INVENTED deferred rekey |        0
(1 row)

ROLLBACK
```

### Mutation baseline before F1 was added (exit 0)

```text

 RUN  v4.1.11 /path/to/finhub


 Test Files  3 passed (3)
      Tests  332 passed (332)
   Start at  17:37:30
   Duration  3.68s (transform 47ms, setup 0ms, import 111ms, tests 3.37s, environment 0ms)
```

### Eleven mutation runs: actual captured output

```text
year-unique: exit 1;  Test Files  1 failed (1) |       Tests  2 failed | 262 skipped (264) | ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯ | AssertionError: unexpected success: expected null to be '23505' // Object.is equality
definer-guard: exit 1;  Test Files  1 failed (1) |       Tests  4 failed | 260 skipped (264) | ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯ | AssertionError: unexpected success: expected null to be '42501' // Object.is equality | AssertionError: new row for relation "budget_plans" violates check constraint "budget_plans_approval_check": expected '23514' to be '42501' // Object.is equality
outsider-read: exit 1;  Test Files  1 failed (1) |       Tests  2 failed | 262 skipped (264) | ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯ | AssertionError: expected 1 to be +0 // Object.is equality
percent-bound: exit 1;  Test Files  1 failed (1) |       Tests  2 failed | 262 skipped (264) | ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯ | AssertionError: unexpected success: expected null to be '23514' // Object.is equality
no-payment: exit 1;  Test Files  2 failed (2) |       Tests  2 failed | 273 skipped (275) | ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯ | AssertionError: unexpected success: expected null to be 'BU009' // Object.is equality | AssertionError: promise resolved "undefined" instead of rejecting
category-add: exit 1;  Test Files  1 failed (1) |       Tests  2 failed | 54 skipped (56) | ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯ | AssertionError: expected [] to have a length of 2 but got +0
restore-line: exit 1;  Test Files  1 failed (1) |       Tests  2 failed | 54 skipped (56) | ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯ | AssertionError: expected [] to have a length of 1 but got +0 | AssertionError: expected [] to have a length of 1 but got +0
audit-actor: exit 1;  Test Files  1 failed (1) |       Tests  1 failed | 55 skipped (56) | ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯ | AssertionError: expected { actor: null, …(9) } to match object { …(6) }
line-drobne-lock: exit 1;  Test Files  1 failed (1) |       Tests  2 failed | 9 skipped (11) | ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯ | Error: The competing transaction never waited on a database lock
payment-lock: exit 1;  Test Files  1 failed (1) |       Tests  1 failed | 10 skipped (11) | ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯ | Error: The competing transaction never waited on a database lock
category-plan-lock: exit 1;  Test Files  1 failed (1) |       Tests  1 failed | 10 skipped (11) | ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯ | Error: The competing transaction never waited on a database lock
```

### Actual policy listing (30 rows)

```text
       tablename       |          policyname          |  cmd   |         qual          |      with_check       
-----------------------+------------------------------+--------+-----------------------+-----------------------
 budget_category_sides | budget_category_sides_delete | DELETE | is_household_member() | 
 budget_category_sides | budget_category_sides_insert | INSERT |                       | is_household_member()
 budget_category_sides | budget_category_sides_select | SELECT | is_household_member() | 
 budget_category_sides | budget_category_sides_update | UPDATE | is_household_member() | is_household_member()
 budget_drobne_members | budget_drobne_members_delete | DELETE | is_household_member() | 
 budget_drobne_members | budget_drobne_members_insert | INSERT |                       | is_household_member()
 budget_drobne_members | budget_drobne_members_select | SELECT | is_household_member() | 
 budget_drobne_members | budget_drobne_members_update | UPDATE | is_household_member() | is_household_member()
 budget_item_payments  | budget_item_payments_delete  | DELETE | is_household_member() | 
 budget_item_payments  | budget_item_payments_insert  | INSERT |                       | is_household_member()
 budget_item_payments  | budget_item_payments_select  | SELECT | is_household_member() | 
 budget_item_payments  | budget_item_payments_update  | UPDATE | is_household_member() | is_household_member()
 budget_item_refunds   | budget_item_refunds_delete   | DELETE | is_household_member() | 
 budget_item_refunds   | budget_item_refunds_insert   | INSERT |                       | is_household_member()
 budget_item_refunds   | budget_item_refunds_select   | SELECT | is_household_member() | 
 budget_item_refunds   | budget_item_refunds_update   | UPDATE | is_household_member() | is_household_member()
 budget_items          | budget_items_delete          | DELETE | is_household_member() | 
 budget_items          | budget_items_insert          | INSERT |                       | is_household_member()
 budget_items          | budget_items_select          | SELECT | is_household_member() | 
 budget_items          | budget_items_update          | UPDATE | is_household_member() | is_household_member()
 budget_line_months    | budget_line_months_insert    | INSERT |                       | is_household_member()
 budget_line_months    | budget_line_months_select    | SELECT | is_household_member() | 
 budget_line_months    | budget_line_months_update    | UPDATE | is_household_member() | is_household_member()
 budget_lines          | budget_lines_delete          | DELETE | is_household_member() | 
 budget_lines          | budget_lines_insert          | INSERT |                       | is_household_member()
 budget_lines          | budget_lines_select          | SELECT | is_household_member() | 
 budget_lines          | budget_lines_update          | UPDATE | is_household_member() | is_household_member()
 budget_plans          | budget_plans_insert          | INSERT |                       | is_household_member()
 budget_plans          | budget_plans_select          | SELECT | is_household_member() | 
 budget_plans          | budget_plans_update          | UPDATE | is_household_member() | is_household_member()
(30 rows)
```

### Final `npm run db:reset` (exit 0), verbatim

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
Restarting containers...
Finished supabase db reset on branch main.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

### Post-reset counts: every public table, auth users, mutation DB

```text
CREATE TABLE
DO
        table_name        | rows 
--------------------------+------
 account_uploads          |    0
 accounts                 |    0
 activity_log             |    0
 backups                  |    0
 balances                 |    0
 bank_connections         |    0
 banner_dismissals        |    0
 budget_category_sides    |    0
 budget_drobne_members    |    0
 budget_item_payments     |    0
 budget_item_refunds      |    0
 budget_items             |    0
 budget_line_months       |    0
 budget_lines             |    0
 budget_plans             |    0
 categories               |    0
 closed_months            |    0
 connection_accesses      |    0
 household_members        |    0
 manual_balances          |    0
 manual_items             |    3
 member_profiles          |    0
 member_seen              |    0
 merchant_categories      |    0
 merchant_settings        |    0
 pairing_settings         |    1
 raw_payloads             |    0
 split_save_requests      |    0
 sync_runs                |    0
 transaction_cleared      |    0
 transaction_comments     |    0
 transaction_pair_breaks  |    0
 transaction_pair_members |    0
 transaction_pairs        |    0
 transaction_split_parts  |    0
 transactions             |    0
(36 rows)

 auth_users 
------------
          0
(1 row)

 mutation_databases 
--------------------
                  0
(1 row)
```

Does this step meet its criteria? **No.**
