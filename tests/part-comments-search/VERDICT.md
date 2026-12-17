# CZĘŚCI 1.5 — verification

Verified against `.ai/specs/2026-11-09-czesci-card-in-details.md` §6/§7, §11 step 1.5 and AC64, AC65, AC68.
Implementation: `b0e0bdcc` (merged by `8f6d7b1b`; checkout started at `1615bfc7`). Only verifier changes are in this directory. No implementation, migration, configuration or dependency was changed.

## Per-criterion verdict

| Criterion | Verdict | Proof |
| --- | --- | --- |
| AC64 — text occurring only in a part comment finds its transaction | **satisfied** | `database.test.ts`: “extra alone matches Polish query” / “remainder alone matches Polish query”; `predicates.test.ts`: “part-only search folds Polish text”; `loaders.test.ts`: “list and slim summary agree”. Both extra/remainder comments, all Polish diacritics, case and decomposed Unicode; real local PostgREST and the actual list/summary loaders. |
| AC65 — “Z komentarzem” keeps a part-only comment | **satisfied** | `predicates.test.ts`: “a part-only comment counts; absent and blank bodies do not”; `loaders.test.ts`: `{komentarz:"1"}` and search+filter cases keep exactly the three commented transactions and omit the fourth with neither comment. |
| AC68 — without category narrowing, only the whole comment is displayed | **satisfied** | `predicates.test.ts`: “unfiltered rendered row shows only whole comment”, with/without a whole comment and with a part-only search; `loaders.test.ts`: actual stream rows have no `partComment`, and `commentLineOf` returns the whole text or null. `transaction-row.tsx:135,471-488` uses that helper for the displayed first line. |
| §7 embed / 2.3 compatibility | **satisfied** | `loaders.test.ts`: “transaction/row/slim embed has exact part/body identity through table AND RPC”; `predicates.test.ts`: mapper preserves object/array/absent whole embeds, separate part/body pairs, and NULL remainder. `partCommentOf` consumes these real mapped rows for extra and remainder. Typecheck passes. This is not a verdict on all of AC78. |

## Security and adversarial checks

All passed on the original implementation:

- Both household members can search the same shared part comment, including a comment authored by the other member.
- Authenticated nonmember and household member at AAL1 get **zero rows**, not an arbitrary tolerated error. Anonymous and service-role RPC callers get SQLSTATE **42501**.
- Each SQL refusal/empty-result case first proves the same fixture matches for an AAL2 member.
- A temporary restrictive SELECT policy hides just the part comment while leaving its transaction readable: that comment cannot make the transaction appear. The policy and fixtures roll back.
- Revoking membership between reads immediately removes search results.
- Deleted remainder comment no longer matches (positive result before deletion, empty afterwards).
- Whole plus two part matches produce one transaction, never duplicates.
- `%`, `_`, `\` and `#` remain literal; part-only text works with other AND filters.
- Whitespace-only UI search bypasses the search RPC and includes the commentless row; empty/NULL RPC queries retain the existing no-results contract.
- Blank/absent/empty part bodies do not qualify for “Z komentarzem”; empty input list stays empty.

The brief calls this a **security-definer** function. Actual migration and catalogue say **security invoker**; retaining invoker security is correct and essential here. The definer mutation below leaks and is caught. This is a brief correction, not an implementation defect.

The brief’s literal second-household scenario is **not testable as written**: this app has one global shared household (D14), with no household-id column or second-household model. The supported boundary is membership plus AAL2; that boundary and independent row/comment visibility were exercised. No multitenancy claim is made.

## Mutations

Reproduce: `node tests/part-comments-search/mutate.mjs` after the focused suite. It copies only relevant source/test/config files to `/private/tmp/finhub-search-verifier/`, links the existing dependencies, proves the unmutated copied tests pass, and mutates **only that copy**. SQL copies are installed inside each SQL test's rolled-back transaction. No reset or schema change survives.

Successful run: `/private/tmp/finhub-search-verifier/copy-OPQIPU/` (full per-mutation logs there).

| Mutation | Catching assertion/test | Result |
| --- | --- | --- |
| Ignore part bodies in shared search | AC64 Polish part-only predicates and live stream rows | 15 failed / 11 passed |
| Ignore part bodies in “Z komentarzem” | AC65 true-vs-false predicate matrix and live filter/summary | 6 failed / 20 passed |
| Convert every extra-part key to NULL | §7 mapped identity / real embeds / month loader | 5 failed / 21 passed |
| Omit slim part-comment embed | §7 slim embed, search rows and filter summary count | 4 failed / 22 passed |
| Omit full part-comment embed | §7 full/row embed, month loader and live filter | 4 failed / 22 passed |
| Remove SQL part-comment UNION branch | AC64 extra/remainder part-only matches (and positive security controls) | 21 failed / 4 passed |
| Change SQL to SECURITY DEFINER | Nonmember, AAL1, hidden-comment and revoked-member assertions | 4 failed / 21 passed |
| Remove SQL folding of part body | AC64 Polish matches and positive controls | 17 failed / 8 passed |

All eight produced actual **AssertionError** failures, not harness errors. The copy baseline passed 51/51. An initial mutation attempt lacked `supabase/config.toml` in its copy, so live-session setup failed; that attempt was rejected as evidence, the harness was corrected, and the complete run above was repeated with a passing baseline.

## Scope / extra work

- Implementation diff contains only the three briefed code/migration files plus `.ai/work/57-czesci-1-5-part-comment-search.report.md` (an execution report, not application behaviour). No unrequested application behaviour found.
- Other agents were changing CZĘŚCI UI/comment-writer/usage files, tests and migration `20261109200400` during this pass; those are not accepted by this verdict and were not edited by the verifier.
- No browser/layout or full AC78 verification claimed. No new e2e tests: this step's assertions belong in Vitest.

## Runs and cleanup

One local `npm run db:reset` succeeded, replaying `20261109200000`, `200100`, `200200` and `200500`; `200400` had not yet appeared on disk. No further reset was requested or run by the verifier. SQL fixture and mutation tests always roll back. Live-loader/regression tests use `snapshotPublic` restoration and explicit invented-user deletion. No production or bank endpoint, real export or credential directory was accessed.

Initial focused run: 3 failed / 84 passed because this verifier used nonexistent `screen.page` instead of the documented `screen.stream` return property (and the summary's `total.count`). Only the test's API access was corrected; all expected transaction IDs, comment text and counts stayed unchanged. No failing implementation assertion was removed or weakened.


### Final focused output (verbatim)

```text
> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run part-comments-search list-3c-search-once list-1-shared-filters


 RUN  v4.1.12 /path/to/finhub


 Test Files  5 passed (5)
      Tests  87 passed (87)
   Start at  17:30:11
   Duration  4.03s (transform 116ms, setup 0ms, import 239ms, tests 3.41s, environment 0ms)
```

### Named regression suites, independently rerun (verbatim)

```text
> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run list-3c-search-once list-1-shared-filters


 RUN  v4.1.12 /path/to/finhub


 Test Files  2 passed (2)
      Tests  36 passed (36)
   Start at  17:30:42
   Duration  1.91s (transform 91ms, setup 0ms, import 140ms, tests 1.61s, environment 0ms)
```

### Full suite (verbatim summary excerpt; exit 0)

```text
 Test Files  449 passed | 1 skipped (450)
      Tests  7895 passed | 1 expected fail | 2 skipped (7898)
   Start at  17:18:22
   Duration  696.52s (transform 3.14s, setup 0ms, import 12.52s, tests 655.71s, environment 16ms)
```

The current checkout collected 450 files, not the brief's older 442-file count. This was an independent full run, not acceptance of the handed-over number. No part-comments-search test skipped. The two existing skips are the opt-in `list-narrowed-231/timing.test.ts` (no `FINHUB_TIMING=1`) and the explicitly skipped unreachable always-ask/no-author case in `categories/sprzedawcy-owner-calls-ac17-ac18.test.ts:100`. The existing expected failure is `stale-writes-180/own-transfer.test.ts:102` (documented T8 own-transfer rename gap); none was introduced by this step. This is a Vitest result on a concurrently edited working tree, not a ship-check stamp or a verdict on other agents' pending work.

### Typecheck (verbatim; exit 0)

```text
> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

`npx eslint tests/part-comments-search/*.test.ts tests/part-comments-search/mutate.mjs` exited 0 with no diagnostics.

### Final mutation run (verbatim summary lines; driver exit 0)

```text
Copy baseline:
 Test Files  3 passed (3)
      Tests  51 passed (51)
Isolated mutation copy: /private/tmp/finhub-search-verifier/copy-OPQIPU
ignore-part-search: exit 1
 Test Files  2 failed (2)
      Tests  15 failed | 11 passed (26)
ignore-part-filter: exit 1
 Test Files  2 failed (2)
      Tests  6 failed | 20 passed (26)
lose-part-identity: exit 1
 Test Files  2 failed (2)
      Tests  5 failed | 21 passed (26)
omit-slim-embed: exit 1
 Test Files  1 failed | 1 passed (2)
      Tests  4 failed | 22 passed (26)
omit-full-embed: exit 1
 Test Files  1 failed | 1 passed (2)
      Tests  4 failed | 22 passed (26)
sql-remove-part-branch: exit 1
 Test Files  1 failed (1)
      Tests  21 failed | 4 passed (25)
sql-definer-bypasses-RLS: exit 1
 Test Files  1 failed (1)
      Tests  4 failed | 21 passed (25)
sql-part-case-sensitive: exit 1
 Test Files  1 failed (1)
      Tests  17 failed | 8 passed (25)
Full mutation logs: /private/tmp/finhub-search-verifier/copy-OPQIPU
```

### Cleanup check (verbatim local SQL output)

```text
        table_name         | rows
---------------------------+------
 auth.users                |    0
 household_members         |    0
 transactions              |    0
 transaction_comments      |    0
 transaction_part_comments |    0
 transaction_split_parts   |    0
(6 rows)

 prosecdef |      proconfig       |       result
-----------+----------------------+--------------------
 f         | {"search_path=\"\""} | SETOF transactions
(1 row)

            policyname            |         qual
----------------------------------+-----------------------
 transaction_part_comments_select | is_household_member()
(1 row)
```

The live database is empty again for all fixture tables/users listed above. No verifier policy or definer mutation remains.

Does this step meet its criteria? **Yes.**
