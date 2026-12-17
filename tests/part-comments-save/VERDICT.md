# CZĘŚCI 1.4b — verifier verdict: NO

2026-11-09 · independent Codex verifier; implementation by Claude. Only files under `tests/` changed.
Reviewed `.ai/specs/2026-11-09-czesci-card-in-details.md`, assigned ACs, §6 steps 1–9 and §7, and
`supabase/migrations/20261109200400_czesci_editor_save.sql`.
Migration SHA-256: `8244933655753062987e90617b9db0ce088139dacb63579880ab863292d621d3`.

## Findings (required contract, not optional improvements)

1. **Budget entries can bypass the budget guard.** Migration lines 807–824 skip a `pin` entry when the same
   item is already pinned and skip `one_off` when a flag already exists. §7 requires budget entries to go
   through `guard_budget_piece` and a refusal to fail the save. In both failing tests, B has already set
   the place, the category stops counting in totals, and A submits an explicit entry (with another
   comment edit). Expected **BU014**, received **success / SQLSTATE null**. This is not the allowed M3
   dropping of an ineligible *moved* mark: it is an explicit M2 entry. Tests:
   `database.test.ts` → `§7 budget guard: explicit existing pin/one_off must revalidate BU014 after eligibility changes`.
2. **The same shortcuts retain the wrong member and time.** §6 M2 says every explicit budget entry
   replaces its piece's mark and sets its by/at to the saving member and now. In both mark kinds, an
   explicit entry from A instead retains B and the old `2026-01-02` timestamp. Tests:
   `database.test.ts` → `§6 M2: explicit pin/one_off entry stamps the saving member even if B set the same place meanwhile`.
   An entry can legitimately equal the current mark because B set it after A opened the editor.
3. **A vanished-key comment bypasses the 500-character limit.** Migration lines 774–779 feed text
   directly into the fold set without the part-comment table's length check. §8 explicitly requires
   an over-500 client-bug comment to raise **23514** and roll back. The 501-character existing-key case
   refuses correctly; the vanished-key case succeeds. Test:
   `database.test.ts` → `§8: over-500 vanished comment refuses 23514 atomically`.

No implementation repair was made. All five failing tests remain.

## Per-criterion verdicts

All verdicts below concern the database halves assigned to this step, not the UI halves. Passing atomicity
is not a waiver for finding 1's missing budget refusal.

| Criterion | Verdict | Evidence (under `tests/part-comments-save/` unless stated) |
|---|---|---|
| AC33 | **satisfied — atomicity** | `database.test.ts`: late BU019 after removed/comment/structure work compares complete transaction, parts, marks, comments, cleared and logs before/after; successful four-component save also checked. Budget-entry validity separately fails §7. |
| AC35 | **satisfied** | `AC35 / step 1`: expected 99 vs stored 100 → SP008 and exact unchanged snapshot. |
| AC45 | **satisfied** | `AC45/46 / step 2`: append adds category-labelled text; moving into a removed category folds only the removed row. |
| AC46 | **satisfied** | Matching version deletes live comment text without folding; stale version and a one-microsecond mismatch fold instead; an equivalent timezone instant counts as equal. Audit history is intentionally not deleted. |
| AC50 | **satisfied** | `committed.test.ts`: equal structure across transactions preserves all parts/stamp/transaction/log rows; comment-only and budget-only later transactions preserve parts and transaction logs. Additional old-stamp test detects a needless rewrite. |
| AC51 | **satisfied** | `AC51/61 / steps 6/8`: no extras → unsplit; stored remainder folds unless replaced by its NULL entry. Both nonempty and trimmed-empty replacement rulings checked. |
| AC54 | **satisfied** | `AC54 / step 9`: parts authored by B fold with A as author and database `now()`; full multiline text and pre-save order checked. |
| AC60 | **satisfied** | Amount-only change preserves untouched comment IDs, text, author and time, including remainder; exact unchanged marks preserved. |
| AC61 | **satisfied** | Only the addressed key replaces B's text, trimmed; empty deletes only its key; NULL entry on un-split replaces rather than duplicates stored remainder. |
| AC62 | **satisfied** | Missing-key comment folds with that entry's own category; stale unsplit NULL and extra-part comments both fold; budget entries drop, preexisting whole mark stays. |
| AC63 | **satisfied** | Unseen extra's comment folds; its mark disappears; seen extra and remainder remain byte-equal. Concurrent second saver also folds the first saver's newly created, unseen part. |
| AC72 write half | **satisfied** | aal2 outsider, aal1 member, anon and service_role all refuse 42501 with unchanged snapshot; catalog confirms service_role/anon lack execute; authenticated has execute; private validators/helpers have no application execute. |
| §6 M1/M3, moves | **satisfied** | Category swap moves both comments and pin/one-off with preserved original by/at; explicit line/pin/one_off overrides remembered mark; ineligible M3 drops; BU018 is not swallowed. |
| §6 M2 attribution | **not satisfied** | Finding 2; expected saving member/now, received previous member/old time, both pin and one_off. |
| §7 budget guard | **not satisfied** | Finding 1; expected BU014, received null, both pin and one_off. |
| §8 over-500 refusal | **not satisfied** | Finding 3; expected 23514, received null for a vanished part. |

## Processing order, steps 1–9

1. **Locks/checks:** unknown → SP001; paired/expired HOLD → SP002 without structure; pending HOLD accepts.
   Expected amount and malformed shapes checked. `committed.test.ts` observes the second connection's exact
   pairing advisory lock in `pg_locks` before releasing the first transaction. A separate empty-payload RPC
   holds the transaction row: a direct writer's `FOR NO KEY UPDATE NOWAIT` refuses 55P03.
2. **Fold/delete:** append, matching delete, stale delete, microsecond mismatch, equivalent instants,
   unseen part, removed category reused as the move destination — pass.
3. **M1:** swap/delete/remember marks before structure — pass; unchanged marks retain exact rows.
4. **Structure/moves:** category swap with deferred unique key commits; vanished `from` is new; equal
   structure is a no-op. Direct part/category writes remain SP015/SP013 after RPC marker restoration.
5. **Existing comments:** own-entry-only replacement, trim, empty deletion, retained untouched B text — pass.
6. **Missing comments:** own category labels, NULL stale editor, budget drop, empty-NULL ruling — pass.
   **Length validation fails** on this path (finding 3).
7. **M2/M3:** overrides, preserved moved author/time and selective BU catch pass; **existing same-place
   M2 entries fail guard validation and attribution** (findings 1–2).
8. **No extras:** stored remainder folds once, or is replaced/deleted by the NULL entry; NULL budget drops — pass.
9. **One fold:** exact ordered whole text across remainder/removed/unseen, pre-save amounts, multiline,
   member author/time, 1996/1998/1999/2000 boundaries — pass. Source review confirms one call to 1.3's helper.

## Adversarial coverage and limits

- Swapped categories carry two distinct comments and both mark types correctly; moved row can take a removed key.
- Two simultaneous saves commit serially with last structure winning, first saver’s unseen text folded, no orphan.
- Unknown root/part/comment keys, wrong types, invalid UUID, missing pin item, malformed timestamp,
  duplicate `from`, `from` also removed → SP006. Duplicate target category → SP010.
- Missing `from` source is treated as new, without borrowing another row's comment or mark.
- 500 Unicode code points after trimming are accepted; 501 existing-key characters refuse; vanished-key refusal fails.
- Exact whole-comment cap/no-room rules pass, including preserving original author/time when nothing fits.
- Empty payload is accepted without changes/clearing, but still checks status and takes the transaction lock.
- The spec defines duplicate `from` and target categories. It does not define conflicting duplicate entries in
  `comments` or `budget`; no invented rejection rule was asserted for those. Duplicate JSON object properties
  cannot be reconstructed after PostgreSQL has converted the argument to jsonb.
- UI, read-mode `save_part_comment` (1.4a absent), production, live bank calls and phone behaviour were not checked.
  No assigned database criterion was marked satisfied on the basis of a UI assumption.

## Existing invariants updated, not widened generically

`tests/rls/household-access.test.ts` now permits exactly `is_household_member()` and `save_czesci(uuid,jsonb)`
as authenticated-executable public definers. The predicate itself implements membership and cannot recursively call
itself; the sole allowlisted writer's first executable statement must check `public.is_household_member()` and its
non-member runtime probe must refuse 42501 before even looking up a transaction. All other definers still fail the
exact allowlist. `save_part_comment` was not added in advance.

`tests/split-s1/database.test.ts` permits exactly `save_czesci` and `save_split` as exposed split-marker setters.
Both original direct-write refusal assertions remain. New RPC-specific marker-restoration assertions were added.

## Mutations: 10/10 caught

`node tests/part-comments-save/mutate.mjs` copies tests and the target function SQL outside the repository.
Each mutation is installed only inside a selected test's always-rolled-back transaction. Every selected unmodified
baseline passed; every mutant failed a behavioural assertion, not compilation/setup. Full baseline/mutant logs:
`/tmp/finhub-part-comments-verifier/save-2uyLOB`; summary copied verbatim below.

| Mutation | Test that caught it |
|---|---|
| Bypass membership | AC72 outsider → expected 42501 |
| Ignore expected amount | AC35 → expected SP008 |
| Skip status check | paired HOLD → expected SP002 |
| Delete unseen text without folding | AC63 → expected whole comment |
| Ignore NULL entry replacement | Step 6/8 nonempty and empty remainder replacement |
| Omit comment category moves | Swap → expected exact comment identities/new keys |
| Ignore explicit line override | M2/M3 → expected zero pins |
| Use bank-author selection instead of saving member | AC54 → expected member author |
| Rewrite equal structure | AC50 → exact old-stamp/snapshot equality |
| Swallow BU018 too | M3 → expected BU018 rollback |

The first mutation-driver run stopped after four caught mutants because its empty-NULL test-name selector matched
no baseline. The selector was corrected, not a test expectation; the complete successful mutation run is below.

## Scope and cleanup

No unrequested schema/table/feature work was found beyond this migration's requested shared validator, payload
helpers, legacy-writer rewrite and save RPC. The same-place budget short-circuit is an unrequested optimization
with the contract violations listed above. Concurrent UI/spec work by others was not reviewed or modified.

Ordinary tests and all mutation DDL roll back. The five cross-transaction tests restore the pre-test public-table
snapshot (including audit records) and explicitly delete their invented membership/auth rows. `pg_tables` listed
45 public tables; the part-comment SELECT policy is `is_household_member()`. Local post-suite inventory confirms
zero transactions, part comments, budget plans, memberships and auth users; service_role execute is false.
No production, forbidden data path, bank API, real credentials or new dependency was used. Local reset initially
hit sandbox telemetry/docker restrictions; the approved local-only rerun succeeded. No production escalation occurred.

## Commands and verbatim evidence

- `npm run db:reset`: migration chain replayed through `20261109200500_part_comment_search.sql`; exit 0.
- `npm test -- part-comments-save split-s1 split-s2 split-s3-s4 rls/household-access`: final focused run below.
- `npm test -- part-comments split-s1 split-s2 split-s3-s4 holds holds-db comments --exclude 'tests/part-comments-save/**'`:
  independently re-derived the brief's original 592-test ground. **592 passed**, now that the exact marker allowlist
  is updated as directed; not merely trusting the handed “591 passed, 1 failed”.
- Expanded and final combined regressions are recorded below; complete command outputs are the adjacent `.log` files.
- ESLint on changed test paths and `tsc --noEmit --incremental false`: exit 0. No Next.js/UI code was written.
- First run: 225 passed, one fixture failed its HOLD-shape constraint before reaching the RPC. Setting the required
  `paired_with` on that invented paired hold fixed the fixture without changing the SP002 expectation.

### Migration replay (tail, verbatim)

```text
Applying migration 20261030140000_budget_refunded_drobne_refusal.sql...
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
Applying migration 20261109200400_czesci_editor_save.sql...
Applying migration 20261109200500_part_comment_search.sql...
Restarting containers...
Finished supabase db reset on branch czesci.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v3.0.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

### Final focused suite (complete output)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run part-comments-save split-s1 split-s2 split-s3-s4 rls/household-access


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/part-comments-save/database.test.ts (52 tests | 5 failed) 625ms
   × §8: over-500 vanished comment refuses 23514 atomically 9ms
   × §6 M2: explicit pin entry stamps the saving member even if B set the same place meanwhile 13ms
   × §6 M2: explicit one_off entry stamps the saving member even if B set the same place meanwhile 11ms
   × §7 budget guard: explicit existing pin must revalidate BU014 after eligibility changes 12ms
   × §7 budget guard: explicit existing one_off must revalidate BU014 after eligibility changes 12ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 5 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/part-comments-save/database.test.ts > §8: over-500 vanished comment refuses 23514 atomically
AssertionError: expected null to be '23514' // Object.is equality

- Expected:
"23514"

+ Received:
null

 ❯ tests/part-comments-save/database.test.ts:199:174
    197| for (const key of ['existing','vanished'] as const) it(`§8: over-500 $…
    198|   await save(tx,f);const before=await snapshot(tx,f);await become(tx,'…
    199|   expect((await attempt(tx,sp=>sp`select public.save_czesci(${f.transa…
       |                                                                                                                                                                              ^
    200|   await becomeOwner(tx);expect(await snapshot(tx,f)).toEqual(before);
    201| }));
 ❯ tests/part-comments-save/support.ts:8:54
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ run tests/part-comments-save/support.ts:7:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/5]⎯

 FAIL  tests/part-comments-save/database.test.ts > §6 M2: explicit pin entry stamps the saving member even if B set the same place meanwhile
AssertionError: expected { …(6) } to match object { …(2) }
(4 matching properties omitted from actual)

- Expected
+ Received

  {
-   "pinned_at": 2026-11-09T16:45:52.060Z,
-   "pinned_by": "59f882a5-4b3d-4f5d-933d-f01685fe185d",
+   "pinned_at": 2026-01-02T00:00:00.000Z,
+   "pinned_by": "6f526e74-a9fe-4471-a1f4-22cbcf2b28f0",
  }

 ❯ tests/part-comments-save/database.test.ts:207:37
    205|   await edit(tx,f,{budget:[{part:f.part,place:kind,itemId:kind==='pin'…
    206|   const m=await marks(tx,f),now=(await tx`select now() at`)[0]!.at;
    207|   if(kind==='pin')expect(m.pins[0]).toMatchObject({pinned_by:f.memberI…
       |                                     ^
    208|   else expect(m.flags[0]).toMatchObject({flagged_by:f.memberId,flagged…
    209| }));
 ❯ tests/part-comments-save/support.ts:8:54
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/5]⎯

 FAIL  tests/part-comments-save/database.test.ts > §6 M2: explicit one_off entry stamps the saving member even if B set the same place meanwhile
AssertionError: expected { …(5) } to match object { …(2) }
(3 matching properties omitted from actual)

- Expected
+ Received

  {
-   "flagged_at": 2026-11-09T16:45:52.074Z,
-   "flagged_by": "ea840526-6ad4-4815-8add-3e6f7a71f93e",
+   "flagged_at": 2026-01-02T00:00:00.000Z,
+   "flagged_by": "af68edab-5797-4cc0-8a6d-48160a9c5d40",
  }

 ❯ tests/part-comments-save/database.test.ts:208:27
    206|   const m=await marks(tx,f),now=(await tx`select now() at`)[0]!.at;
    207|   if(kind==='pin')expect(m.pins[0]).toMatchObject({pinned_by:f.memberI…
    208|   else expect(m.flags[0]).toMatchObject({flagged_by:f.memberId,flagged…
       |                           ^
    209| }));
    210|
 ❯ tests/part-comments-save/support.ts:8:54
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/5]⎯

 FAIL  tests/part-comments-save/database.test.ts > §7 budget guard: explicit existing pin must revalidate BU014 after eligibility changes
 FAIL  tests/part-comments-save/database.test.ts > §7 budget guard: explicit existing one_off must revalidate BU014 after eligibility changes
AssertionError: expected null to be 'BU014' // Object.is equality

- Expected:
"BU014"

+ Received:
null

 ❯ tests/part-comments-save/database.test.ts:232:216

 ❯ tests/part-comments-save/support.ts:8:54
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ run tests/part-comments-save/support.ts:7:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/5]⎯


 Test Files  1 failed | 11 passed (12)
      Tests  5 failed | 236 passed (241)
   Start at  17:45:51
   Duration  11.63s (transform 178ms, setup 0ms, import 400ms, tests 10.47s, environment 0ms)

```

### Independently re-derived original regression ground (complete output)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run part-comments split-s1 split-s2 split-s3-s4 holds holds-db comments --exclude tests/part-comments-save/**


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.0.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.0.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.0.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  41 passed (41)
      Tests  592 passed (592)
   Start at  17:46:31
   Duration  38.18s (transform 344ms, setup 0ms, import 1.03s, tests 34.60s, environment 2ms)

```

### Final combined regression (verbatim tail; full output in final-regression.log)

```text


 Test Files  1 failed | 44 passed (45)
      Tests  5 failed | 700 passed (705)
   Start at  17:47:59
   Duration  39.92s (transform 339ms, setup 0ms, import 1.06s, tests 36.08s, environment 2ms)

```

### Mutation run (verbatim)

```text
Mutation copy: /tmp/finhub-part-comments-verifier/save-2uyLOB
membership-bypass: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 48 skipped (49)
 FAIL  tests/part-comments-save/database.test.ts > AC72: authenticated outsiderId aal2 cannot execute save
AssertionError: expected null to be '42501' // Object.is equality
ignore-expected-amount: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 48 skipped (49)
 FAIL  tests/part-comments-save/database.test.ts > AC35 / step 1: changed expected amount raises SP008 with no writes
AssertionError: expected null to be 'SP008' // Object.is equality
ignore-status: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 48 skipped (49)
 FAIL  tests/part-comments-save/database.test.ts > step 1: paired HOLD refuses SP002 even without structure
AssertionError: expected null to be 'SP002' // Object.is equality
delete-unseen-text: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 48 skipped (49)
 FAIL  tests/part-comments-save/database.test.ts > AC63 / step 2: unseen part folds but seen survivor and remainder stay exact; unseen marks go
AssertionError: expected undefined to match object { Object (body) }
empty-null-folds-old-remainder: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  2 failed | 1 passed | 46 skipped (49)
 FAIL  tests/part-comments-save/database.test.ts > AC51/61 / steps 6/8: un-split remainder entry "Replacement" replaces or folds stored text; NULL budget drops
AssertionError: expected 'Reszta ce71b82a-5a6b-4541-bba1-b1f8e9…' to be 'Reszta ce71b82a-5a6b-4541-bba1-b1f8e9…' // Object.is equality
 FAIL  tests/part-comments-save/database.test.ts > AC51/61 / steps 6/8: un-split remainder entry " \t\r\n " replaces or folds stored text; NULL budget drops
AssertionError: expected 'Reszta c4d9a9ef-7570-4119-86a5-ec81b6…' to be undefined // Object.is equality
lose-comment-moves: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 48 skipped (49)
 FAIL  tests/part-comments-save/database.test.ts > steps 3/4/7: category swap carries comments and both mark kinds with their original author/time
AssertionError: expected [ { …(6) }, { …(6) } ] to deeply equal [ { …(6) }, { …(6) } ]
ignore-line-override: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 48 skipped (49)
 FAIL  tests/part-comments-save/database.test.ts > step 7 M2/M3: explicit line overrides a moved mark with member attribution
AssertionError: expected [ { …(6) } ] to have a length of +0 but got 1
wrong-fold-author: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 48 skipped (49)
 FAIL  tests/part-comments-save/database.test.ts > AC54 / step 9: one ordered fold uses PRE-save amounts, member author/time and preserves multiline
AssertionError: expected { …(4) } to match object { …(3) }
rewrite-equal-structure: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 48 skipped (49)
 FAIL  tests/part-comments-save/database.test.ts > AC50 equal structure: old stamp and no activity entries even within a transaction
AssertionError: expected { transaction: [ { …(27) } ], …(6) } to deeply equal { transaction: [ { …(27) } ], …(6) }
swallow-BU018: baseline 0; mutant 1; CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 48 skipped (49)
 FAIL  tests/part-comments-save/database.test.ts > M3 catches only BU010–BU017: a moved pin now targeting a suggestion refuses BU018 and rolls back
AssertionError: expected null to be 'BU018' // Object.is equality
Full baseline and mutant outputs: /tmp/finhub-part-comments-verifier/save-2uyLOB
```

### Static checks (verbatim)

```text
eslint exit=0; tsc exit=0
```

### Post-final-suite cleanup/grant probe (verbatim)

```text
 transactions | part_comments | plans | members | auth_users 
--------------+---------------+-------+---------+------------
            0 |             0 |     0 |       0 |          0
(1 row)

 service_exec 
--------------
 f
(1 row)

```

Does this step meet its criteria? No.
