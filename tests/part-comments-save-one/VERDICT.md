# CZĘŚCI 1.4a — independent verification

Date: 2026-11-09. Target: `supabase/migrations/20261109200300_save_part_comment.sql`, branch `czesci`.
Read: `AGENTS.md`, the spec's AC9–12, AC69–72, AC79 and §§6–8 (including the referenced disappearance/append rules).
Only database halves named in the brief are judged here; UI is explicitly outside this step.

## Findings and scope

**Scoped verdict: YES. The entire branch is NOT green.** The full suite returned 2 failures / 8017 passes:
one superseded budget definer allowlist (reconciled below and re-tested), and the unrelated usage catalogue's
`flow_ended` property mismatch (`part_comments`). The latter is retained unchanged and is outside this migration.
This verdict is not release approval for the whole epic.

No implementation defect found in the tested scope. The first executable statement is the membership/TOTP check
(migration lines 25–30); non-member and aal1 runtime probes return 42501 before examining invalid inputs.
Consequently, under the brief's express ruling, `save_part_comment` was added to the guarded-definer allowlist in
`tests/rls/household-access.test.ts` and the same invariant in `tests/budget-b2/approval.test.ts`. Both allowlisted writers are now checked for that first statement and runtime
non-member/aal1 refusal. `tests/split-s1/database.test.ts` needs no change: this RPC does not set the split-save marker.
The full run exposed the budget invariant still expecting only `is_household_member()`; the brief had named
`split-s1` instead. The original implementer report itself lists budget-b2 and household-access. The budget test
was retained with the same closed, explicitly guarded allowlist (not a blanket definer exemption), plus runtime
non-member/aal1 refusal checks. Its baseline-write/policy/anon assertions are unchanged. Final focused regressions
pass 251/251. No implementation files were edited. No dependency was added.

## Per-criterion verdict

All tests below are in `tests/part-comments-save-one/` unless stated otherwise.

| Criterion (scoped to this brief) | Verdict | Proof |
|---|---|---|
| AC9: trimmed non-empty save; writer's author/time | satisfied | `database.test.ts`: extra/remainder lifecycle; historical author/time replacement. Checks stored body, identity, auth.uid(), now(). |
| AC10: trimmed empty deletes | satisfied | Same lifecycle checks returned NULL and absence of row; empty first save stores no row. |
| AC11 database limit: >500 trimmed code points → 23514, no changes | satisfied | 500/501 ASCII and emoji cases for extra/remainder/vanished, plus first-save over-limit; compares complete transaction/parts/comments/whole/cleared/log state on refusal. |
| AC12 database conflict: FH013, no changes | satisfied | Stale update/delete on both keys; null expected against existing row; resurrection after delete; one-microsecond mismatch and equivalent timezone instant. `concurrency.test.ts`: four competing first/update saves, second gets FH013, state equals first writer's state. |
| AC69: part_comment activity actor/time/part/old/new | satisfied | Extra/remainder lifecycle checks insert, body and author updates, delete; exact actor/time and old/new values; entity_id identifies the same part row throughout. |
| AC70: own "new" clearing | satisfied | Lifecycle checks clearing on create/update/delete and only the acting member, including delete after removing that member's preceding mark; empty first save; AC79 append checks. |
| AC71: closed month permits comment writes | satisfied | Create/update/delete in a month computed as two months before today; transaction and split remain byte-equal. |
| AC72 write half: non-member/aal1/anon refused; service_role lacks execute | satisfied | Four caller classes × replace/delete/append/remainder; 42501 and full state unchanged, also null-input probe. Catalog check proves execute grants, definer and empty search_path; first-statement check and reinforced household allowlist. |
| AC79 database half: vanished part/remainder folds, no part row; empty is no-op | satisfied | Vanished extra on still-split transaction; extra and remainder after unsplit; stale version ignored, author/time/clearing correct; existing whole lengths 0/12/1997/1998/2000 test append format and 2000 cap/no-room rule; empty inputs leave full state unchanged. Four member/bank deletion races cover both orderings and absence of orphan rows. |

## Adversarial cases

- Two different members, extra and NULL remainder, first insert and existing-row update: the second session is positively
  observed blocked by the first (`pg_blocking_pids`), then gets FH013. No second-member clearing/log/write is left.
- Member un-split and bank amount change racing a save, both orderings: both calls commit; typed multiline text ends up
  once in the whole comment, with the correct actor, and no split/part-comment row remains.
- 500/501 emoji code points, trimmed boundary input, first over-limit save: correct acceptance/refusal and atomicity.
- Stale delete, missing version, deleted-row resurrection, one-microsecond stale version, timezone-equivalent timestamp.
- Vanished NULL remainder, stale version on vanished part, empty vanished text, append with only two/one/no characters
  of room: correct format/cap/no-op behavior; previous author/time retained if no append fits.
- Pending hold accepted; expired/paired hold and nonexistent/null transaction/null body refused (22023).
- Unauthorized calls cannot use malformed input to reach validation before the membership refusal.

## Mutation controls

`node tests/part-comments-save-one/mutate.mjs` creates a copy outside the repository, at the path printed below.
For each mutation its selected test first passes on the original; replacement DDL and fixtures are installed only inside
a rolled-back transaction. The repository implementation and committed local function definition remain unchanged.
All 12 mutations were caught:

| Mutation | Detecting test |
|---|---|
| bypass membership | AC72 outsider runtime refusal |
| omit trim | extra trimmed-create lifecycle |
| keep empty comment instead of delete | extra lifecycle row-absence assertion |
| ignore expected version | stale extra update FH013 assertion |
| wrong author | historical author/time assertion |
| wrong time | historical author/time assertion |
| omit cleared row | extra lifecycle own-clearing assertion |
| omit vanished fold | vanished extra on still-split transaction |
| allow 501 on vanished part | vanished emoji boundary/refusal assertion |
| reject exactly 500 | vanished ASCII acceptance test |
| ignore transaction status | expired/paired refusal assertion |
| skip disappearance handling for NULL remainder | vanished remainder stale-version append test |

## Test-harness corrections (not implementation fixes)

The initial run was not green. Its eight failures exposed test plumbing: inferred timestamptz parameters in postgres-js
round-trip through JS Date and lose microseconds, the activity log time column is `at`, a SQL alias needed disambiguation,
and a paired HOLD fixture requires `paired_with`. Those were corrected without reducing expectations. A subsequent
microsecond fixture failure had the same timestamp-parameter cause and was corrected by a literal precise SQL timestamp.
The exact-version transport regression test is retained. Initial output is preserved in `first.log`, `diagnostic.log`,
and `focused.log`; passing output is below. No failing acceptance test was deleted or weakened.

## Data and safety

Only the localhost Supabase test stack was used; `npm run db:reset` replayed migrations successfully. Ordinary tests,
including every mutation's replacement function DDL, always roll back. Cross-session tests need committed fixtures:
`finally` restores the public data snapshot, explicitly deletes the three invented auth/membership rows, verifies the
auth rows are absent, and compares every public table's row-content digest with its pre-test digest after every race.
The `pg_tables`, `pg_policies` and function inventory is in `inventory.log` (45 public tables; one part-comment SELECT
policy using `is_household_member()`). Final counts for transactions, both comment tables, household_members and auth.users are all zero (`cleanup.log`).
No production, real bank API, credentials or prohibited real-data path was used.
No browser tests were added: every scoped behavior can be asserted directly in Vitest.

## Unrequested work

None found in the target migration. An external branch finding is the `tests/usage/usage-229.test.ts:159`
`flow_ended` failure: expected 18 keys, received 19 including `part_comments`. The test imports the pure
`supabase/functions/_shared/usage/catalogue.ts`; its property is at line 374, introduced in the separate CZĘŚCI 3.2
commit `0ea859d6`. It does not exercise `save_part_comment` or this migration. Neither source nor usage test was changed.
Other epic/UI work and pre-existing working-tree changes were not accepted or altered
by this verification. UI behavior, frame fidelity and production deployment are not claims of this verdict.

## Commands and real output

### Migration replay (exit 0; final output excerpt)

```text
Applying migration 20261030170000_budget_flag_bulk.sql...
Applying migration 20261030180000_notify_checklist_latest_upload.sql...
Applying migration 20261030190000_budget_piece_counts_in_totals.sql...
Applying migration 20261031120000_manual_balance_edit_delete.sql...
Applying migration 20261106100000_seen_swipe_undo.sql...
Applying migration 20261109200000_part_comments.sql...
Applying migration 20261109200100_comment_2000.sql...
Applying migration 20261109200200_part_comment_folds.sql...
Applying migration 20261109200300_save_part_comment.sql...
Applying migration 20261109200400_czesci_editor_save.sql...
Applying migration 20261109200500_part_comment_search.sql...
Restarting containers...
Finished supabase db reset on branch czesci.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v3.0.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

### Focused acceptance suite (exit 0; verbatim)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run part-comments-save-one


 RUN  v4.1.12 /path/to/finhub


 Test Files  3 passed (3)
      Tests  46 passed (46)
   Start at  18:01:27
   Duration  1.35s (transform 28ms, setup 0ms, import 74ms, tests 1.10s, environment 0ms)

```

### Independent remeasurement of the 188-test claim (exit 0; verbatim)

This is a new run of the exact claimed filter, not acceptance of the implementer’s result.

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run split-s1 comments-db activity-log


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.0.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  12 passed (12)
      Tests  188 passed (188)
   Start at  18:01:36
   Duration  22.81s (transform 148ms, setup 0ms, import 332ms, tests 21.69s, environment 0ms)

```

### Mutation output (exit 0; verbatim)

```text
Outside-repository mutation copy: /tmp/finhub-save-one-pBVxo1
bypass-membership: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
 FAIL  tests/part-comments-save-one/database.test.ts > AC72: outsider cannot save, replace, delete or append; nothing changes
AssertionError: expected 'FH013' to be '42501' // Object.is equality
omit-trim: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
 FAIL  tests/part-comments-save-one/database.test.ts > AC9/10/69/70: extra trimmed create, second-member update and whitespace delete; writer author/time and log
AssertionError: expected { …(6) } to match object { …(4) }
keep-empty-comment: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
 FAIL  tests/part-comments-save-one/database.test.ts > AC9/10/69/70: extra trimmed create, second-member update and whitespace delete; writer author/time and log
AssertionError: expected [ { …(6) } ] to deeply equal []
ignore-version: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
 FAIL  tests/part-comments-save-one/database.test.ts > AC12: stale extra update refuses FH013 without any mutation
AssertionError: expected null to be 'FH013' // Object.is equality
wrong-author: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
 FAIL  tests/part-comments-save-one/database.test.ts > AC9/§6: an update replaces historical author/time explicitly, rather than relying on owner-bypassed triggers
AssertionError: expected '00000000-0000-0000-0000-000000000001' to be '5049cacb-1c8b-425e-a061-d3c3d0b934d7' // Object.is equality
wrong-time: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
 FAIL  tests/part-comments-save-one/database.test.ts > AC9/§6: an update replaces historical author/time explicitly, rather than relying on owner-bypassed triggers
AssertionError: expected 2000-01-01T00:00:00.000Z to deeply equal 2026-11-09T17:00:29.434Z
omit-cleared: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
 FAIL  tests/part-comments-save-one/database.test.ts > AC9/10/69/70: extra trimmed create, second-member update and whitespace delete; writer author/time and log
AssertionError: expected [] to deeply equal [ Array(1) ]
omit-vanished-fold: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
 FAIL  tests/part-comments-save-one/database.test.ts > AC79: vanished extra on a STILL split transaction appends, leaving existing other comments unchanged
TypeError: Cannot read properties of undefined (reading 'body')
raise-vanished-limit: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
 FAIL  tests/part-comments-save-one/database.test.ts > AC11: 500/501 code points after trim, vanished, 😀
AssertionError: expected null to be '23514' // Object.is equality
reject-500: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
 FAIL  tests/part-comments-save-one/database.test.ts > AC11: 500/501 code points after trim, vanished, a
PostgresError: save_part_comment: the comment exceeds 500 characters
ignore-status: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
 FAIL  tests/part-comments-save-one/database.test.ts > §7: pending hold accepts the writer; expired/paired/nonexistent transactions refuse atomically
AssertionError: expected null to be '22023' // Object.is equality
no-remainder-disappearance: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
 FAIL  tests/part-comments-save-one/database.test.ts > AC79: remainder gone ignores stale version; whole length 0, append cap/author/time/own clear
PostgresError: FH013: the comment version changed
Full baseline and mutant output: /tmp/finhub-save-one-pBVxo1
```

### Static checks

`./node_modules/.bin/eslint tests/part-comments-save-one tests/rls/household-access.test.ts tests/budget-b2/approval.test.ts`: exit 0, no output.

`./node_modules/.bin/tsc --noEmit --incremental false`: exit 0, no compiler output. Incremental writes were disabled
to keep verification changes under `tests/` only.

`git diff --check -- tests`: exit 0, no output.

### Full suite independent remeasurement (exit 1)

This run completed after the household allowlist update, before reconciling the budget allowlist. It is a
current-tree remeasurement, not a rerun of the implementer's historical tree: later UI steps are now present. It
exposes an unchanged budget invariant not among the brief's named files, plus the separate step-3.2 usage mismatch
described above. This does not establish that the historical full-suite result was false. The full suite was not rerun after the budget
reconciliation; do not read the focused green below as a full-suite green. Complete output: `full-suite.log`.
Verbatim failure/summary excerpt:

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b2/approval.test.ts > #124 approval acceptance > AC9: direct status bypass and baseline inserts refused; live policies and definer allow-list
AssertionError: expected [ 'is_household_member()', …(2) ] to deeply equal [ 'is_household_member()' ]

- Expected
+ Received

  [
    "is_household_member()",
+   "save_czesci(uuid,jsonb)",
+   "save_part_comment(uuid,uuid,text,timestamp with time zone)",
  ]

 ❯ tests/budget-b2/approval.test.ts:246:74


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/usage/usage-229.test.ts > §2 „Added 2026-11-06 — full coverage”: each event with the properties §2 names > flow_ended
AssertionError: expected [ Array(19) ] to deeply equal [ Array(18) ]

- Expected
+ Received

@@ -5,10 +5,11 @@
    "flow",
    "from",
    "hold",
    "outcome",
    "part",
+   "part_comments",
    "steps",
    "tx_age_days",
    "tx_amount",
    "tx_direction",
    "tx_foreign",

 ❯ tests/usage/usage-229.test.ts:159:28
    157|   };
    158|   it.each(Object.keys(EXPECTED))('%s', (name) => {
    159|     expect(ownProps(name)).toEqual([...EXPECTED[name]!].sort());
       |                            ^
    160|     // Every one of them but the budget month's navigation event is an…
    161|     if (name !== 'budget_month_viewed') expect(Object.keys(propertiesO…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  2 failed | 453 passed | 1 skipped (456)
      Tests  2 failed | 8017 passed | 1 expected fail | 2 skipped (8022)
   Start at  18:02:07
   Duration  705.36s (transform 2.94s, setup 0ms, import 12.36s, tests 664.50s, environment 17ms)

```

### Final acceptance/security/split/budget regression after guarded allowlist reconciliation (exit 0; verbatim)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run part-comments-save-one budget-b2 rls split-s1


 RUN  v4.1.12 /path/to/finhub


 Test Files  16 passed (16)
      Tests  251 passed (251)
   Start at  18:14:21
   Duration  23.92s (transform 147ms, setup 0ms, import 380ms, tests 22.50s, environment 1ms)

```

### Final local data cleanup check (exit 0; verbatim)

```text
        table_name         | count 
---------------------------+-------
 transactions              |     0
 transaction_part_comments |     0
 transaction_comments      |     0
 household_members         |     0
 auth.users                |     0
(5 rows)

```

Does this step meet its criteria? Yes.
