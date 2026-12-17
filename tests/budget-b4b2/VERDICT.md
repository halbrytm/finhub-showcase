# #129 B4b part 2 — verifier verdict

**No.** The ordinary edit paths satisfy the named ACs, but direct member writes still commit the very invalid side states decision 5 is intended to prevent. They crash the next-year prefill or a month with a counted piece. Three failing regression tests are retained in `invariants.test.ts`. No implementation was changed.

## Criteria (quoted from spec §5)

All references below are under `tests/budget-b4b2/`.

| AC (verbatim) | Verdict | Evidence |
|---|---|---|
| **AC2.** WHEN a member edits a draft and reloads, the system shall show the edited amounts. | satisfied | `edits.test.ts`: “draft edit reloads through readPlanLines; Y−1 reach-back, half-up, edited refund and Y+1 own delay”. Uses the actual `readPlanLines` with a real local member session. |
| **AC5.** WHILE a plan is approved, WHEN a member changes a line amount, the system shall change that month's current planned figures. | satisfied | `edits.test.ts`: “all ten edit paths work after approval, leave baseline byte-for-byte and log member/time”. Checks the current month figure and every baseline row/column after each write. |
| **AC17.** WHEN a member sets a line refunded with p and n, the system shall set refund(m) to p% × amount(m−n) in grosze, rounded half up. | satisfied, with binding decision 3's re-prefill exception | `edits.test.ts`: “draft edit reloads…” and “missing Y−1 line gives zeros, delay 0 and percent 0/100 accepted”; literal 555.5 → 556 and B4a `refundRows` oracle. Turning refunded on initially stores Y−1 CRDT prefill, **not** the percentage formula, as decision 3 explicitly requires. |
| **AC18.** WHERE m−n falls before January, the system shall take amount(m−n) from the previous year's plan, or 0 if that plan does not have the line. | satisfied | Same tests cover both existing Y−1 and absent Y−1 line. Y+1 uses **its own** p/n, preserves its edited refund and later months; mode/refunded-on and Drobne moves also tested. |
| **AC19.** WHEN a member edits one month's refund and later changes p, the system shall keep that month and recompute the others. | satisfied | `edits.test.ts`: “draft edit reloads…”, edits refund as second member, changes p/n as first, compares all twelve values and flags. |
| **AC23.** WHEN a member moves a category into Drobne, the system shall add the category's amounts to Drobne's. | satisfied | `edits.test.ts`: “in adds, out zeros and keeps Drobne; Y+1 reach-back zeroed”, plus two concurrent member moves with and without an existing Drobne line. Compares to `moveIntoDrobne`. |
| **AC24.** WHEN a member moves a category out of Drobne, the system shall give it a line of zeros and leave Drobne's amounts unchanged. | satisfied | Same test, compared to `moveOutOfDrobne`, checks all 12 months and membership removal. |
| **AC25.** The system shall never change Drobne membership except on a member's action. | satisfied for these write paths | `rpc.test.ts`: “all four RPCs × roles”; `actions.test.ts`: “all ten server actions × roles”; simultaneous moves in `edits.test.ts`. No new automatic membership writer. Direct invalid **member** inserts are a separate structural defect below. |
| **AC29.** IF an item is saved with no payment, THEN the system shall reject it with „Dodaj co najmniej jedną płatność”. | satisfied | `edits.test.ts`: “empty payments on insert/update return exact message; stored payments/refunds/name and logs unchanged”; real action also checks exact text, no revalidation. |
| **AC42.** WHEN any plan amount, side, Drobne membership, item, pin or flag is changed, or a plan approved, the system shall record who did it and when in the activity log. | satisfied for this task's edits | `edits.test.ts`: approved-edit test checks actor/time and entity for amount/refund/settings/mode/refunded on/off/side/move in/out/item save/keep/delete, including the cascaded pin deletion. Existing approval/pin/flag writers are outside this task. |

## The two conflicting tests

Both claims survive legal fixture setup. **No assertion changed.**

- B2 `approval.test.ts`: re-side `cats[7]`, a non-refunded, non-Drobne line, instead of refunded `cats[0]`. This still changes a stored source's side after approval and checks the entire unchanged baseline. Retirement still exercises the original category. Added a BU056 comment.
- B3a `budget-b3a-db.test.ts`: move the already-present membership deletion before re-siding. The same part is still eligible before the change, then refused as outside the plan, then refused for missing side. Added a BU055 comment.

## Findings and adversarial results

### High: INSERT bypass of side invariants

1. A member can DELETE its ordinary line, set the side to `przychody`, then directly INSERT a **refunded** category line with p/n and its twelve months. SQL accepts this. `prefillPlan` for Y+1 throws `budget: only a Wydatki line is refunded; category … is przychody`. `invariants.test.ts` first confirms the crash, then fails the required refusal assertion. The new `budget_lines_refund_side` trigger is UPDATE-only (`supabase/migrations/20261024140000_budget_edits.sql:202–204`). This is an inherited B1 admission hole deliberately left unclosed by this task; it violates spec §4.4's “Wydatki only”, not a formula disagreement.
2. A member can directly INSERT a **Drobne membership** on a `przychody` category after removing its line. SQL accepts this. In a month with a counted piece in that category, `budgetMonthView` throws “… is on the przychody side but has no line”. A truly empty month need not throw: `placementOf` is lazy. This is the same illegal state BU055 prevents on UPDATE. No INSERT guard on memberships closes it (B1 grants: `supabase/migrations/20261023100000_budget_plans.sql:420–421`; new side guard: `20261024140000_budget_edits.sql:198–200`).

The older B2 fixture itself also inserts these otherwise-illegal shapes: `tests/budget-b2/support.ts` makes `cats[1]` both Przychody and refunded, and `cats[5]` a Przychody Drobne member. Closing INSERT admission will require a separate judgement on those pre-existing fixture assertions; I did not change them outside the two explicitly authorized setup adjustments. The new migration's comment explicitly cites this fixture as its reason for omitting INSERT, which is not an exception granted by spec §4.4.

### High, inherited B1 gap: DELETE can orphan a counted category

3. A direct member DELETE of an active counted category's line, with neither replacement line nor membership, is accepted even after `SET CONSTRAINTS ALL IMMEDIATE` (commit-boundary validation). A month containing its counted piece throws “… has no line”. This is **not** an argument for banning the temporary deletion inside the atomic Drobne move: a deferred structural invariant could permit a legal final state. It is a missing final-state check in B1; the test does not demand refusal before a transaction has finished assembling a legal move.

These are member-only data-integrity/availability defects, not an outsider access-control bypass. The brief's narrowly prescribed UPDATE cases all pass, but a BEFORE-trigger boundary is not complete while INSERT admits the same forbidden states. The three failing tests remain; they were not weakened to accept the holes.

### Other attacks

- UPDATE side rules: RPC and direct SQL as `authenticated` refuse both `przychody` and `poza_planem` for a Drobne member (BU055) and a refunded line (BU056). RPC and direct false→true refunded on income refuse BU057.
- Overwrite confirmation: first call writes nothing; changed count refused in `perform*` and independently by RPC (BU052). **The code counts edited cells**, not distinct months: one month with both edited amount and refund yields 2. Reported ambiguity, **not** an independent reason for No, as the brief instructs.
- Optimistic basis: direct `save_line` rejects stale own months, previous-year amounts and next-year flags; direct move rejects stale category/Drobne/next-year basis (BU051), without partial changes. Recomputed retry preserves neighbour edits; same-cell later write wins. A second conflict returns `changed`, exactly two attempts.
- `set_side` has no computed-amount payload/basis by its decided signature; item saves replace the supplied whole item under its lock by decision 6. “Stale basis on every RPC” is therefore applicable to the two computed multi-row RPCs, not an extra basis contract silently invented for these other two.
- Save racing a committed move returns `line-gone`, never zero-row success. A move racing an amount save retries and includes that saved amount.
- Eight overlapping Y/Y+1 saves retain both writes and correct Y+1 refunds without a deadlock outcome. This is repeated real concurrency coverage, not a proof that arbitrary direct PATCH/RPC interleavings cannot deadlock; the migration itself documents that direct-PATCH case.
- Two simultaneous first Drobne moves and two moves with an existing Drobne line both preserve totals/memberships.
- Refund settings include delay 0/6, p=0/100 and invalid bounds/fractions; malformed amount months/amount bounds rejected. Re-prefill with EUR returns typed `mixed-currencies`, no writes.
- Outside-and-back preserves stored amounts; Drobne/income refunded-on has typed refusal. Expense→income item update removes old refunds legally. Empty-payment insert/update is atomic, including activity logs. Deleting an item cascades pins with actor/time logged; repeated delete returns not-found.

## Write paths × roles

Tests use real local GoTrue member sessions for application I/O and SQL `SET LOCAL ROLE` + claims for the direct database boundary. `requireMember` is **not mocked** in action tests; only Next's runtime adapters are replaced.

| Path | member + aal2 | member + aal1 | non-member + aal2 | anon | service_role |
|---|---|---|---|---|---|
| Each of `budget_save_line`, `budget_move_drobne`, `budget_set_side`, `budget_save_item` | Positive controls execute | 42501 | 42501 | 42501 (no EXECUTE) | 42501 (no EXECUTE) |
| All ten new actions | Gate passes; tested success/typed outcomes | Redirect to enrolment for fixture without factor | Redirect to no-access sign-out | Login redirect | Login redirect (service client has no user session) |
| Direct writes to existing plan tables | B1 RLS/grants permit; BEFORE UPDATE constraints enforce named cases, INSERT/DELETE holes above | Rows hidden/no writes | Rows hidden/no writes | No grants | SELECT only; no writes |
| Trigger functions | Not callable; invoked by table writes | Same | Same | Same | Same |
| `postgres` | Owner bypasses RLS, not structural triggers; fixtures/cleanup only. RPC still requires member claims. | — | — | — | — |

Live budget `pg_policies` were enumerated, not inferred: every returned policy expression uses `is_household_member()`. All four new RPCs are invokers, have empty search_path, and authenticated-only EXECUTE. Existing B1/B2/B3 tests exercise direct table grants/RLS; no grants or policies were changed by the implementation.

## Scope, cleanup and limits

- No unrequested implementation work found in the named migration, edit/item modules, data export or ten actions. No screen, approval, import or pin/flag writer was added.
- No dependency added. Only `tests/budget-b4b2/` and the two permitted fixture adjustments changed.
- Committed-row tests use `snapshotPublic`; SQL probes use always-rolled-back transactions. Invented auth users/memberships explicitly deleted. Final local reset and empty-data check are recorded below. No production data, live bank API or forbidden credential/archive path was read.
- The first full run was **discarded as baseline evidence**: it started without a reset and was accidentally overlapped by one targeted run. It reported 139 failed / 3654 passed / 64 skipped. Both errors were corrected by serial execution after local reset; no unrelated red was blamed on this implementation.
- Initial test-harness mistakes were corrected without changing their intended claims: the log timestamp is `at`, entity names are `budget_side`/`budget_drobne`, a thrown-message regex had reversed word order, and the lazy month-view crash needs a counted piece, not an empty `rows` array.

## Re-derived baseline and mutations

After local reset, the existing suite with only the two legal fixture changes (new tests excluded) reports:

```text

 Test Files  228 passed (228)
      Tests  3856 passed | 1 skipped (3857)
   Start at  08:10:40
   Duration  205.06s (transform 1.55s, setup 0ms, import 5.21s, tests 185.92s, environment 9ms)

```

The original committed versions of the two conflicting tests were separately run from the throwaway copy; each fails in setup with its named trigger refusal. Thus the original 3854-pass / 2-fail / 1-skip claim is accounted for independently by the 3856-pass repaired baseline and those two reproduced failures, not by trusting the implementer's total. I did not reproduce the implementer's historical pre-migration baseline on an old schema.

`node tests/budget-b4b2/mutate.mjs` output (verbatim):

```text
REPRODUCED committed fixture setup BU056: tests/budget-b2/approval.test.ts / baseline survives each
REPRODUCED committed fixture setup BU055: tests/budget-b3a/budget-b3a-db.test.ts / part category determines eligibility
CAUGHT forget-Y-minus-1 → edits.test.ts / draft edit reloads
CAUGHT omit-Y-plus-1 → edits.test.ts / draft edit reloads
CAUGHT overwrite-edited-refund → edits.test.ts / draft edit reloads
CAUGHT lose-Drobne-amounts → edits.test.ts / in adds, out zeros
CAUGHT wrong-no-payment-message → edits.test.ts / empty payments
CAUGHT drop-action-guard → actions.test.ts / aal1: every action
CAUGHT drop-stale-retry → races.test.ts / different-cell race
7/7 mutations caught; every selected copy baseline passed.

```

Every mutation changed an implementation copy under `/private/tmp/`, never the repository. Each selected test first passed against the unmutated copy. The seven mutations respectively remove previous-year reach-back, omit next-year propagation, overwrite an edited refund, lose the moving category's amounts, change the required Polish message, remove one action's member guard, and disable stale-basis retry. All were caught by assertions, not import/setup errors. This is TypeScript mutation coverage; the migration SQL itself was not mutation-tested. The first harness attempt lacked B3a's B1 fixture module; that setup error was not counted as a caught mutation and the rerun above includes it.

## Required validation output

`npm run check` exited **1**, solely on the three retained regression failures. Typecheck passed; ESLint had no errors and one pre-existing unused `_raw` warning in `tests/split-s2/figures.test.ts` (outside the permitted edit scope).

Command header (verbatim):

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

Tail (verbatim):

```text
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b4b2/invariants.test.ts > direct-write invariant holes (spec §4.4 Wydatki only, legal readable plans) > authenticated INSERT must not create a refunded Przychody line that crashes Y+1 prefill
AssertionError: §4.4: refunded lines are Wydatki only; INSERT bypass must be refused: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ tests/budget-b4b2/invariants.test.ts:27:97
     25|    expect(()=>prefillPlan(context)).toThrow(/Wydatki.*refunded/i);
     26|   }
     27|   expect(result.refused,'§4.4: refunded lines are Wydatki only; INSERT…
       |                                                                                                 ^
     28|  }));
     29|  it('authenticated INSERT must not create a non-Wydatki Drobne member …
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯

 FAIL  tests/budget-b4b2/invariants.test.ts > direct-write invariant holes (spec §4.4 Wydatki only, legal readable plans) > authenticated INSERT must not create a non-Wydatki Drobne member that crashes month view
AssertionError: §4.4: Drobne members are Wydatki only; INSERT bypass must be refused: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ tests/budget-b4b2/invariants.test.ts:38:97
     36|   const result=await attempt(t,sp=>sp`insert into public.budget_drobne…
     37|   if(!result.refused){const plan=await planView(t,f.plan);expect(()=>b…
     38|   expect(result.refused,'§4.4: Drobne members are Wydatki only; INSERT…
       |                                                                                                 ^
     39|  }));
     40|  it('authenticated DELETE must not leave an active counted category wi…
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯

 FAIL  tests/budget-b4b2/invariants.test.ts > direct-write invariant holes (spec §4.4 Wydatki only, legal readable plans) > authenticated DELETE must not leave an active counted category with neither line nor membership (B1 gap)
AssertionError: §4.4: every counted active category needs a line or Drobne membership: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ tests/budget-b4b2/invariants.test.ts:45:98
     43|   const result=await attempt(t,async sp=>{const rows=await sp`delete f…
     44|   if(!result.refused){const plan=await planView(t,f.plan);expect(()=>b…
     45|   expect(result.refused,'§4.4: every counted active category needs a l…
       |                                                                                                  ^
     46|  }));
     47| });
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯


 Test Files  1 failed | 232 passed (233)
      Tests  3 failed | 3899 passed | 1 skipped (3903)
   Start at  08:15:01
   Duration  214.40s (transform 1.23s, setup 0ms, import 4.89s, tests 195.30s, environment 9ms)

```

`npm run db:reset` exited **0**. Complete output (verbatim):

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
Applying migration 20261024120000_budget_pin_carries.sql...
Applying migration 20261024130000_budget_create.sql...
Applying migration 20261024140000_budget_edits.sql...
Restarting containers...
Finished supabase db reset on branch budget-db.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

```

Final local-only SQL count check (`docker exec supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1 …`), verbatim:

```text
    table_name     | rows 
-------------------+------
 budget_plans      |    0
 categories        |    0
 bank_connections  |    0
 accounts          |    0
 transactions      |    0
 raw_payloads      |    0
 activity_log      |    0
 household_members |    0
 auth.users        |    0
(9 rows)


```

All plan-dependent budget rows are consequently absent through their plan FKs; pins/flags depend on absent transactions. Migration-seeded singleton settings remain, as on every clean local reset. `git diff --check` passed. The only changed paths are the new verifier directory and the two authorized earlier fixture adjustments.

Does this step meet its criteria? **No.**
