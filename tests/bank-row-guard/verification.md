# Task 21 verification — imported transaction guard

Verifier: fresh Codex session, 2026-10-25. Implementation unchanged. All changes are under `tests/`.
Decision source: task 21 brief and task 20's original brief/report read with `git show origin/done/20-bank-row-guard:…`.
Also read AGENTS.md, current state/handoff, soft-close, Sosna/pairing, split and budget criteria relevant to the writers.

## Independent baseline

Ran `npm run db:reset` first (exit 0), then `npm test` before reconciling the existing tests. This branch has more tests than the implementer's branch; its reported total was not reused.

```text
 Test Files  10 failed | 242 passed (252)
      Tests  15 failed | 4289 passed | 1 skipped (4305)
   Start at  00:12:57
   Duration  233.47s (transform 1.49s, setup 0ms, import 5.59s, tests 214.34s, environment 9ms)
```

All 15 failures were reproduced. None was a legitimate app path broken by the guard. Their exact reconciliation is below.

## Verdict by check

The new test file is `tests/bank-row-guard/guard.test.ts`; `npm test -- bank-row-guard` selects it.

| Brief check | Verdict | Evidence / test names |
|---|---|---|
| A member cannot change any imported field on either origin | Satisfied | 48 parameterized tests: `bank/upload: refuses changing pinned <column> before any other trigger can hide it`. Explicitly enumerate all 24 pinned columns; `enumerates every pinned column independently of the guard` compares that independent inventory with the live schema. No field was inferred from the guard's allowlist. |
| Category and exclusion writes remain legal | Satisfied | `bank/upload: permits category fields, exclusion and a no-op, but refuses DELETE`; existing RPC tests below verify actual application calls. |
| No origin conversion | Satisfied | `allows manual create/edit/delete and refuses manual-to-imported origin flips`; `every cross-origin conversion, including a valid bank-to-cash rewrite, is refused`; both imported origins' pinned-origin tests. |
| INSERT rules | Satisfied | `refuses bank INSERT even with a conflict; upload INSERT requires a disconnected account`; real Sosna RPC tests exercise first upload, re-upload, concurrent uploads, connected-account refusal and uploaded categorisation. |
| DELETE only manual | Satisfied | Both imported-origin DELETE tests require 42501; manual lifecycle returns one deleted row; separate service/postgres tests delete both imported origins. |
| Trusted writers and definer functions unaffected | Satisfied | `authenticated-owned definer stays constrained; owner definer and trusted roles retain imported writes`; `service_role/postgres can delete both imported origins`; existing sync upsert, split-save, hold-carry and pair-break suites. |
| Forged markers / JWT role cannot bypass | Satisfied | `forged JWT role and all known finhub markers confer no authority`: actual current role stays authenticated; JWT claims say service_role; sets source, pair_hold, pair_removal, split_before, split_save (plus invented markers); both bank amount and upload date writes still return 42501. Authenticated-owned SECURITY DEFINER is independently refused. |
| Additional adversarial cases | Satisfied | `nullable data cannot be cleared; mixed allowed/forbidden writes are atomic`; `a newly added imported field is pinned without a guard amendment`; same-value update; unknown/invalid account and FK targets in individual attacks; direct trigger execute privileges and invoker/search_path inspection. |
| Every app path remains legal | Satisfied | Writer inventory and executable regression evidence below. |
| Existing failures reconciled and full check green | Satisfied | All 15 original failures reconciled; final full check exits 0, 4365 passed / 1 pre-existing skipped. The earlier timing-only failure and unchanged isolated recheck are retained below. |
| Leave the local DB empty | Satisfied | Final db:reset exits 0; all 41 non-seed public tables, auth.users, transactions and activity_log empty. Only migration seeds remain; mutation database and fixture functions absent. |

### Every current writer, checked independently

Searched all `src` RPC calls and direct transaction writes; read latest migration bodies and queried live `pg_proc` for transaction-writing bodies, rather than relying on the migration header. The live database returned exactly ten SQL writers:

```text
            proname            | prosecdef |  owner
-------------------------------+-----------+----------
 apply_split_save_request      | t         | postgres
 carry_category_on_pair        | f         | postgres
 carry_category_to_partner     | f         | postgres
 categorise_uploaded_rows      | f         | postgres
 pair_hold                     | t         | postgres
 pick_category                 | f         | postgres
 record_transaction_pair_break | t         | postgres
 set_excluded                  | f         | postgres
 undo_pick                     | f         | postgres
 upload_sosna_file            | f         | postgres
(10 rows)
```

| App path | Transaction write / authority | Executable regression evidence |
|---|---|---|
| Categorising, undo, merchant memory | Invoker: category_id/category_source only; merchant settings/pairs live separately | `categorise/pick-rpc.test.ts`: `AC18/AC19/AC21/AC26/AC48/AC51: saves only the picked row and a card pair; undo deletes a new pair and logs the restoration`, existing-pair and mixed-key undo tests; `categorise/turned-off-rpc.test.ts`, `categories-db/` and categorisation/sync suites. |
| Exclusion | Invoker: excluded_from_totals only | `excluded-db/excluded-db.test.ts`: `AC25/AC2: on and off log exactly once each and clear only the acting member`; soft-close RPC/direct test. |
| Split save and triggers | save_split is invoker, requests owner-run apply_split_save_request; transaction category fields only | `split-s1/database.test.ts`: `split-s1 AC13 [] removes split and sets remainder category`, `split-s1 AC23 save leaves merchant memory, mixed state and every other full transaction untouched`, AC14 and forged-marker cases. |
| Pair link, category carry, break | Link/carry invokers change category fields; break trigger runs as postgres | `sosna-78/pairs-db.test.ts`: `AC29/30: formation and later category carry once, log source pair, never overwrite or carry back`; `sosna-85/pairs-manual.test.ts` link/break and refusal tests; #141 database tests. |
| Holds, including latest #141 and budget carries | pair_hold is postgres definer; it may change lifecycle, dates and inserted_at in addition to category/exclusion | `holds-db/holds-carries.test.ts`; `split-hold/database.test.ts`: `AC33/34 parts and remainder move`, `AC35/AC28 ... existing booked category and parts unchanged; carry returns`; `pairs-holds-141/database.test.ts`: `AC45/29/41/42 move: carry=…`, `B3b regression: … moves alongside own-transfer pair, carry=…`; `budget-b3b/carries.test.ts`. |
| Sosna upload / automatic category | Invoker upload INSERT into disconnected account; category RPC changes two allowed fields | `sosna-76/upload-db.test.ts`: `stores every §4.2 field, exact original bytes, and the correct first-row balance`, `re-upload adds zero; a later year-to-date file adds only the new row and records both counts`, `two aal2 members on two connections create exactly one account and each operation once`, `categorises only uncategorised upload rows, logs merchant source, and leaves member-new uncleared`. |
| Cash create/edit/delete | Direct member writes, always origin manual | New SQL lifecycle test; `cash-origin/cash-origin-db.test.ts`; `activity-log/cash-rows.test.ts`; `cash/server.test.ts`: `cash edit and delete actions cannot change a bank row even when given its id`. |
| Budget pins / flags | RPCs only write budget_pins / budget_one_offs; their triggers log and validate, without changing transactions. Latest split/hold carry definitions checked too. | `budget-b3a/budget-b3a-db.test.ts`: `moves a pin; repeat is idempotent; pin clears flag; pinned piece refuses flag`, `unsplit, pending hold, cash, split remainder and part are individually pinnable/flaggable`, RPC access gates; B3b and #141 carry tests. |
| Comments | save_comment/delete_comment only write transaction_comments, whose triggers log changes | `comments-db/comments-db.test.ts` save/edit/delete and access/lifecycle cases, including the two reconciled setups. |

Listed the live `pg_policies` for transactions: SELECT/INSERT/UPDATE/DELETE all use `is_household_member()` (INSERT uses WITH CHECK; UPDATE both predicates). Therefore both INSERT and DELETE needed the guard. No policy or grant was changed by the implementation.

### All 15 existing-test reconciliations

No failing test was removed, skipped or diluted. Where the new decision supersedes an old permission, the assertion now checks the refusal; otherwise only fixture authority changes.

| # | File and test | Change and reason |
|---|---|---|
| 1 | activity-log/cash-rows: `member bank→manual and manual→bank changes each use the cash log, including origin and category` | Renamed member to owner; conversions run as postgres with the invented actor claims retained. Keeps every field/actor/source and exactly-once log assertion. Origin conversion is now owner-only; separate guard tests require member refusal. |
| 2 | comments-db/comments-db: `§6.5: nonmember, aal1 and anon cannot read or write comments` | Spare bank row seeded as owner before role-restricted comment attempts. Comment assertions unchanged. |
| 3 | comments-db/comments-db: `§9: pending hold accepts a comment; paired, expired, and nonexistent ids are refused` | Fresh hold seeded as owner, then switch back to member before comment. Lifecycle assertions unchanged. |
| 4 | holds-db/holds-carries: `date pin: paired date resists member and service_role updates, even forged settings; unpaired date remains editable` | Member date edit now explicitly requires 42501; service edit retains prior silent-restoration behavior; stored-date assertions unchanged. |
| 5 | holds-db/holds-db: `does not let a member alter hold_state or paired_with or execute pair_hold; anon is denied too` | Direct member lifecycle write now requires 42501 instead of silently restoring; unchanged stored-state and RPC/anon refusal assertions retained. |
| 6 | holds-db/holds-db: `refuses a member status change with 42501, but permits naming the same status` | Same-status update combines exclusion instead of forbidden merchant_display. Preserves same-status plus legitimate ordinary-update coverage and status-change rejection. |
| 7 | month-lock/month-lock: `accepts bank category, exclusion and date moves while closed` | Renamed to distinguish category/exclusion acceptance from imported-date pinning. Category/exclusion assertions retained; both date directions now require 42501. Soft-close AC1 allows categories/exclusion, not bank-date editing. |
| 8 | month-lock/month-lock: `accepts cash insert, edit, delete and both date moves while closed` | Both imported/manual origin conversions now require 42501. All manual creation, amount/date editing, deletion and unlock checks retained. |
| 9 | month-lock/month-lock: `allows category and exclusion writes without a hold exception` | Member imported amount rewrite now requires 42501; stored amount remains the service-written 2200. All service category/exclusion and owner assertions retained. |
| 10 | rls/household-access: `lets a provisioned user read, insert, update and delete in transactions` | Member CRUD uses a legal manual row and merchant_display edit. Does not grant bank CRUD; all other table/access cases unchanged. |
| 11 | seen-db/clearing: `AC2 Ignoruj on and off clear once; no-op and unrelated edit do not clear` | Unrelated imported prose edit uses service_role; switches back to member for no-op and exclusion. Newness/exclusion assertions retained. |
| 12 | seen-db/seen-db: `forces now on member insert; rejects a changed update but permits same-value and ordinary updates` | Uses a legal manual INSERT with forged inserted_at; preserves all stamp, changed-stamp rejection, same-value and exclusion assertions. Existing service upsert tests still cover bank stamps. |
| 13 | sosna-78/pairs-db: `AC22: direct writes reject invalid shape and an evidence-free automatic-looking pair` | noEvidence bank fixture seeded as owner; restore member before direct pair attack. Pair assertions unchanged. |
| 14 | sosna-78/pairs-db: `AC26/27: a failed run preserves unpaired candidates; an unrelated later trigger catches them all` | Unrelated later bank fixture seeded as owner; restore member before pairing run. Catch-up assertions unchanged. |
| 15 | sosna-85/pairs-manual: `AC33: each stated refusal code leaves no pair or break mark` | Loose bank fixture seeded as owner; restore member before PR014 break refusal. Every refusal code and unchanged-state assertion retained. |

No changes to shared fixture helpers, production code, migrations, config or dependencies.

## Mutation testing

`python3 tests/bank-row-guard/mutations.py` builds a schema-only copy in disposable local database `guard_21_mutation`, stores mutated SQL copies under `/tmp/finhub-21-mutations/`, and drops the database in `finally`. No implementation file or ordinary local DB function is mutated. The unmodified copy must first pass all 61 tests. Copy scaffolding explicitly restores extension-schema USAGE, since schema-only dumping selected schemas omits the extensions schema's grants.

| Mutation | Test that catches it |
|---|---|
| Add amount_minor to allowlist | bank pinned amount_minor |
| Apply UPDATE guard only to bank | upload pinned description_raw |
| Permit member bank INSERT | bank INSERT refusal |
| Remove disconnected-account condition | connected upload INSERT expects 42501 (without guard, the existing composite FK still refuses with 23503) |
| Permit imported DELETE | Both origin DELETE assertions |
| Check OLD origin only, allowing manual escape | manual-to-imported flip refusal (without guard an origin-only rewrite still hits shape constraint 23514) |
| Trust forged pair_hold marker | Forged JWT/markers amount update |
| Skip guard inside nested trigger calls | Authenticated-owned definer refusal |
| Change guard itself to SECURITY DEFINER | Authenticated-owned definer refusal |
| Apply member restrictions to service_role | Trusted service imported write fails |
| Run guard after existing restoring triggers | Bank pinned created_by; late guard sees restored old creator and incorrectly accepts |

The first late-trigger mutation run targeted counterparty_number and survived that *focused selection*, because assigning a new non-null number is not restored by keep_counterparty_number. Re-targeting the existing created_by attack caught the same mutation. No test was weakened. Final mutation output is included below.

Test scaffolding corrections before the green baseline: the invented upload account number needed the PL prefix; assigning a fixture definer to authenticated required temporary schema CREATE authority, granted/revoked inside the rolled-back transaction. These were test construction errors, not implementation failures.

## Unrequested work / limitations

No unrequested implementation changes: the deliverable is one guard migration and its audit header. Its header predates this branch's budget/#141 migrations; those latest bodies were checked independently above. Existing branch budget/push migrations are pre-existing context, not additions from the guard task.

No browser tests were added: this is a database boundary and all requested paths have direct Vitest coverage. No bank endpoint, production project, restricted credential directory, real export or financial-record file was accessed. No dependency was added.

The existing lint warning in tests/split-s2/figures.test.ts:156 (`_raw` unused) remains; lint exits zero. One pre-existing skipped test remains skipped.


## Full-check first run: pre-existing timing failures, retained

The first `npm run check` exited 1 solely on the same two speed-114 test names that the implementer had already reported failing without the guard. The guard and all 15 reconciled tests passed. These were expectation failures about newIds and changed-after-close lists, not SQL refusals. No speed-114 test was changed or skipped.

```text
FAIL  tests/speed-114/outputs.test.ts > #114 AC4 — Home's open_app dependency and preserved new rule > uses the returned opening baseline: fresh rows appear once, then clear at the next later successful sync
AssertionError: expected [ Array(1) ] to deeply equal []

- Expected
+ Received

- []
+ [
+   "27b6b50b-1e11-4c64-b63c-f2901e4ce39d",
+ ]

 ❯ tests/speed-114/outputs.test.ts:95:32
     93|     await sql`update public.bank_connections set last_successful_sync_…
     94|     const second = await loadHome();
     95|     expect(second.data.newIds).toEqual([]);
       |                                ^
     96|     expect(second.recent.map((row) => row.id).sort()).toEqual([old, fr…
     97|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/speed-114/outputs.test.ts > #114 AC1 — manual histories and independent expected figures > changed/gap filters cannot leak new ids from broader cleared lookups or share clears across members
AssertionError: expected [ …(3) ] to deeply equal [ …(2) ]

- Expected
+ Received

  [
    "d8fea501-23f2-4121-8d76-5ce78a2c9381",
    "0e823416-7419-4bc9-a118-40141de798ce",
+   "ad5b8f2b-a06a-4a95-b21e-f4bde2110c24",
  ]

 ❯ tests/speed-114/outputs.test.ts:221:48
    219|     await sql`insert into public.transaction_cleared (user_id, transac…
    220|     const filtered = await loadMonth(previous, { changedAfterClose: tr…
    221|     expect(filtered.rows.map((row) => row.id)).toEqual([cleared, kept]…
       |                                                ^
    222|     expect(filtered.newIds).toEqual([kept]);
    223|     expect(filtered.newIds).not.toContain(outside);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed | 252 passed (253)
      Tests  2 failed | 4363 passed | 1 skipped (4366)
   Start at  00:17:28
   Duration  251.05s (transform 1.71s, setup 0ms, import 5.63s, tests 232.05s, environment 9ms)
```

The unchanged file passed on an isolated recheck (`npm test -- speed-114/outputs`, exit 0):

```text
> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run speed-114/outputs


 RUN  v4.1.12 /Users/second/finhub


 Test Files  1 passed (1)
      Tests  9 passed (9)
   Start at  00:22:02
   Duration  2.82s (transform 88ms, setup 0ms, import 130ms, tests 2.64s, environment 0ms)
```

A separate five-sample host/DB clock probe found steady samples with DB time about 2 ms behind the host; these fixtures use JS timestamps and SQL timestamps across immediate boundaries. This is evidence of timing sensitivity, not a proven root cause. Full check was repeated without modifying those tests.

## Guard tests: verbatim output

Command: `npm test -- bank-row-guard` (exit 0).

```text
> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run bank-row-guard


 RUN  v4.1.12 /Users/second/finhub


 Test Files  1 passed (1)
      Tests  61 passed (61)
   Start at  00:17:18
   Duration  436ms (transform 17ms, setup 0ms, import 26ms, tests 358ms, environment 0ms)
```

## Final mutation run: verbatim output

Command: `python3 tests/bank-row-guard/mutations.py` (exit 0). Each mutant test process must exit 1; the controller exits 0 only if all mutations are caught and the disposable DB is dropped.

```text
unmodified-copy: exit=0
 Test Files  1 passed (1)
      Tests  61 passed (61)
allow-amount-rewrite: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 60 skipped (61)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: amount_minor: expected null to be '42501' // Object.is equality
bank-only-guard: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 60 skipped (61)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: description_raw: expected null to be '42501' // Object.is equality
allow-member-bank-insert: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 60 skipped (61)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected null to be '42501' // Object.is equality
skip-upload-account-check: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 60 skipped (61)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected '23503' to be '42501' // Object.is equality
allow-imported-delete: exit=1
 Test Files  1 failed (1)
      Tests  2 failed | 59 skipped (61)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected null to be '42501' // Object.is equality
allow-manual-origin-escape: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 60 skipped (61)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected '23514' to be '42501' // Object.is equality
trust-forged-marker: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 60 skipped (61)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected null to be '42501' // Object.is equality
skip-nested-trigger: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 60 skipped (61)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected null to be '42501' // Object.is equality
guard-becomes-definer: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 60 skipped (61)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected null to be '42501' // Object.is equality
guard-service-role-too: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 60 skipped (61)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
PostgresError: W transakcji bankowej lub importowanej można zmieniać tylko kategorię i wyłączenie z sum.
trigger-runs-too-late: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 60 skipped (61)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: created_by: expected null to be '42501' // Object.is equality
```

## Final full check: verbatim tail

Command: `npm run check` (exit 0). Typecheck and lint exit 0; the pre-existing lint warning is unchanged. No speed-114 test changed between the failed and successful full runs.

```text
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  253 passed (253)
      Tests  4365 passed | 1 skipped (4366)
   Start at  00:22:30
   Duration  273.23s (transform 1.70s, setup 0ms, import 5.64s, tests 254.17s, environment 9ms)

```

## Final cleanup: verbatim output

All new tests use rolled-back transactions, including DDL and fixture grants. After the complete suite, ran `npm run db:reset` again (exit 0), then counted every public table as local postgres with ON_ERROR_STOP=1. Only the four migration-seed rows remain. No mutation database or fixture function remains. `git diff --check` exits 0; changed/untracked paths are confined to tests/.

```text
Finished supabase db reset on branch work/21-verify-bank-guard.
{"target":"local","version":"","message":"Reset local database."}
NOTICE:  nonempty public table: manual_items = 3 rows
NOTICE:  nonempty public table: pairing_settings = 1 rows
NOTICE:  empty public tables: 41
DO
 auth_users 
------------
          0
(1 row)

 transactions 
--------------
            0
(1 row)

 activity_log 
--------------
            0
(1 row)

 mutation_databases 
--------------------
                  0
(1 row)

 leftover_verifier_functions 
-----------------------------
                           0
(1 row)
```

Does this step meet its criteria? **Yes.**
