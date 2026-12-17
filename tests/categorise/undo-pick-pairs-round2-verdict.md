# #171 round 2 — verifier verdict: no

Verified against `080aff5`, U1–U4, the round-2 implementation brief and the /cto rulings in
`.ai/review/fix-171.verdict.md`. Implementation was not edited. Only files under `tests/` were added.
All fixtures are invented; no production access, bank API calls, forbidden data/credential reads,
new dependencies, commits or deployments were involved.

## Per-criterion verdict

| Criterion | Verdict | Evidence |
|---|---|---|
| U1 | **satisfied** | All 21 unchanged round-1 tests pass, including `U1 single`, `U1 bulk`, `U1 own`, exact pair-source restoration, old three-key states and preservation of existing pairs. Typecheck passes; the TS source type, SQL source constraint and undo accept `pair`. |
| U2 / R2-2 | **not satisfied** | New `R2 provenance` admits a completed pair with the other member's uid. `R2 U2 genuine undo` then proves an unmodified action-generated undo state contains **2** pairs although its own writer inserted **1**, and deletes the other member's insertion: expected one surviving pair, received zero. Benign concurrent picks/runs and two tabs pass. |
| U3 / R2-1 | **satisfied** | Both original pick-time carry variants pass; the new reverse-side/reversed-prior-order case passes. Pairing-time carry cleanup also passes. The temporary SQL-copy test passes on the real two-pass body and fails on a one-pass mutation. |
| U4 | **satisfied** | All **362 pre-existing suites** pass: **6,198 passed, 1 skipped**. These include merchant memory, retro rows, soft-close rules, split refusals, other-member edits and pairing regressions. Both full migration replays succeed. The only migration changed by round 2 is the not-yet-applied migration explicitly allowed in its brief. |

The overall suite is **not green**: the added round-2 tests expose the provenance defect. No pre-existing
failure or known flake reproduced. The pre-existing skip is
`tests/categories/sprzedawcy-owner-calls-ac17-ac18.test.ts:100` (an always-ask row without a recorded author).
No browser/e2e run was needed or performed for these database/action criteria.

## Blocking finding: the run reader trusts member-writable provenance

The migration adds `formed_run` and `formed_run_by` at
`supabase/migrations/20261029130000_undo_pick_pair_source_and_own_transfer_pairs.sql:928`.
The existing table-wide INSERT privilege covers both new columns. Its insert policy checks household
membership, not the supplied actor. The active guard
(`20261009100000_split_transactions.sql:559–584`) forces `formed_at` and `formed_by`, **not** the new columns.
Only the RPC forces the new actor (`20261029130000...sql:982–983`).

Consequently a member with an unchanged JWT can directly insert a valid, completed automatic pair with
`formed_run_by` set to the other member. `own_transfer_pairs_formed_in_run` trusts that value
(`20261029130000...sql:1011–1016`) and presents the pair as that other member's insertion.

The stronger reproduction (`R2 U2 genuine undo`) is:

1. Member A bulk-picks two debits. Only the first pair is currently eligible; the second credit has an
   outside-totals category. A's **real** planner/writer inserts one pair and reports `1`.
2. At the scheduling boundary before read-back, member B reads A's run id from that shared pair, clears
   the second credit's category (an allowed member edit), and directly inserts the newly eligible pair
   and its two membership rows, stamped with A's run id and A's uid. This transaction commits.
3. A's normal action reads back **two** pair ids. Its undo state is not edited or forged.
4. A's normal `performUndo` deletes both pairs, including B's insertion, without break marks.

This is **not a renewed rejection of accepted round-1 finding 2**. A hand-crafted undo that dissolves an
automatic pair remains accepted and its original re-expressed test still passes. Here the new provenance
columns poison an honest member's **genuine** undo state, violating R2-2's requirement to report precisely
the pairs that action's writer inserted. The injection requires a direct SQL session as an aal2 household
member, an explicitly required verification surface; an equivalent atomic PostgREST-only injection was
not demonstrated. This is not cross-household data access or a production exploit demonstration.

The first draft of this reproduction attempted a bank-date edit, which the existing guard correctly
refused. That setup error was not counted as a product defect. The final reproduction uses only the
permitted category edit and the completed pair insertion described above.

## Access, function contract and callers

Actual catalog/policy output is pasted below. All six policies on the three relevant pair tables use
`is_household_member()` in their applicable USING/WITH CHECK expressions. Anon, aal1 members and aal2
non-members cannot obtain pair provenance through SELECT or the reader, and cannot invoke the writer
(successful member controls exist).

| Role | New-column SELECT | New-column INSERT | New-column UPDATE |
|---|---|---|---|
| anon | no | no | no |
| authenticated aal2 member | yes, shared household | yes — **can forge the actor** | no |
| authenticated outsider / aal1 | no visible rows | refused by membership policy | no |
| service_role | yes | yes | no |
| postgres | yes | yes | yes |

There is exactly one `apply_own_transfer_pairs` overload, `(jsonb, uuid)`, with one default argument.
Both it and `own_transfer_pairs_formed_in_run(uuid)` are security invoker with an empty `search_path`.
Anon cannot execute either. Both authenticated and service_role can execute both functions.

**Non-blocking test-assumption disclosure:** my catalog test expected the reader to deny service_role.
It fails because Supabase's public-schema default function ACL grants service_role execution and the
migration does not revoke it. The brief asks to establish grants; it does **not** require service_role
reader denial. This assertion is an overstrict reviewer assumption, not an additional acceptance
criterion, and is **not the reason for this no**. I have preserved the failing assertion rather than
silently weakening it. /cto should re-express that assertion according to the intended grant contract.
No data-access escalation is claimed from that grant.

A repository-wide non-Markdown grep was inspected, followed by the production-source grep pasted below:

- shared runner: `supabase/functions/_shared/pairs/run.ts:221`, sole production writer-RPC caller;
- sync: `supabase/functions/sync/index.ts:310`, still `runOwnTransferPairing(supabase)`;
- Sosna: `src/lib/sosna/upload.ts:93`, still `runOwnTransferPairing(supabase)`;
- pick: `src/lib/transakcje/pick.ts:276`, passes its fresh `runId`.

The real one-argument RPC works for both service_role (sync) and a member (Sosna path). A real member
runner is also exercised with the argument omitted; interception proves `p_run` is absent, not undefined
or a fabricated result. The one-argument pairs have **both provenance columns null** and neither member's
run lookup lists them. Existing sync/Sosna suites, including their caller-plumbing assertions, pass.
No existing caller or migration dependency broke when the old signature was dropped.

## Adversarial results

| Case | Result |
|---|---|
| All unchanged round-1 tests | 21/21 pass |
| Two member picks interleaved at actual writer scheduling boundary | pass; losing action claims no pair, its read-back is exercised |
| Same member, two tabs with independent run ids | pass; winner retained by loser's undo, removed by winner's undo |
| Two real overlapping SQL writer transactions, different members | pass; second actually waits on a database lock, inserts zero, lists nothing |
| Two real overlapping SQL writers, same member / different run ids | pass; same locking and attribution result |
| Two members deliberately reuse one run uuid | pass through legitimate RPCs; reader separates actors |
| Duplicate proposals | pass; one inserted pair |
| Null run and one-argument service/member calls | pass; unstamped pairs never listed |
| Global pairing also forms an unrelated pair | pass; undo state filters it out, unrelated pair survives |
| Reverse picked side and reverse prior-array order | pass; original category restored, partner ends exactly null |
| Anon, outsider, aal1 | pass; writer refused and no provenance visible |
| Direct SQL forged other-member provenance | **fail**; completed pair admitted and listed to wrong actor |
| Genuine action/undo after provenance poisoning | **fail**; writer inserts 1, undo claims 2 and deletes B's pair |

The original round-1 concurrent-run test's async RPC proxy wraps the reader's query builder in a Promise,
whereas round 2 calls `.range()` on that builder; the resulting read failure can fall back to an empty
list. The new pick-interleaving tests preserve the real builder and assert reader invocation. Mutation 2
below demonstrates that the strengthened same-member/two-tab probe really detects bad attribution.
The original file was left unchanged as requested.

## Mutation testing

Only the implementation copy in `/private/tmp/finhub171-r2-1kq0ygrg` was mutated. The main implementation
files and public database functions were not altered. The SQL mutant is installed as
`pg_temp.undo_pick_copy` inside an always-rolled-back transaction; it is never a replacement of
`public.undo_pick`. Four corresponding unmutated controls pass before mutations.

| Mutation | Test that caught it | Failure |
|---|---|---|
| Omit `p_run` from runner writes | `R2 runner` | expected passed run uuid, received undefined |
| Reuse a constant action run uuid | `R2 U2 concurrent picks: same member second tab` | losing pick unexpectedly has `formedPairs` |
| Remove the written-row filter from action read-back | `R2 U2 global pairing` | expected one undo pair, received two |
| Replace two-pass restore by the former one-pass restore in copied SQL | `R2 U3 SQL-copy restore` | expected null partner, received original category with `pair` source |

All four mutant runs exit 1 for the intended assertions; the control exits 0. The main checkout's final
37-test run follows the experiments and a clean migration replay.

## Measurements, scope and cleanup

- Full run: **6,213** tests = **6,210 passed + 2 failed + 1 skipped**. It included the first 14 added tests
  (12 passing, 2 failing). Independently subtracting those gives **6,198 pre-existing passes + 1 skip**
  across 362 passing files. The implementation did not change during any run.
- Final targeted run after the new poisoning/SQL-copy tests and stronger proxies: **37 tests = 34 passed,
  3 failed** (all original 21 pass; new file 13 pass, 3 fail). The three failing tests comprise the two
  provenance probes and the explicitly non-blocking catalog assumption. The genuine-undo test reports
  two failing assertions, not two separate failed tests.
- The full run preceded completion of the added test file; the final targeted run covers its final
  form. No second complete 10-minute run of the final added-test tree is claimed.
- Two clean local migration replays exit 0. Containers were recreated once for changed shared Edge code.
  Typecheck exits 0. Lint exits 0 with only the two pre-existing unused-variable warnings pasted below.
- No unrequested UI, copy, dependency or feature appeared in the round-2 diff. Newly forgeable provenance
  and the reader's inherited service-role execution are the additional surfaces found, not bonuses.
- SQL fixtures and the SQL-copy mutant roll back. HTTP/action/race fixtures are explicitly deleted,
  including generated audit rows; pairing settings are restored. The second reset removes the full
  suite's residue **before** the final targeted run. The final cleanup query (after that run) proves
  zero transactions, connections, accounts, balances, raw payloads, pairs, members, break marks,
  household members, auth users and audit rows; pairing is back to false/null, and no mutant function
  remains. No final reset was needed to conceal test residue.
- Pre-existing untracked `.ai/cloud/product-audit.md` and `.ai/review/audit-f7.md` were left untouched.
- Verifier logging error: the restart CLI emitted local throwaway connection-credential metadata into
  a tool response. The captured restart log was redacted; that metadata is not reproduced below.
  No production credentials were accessed. This is an operational error, not an implementation finding.

## Verbatim output

### Final original + round-2 tests (exit 1)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/categorise/undo-pick-pairs.test.ts tests/categorise/undo-pick-pairs-round2.test.ts


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts (16 tests | 3 failed) 8483ms
   × R2 catalog: exactly one defaulted invoker writer, invoker reader, empty search paths and least-privilege grants 6ms
   × R2 provenance: direct member SQL cannot stamp a completed pair as the other member's run 14ms
   × R2 U2 genuine undo: forged writer provenance must not poison an honest member's bulk pick 1028ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/categorise/undo-pick-pairs-round2.test.ts > R2 catalog: exactly one defaulted invoker writer, invoker reader, empty search paths and least-privilege grants
AssertionError: expected { …(8) } to match object { …(6) }
(2 matching properties omitted from actual)

- Expected
+ Received

@@ -4,7 +4,7 @@
    "proconfig": [
      "search_path=\"\"",
    ],
    "proname": "own_transfer_pairs_formed_in_run",
    "prosecdef": false,
-   "service": false,
+   "service": true,
  }

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts:80:24
     78|   // Reader denial to service_role is a least-privilege review assumpt…
     79|   // Its failure is preserved and reported separately; it is not the r…
     80|   expect(functions[1]).toMatchObject({ proname: "own_transfer_pairs_fo…
       |                        ^
     81|     proconfig: ['search_path=""'], anon: false, member: true, service:…
     82|   const policies = await sql`select policyname, qual, with_check from …

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/4]⎯

 FAIL  tests/categorise/undo-pick-pairs-round2.test.ts > R2 provenance: direct member SQL cannot stamp a completed pair as the other member's run
AssertionError: insert refused=false; stored actor=4589647f-e8d5-4e24-ad89-6ea7ff34d26b: expected [ { …(3) } ] to have a length of +0 but got 1

- Expected
+ Received

- 0
+ 1

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts:164:118
    162|     await become(tx, "authenticated", f.b);
    163|     // Either reject the forged write or force the real caller; B must…
    164|     expect(await listed(tx, run), `insert refused=${result.refused}; s…
       |                                                                                                                      ^
    165|   });
    166| });
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ Module.inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/categorise/undo-pick-pairs-round2.test.ts:151:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/4]⎯

 FAIL  tests/categorise/undo-pick-pairs-round2.test.ts > R2 U2 genuine undo: forged writer provenance must not poison an honest member's bulk pick
AssertionError: only A's own writer insertion belongs in this untouched undo state: expected [ …(2) ] to have a length of 1 but got 2

- Expected
+ Received

- 1
+ 2

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts:334:100
    332|   if (insertionError) throw insertionError;
    333|   expect(ownFormed).toBe(1);
    334|   expect.soft(p.formedPairs, "only A's own writer insertion belongs in…
       |                                                                                                    ^
    335|   state.client = a.client;
    336|   expect(await performUndo(p)).toMatchObject({ ok: true });
 ❯ use tests/categorise/undo-pick-pairs-round2.test.ts:58:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/4]⎯

 FAIL  tests/categorise/undo-pick-pairs-round2.test.ts > R2 U2 genuine undo: forged writer provenance must not poison an honest member's bulk pick
AssertionError: B's insertion must survive A's genuine undo: expected [] to have a length of 1 but got +0

- Expected
+ Received

- 1
+ 0

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts:339:52
    337|   expect(await sql`select transaction_id from public.transaction_pair_…
    338|   expect(await sql`select id from public.transaction_pairs where id = …
    339|     "B's insertion must survive A's genuine undo").toHaveLength(1);
       |                                                    ^
    340| }));
    341|
 ❯ use tests/categorise/undo-pick-pairs-round2.test.ts:58:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/4]⎯


 Test Files  1 failed | 1 passed (2)
      Tests  3 failed | 34 passed (37)
   Start at  19:15:42
   Duration  23.68s (transform 95ms, setup 0ms, import 173ms, tests 23.35s, environment 0ms)
```

### Complete Vitest suite (exit 1; earlier 14-test version of added file)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts (14 tests | 2 failed) 7569ms
   × R2 catalog: exactly one defaulted invoker writer, invoker reader, empty search paths and least-privilege grants 6ms
   × R2 provenance: direct member SQL cannot stamp a completed pair as the other member's run 13ms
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
{"scenario":"no-plan","requests":5,"rounds":1,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":1}}
{"scenario":"draft-empty","requests":9,"rounds":2,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":1,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1}}
{"scenario":"approved-edited","requests":14,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_baseline":1,"budget_pins":1,"budget_item_payments":1,"budget_item_refunds":1}}
{"scenario":"foreign-year-pins","requests":15,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_pins":2,"budget_one_offs":1,"budget_item_payments":1,"budget_item_refunds":1}}
{"scenario":"conditional-second-level","requests":17,"rounds":4,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"member_profiles":1,"transaction_cleared":1,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_pins":2,"budget_one_offs":1,"budget_item_payments":1,"budget_item_refunds":1}}
{"scenario":"1005-transactions-101-items-cross-chunk-split","requests":40,"rounds":4,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":4,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_pins":13,"budget_one_offs":11,"budget_item_payments":2,"budget_item_refunds":2}}
{"scenario":"1001-progress-rows","requests":19,"rounds":4,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":3,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_pins":3,"budget_one_offs":1,"budget_item_payments":2,"budget_item_refunds":2}}
{"scenario":"1004-baseline-sources","requests":16,"rounds":5,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_baseline":2,"budget_pins":1,"budget_item_payments":2,"budget_item_refunds":1}}
{"scenario":"paired-booked-pin","requests":16,"rounds":4,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"transaction_pairs":1,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_pins":2,"budget_one_offs":1,"budget_item_payments":1,"budget_item_refunds":1}}
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Home: gate 2 calls; data 20 calls / 3 rounds
1: GET bank_connections | GET sync_runs | GET backups | POST rpc/open_app | GET banner_dismissals
2: GET user | GET categories | GET transactions | GET accounts | GET transactions | GET transactions | GET categories | GET member_profiles | GET manual_items
3: GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET transaction_cleared
Więcej: gate 2 calls; data 15 calls / 2 rounds
1: GET user | GET member_profiles | GET manual_items | GET budget_plans | GET bank_connections | GET sync_runs | GET backups | GET categories | GET merchant_categories | GET merchant_settings
2: GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances
Miesiąc open: gate 2 calls; data 17 calls / 2 rounds
1: GET closed_months | GET accounts | GET categories | GET member_seen | GET transactions | GET transactions | GET bank_connections | GET manual_items | GET pairing_settings | GET categories | GET transactions
2: GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET transaction_cleared
Miesiąc closed: gate 2 calls; data 21 calls / 2 rounds
1: GET closed_months | GET accounts | GET categories | GET member_seen | GET transactions | GET transactions | GET bank_connections | GET manual_items | GET pairing_settings | GET categories | GET transactions
2: GET user | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET member_profiles | GET transactions | GET activity_log | GET transaction_cleared
Transakcje chronologicznie: gate 2 calls; data 16 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | GET transactions | GET transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared | GET transactions | GET transaction_cleared
Transakcje chronologicznie search: gate 2 calls; data 14 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | POST rpc/search_transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared | GET transactions
Transakcje kategorie: gate 2 calls; data 12 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kategorie search: gate 2 calls; data 13 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | POST rpc/search_transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kwota-malejaco: gate 2 calls; data 12 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kwota-malejaco search: gate 2 calls; data 13 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | POST rpc/search_transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kwota-rosnaco: gate 2 calls; data 12 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kwota-rosnaco search: gate 2 calls; data 13 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | POST rpc/search_transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje one-month: gate 2 calls; data 15 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | GET transactions | GET transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared | GET transactions
details: gate 2 calls; data 13 calls / 2 rounds
1: GET categories | GET transactions | GET accounts | GET categories | GET transactions
2: GET user | GET activity_log | GET budget_plans | GET budget_pins | GET budget_one_offs | POST transaction_cleared | GET member_profiles | GET transaction_split_parts
Transakcje changed-after-close (dependency exception): gate 2 calls; data 16 calls / 3 rounds
1: GET accounts | GET categories | GET member_seen | GET closed_months | GET transactions | GET categories | GET transactions | GET closed_months
2: GET user | GET member_profiles | GET transactions | GET activity_log | GET transaction_cleared | GET transactions | GET transactions
3: GET transactions
Transakcje gaps (dependency exception): gate 2 calls; data 20 calls / 3 rounds
1: GET accounts | GET categories | GET member_seen | GET pairing_settings | GET transactions | GET categories | GET transactions | GET closed_months | GET transactions | GET transactions
2: GET user | GET member_profiles | GET transactions | GET transactions | GET transactions | GET transaction_pair_members | GET transaction_pair_breaks | GET categories | GET transaction_cleared
3: GET transactions
Miesiąc pairing enabled: gate 2 calls; data 27 calls / 2 rounds
1: GET closed_months | GET accounts | GET categories | GET member_seen | GET transactions | GET transactions | GET bank_connections | GET manual_items | GET pairing_settings | GET categories | GET transactions
2: GET user | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET member_profiles | GET transactions | GET activity_log | GET transactions | GET transactions | GET transactions | GET transaction_pair_members | GET transaction_pair_breaks | GET categories | GET transaction_cleared
Home 105 new: gate 2 calls; data 21 calls / 3 rounds
1: GET bank_connections | GET sync_runs | GET backups | POST rpc/open_app | GET banner_dismissals
2: GET user | GET categories | GET transactions | GET accounts | GET transactions | GET transactions | GET categories | GET member_profiles | GET manual_items
3: GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET transaction_cleared | GET transaction_cleared
Transakcje 105 new one-month: gate 2 calls; data 16 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | GET transactions | GET transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared | GET transaction_cleared | GET transactions
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
{"scenario":"B7-no-plan-refund","requests":10,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_item_refunds":2,"budget_pins":1,"budget_item_payments":1}}
{"scenario":"B7-no-plan-no-refund-this-month","requests":6,"rounds":2,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":1,"budget_item_refunds":1}}
{"scenario":"B7-draft-refund","requests":14,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_item_refunds":2,"budget_pins":1,"budget_item_payments":1}}
{"scenario":"B7-approved-refund","requests":15,"rounds":3,"tables":{"budget_plans":1,"accounts":1,"categories":1,"member_seen":1,"transactions":2,"budget_category_sides":1,"budget_lines":1,"budget_drobne_members":1,"budget_items":1,"budget_baseline":1,"budget_item_refunds":2,"budget_pins":1,"budget_item_payments":1}}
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

 FAIL  tests/categorise/undo-pick-pairs-round2.test.ts > R2 catalog: exactly one defaulted invoker writer, invoker reader, empty search paths and least-privilege grants
AssertionError: expected { …(8) } to match object { …(6) }
(2 matching properties omitted from actual)

- Expected
+ Received

@@ -4,7 +4,7 @@
    "proconfig": [
      "search_path=\"\"",
    ],
    "proname": "own_transfer_pairs_formed_in_run",
    "prosecdef": false,
-   "service": false,
+   "service": true,
  }

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts:77:24
     75|   expect(functions).toHaveLength(2);
     76|   expect(functions[0]).toMatchObject({ proname: "apply_own_transfer_pa…
     77|     proconfig: ['search_path=""'], pronargdefaults: 1, args: "p_pairs …
       |                        ^
     78|   expect(functions[1]).toMatchObject({ proname: "own_transfer_pairs_fo…
     79|     proconfig: ['search_path=""'], anon: false, member: true, service:…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/categorise/undo-pick-pairs-round2.test.ts > R2 provenance: direct member SQL cannot stamp a completed pair as the other member's run
AssertionError: insert refused=false; stored actor=ae7fd260-8205-4a9d-9358-3bca19ada86c: expected [ { …(3) } ] to have a length of +0 but got 1

- Expected
+ Received

- 0
+ 1

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts:161:118
    160|     await become(tx, "authenticated", f.b);
    161|     // Either reject the forged write or force the real caller; B must…
    162|     expect(await listed(tx, run), `insert refused=${result.refused}; s…
       |             ^
    163|   });
    164| });
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ Module.inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/categorise/undo-pick-pairs-round2.test.ts:148:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed | 362 passed (363)
      Tests  2 failed | 6210 passed | 1 skipped (6213)
   Start at  19:02:24
   Duration  599.09s (transform 2.07s, setup 0ms, import 8.76s, tests 567.62s, environment 13ms)
```

### Initial unchanged round-1 regression run (exit 0)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/categorise/undo-pick-pairs.test.ts


 RUN  v4.1.12 /path/to/finhub


 Test Files  1 passed (1)
      Tests  21 passed (21)
   Start at  18:58:39
   Duration  14.62s (transform 65ms, setup 0ms, import 112ms, tests 14.44s, environment 0ms)
```

### Unmutated control and four copied-implementation mutants

```text
Control exit: 0

 RUN  v4.1.12 /private/tmp/finhub171-r2-1kq0ygrg


 Test Files  1 passed (1)
      Tests  4 passed | 12 skipped (16)
   Start at  19:14:17
   Duration  3.71s (transform 55ms, setup 0ms, import 80ms, tests 3.57s, environment 0ms)

Mutation 1 exit: 1

 RUN  v4.1.12 /private/tmp/finhub171-r2-1kq0ygrg

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts (16 tests | 1 failed | 15 skipped) 1107ms
   × R2 runner: optional run id reaches every real write; default member runner omits p_run 1089ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/categorise/undo-pick-pairs-round2.test.ts > R2 runner: optional run id reaches every real write; default member runner omits p_run
AssertionError: expected undefined to be '288d52ac-878b-4a41-b73c-18cf6ed22bfc' // Object.is equality

- Expected:
"288d52ac-878b-4a41-b73c-18cf6ed22bfc"

+ Received:
undefined

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts:236:56
    234|   const run = crypto.randomUUID();
    235|   expect(await runOwnTransferPairing(client, run)).toEqual({ ran: true…
    236|   expect(seen).toHaveLength(2); expect(seen[1]!.p_run).toBe(run);
       |                                                        ^
    237|   const answer = await a.client.rpc("own_transfer_pairs_formed_in_run"…
    238|   expect(answer.error).toBeNull();
 ❯ use tests/categorise/undo-pick-pairs-round2.test.ts:58:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 15 skipped (16)
   Start at  19:14:21
   Duration  1.24s (transform 49ms, setup 0ms, import 74ms, tests 1.11s, environment 0ms)

Mutation 2 exit: 1

 RUN  v4.1.12 /private/tmp/finhub171-r2-1kq0ygrg

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts (16 tests | 1 failed | 15 skipped) 1184ms
   × R2 U2 concurrent picks: same member second tab wins pairing, losing pick cannot claim its pair 1165ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/categorise/undo-pick-pairs-round2.test.ts > R2 U2 concurrent picks: same member second tab wins pairing, losing pick cannot claim its pair
AssertionError: expected [ Array(1) ] to be undefined

- Expected:
undefined

+ Received:
[
  "dae964b6-91bd-4c91-85dd-1575731690f8",
]

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts:195:30
    193|   expect(outerRun).toEqual(expect.any(String));
    194|   expect(lookups).toBe(1);
    195|   expect(losing.formedPairs).toBeUndefined();
       |                              ^
    196|   const [p] = await sql`select id, formed_run, formed_run_by from publ…
    197|   expect(p!.formed_run).not.toBe(outerRun);
 ❯ use tests/categorise/undo-pick-pairs-round2.test.ts:58:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 15 skipped (16)
   Start at  19:14:22
   Duration  1.32s (transform 51ms, setup 0ms, import 76ms, tests 1.18s, environment 0ms)

Mutation 3 exit: 1

 RUN  v4.1.12 /private/tmp/finhub171-r2-1kq0ygrg

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts (16 tests | 1 failed | 15 skipped) 1119ms
   × R2 U2 global pairing also forms unrelated pair, but undo dissolves only the picked pair 1102ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/categorise/undo-pick-pairs-round2.test.ts > R2 U2 global pairing also forms unrelated pair, but undo dissolves only the picked pair
AssertionError: expected [ …(2) ] to have a length of 1 but got 2

- Expected
+ Received

- 1
+ 2

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts:210:25
    208|   const g = await sql.begin(tx => addPair(tx, f));
    209|   const p = prior(await performPick({ transactionId: f.transactionId, …
    210|   expect(p.formedPairs).toHaveLength(1);
       |                         ^
    211|   const [unrelated] = await sql`select id, formed_run from public.tran…
    212|   expect(unrelated).toBeDefined();
 ❯ use tests/categorise/undo-pick-pairs-round2.test.ts:58:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 15 skipped (16)
   Start at  19:14:24
   Duration  1.25s (transform 49ms, setup 0ms, import 73ms, tests 1.12s, environment 0ms)

Mutation 4 exit: 1

 RUN  v4.1.12 /private/tmp/finhub171-r2-1kq0ygrg

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts (16 tests | 1 failed | 15 skipped) 86ms
   × R2 U3 SQL-copy restore: non-null original must not refill null-prior partner 68ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/categorise/undo-pick-pairs-round2.test.ts > R2 U3 SQL-copy restore: non-null original must not refill null-prior partner
AssertionError: expected { …(2) } to deeply equal { category_id: null, …(1) }

- Expected
+ Received

  {
-   "category_id": null,
-   "category_source": null,
+   "category_id": "01f2fa60-b5d9-44ff-b012-97d55225ee0f",
+   "category_source": "pair",
  }

 ❯ tests/categorise/undo-pick-pairs-round2.test.ts:360:112
    358|     const [answer] = await tx`select public.pick_category(${tx.json(pl…
    359|     await tx`select pg_temp.undo_pick_copy(${tx.json(answer!.answer.pr…
    360|     expect((await tx`select category_id, category_source from public.t…
       |                                                                                                                ^
    361|     expect((await tx`select category_id, category_source from public.t…
    362|   });
 ❯ tests/rls/support.ts:84:27
 ❯ scope ../../../path/to/finhub/node_modules/postgres/src/index.js:260:18
 ❯ sql.begin ../../../path/to/finhub/node_modules/postgres/src/index.js:243:14
 ❯ Module.inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/categorise/undo-pick-pairs-round2.test.ts:350:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 15 skipped (16)
   Start at  19:14:25
   Duration  219ms (transform 50ms, setup 0ms, import 74ms, tests 86ms, environment 0ms)
```

### Typecheck (exit 0)

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

### Lint (exit 0)

```text

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/push-p4/decide.test.ts
  311:21  warning  '_closed' is assigned a value but never used  @typescript-eslint/no-unused-vars

/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 2 problems (0 errors, 2 warnings)
```

### First migration replay, tail (exit 0)

```text
Applying migration 20261025170000_notify_checks_checklist_reads.sql...
Applying migration 20261025180000_notify_large_spend_since.sql...
Applying migration 20261027120000_merchant_retro.sql...
Applying migration 20261027130000_budget_refunds_next_year.sql...
Applying migration 20261028120000_budget_item_realised.sql...
Applying migration 20261029120000_merchant_retro_respects_settings.sql...
Applying migration 20261029130000_undo_pick_pair_source_and_own_transfer_pairs.sql...
Restarting containers...
Finished supabase db reset on branch main.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

### Second migration replay, tail (exit 0)

```text
Applying migration 20261025170000_notify_checks_checklist_reads.sql...
Applying migration 20261025180000_notify_large_spend_since.sql...
Applying migration 20261027120000_merchant_retro.sql...
Applying migration 20261027130000_budget_refunds_next_year.sql...
Applying migration 20261028120000_budget_item_realised.sql...
Applying migration 20261029120000_merchant_retro_respects_settings.sql...
Applying migration 20261029130000_undo_pick_pair_source_and_own_transfer_pairs.sql...
Restarting containers...
Finished supabase db reset on branch main.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

### Production-source caller grep

```text
supabase/functions/sync/index.ts:43:import { runOwnTransferPairing } from "../_shared/pairs/run.ts";
supabase/functions/sync/index.ts:310:        await runOwnTransferPairing(supabase);
supabase/functions/_shared/pairs/run.ts:4: * write with the `apply_own_transfer_pairs` RPC (migration 20261004160000). One copy for both
supabase/functions/_shared/pairs/run.ts:8: * `runOwnTransferPairing` THROWS on any read or write failure. Its callers are the sync, an
supabase/functions/_shared/pairs/run.ts:154:export async function runOwnTransferPairing(
supabase/functions/_shared/pairs/run.ts:221:    const { data, error } = await client.rpc("apply_own_transfer_pairs", {
supabase/functions/_shared/pairs/run.ts:226:    if (error) throw new Error(`pairing: apply_own_transfer_pairs failed (${error.code ?? "no code"})`);
src/lib/sosna/upload.ts:8:import { runOwnTransferPairing } from "@shared/pairs/run.ts";
src/lib/sosna/upload.ts:93:    await runOwnTransferPairing(supabase);
src/lib/transakcje/pick.ts:10:import { runOwnTransferPairing } from "@shared/pairs/run.ts";
src/lib/transakcje/pick.ts:276:    await runOwnTransferPairing(supabase, runId);
src/lib/transakcje/pick.ts:287:// stamped them with this action's run id and the caller's id (`apply_own_transfer_pairs` and
src/lib/transakcje/pick.ts:288:// `own_transfer_pairs_formed_in_run`, migration 20261029130000), so a pair another member's run
src/lib/transakcje/pick.ts:303:        .rpc("own_transfer_pairs_formed_in_run", { p_run: runId })
```

### Local catalog, policies, grants and default ACL

```text
        tablename         |           policyname            |      roles      |  cmd   |         qual          |      with_check       
--------------------------+---------------------------------+-----------------+--------+-----------------------+-----------------------
 transaction_pair_breaks  | transaction_pair_breaks_select  | {authenticated} | SELECT | is_household_member() | 
 transaction_pair_members | transaction_pair_members_select | {authenticated} | SELECT | is_household_member() | 
 transaction_pair_members | transaction_pair_members_insert | {authenticated} | INSERT |                       | is_household_member()
 transaction_pairs        | transaction_pairs_select        | {authenticated} | SELECT | is_household_member() | 
 transaction_pairs        | transaction_pairs_insert        | {authenticated} | INSERT |                       | is_household_member()
 transaction_pairs        | transaction_pairs_delete        | {authenticated} | DELETE | is_household_member() | 
(6 rows)

                  oid                   | prosecdef |      proconfig       |                                 proacl                                 
----------------------------------------+-----------+----------------------+------------------------------------------------------------------------
 apply_own_transfer_pairs(jsonb,uuid)   | f         | {"search_path=\"\""} | {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
 own_transfer_pairs_formed_in_run(uuid) | f         | {"search_path=\"\""} | {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
(2 rows)

     role      |    column     | read | insert | update 
---------------+---------------+------+--------+--------
 anon          | formed_run    | f    | f      | f
 authenticated | formed_run    | t    | t      | f
 service_role  | formed_run    | t    | t      | f
 postgres      | formed_run    | t    | t      | t
 anon          | formed_run_by | f    | f      | f
 authenticated | formed_run_by | t    | t      | f
 service_role  | formed_run_by | t    | t      | f
 postgres      | formed_run_by | t    | t      | t
(8 rows)

 defaclrole |                                       defaclacl                                        
------------+----------------------------------------------------------------------------------------
 postgres   | {postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
(1 row)
```

### Final cleanup query (exit 0)

```text
         relation         | count 
--------------------------+-------
 transactions             |     0
 bank_connections         |     0
 accounts                 |     0
 balances                 |     0
 raw_payloads             |     0
 transaction_pairs        |     0
 transaction_pair_members |     0
 transaction_pair_breaks  |     0
 household_members        |     0
 auth.users               |     0
 activity_log             |     0
(11 rows)

 enabled | window_days 
---------+-------------
 f       |            
(1 row)

 temporary_mutant_functions 
----------------------------
                          0
(1 row)
```

Does this step meet its criteria? No.
