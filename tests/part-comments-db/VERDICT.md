# CZĘŚCI 1.1 + 1.3 — verifier round

2026-11-09. Reviewed `20261109200000_part_comments.sql` and
`20261109200200_part_comment_folds.sql` against the named ACs and §6 of
`.ai/specs/2026-11-09-czesci-card-in-details.md`. **Verdict: no.**

Only `tests/` was changed. This report is under `tests/` because the verifier's standing contract
forbids writing elsewhere, including beside the brief. No implementation repair, dependency,
production operation, real-data read, or bank call was made. No browser tests were needed.

## Finding: AC73 is not concurrency-safe

**P2, blocking acceptance.** `public.guard_transaction_part_comment()`
(`supabase/migrations/20261109200000_part_comments.sql:61–74`) validates an MVCC snapshot without
serializing competing integrity-affecting writes. Two owner transactions can both commit and leave
a part comment whose split part no longer exists. The spec explicitly covers whichever writer
produced the state, with no owner exemption.

Failing proof: `tests/part-comments-db/concurrency.test.ts:11–58`,
“AC73: concurrent owner writers cannot commit a comment during another writer’s deferred deletion COMMIT”.

1. A deletes the split part and begins COMMIT. Its deferred guard sees no comment and passes.
2. A pauses **after the real guard**, before its COMMIT completes.
3. B inserts a comment for that part and commits. B's deferred guard sees the old part because A's
   deletion is not committed, so B also passes.
4. A completes COMMIT. A fresh connection finds the committed orphan: expected `[]`, received one id.

The deterministic scheduler is an extra test-only deferred trigger that waits on an advisory lock,
alphabetically after the real guard. It does not replace or disable either guard or change any data.
Both writers use the default deferred COMMIT checks (no `SET CONSTRAINTS` in this reproduction).
The helper trigger/function and all committed fixtures are explicitly removed in `finally`.
This reproduced on both the focused run and the final regression run.

Existing definer writers take transaction-row locks. This finding does **not** demonstrate an
application-role direct-write bypass; those grants are correctly absent. It demonstrates failure
of the stronger database invariant demanded by AC73, including owner writers. Serialization must
be enforced for all relevant writers, not assumed from today's callers. No fix was made.

## Per-criterion verdicts

Test references below are under `tests/`. `database.test.ts` means `part-comments-db/database.test.ts`;
`folding.test.ts` means `part-comments-fold/folding.test.ts`.

| Criterion | Verdict | Proof |
|---|---|---|
| AC72, read half and direct-write grants only | satisfied | `database.test.ts`: six “AC72 read half” identities and nine direct INSERT/UPDATE/DELETE refusal cases. Both aal2 members read; member aal1 and outsider see zero; anon gets 42501. Catalog test asserts the sole SELECT policy and grants. `service_role` SELECT is intentionally allowed by §6; its direct writes are refused. Future RPC writers were not claimed or tested. |
| AC73 | **not satisfied** | `concurrency.test.ts` leaves a committed orphan, failing the assertion above. Serial invalid insert/update/delete/category change/move cases correctly raise 23514, including old-transaction remainder comments; actual invalid COMMIT also fails. Delete/reinsert, swaps, transient keys, and moving both part/comment correctly pass. |
| AC74, plus §6 logging contract | satisfied | `database.test.ts`: “member cash DELETE cascades both comments…” and “insert, each watched update and delete…” prove cascade, actor/time, row-id entity, insert/delete payloads, every watched field and `finhub.source`; timestamp-only update produces no extra entry. |
| AC51, legacy un-split only | satisfied | `folding.test.ts`: “legacy un-split folds all including remainder once…” proves all extra parts disappear, remainder is folded under the saved category, author/time are set, no comments remain, repeat save does not append twice. |
| AC52 | satisfied | Legacy un-split, partial removal and “equal old amounts use Polish Ł, Ś, Z ordering…” prove previous amounts, descending order, Polish category ordering, line breaks and no leading newline. Surviving part/remainder retain their exact stored rows. |
| AC53 | satisfied | Five existing-length boundaries 1996–2000 using emoji, exact fit, and >2000 newly folded code points prove truncation to 2000 with ellipsis, and unchanged whole body/author/time when room <2. Folded rows are still removed in that explicitly accepted loss case (§8). Updated the old hold carry boundary test from 480/490 to 1980/1990, preserving its assertions. |
| AC55 | satisfied | Bank changes to equal sum, below sum and zero fold every comment including remainder; a one-grosz remainder preserves them. Member cash amount edit exercises the actual trigger and sets the editing member as author. |
| AC56 | satisfied | Bank fold tests make either extra part or remainder the latest saved comment, with a different author from the old whole comment; author matches the latest folded comment and append time is now. No member is cleared by sync. |
| AC57 | satisfied | “copied split moves all comments exactly…” verifies booked transaction id, same category/remainder, unchanged ids/body/author/time and hold-source move logs. Repeat pairing is idempotent. |
| AC58 | satisfied | Five no-copy cases: equal sum, below sum, manual booked category, existing booked split, and different currency. Text is ordered below the whole-comment carry's marker. Existing booked part comments stay unchanged; absent/one-sided whole comments add no spurious marker. |
| AC59 | satisfied | Move and all five no-copy paths leave zero comments on hold and pass deferred checks after pair_hold's delete-first sequence. Switch OFF preserves exact hold comments and leaves booked comments unchanged. |

Additional §6 checks passed: 500-code-point part-body check (including emoji), NULL-equivalent
unique key deferred until final check, category FK NO ACTION, RLS enabled, empty-search-path
security-definer guard, actual trigram GIN operator class, private-helper execution refusal,
helper missing-snapshot amount sorted last, explicit member author override, and guard execution
under an outsider's role after the owner write returns.

## Independent runs and verbatim output

The reset and test counts below were measured here, not accepted from /cto's brief. The initial
regression run before adding the concurrency proof was 613/613 (548 existing + 65 new). The final
suite contains 68 new cases; the sole failure is AC73, not the old 500-room expectation.

The first new-test run had one harness failure: PostgreSQL's index-definition rendering omitted
`extensions.`. I replaced that formatting expectation with an expression check **and a catalog
assertion of the operator class's actual `extensions` namespace**. No acceptance expectation was
relaxed. A TypeScript fixture-row typing error was also corrected; expectations were unchanged.

### Migration replay (exit 0)

Executed `npm run db:reset > /tmp/finhub-czesci-reset.log 2>&1; tail -15 /tmp/finhub-czesci-reset.log`.
Verbatim printed output:

```text
Applying migration 20261030150000_deactivate_category_expected_pair_count.sql...
Applying migration 20261030160000_save_comment_expected_version.sql...
Applying migration 20261030170000_budget_flag_bulk.sql...
Applying migration 20261030180000_notify_checklist_latest_upload.sql...
Applying migration 20261030190000_budget_piece_counts_in_totals.sql...
Applying migration 20261031120000_manual_balance_edit_delete.sql...
Applying migration 20261106100000_seen_swipe_undo.sql...
Applying migration 20261109200000_part_comments.sql...
Applying migration 20261109200100_comment_2000.sql...
Applying migration 20261109200200_part_comment_folds.sql...
Restarting containers...
Finished supabase db reset on branch czesci.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v3.0.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

### Final acceptance + regression run (exit 1)

Executed:

```sh
npm test -- part-comments-db part-comments-fold holds holds-db split-hold pairs-holds-141 split-s1 split-s2 split-s3-s4 comments activity-log --reporter=dot
```

Verbatim output:

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run part-comments-db part-comments-fold holds holds-db split-hold pairs-holds-141 split-s1 split-s2 split-s3-s4 comments activity-log --reporter=dot


 RUN  v4.1.12 /path/to/finhub

x······················································································Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.0.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
·····Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.0.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
···Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.0.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
·Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.0.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
········································································································································································································································································································································································································································································································································

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/part-comments-db/concurrency.test.ts > AC73: concurrent owner writers cannot commit a comment during another writer’s deferred deletion COMMIT
AssertionError: AC73: committed part comment must have a committed part: expected [ Array(1) ] to deeply equal []

- Expected
+ Received

- []
+ [
+   {
+     "id": "4b1d7c37-fe5d-4273-a3d4-5e2c5b5b2226",
+   },
+ ]

 ❯ tests/part-comments-db/concurrency.test.ts:58:81
     56|       where c.transaction_id=${h.transactionId} and not exists
     57|         (select 1 from public.transaction_split_parts p where p.transa…
     58|     expect(dangling, 'AC73: committed part comment must have a committ…
       |                                                                                 ^
     59|   } finally {
     60|     if(f) {

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 43 passed (44)
      Tests  1 failed | 615 passed (616)
   Start at  17:03:54
   Duration  40.08s (transform 330ms, setup 0ms, import 1.03s, tests 36.32s, environment 2ms)

```

### Static validation

`npm run typecheck` and scoped ESLint of both new directories plus the updated holds test exited 0.
ESLint printed nothing. The command's verbatim output:

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
typecheck exit=0
scoped eslint exit=0
```

`git diff --check` exited 0 with no output. The entire repository's `npm test`, build, and
Playwright were not run; the regression selection above is the one requested in the brief.

## Mutation checks

SQL copies were generated under `/tmp/finhub-part-comments-verifier/`, never by changing a repository
migration. `FINHUB_PART_COMMENTS_MUTATION` loads a copy **inside each test's rolled-back transaction**.
The actual-COMMIT rejection test deliberately does not install mutations, so a surviving mutant
could never commit its DDL. The concurrency test is excluded from mutation runs: its baseline
failure must not masquerade as catching a mutant.

For each name below, executed:

```sh
FINHUB_PART_COMMENTS_MUTATION=/tmp/finhub-part-comments-verifier/$name.sql npx vitest run tests/part-comments-db/database.test.ts tests/part-comments-fold/folding.test.ts --reporter=dot
```

All 12 were caught by intended assertions, not infrastructure errors:

| Mutation | Catching tests (examples) |
|---|---|
| `open-rls`: SELECT policy `using (true)` | aal1 and outsider now see a row; catalog-policy assertion also fails |
| `grant-writes`: grant INSERT/UPDATE/DELETE to authenticated/service_role | grant catalog and direct-write refusal cases |
| `owner-exempt`: guard immediately returns for postgres | serial invalid-state cases and outsider-after-writer deferred check |
| `move-new-only`: omit old transaction when a part moves | both old-transaction category-comment and remainder-comment move cases |
| `no-log-source`: force manual source | watched-update log and sync-delete/hold-move source assertions |
| `wrong-log-id`: use transaction id rather than comment row id | exact log and cash-cascade log assertions |
| `cap-500`: append helper reverted to 500 | emoji boundary/exact-fit/new-whole truncation assertions |
| `reverse-order`: amount ascending | legacy/bank/hold exact folded text and Polish tie-order case |
| `oldest-author`: use oldest rather than newest comment | bank and non-moving hold author assertions |
| `hold-reset-time`: update moved part-comment timestamp to now | copied-split exact row preservation assertion |
| `ignore-carry-switch`: unconditional carry block | switch-OFF exact preservation test |
| `bank-omit-remainder`: leave remainder out of bank fold set | bank/cash whole-comment exact text assertions |

Verbatim summary printed by the final mutation loop:

```text
open-rls exit=1       Tests  3 failed | 64 passed (67)
grant-writes exit=1       Tests  6 failed | 61 passed (67)
owner-exempt exit=1       Tests  10 failed | 57 passed (67)
move-new-only exit=1       Tests  2 failed | 65 passed (67)
no-log-source exit=1       Tests  5 failed | 62 passed (67)
wrong-log-id exit=1       Tests  3 failed | 64 passed (67)
cap-500 exit=1       Tests  4 failed | 63 passed (67)
reverse-order exit=1       Tests  16 failed | 51 passed (67)
oldest-author exit=1       Tests  9 failed | 58 passed (67)
hold-reset-time exit=1       Tests  1 failed | 66 passed (67)
ignore-carry-switch exit=1       Tests  1 failed | 66 passed (67)
bank-omit-remainder exit=1       Tests  6 failed | 61 passed (67)
```

## Adversarial cases and cleanup

- Concurrent owner commits: **failed AC73**, as detailed above.
- Wrong category/transaction, unsplit remainder, all destructive part updates and owner writes:
  serial invalid states refused; delete/reinsert and final-state moves/swaps accepted.
- Category deletion while referenced: 23503, no cascading text loss.
- Emoji code points, old and new comments near cap, room 0/1/2/3, exact fit and multi-line text:
  passed, including the accepted deletion of folded rows when no room remains.
- Equal amounts with Ł/Ś/Z, remainder larger than extra parts, new remainder category, and missing
  snapshot amount: passed.
- Hold amount equal to parts' sum: no copied parts, folded comments, no stranded hold comments;
  real deferred guard accepts the delete-then-handle sequence.
- Carry disabled, existing booked split/comments, currency mismatch, empty fold, repeat save/pair,
  and post-writer outsider RLS context: passed.

All ordinary tests and mutations roll back. The invalid-COMMIT test rolls itself back through its
constraint error. The concurrency test commits invented fixtures only to expose them to separate
connections and explicitly cleans data, activity rows and scheduler DDL in `finally`. Local-only
queries after the runs confirm no transactions/part comments and no scheduler objects remain:

```text
         object         | remaining 
------------------------+-----------
 transactions           |         0
 part_comments          |         0
 test_barrier_triggers  |         0
 test_barrier_functions |         0
(4 rows)

            policyname            |      roles      |  cmd   |         qual          | with_check 
----------------------------------+-----------------+--------+-----------------------+------------
 transaction_part_comments_select | {authenticated} | SELECT | is_household_member() | 
(1 row)

```

## Unrequested work / limits

- No unrequested runtime behavior was found in the two reviewed migrations. Compared each rewritten
  writer against its previous migration body: changes are comment locks/snapshot/folding/moving
  and the requested hold cap of 2000.
- The 1.1 commit also contains `.ai/work/55-czesci-1-1-part-comments.report.md`, an implementation
  report outside the AC deliverables, not application behavior.
- Step 1.2 and the separately verified UI on this branch were not re-verified as part of this round.
  Missing 1.4a/1.4b writers and later search changes are not defects in these steps.
- The working tree's pre-existing non-test changes were left untouched. No commit was made.

Does this step meet its criteria? No.
