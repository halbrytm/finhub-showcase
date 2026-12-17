# #220 ED 1.1 — independent verification

Date: 2026-10-31. Implementation reviewed: `23f436f`, migration
`supabase/migrations/20261031120000_manual_balance_edit_delete.sql`.
Source: `.ai/specs/2026-10-31-manual-balance-edit-delete-undo.md`, §§4–8 and step 1.1.
Database halves only; no screen, action, toast, production or real-data verification.

## Finding

**Not satisfied: §8's unconditional second-undo refusal for a no-op action.**

1. Save an existing date with exactly its current amount and note, or make a same-date edit with those values.
2. The RPC returns one change with identical `before` and `after` states.
3. Feed that result unchanged to `restore_manual_balances`: succeeds.
4. Feed it unchanged a second time: **also succeeds**, instead of `MB010`.

Both failing tests remain at the end of `manual-edit-220.test.ts`:
`§8: Cofnij after a no-op save still refuses the second call with MB010` and
`§8: Cofnij after a no-op same-date edit still refuses the second call with MB010`.
The failing assertion is `expect(second.code).toBe("MB010")`; actual code is `null` (accepted).

The comparison at migration lines 481–485 only sees amount and note. When `before === after`, undo leaves
that comparison true indefinitely. The fixed state-only interface in §7 does not distinguish these calls;
this needs an explicit contract/spec decision, not a verifier silently exempting no-ops. No amount/note loss
was observed in this reproduction. ED19's actual *changed-state* refusal works; the mismatch is the stronger
repeat-undo promise in §8 and the brief. The implementation was not changed.

## Per-criterion verdicts

Test names below refer to `manual-edit-220.test.ts` (DB) and `manual-balances-http.test.ts` (HTTP),
unless otherwise stated. “Satisfied” means only the database half assigned to this task.

| Criterion | Verdict | Evidence |
|---|---|---|
| Returned changes | satisfied | Six round-trip cases assert exact arrays, one/two touched dates, and each `after` against stored rows; HTTP move round-trip and concurrent save assert actual before/after values too. |
| ED3 | satisfied | `same-date returns exact changes and restores all dates`: new amount/note, exactly one entry. |
| ED4 | satisfied | `move-empty returns exact changes and restores all dates`: source absent, target correct; also HTTP ED4/17. |
| ED5 | satisfied (DB half) | `refuses mismatching target null...`: existing target with no expected entry raises MB011; rows and logs unchanged. Confirmation UI is out of scope. |
| ED5a | satisfied | `move-existing returns exact changes and restores all dates`, including a null target note. |
| ED5b | satisfied | Four `second write ... rolls back removal and logs` cases: MB004/MB006, empty/existing target. |
| ED5c | satisfied | Four mismatching-state cases and another member's note-only target save raise MB011; neither date/log changes. |
| ED8 | satisfied | RPC `delete` round-trip; HTTP member direct delete returns the removed row and stores no entry. |
| ED9 | satisfied (DB half) | `ED8–10/13`: only entry removed, active item still member-selectable. HTTP checks item retention too. |
| ED10 | satisfied | RPC and HTTP compare the sole delete log's whole `old_value` with the stored row, including item/date/amount/note/author; null `new_value`. |
| ED11 | satisfied | SQL outsider/aal1/anon RPC tests; HTTP outsider RPC 42501 and direct DELETE 200/[]; owner inspection proves the entry remains. |
| ED12 | satisfied | RPC/direct SQL and HTTP archived deletes raise MB008, row remains; postgres repair delete succeeds. |
| ED13 | satisfied | `ED8–10/13`: closed January accepts delete. |
| ED15 | satisfied | `add returns exact changes and restores all dates`: undo removes the added date. |
| ED16 | satisfied | `replace` and `same-date` round-trips restore previous amount/note. |
| ED17 | satisfied | `move-empty` and `move-existing` round-trips restore both dates; exact returned input reused; HTTP JSON-null target too. |
| ED18 | satisfied | `delete` round-trip restores date/amount/note, re-authored by the undoing member. |
| ED19 | satisfied for changed states | Eight later-save/edit/delete/insert cases preserve both touched dates and logs with MB010. All six non-no-op round-trips reject replay. **The separate §8 no-op replay rule fails, as above.** |
| ED20 | satisfied | Four `undo ... logs ordinary insert/update/delete with caller` cases assert actions, fields and actor. |
| ED21a | satisfied | Archive after save/delete/move: MB008, all dates/logs unchanged. |
| Unchanged behaviour | satisfied | Existing AC11 overlapping-save test now also checks returned before/after; existing guard/bypass tests and RLS suite pass. Explicit catalog test checks five invoker functions, authenticated execute, no PUBLIC/anon execute. Superseded policy/grant test now lists seven member-gated policies and entry-only DELETE. |
| §8 / brief: second undo must be MB010 | **not satisfied** | The two retained no-op replay tests fail: second call accepted. |

No in-scope database criterion was untestable. Screen portions were deliberately not claimed as satisfied.

## Superseded tests and cleanup audit

- Rewrote the old no-delete catalog expectation: `manual_balances` has INSERT/SELECT/UPDATE/DELETE;
  `manual_items` still has INSERT/SELECT/UPDATE only. Policies were enumerated from `pg_policies`.
- Rewrote member direct-delete refusal into successful deletion, exact audit log, outsider isolation and retained-item checks.
- HTTP cleanup now collects current **and already deleted** entry IDs, deletes entries first, then their logs. This also
  removes field-level update logs, which have no item ID in their scalar values. The AC1 zero-seed-log assertion is unchanged.
- Updated only cleanup code in existing `tests/e2e/wiecej.spec.ts` and `tests/e2e/savings.spec.ts` to remove logs after deletes.
  Savings' former line 50 only temporarily archives items with triggers disabled and restores them; it does not delete entries.
- Read `tests/push-p4/function.test.ts` and `tests/push-p4/upload-time-200-function.test.ts`: both already delete entries
  **before** their final activity-log cleanup. No changes needed.
- No browser tests added or run: this step has no screen. Those e2e cleanup changes passed typecheck/lint but were not browser-executed.

## Adversarial checks

- Existing target with null note; amount-only/note-only/expected-empty mismatch; another member's intervening note save.
- SQL NULL and JSON null expected target; canonical surrounding note whitespace; missing note normalizes to null in the helper.
- Restore SQL NULL/JSON null/non-array, non-object elements, missing date/before/after, duplicate date, invalid date,
  negative/fractional/missing amount, invalid note type, and a valid change preceding an invalid change: 22023, no rows/logs changed.
- Empty changes array is a no-op. Returned changes, not rebuilt changes, are used for normal undo and replay tests.
- A later write at either touched date refuses undo without changing the other date; stale replay after normal undo is refused.
- Opposite moving-edit transactions genuinely overlap (second backend observed waiting on a lock): first wins, second MB011,
  no deadlock or extra entry. Concurrent saves likewise overlap and the second returns the first's committed state as `before`.
- Archived direct PostgREST delete and RPC both MB008; postgres repair cleanup remains possible.
- Callable `manual_balance_state`: outsider receives only normalized supplied input, still cannot select household rows,
  and the invocation changes neither rows nor audit logs. Its definition reads no tables and executes no dynamic SQL.
- No-op save and no-op same-date edit: second undo incorrectly accepted (finding above).

## Mutations

Copied local function definitions to `/private/tmp/ed220-mutations/`, modified those copies, and loaded them only into
the local test database. Focused **actual Vitest tests** ran against each mutant. A `finally` restored each original;
`pg_get_functiondef` was compared for exact equality after restoration. Final reset replayed the real repository migrations again.

| Mutation | Tests that caught it | Result |
|---|---|---|
| Return from delete log branch before inserting audit row | `ED8–10/13` | 1 failed: expected one delete row, got zero. |
| Skip edit's expected-target comparison | Four `refuses mismatching target` cases | 4 failed: expected MB011, actual success. |
| Skip restore's current/after comparison | `ED19: later ...` | 4 failed, 4 passed: changed target overwritten/removed instead of MB010. Source-occupied cases still correctly hit unique-conflict MB010. |

Repository implementation files were never edited. No dependencies added. No unrequested functional/schema work found;
the normalization helper is a scoped implementation detail of these RPCs, not a new data-access path.

## Independent checks of supplied claims

- The original targeted suite reproduced exactly the three stated failures: HTTP old delete refusal, six-vs-seven catalog
  policies, and the untouched AC1 zero-log assertion (four orphan delete rows). Its summary was 3 failed / 129 passed.
  I did not run a pristine full baseline before editing; the final full run below is the full-suite evidence.
- The corrected new harness initially passed all 51 cases (185 passing tests with the existing targeted suites). Further
  no-op replay probes produced the two retained failures, contradicting the claim of no defect against the literal §8 promise.
- Initial new-test JSON binding was double encoded by the postgres client. Corrected the harness to use `tx.json`, without
  changing expectations. Those harness errors are not implementation findings.

## Additional full-suite findings

The full run was **not green**: 3 test failures plus 1 failed cleanup hook across 3 files.
Besides the two retained task-specific failures, it reported:

- `tests/sync/eb-fetch.test.ts:905`: the completed run's `windows` array contained account three before account two;
  the test expected two before three. The shown diff is ordering, not counts or values. I have not established why
  this ordering differed or attributed it to this migration.
- `tests/iskra-1/push.test.ts:40`: `afterAll` exceeded 30,000 ms. The stack identifies the hook, not which awaited
  cleanup operation was slow. I have not established the cause.

Reran both complete files **unchanged**: 96 tests passed in 13.61 s. That result does not invalidate either
original failure or prove a cause; both remain reported. No existing failing test was weakened or deleted.

## Database cleanup and boundaries

New SQL cases use `inRolledBackTransaction`, including refused/replayed operations. HTTP/concurrency fixtures use
explicit `afterAll` cleanup of balances, their audit logs, items, memberships and invented Auth users.
All three mutated local definitions were restored exactly, then the migration chain replayed before final suites.
Post-run local counts below confirm the migration's three items and no manual balances/logs, household members,
Auth users or bank connections. No production or prohibited real-data/credential paths were used.

## Validation output


### `npm run db:reset` — exit 0, verbatim last 18 lines

```text
Applying migration 20261028120000_budget_item_realised.sql...
Applying migration 20261029120000_merchant_retro_respects_settings.sql...
Applying migration 20261029130000_undo_pick_pair_source_and_own_transfer_pairs.sql...
Applying migration 20261029140000_save_comment_locks_transaction.sql...
Applying migration 20261030120000_notification_settings_preserve_default_start.sql...
Applying migration 20261030130000_budget_item_creation_key.sql...
Applying migration 20261030140000_budget_refunded_drobne_refusal.sql...
Applying migration 20261030150000_deactivate_category_expected_pair_count.sql...
Applying migration 20261030160000_save_comment_expected_version.sql...
Applying migration 20261030170000_budget_flag_bulk.sql...
Applying migration 20261030180000_notify_checklist_latest_upload.sql...
Applying migration 20261030190000_budget_piece_counts_in_totals.sql...
Applying migration 20261031120000_manual_balance_edit_delete.sql...
Restarting containers...
Finished supabase db reset on branch ed-220-db.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.121.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

### `npm test -- manual rls` — exit 1, verbatim last 48 lines

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run manual rls


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/manual-balances-70/manual-edit-220.test.ts (53 tests | 2 failed) 297ms
   × §8: Cofnij after a no-op save still refuses the second call with MB010 5ms
   × §8: Cofnij after a no-op same-date edit still refuses the second call with MB010 4ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/manual-balances-70/manual-edit-220.test.ts > §8: Cofnij after a no-op save still refuses the second call with MB010
 FAIL  tests/manual-balances-70/manual-edit-220.test.ts > §8: Cofnij after a no-op same-date edit still refuses the second call with MB010
AssertionError: expected null to be 'MB010' // Object.is equality

- Expected:
"MB010"

+ Received:
null

 ❯ tests/manual-balances-70/manual-edit-220.test.ts:315:27
    313|       const beforeReplay = await rows(tx, id);
    314|       const second = await attempt(tx, sp => restore(sp, id, c));
    315|       expect(second.code).toBe("MB010");
       |                           ^
    316|       expect(await rows(tx, id)).toEqual(beforeReplay);
    317|     });
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/manual-balances-70/manual-edit-220.test.ts:308:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯


 Test Files  1 failed | 15 passed (16)
      Tests  2 failed | 185 passed (187)
   Start at  19:52:39
   Duration  5.85s (transform 125ms, setup 0ms, import 305ms, tests 4.60s, environment 1ms)

```

### `npm test` — exit 1, verbatim last 85 lines

```text
⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/iskra-1/push.test.ts [ tests/iskra-1/push.test.ts ]
Error: Hook timed out in 30000ms.
If this is a long-running hook, pass a timeout value as the last argument or configure it globally with "hookTimeout".
 ❯ tests/iskra-1/push.test.ts:40:1
     38|   await sql`update private.notify_settings set enabled=true`;
     39| });
     40| afterAll(async () => {
       | ^
     41|   if (sql) {
     42|     if (wasEnabled !== undefined) await sql`update private.notify_sett…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/4]⎯


⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/manual-balances-70/manual-edit-220.test.ts > §8: Cofnij after a no-op save still refuses the second call with MB010
 FAIL  tests/manual-balances-70/manual-edit-220.test.ts > §8: Cofnij after a no-op same-date edit still refuses the second call with MB010
AssertionError: expected null to be 'MB010' // Object.is equality

- Expected:
"MB010"

+ Received:
null

 ❯ tests/manual-balances-70/manual-edit-220.test.ts:315:27
    313|       const beforeReplay = await rows(tx, id);
    314|       const second = await attempt(tx, sp => restore(sp, id, c));
    315|       expect(second.code).toBe("MB010");
       |                           ^
    316|       expect(await rows(tx, id)).toEqual(beforeReplay);
    317|     });
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/manual-balances-70/manual-edit-220.test.ts:308:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/4]⎯

 FAIL  tests/sync/eb-fetch.test.ts > D1.4-C, D1.4-A and D1.4-I — real Edge Function boundary > accepts a lowercase trigger header with a publishable key and claims once for three multi-page accounts
AssertionError: expected { status: 'completed', …(3) } to deeply equal { status: 'completed', …(3) }

- Expected
+ Received

@@ -18,16 +18,16 @@
            "endpoint": "/accounts/edge-account-one/transactions",
            "resumed": false,
          },
          {
            "date_from": "2024-10-31",
-           "endpoint": "/accounts/edge-account-two/transactions",
+           "endpoint": "/accounts/edge-account-three/transactions",
            "resumed": false,
          },
          {
            "date_from": "2024-10-31",
-           "endpoint": "/accounts/edge-account-three/transactions",
+           "endpoint": "/accounts/edge-account-two/transactions",
            "resumed": false,
          },
        ],
      },
    ],

 ❯ tests/sync/eb-fetch.test.ts:905:17
    903|       });
    904|     }
    905|     expect(run).toEqual({
       |                 ^
    906|       status: "completed",
    907|       pages_fetched: 6,

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/4]⎯


 Test Files  3 failed | 414 passed (417)
      Tests  3 failed | 7073 passed | 1 expected fail | 1 skipped (7078)
   Start at  19:52:45
   Duration  692.09s (transform 2.93s, setup 0ms, import 10.99s, tests 655.05s, environment 15ms)

```

### Unchanged-file recheck — exit 0, verbatim tail

```text
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.121.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  2 passed (2)
      Tests  96 passed (96)
   Start at  20:05:37
   Duration  13.61s (transform 90ms, setup 0ms, import 141ms, tests 13.34s, environment 0ms)

```

### Post-run local database counts — exit 0, verbatim output

```text
manual_items=3
manual_balances=0
manual_activity_logs=0
household_members=0
auth_users=0
bank_connections=0
```

### `npm run typecheck` — exit 0, verbatim output

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

Targeted ESLint (all five changed test source files): exit 0, no output. `git diff --check`: exit 0, no output.

Does this step meet its criteria? **No.**
