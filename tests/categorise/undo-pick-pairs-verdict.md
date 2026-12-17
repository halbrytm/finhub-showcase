# #171 verifier verdict — no

Verified 2026-10-29, against U1–U4 in `.ai/review/fix-171-impl.md` and the expanded verification brief.
Implementation files in the current `91c5718` tree match the brief's `c5f69e0` commit (compared by git).
Only files under `tests/` were changed. No production access, real records, bank API calls, new dependencies,
implementation edits, commits or deployments.

## Per-criterion verdict

| Criterion | Verdict | Evidence |
|---|---|---|
| U1 | **satisfied** | `undo-pick-pairs.test.ts`: `U1 single`, `U1 bulk`, `U1 own` restore the exact original category and `pair` source through real aal2 action/RPC sessions. Their three-key undo states remain accepted. `PriorState` is compiled with the `pair` source; database check/RPC accept it. |
| U2 | **not satisfied** | `U2 forged formedPairs must not dissolve pre-existing number pair of undone row`: expected one surviving pair, got zero. `U2 concurrent pairing`: expected the other member's pair to survive, got zero. Normal single/two-pair dissolution, totals restoration, no break marks, manual/unrelated pair protection, malformed states and Rozłącz all pass. |
| U3 | **not satisfied** | `U3 pick-time carry...original picked category=category`: undo succeeds but the partner expected `{category_id:null,category_source:null}` instead has the original picked-side category with source `pair`. The initially-null picked-side variant and pairing-time carry cleanup pass. |
| U4 | **satisfied** | All 361 pre-existing suites passed unchanged: 6,177 passing tests plus one pre-existing skipped test. Existing pick/undo/retro/pair coverage is green. Added closed-month and overlapping two-member re-pick/undo probes pass. The sole migration addition is `20261029130000...sql`, after `20261029120000`; no applied migration changed. |

The skipped pre-existing test is `tests/categories/sprzedawcy-owner-calls-ac17-ac18.test.ts:100`
(`an always-ask row with no recorded author...`). It was not enabled or verified here.

## Findings

### 1. U3: undo carries the restored category back into a partner it must clear

Reproduction: create an automatic number-evidence pair; categorise the debit; clear the partner's carried
category through the member's ordinary update endpoint. Pick another category on the debit. Its carry
categorises the null partner, and `pick_category` correctly includes that partner's null prior state.
Cofnij returns success, but the partner is not null afterwards.

`undo_pick` restores rows under `finhub.source = 'manual'`
(`20261029130000...sql:822–829`). Restoring the picked row's non-null original category fires the existing
`transactions_carry_category_to_partner` trigger (`20261004160000_own_transfer_pairs.sql:432–470`), which
re-categorises the now-null partner. Recording its prior state alone does not suppress that new carry.
No forged state or SQL-only capability is needed for the failing undo.

### 2. U2: forged formedPairs deletes a pre-existing pair via the application API

Create an automatic pair before the pick. Make an ordinary pick; its genuine state has no `formedPairs`.
Add that existing pair's id to the client-submitted state and call `performUndo`. The real aal2 PostgREST
`undo_pick` RPC accepts it, deletes the old pair and writes no break mark.

`undo_pick` checks only the supplied id, non-manual evidence and intersection with submitted transaction ids
(`20261029130000...sql:808–817`); none proves that this pick formed the pair.

**The /cto ruling does not hold as a reachability argument.** Calling `set_config` itself over PostgREST
really is unavailable (`PGRST202`, tested). Direct member SQL can set the marker, also tested. But no direct
SQL or exposed `set_config` is needed: the exposed `undo_pick` function sets the marker for a forged
`formedPairs` id itself. This is not a cross-household privilege escalation—the callers are trusted members—
but it violates U2's explicit protection of pre-existing pairs and exposes the no-break deletion path over HTTP.

### 3. U2: before/after snapshots attribute another runner's pair to this pick

A deterministic scheduling probe lets member B win the actual `apply_own_transfer_pairs` HTTP RPC after
member A's before-snapshot and before A's own RPC. B forms one pair; A's RPC returns zero. Both responses
and the planner/writer are real, not fabricated. A nevertheless returns B's pair in its undo state, and its
Cofnij deletes it.

`pick.ts:205–208,303–311` treats all new ids between snapshots as this action's work. Snapshot difference is
not provenance. This also fails without a forged client state.

## Adversarial checks

| Probe | Result |
|---|---|
| Single/bulk/own-transfer undo containing prior `pair` source; old three-key state | pass |
| Own-transfer pick pairs during action; debit totals before/after undo | pass: expenses -100 → 0 → -100 grosze through the real month loader/netting |
| One bulk action forms two pairs; undo removes both and clears both carried partners | pass |
| Existing pair retained with genuine undo state | pass |
| Forged id for existing automatic pair touching an undone row | **fail**, pair deleted without marks |
| Forged manual pair touching undone row | pass, preserved |
| Unrelated automatic pair and other member's unrelated manual pair | pass, preserved |
| `formedPairs`: null, object, scalar, non-UUID string, non-string element, duplicate UUID | pass, SQLSTATE 22023, picked state unchanged |
| Cofnij after actual Rozłącz action | pass, missing pair tolerated; both break marks preserved |
| Pick-time carry, picked row originally null | pass, both restored null |
| Pick-time carry, picked row originally categorised | **fail**, partner re-carried on undo |
| Bulk spans a soft-closed month | pass, categories restored and closure retained |
| Two members overlap: re-pick locks rows; undo actually waits on a database lock | pass; undo completes and partner's later manual category survives |
| Other member's runner wins between action snapshots | **fail**, winner's pair deleted by loser's undo |
| Direct member SQL marker / exposed set_config RPC | SQL bypass reproduced; RPC unavailable; forged undo remains an HTTP bypass |

## Mutation checks

Only the implementation **copy** in `/private/tmp/finhub171-ntpe_wmw` was mutated; repository implementation
and database function definitions were not mutated. The copied tests use the same local test stack and
explicit fixture cleanup. Pretest was intentionally omitted in that copy after the main checkout had
already prepared the stack.

1. Replace `undo: formedPairs.length > 0 ? { ...answer.prior, formedPairs } : answer.prior` with
   `undo: answer.prior`. `U2/U3 action:...` fails at `expect(p.formedPairs).toHaveLength(1)`.
2. Restore the copied source, then replace `return [...after].filter((id) => !before.has(id)).sort()` with
   `return [...after].sort()`. `U1 own:...` fails at `expect(p.formedPairs).toBeUndefined()`.

Both mutants were caught. The matching tests pass on the unmodified implementation.

## Independent measurements, scope and cleanup

- Re-extracted the complete function bodies from the previous migrations and compared them independently:
  `pick_category`: 34 added + 2 removed = **36** changed lines; `undo_pick`: 52 added + 4 removed = **56**.
- Full current-tree run: **6,197 tests**, including the first 19 added tests, not the historical implementer
  count of 6,154. Result: 6,194 passed, 2 failed, 1 skipped. Removing this verifier file's 17 passes and
  2 failures yields the pre-existing 6,177 passes + 1 skip. The expanded final 21-test file was run separately.
- No unrequested feature, UI/copy change or dependency was found. The marker's additional no-break deletion
  capability is an unrequested behavioural exposure, described above rather than treated as a bonus.
- SQL probes roll back; action/race probes explicitly remove invented fixtures and restore pairing settings.
  Audit cleanup is bounded by the per-test starting activity-log id, including month logs. Vitest runs files
  serially on the dedicated local stack. A second local reset removes the full suite's residual audit rows;
  the final acceptance run checks cleanup again. No production database was involved.
- Two successful forward replays and a local container recreation were run. Typecheck passes; lint exits 0
  with two pre-existing unused-variable warnings. No browser test was necessary for these database/action ACs.

## Verbatim command output

### Full current-tree npm test (exit 1; initial 19 acceptance tests loaded)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/categorise/undo-pick-pairs.test.ts (19 tests | 2 failed) 12193ms
   × U3 pick-time carry: uncategorised partner restored to null, original picked category=category 1008ms
   × U2 forged formedPairs must not dissolve pre-existing number pair of undone row 986ms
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

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/categorise/undo-pick-pairs.test.ts > U3 pick-time carry: uncategorised partner restored to null, original picked category=category
AssertionError: expected { …(2) } to deeply equal { category_id: null, …(1) }

- Expected
+ Received

  {
-   "category_id": null,
-   "category_source": null,
+   "category_id": "5122c278-2305-4c2b-821b-0746813f2765",
+   "category_source": "pair",
  }

 ❯ tests/categorise/undo-pick-pairs.test.ts:124:36
    122|   expect(await row(sql, f.credit)).toEqual({ category_id: f.next, cate…
    123|   expect(p.transactions).toContainEqual({ transactionId: f.credit, cat…
    124|   expect(await performUndo(p)).toMatchObject({ ok: true });
       |                                    ^
    125|   expect(await row(sql, f.credit)).toEqual(empty);
    126|   expect(await row(sql, f.transactionId)).toEqual(original === "null" …
 ❯ use tests/categorise/undo-pick-pairs.test.ts:48:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/categorise/undo-pick-pairs.test.ts > U2 forged formedPairs must not dissolve pre-existing number pair of undone row
AssertionError: expected [] to have a length of 1 but got +0

- Expected
+ Received

- 1
+ 0

 ❯ tests/categorise/undo-pick-pairs.test.ts:159:83
    157|   const p = prior(await performPick({ transactionId: f.transactionId, …
    158|   expect(p.formedPairs).toBeUndefined();
    159|   expect(await performUndo({ ...p, formedPairs: [pairId] })).toMatchOb…
       |                                                                                   ^
    160|   expect(await sql`select * from public.transaction_pair_breaks where …
    161|   expect(await sql`select id from public.transaction_pairs where id = …
 ❯ use tests/categorise/undo-pick-pairs.test.ts:48:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed | 361 passed (362)
      Tests  2 failed | 6194 passed | 1 skipped (6197)
   Start at  18:19:44
   Duration  586.37s (transform 2.49s, setup 0ms, import 9.15s, tests 554.60s, environment 13ms)
```

### Final npm test -- undo-pick-pairs (exit 1; all 21 tests after clean replay)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run undo-pick-pairs


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/categorise/undo-pick-pairs.test.ts (21 tests | 3 failed) 15056ms
   × U3 pick-time carry: uncategorised partner restored to null, original picked category=category 1029ms
   × U2 forged formedPairs must not dissolve pre-existing number pair of undone row 1100ms
   × U2 concurrent pairing: another member's runner wins between snapshots; this pick must not claim or undo its pair 1013ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/categorise/undo-pick-pairs.test.ts > U3 pick-time carry: uncategorised partner restored to null, original picked category=category
AssertionError: expected { …(2) } to deeply equal { category_id: null, …(1) }

- Expected
+ Received

  {
-   "category_id": null,
-   "category_source": null,
+   "category_id": "2844ca65-2a80-4c08-8098-3c3fd5800485",
+   "category_source": "pair",
  }

 ❯ tests/categorise/undo-pick-pairs.test.ts:129:36
    127|   expect(p.transactions).toContainEqual({ transactionId: f.credit, cat…
    128|   expect(await performUndo(p)).toMatchObject({ ok: true });
    129|   expect(await row(sql, f.credit)).toEqual(empty);
       |                                    ^
    130|   expect(await row(sql, f.transactionId)).toEqual(original === "null" …
    131|   expect(await sql`select id from public.transaction_pairs where debit…
 ❯ use tests/categorise/undo-pick-pairs.test.ts:52:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯

 FAIL  tests/categorise/undo-pick-pairs.test.ts > U2 forged formedPairs must not dissolve pre-existing number pair of undone row
AssertionError: expected [] to have a length of 1 but got +0

- Expected
+ Received

- 1
+ 0

 ❯ tests/categorise/undo-pick-pairs.test.ts:165:83
    163|   expect(await performUndo({ ...p, formedPairs: [pairId] })).toMatchOb…
    164|   expect(await sql`select * from public.transaction_pair_breaks where …
    165|   expect(await sql`select id from public.transaction_pairs where id = …
       |                                                                                   ^
    166| }));
    167|
 ❯ use tests/categorise/undo-pick-pairs.test.ts:52:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯

 FAIL  tests/categorise/undo-pick-pairs.test.ts > U2 concurrent pairing: another member's runner wins between snapshots; this pick must not claim or undo its pair
AssertionError: expected [] to have a length of 1 but got +0

- Expected
+ Received

- 1
+ 0

 ❯ tests/categorise/undo-pick-pairs.test.ts:278:79
    276|   state.client = a.client;
    277|   expect(await performUndo(p)).toMatchObject({ ok: true });
    278|   expect(await sql`select id from public.transaction_pairs where id = …
       |                                                                               ^
    279| }));
    280|
 ❯ use tests/categorise/undo-pick-pairs.test.ts:52:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯


 Test Files  1 failed (1)
      Tests  3 failed | 18 passed (21)
   Start at  18:33:32
   Duration  15.25s (transform 71ms, setup 0ms, import 116ms, tests 15.06s, environment 0ms)
```

### Mutation 1: npm --ignore-scripts test -- undo-pick-pairs -t 'U2/U3 action:' (exit 1, expected)

```text

> finhub@0.1.0 test
> vitest run undo-pick-pairs -t U2/U3 action:


 RUN  v4.1.12 /private/tmp/finhub171-ntpe_wmw

 ❯ tests/categorise/undo-pick-pairs.test.ts (20 tests | 1 failed | 19 skipped) 1325ms
   × U2/U3 action: new pair removed without marks, pairing-time carry cleared, original debit counts again in real month totals 1305ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/categorise/undo-pick-pairs.test.ts > U2/U3 action: new pair removed without marks, pairing-time carry cleared, original debit counts again in real month totals
AssertionError: Target cannot be null or undefined.
 ❯ tests/categorise/undo-pick-pairs.test.ts:88:25
     86|   expect(await totals()).toMatchObject({ expensesMinor: -100 });
     87|   const p = prior(await performPick({ transactionId: f.transactionId, …
     88|   expect(p.formedPairs).toHaveLength(1);
       |                         ^
     89|   expect(await row(sql, f.credit)).toEqual({ category_id: f.own, categ…
     90|   expect(await totals()).toMatchObject({ expensesMinor: 0 });
 ❯ use tests/categorise/undo-pick-pairs.test.ts:48:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 19 skipped (20)
   Start at  18:30:06
   Duration  1.49s (transform 70ms, setup 0ms, import 107ms, tests 1.33s, environment 0ms)
```

### Mutation 2: npm --ignore-scripts test -- undo-pick-pairs -t 'U1 own:' (exit 1, expected)

```text

> finhub@0.1.0 test
> vitest run undo-pick-pairs -t U1 own:


 RUN  v4.1.12 /private/tmp/finhub171-ntpe_wmw

 ❯ tests/categorise/undo-pick-pairs.test.ts (20 tests | 1 failed | 19 skipped) 1177ms
   × U1 own: pair-sourced prior category/source restore exactly, old three-key state works, pre-existing pair survives 1161ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/categorise/undo-pick-pairs.test.ts > U1 own: pair-sourced prior category/source restore exactly, old three-key state works, pre-existing pair survives
AssertionError: expected [ Array(1) ] to be undefined

- Expected:
undefined

+ Received:
[
  "e08ab690-58d6-466b-8885-d5976595e987",
]

 ❯ tests/categorise/undo-pick-pairs.test.ts:75:25
     73|   const p = prior(result);
     74|   expect(p.transactions).toContainEqual({ transactionId: f.transaction…
     75|   expect(p.formedPairs).toBeUndefined();
       |                         ^
     76|   expect(Object.keys(p).sort()).toEqual(["pairs", "settings", "transac…
     77|   expect(await performUndo(p)).toMatchObject({ ok: true });
 ❯ use tests/categorise/undo-pick-pairs.test.ts:48:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 19 skipped (20)
   Start at  18:30:36
   Duration  1.34s (transform 64ms, setup 0ms, import 101ms, tests 1.18s, environment 0ms)
```

### npm run typecheck (exit 0)

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

### npm run lint (exit 0)

```text

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/push-p4/decide.test.ts
  311:21  warning  '_closed' is assigned a value but never used  @typescript-eslint/no-unused-vars

/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 2 problems (0 errors, 2 warnings)
```

### Final local cleanup counts (exit 0)

```text
        table_name        | rows 
--------------------------+------
 transactions             |    0
 transaction_pairs        |    0
 transaction_pair_members |    0
 transaction_pair_breaks  |    0
 categories               |    0
 merchant_categories      |    0
 merchant_settings        |    0
 closed_months            |    0
 household_members        |    0
 activity_log             |    0
 accounts                 |    0
 bank_connections         |    0
 raw_payloads             |    0
 sync_runs                |    0
 auth.users               |    0
(15 rows)

 enabled | window_days 
---------+-------------
 f       |            
(1 row)
```

### First npm run db:reset (exit 0; final eight log lines)

```text
Applying migration 20261028120000_budget_item_realised.sql...
Applying migration 20261029120000_merchant_retro_respects_settings.sql...
Applying migration 20261029130000_undo_pick_pair_source_and_own_transfer_pairs.sql...
Restarting containers...
Finished supabase db reset on branch main.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

### Second npm run db:reset after db:restart (exit 0; final eight log lines)

```text
Applying migration 20261028120000_budget_item_realised.sql...
Applying migration 20261029120000_merchant_retro_respects_settings.sql...
Applying migration 20261029130000_undo_pick_pair_source_and_own_transfer_pairs.sql...
Restarting containers...
Finished supabase db reset on branch main.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

Does this step meet its criteria? No.
