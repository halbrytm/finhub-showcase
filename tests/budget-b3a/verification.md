# #125 Budżet B3a — independent verification

Scope: `.ai/review/budget-b3a.md`, spec §5 and binding §11. Implementation reviewed:
`supabase/migrations/20261024100000_budget_pins.sql` (commit `70ba2ba`); B1 and B2 present.
Only `tests/budget-b3a/` changed by this verifier. No implementation, dependency or production changes.

## Criteria quoted from §5

> **AC9.** IF a caller is not a household member with a TOTP-passed session, THEN the system shall neither return nor change any budget data, pin, flag or side.

> **AC13.** WHEN an unsplit pinned transaction is recategorised, the system shall keep its pin.

> **AC31.** WHEN a member pins a bulk selection to an item, the system shall pin every selected unsplit transaction that is pinnable and state how many it skipped.

> **AC32.** WHEN a member pins a piece already pinned elsewhere, the system shall move it.

> **AC33.** WHEN a member pins a flagged piece, the system shall clear its flag.

> **AC34.** IF a piece is *poza planem*, uncategorised or outside totals, THEN the system shall not pin or flag it.

> **AC42.** WHEN any plan amount, side, Drobne membership, item, pin or flag is changed, or a plan approved, the system shall record who did it and when in the activity log.

## Per-criterion verdict

All verdicts below are limited to B3a's assigned database scope, not the later screens or B3b.
Test files: `budget-b3a-db.test.ts` (DB), `budget-b3a-http.test.ts` (HTTP),
`budget-b3a-races.test.ts` (races).

| AC | Verdict | Proving tests |
|---|---|---|
| AC9 — pins/flags | satisfied | DB `lists pg_policies…`, `no member column UPDATE grants…`, direct SQL matrix, `all five RPC access gates`, owner matrix; HTTP `PostgREST write-path matrix` (both tables, all five RPCs) |
| AC13 | satisfied | DB `recategorising a pinned unsplit transaction retains the same pin, even outside the plan` |
| AC31 — database side | satisfied | DB `pins each distinct unsplit eligible row; skips split, hidden, invalid and unknown; skipped old state and logs survive`; `empty/duplicate arrays and item errors, including empty selection` |
| AC32 | satisfied | DB `moves a pin; repeat is idempotent…`; races `AC32: two members moving an existing pin — later wins, never 23505` |
| AC33 | satisfied | DB `moves a pin; repeat is idempotent; pin clears flag…`; both RPC race orderings |
| AC34 | satisfied | DB `refuses … for pins and flags on direct SQL and RPCs` (11 cases), calendar-year, part-category, missing-side, item and owner-marker tests; four cross-table race tests |
| AC42 — pins/flags | satisfied | DB `member deletes flags and cash transactions cascade pins/flags, actor and time logged`; `insert/delete logs carry actor, time, whole row; transaction and item cascades log deletions`; `owner key UPDATE still runs guard and field changes are logged` |

## Write paths × roles: independently measured

Both tables have the same results. HTTP uses real, invented local GoTrue password/TOTP sessions;
SQL uses `tests/rls/support.ts` role/claim switching. The six policies were actually read from
`pg_policies`; SELECT/INSERT/DELETE use `is_household_member()`, with no UPDATE policy.

| Caller | SELECT | INSERT | UPDATE | DELETE | All five RPCs |
|---|---|---|---|---|---|
| anon (SQL + HTTP) | 42501 | 42501 | 42501 | 42501 | 42501 |
| member aal2 (SQL + HTTP) | row visible | succeeds; forged actor/time overwritten | 42501 | deletes row | succeed |
| member aal1 (SQL + HTTP) | zero rows | 42501 | 42501 | zero rows affected | 42501 |
| non-member aal2 (SQL + HTTP) | zero rows | 42501 | 42501 | zero rows affected | 42501 |
| service_role (SQL + HTTP) | row visible | 42501 | 42501 | 42501 | 42501 |
| postgres, no member claims, no marker | row visible | domain checks enforced | owner can update; key guard enforced | succeeds | 42501 |
| postgres, no member claims, matching marker | row visible | carry exemption; existence/cross-table checks remain | succeeds | succeeds | 42501 |
| authenticated member sets matching marker | member privileges only | all ordinary refusals remain; stamp overwritten | 42501 | succeeds | no exemption from domain checks |

`service_role` SELECT and owner SQL are explicitly requested infrastructure paths, not household
sessions; AC9's user-access verdict does not claim those privileged paths cannot read data.
All five RPCs are SECURITY INVOKER. Members have no column-level UPDATE privileges either.
The owner-plus-marker exemption permits uncategorised, excluded, own-transfer, missing-side,
poza-planem and suggestion-target carry writes as applicable; it does not permit missing or hidden
transactions, nonexistent parts, or a second-table mark. A wrong marker does not bypass checks.

## Concurrency results

Every two-session test observes `pg_blocking_pids` before committing the first writer; these are
not timing guesses. Both sessions use READ COMMITTED, different household members and an 8 s
statement timeout.

| Race | Observed result |
|---|---|
| Existing pin moved by member A, then member B | B waits; B's item and actor remain; no 23505 |
| RPC pin first, then flag | flag waits, then BU012; one pin |
| RPC flag first, then pin | pin waits, clears flag; one pin |
| Direct INSERT pin first, then flag | flag waits, then BU012; one pin |
| Direct INSERT flag first, then pin | pin waits, then BU012; one flag |
| Part pin first, then split save removing part | save waits; zero parts, one old pin; no deadlock |
| Split save removing part first, then part pin | pin waits, then BU011; zero parts, zero pins |
| Item changed to suggestion before pin acquires its item lock | pin waits, then BU018; zero pins |

The pin-first stale part pin is the brief's explicit B3b boundary, not a B3a defect.
No bulk-versus-sync deadlock stress test was performed; 40P01 is an explicitly accepted failure
for that race, and the migration catches only BU010–BU017 in the bulk row savepoint.

## Adversarial coverage

- Booked DBIT and cash CRDT, pending holds, split remainder and part accepted independently.
- Both hidden hold states, missing transaction/part/category/side, own-transfer, excluded and
  own-transfer-pair membership refused through both direct writes and RPCs; postgres without the
  carry marker also gets the domain checks. Member-controlled marker cannot bypass them.
- 31 December and 1 January use their respective year's side, not the target item's year.
  With no piece-year plan, pin uses item's plan; flag refuses. A missing side in an existing
  piece-year plan never falls back to another plan. A part uses its own category, not the remainder's.
- Bulk uses duplicate IDs once; empty array returns zero/zero. Mixed fixture returns
  `{pinned:2, skipped:5}`. Unknown and hidden rows skip; split rows skip even when their remainder
  has a pin. Old skipped pins/flags and their audit records remain byte-for-byte unchanged.
- Bad/suggestion bulk targets raise even for an empty selection. Pinning a flagged row clears its
  flag; flagging a pinned row refuses. Repeating the same pin preserves ID, stamp and log count.
- Explicit flag removal, item cascade and cash-transaction cascades log deletion with actor/time.
  A pin survives recategorisation into a category with no side, as the contract requires.

## Mutations: disposable copy, never repository implementation

`mutations.py` copies each mutated function SQL to `/tmp/b3a-mutations/` and applies it only to
`budget_b3a_mutation` on local port 54322. Schema/public/auth grants were copied, required extensions
and an invented pairing-settings seed installed; unmodified DB tests passed first. Each mutation
was restored in `finally`. HTTP was never redirected to the copy. The database URL override
accepts only the ordinary local test DB or this exact disposable database.

| Mutation | Test that caught it | Failure |
|---|---|---|
| Open pin SELECT policy | aal1 + outsider SQL pin SELECT cells | one leaked row instead of zero |
| Trust member's carry marker | excluded and suggestion-marker refusal tests | expected BU014 / BU018, write succeeded |
| Preserve forged actor/time | member SQL INSERT cells, both tables | forged actor survived |
| Remove outside-totals guard | excluded, own-transfer, paired refusal tests | wrong/no BU014 |
| Permit poza-planem | outside + calendar-year tests | expected BU017, write succeeded |
| Remove other-table exclusion | pinned flag refusal + owner-marker test | expected BU012, write succeeded |
| Pin no longer clears flag | pin/flag/move test | BU012 instead of successful pin |
| Pin no longer deletes old pin | pin/flag/move test | duplicate piece key (23505) |
| Double skipped count | mixed bulk test | skipped 10 instead of 5 |
| Disable pin audit trigger | both cascade/audit tests | missing audit rows |
| Remove transaction locks from guard/pin/flag | direct INSERT pin-first race | second writer did not wait |

**All eleven mutations were caught.** The lock mutation fails at the contention assertion;
this report does not claim its later single-survivor assertions ran after that failure.
Targeted mutation runs skip unselected tests, not acceptance coverage.

### Mutation output excerpts (verbatim)

`bulk-wrong-skip-count`

```text
      Tests  1 failed | 40 skipped (41)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC31 bulk > pins each distinct unsplit eligible row; skips split, hidden, invalid and unknown; skipped old state and logs survive
AssertionError: expected { pinned: 2, skipped: 10 } to deeply equal { pinned: 2, skipped: 5 }
```

`cross-table-check-removed`

```text
      Tests  2 failed | 39 skipped (41)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC13/32/33 piece writes > moves a pin; repeat is idempotent; pin clears flag; pinned piece refuses flag
AssertionError: expected BU012: expected { refused: false, code: null, …(3) } to match object { refused: true, code: 'BU012' }
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC34 one guard for direct inserts and RPCs, owner marker > owner + matching marker bypasses category/outside/side/suggestion only, never existence or other-table exclusion
AssertionError: expected BU012: expected { refused: false, code: null, …(3) } to match object { refused: true, code: 'BU012' }
```

`forged-stamps`

```text
      Tests  2 failed | 39 skipped (41)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC9 SQL access and trust boundary > member direct SQL budget_pins: SELECT INSERT UPDATE DELETE and marker
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC9 SQL access and trust boundary > member direct SQL budget_one_offs: SELECT INSERT UPDATE DELETE and marker
AssertionError: expected '6a107496-b4d6-4d97-be3b-5179211b2ddc' to be '440d2036-5e72-4357-b9ec-516726c437d7' // Object.is equality
```

`open-pin-select`

```text
      Tests  2 failed | 3 passed | 36 skipped (41)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC9 SQL access and trust boundary > aal1 direct SQL budget_pins: SELECT INSERT UPDATE DELETE and marker
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC9 SQL access and trust boundary > outsider direct SQL budget_pins: SELECT INSERT UPDATE DELETE and marker
AssertionError: expected 1 to be +0 // Object.is equality
```

`outside-totals-allowed`

```text
      Tests  3 failed | 38 skipped (41)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC34 one guard for direct inserts and RPCs, owner marker > refuses excluded for pins and flags on direct SQL and RPCs
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC34 one guard for direct inserts and RPCs, owner marker > refuses paired for pins and flags on direct SQL and RPCs
AssertionError: expected BU014: expected { refused: false, code: null, …(3) } to match object { refused: true, code: 'BU014' }
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC34 one guard for direct inserts and RPCs, owner marker > refuses own for pins and flags on direct SQL and RPCs
AssertionError: expected BU014: expected { refused: true, code: 'BU017', …(3) } to match object { refused: true, code: 'BU014' }
```

`pin-audit-disabled`

```text
      Tests  2 failed | 39 skipped (41)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC42 audit and cascades > member deletes flags and cash transactions cascade pins/flags, actor and time logged
AssertionError: expected [] to have a length of 1 but got +0
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC42 audit and cascades > insert/delete logs carry actor, time, whole row; transaction and item cascades log deletions
AssertionError: expected [] to deeply equal [ 'delete', 'insert' ]
```

`pin-does-not-clear-flag`

```text
      Tests  1 failed | 40 skipped (41)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC13/32/33 piece writes > moves a pin; repeat is idempotent; pin clears flag; pinned piece refuses flag
PostgresError: BU012: the piece is already flagged
```

`pin-does-not-move`

```text
      Tests  1 failed | 40 skipped (41)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC13/32/33 piece writes > moves a pin; repeat is idempotent; pin clears flag; pinned piece refuses flag
PostgresError: duplicate key value violates unique constraint "budget_pins_piece_key"
```

`poza-planem-allowed`

```text
      Tests  2 failed | 39 skipped (41)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC34 one guard for direct inserts and RPCs, owner marker > refuses outside for pins and flags on direct SQL and RPCs
AssertionError: expected BU017: expected { refused: false, code: null, …(3) } to match object { refused: true, code: 'BU017' }
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC34 one guard for direct inserts and RPCs, owner marker > calendar year side wins on 31 Dec / 1 Jan; missing piece-year plan falls back only for pins
AssertionError: expected BU017: expected { refused: false, code: null, …(3) } to match object { refused: true, code: 'BU017' }
```

`transaction-locks-removed`

```text
      Tests  1 failed | 7 skipped (8)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3a/budget-b3a-races.test.ts > B3a concurrent writes at READ COMMITTED > AC33/34 direct guard pin first: never pinned and flagged together
AssertionError: second writer must wait for the first transaction: expected false to be true // Object.is equality
```

`trust-member-marker`

```text
      Tests  2 failed | 39 skipped (41)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC34 one guard for direct inserts and RPCs, owner marker > refuses excluded for pins and flags on direct SQL and RPCs
AssertionError: expected BU014: expected { refused: false, code: null, …(3) } to match object { refused: true, code: 'BU014' }
 FAIL  tests/budget-b3a/budget-b3a-db.test.ts > B3a AC34 one guard for direct inserts and RPCs, owner marker > bad/suggestion item rejected, and member marker cannot bypass suggestion refusal
AssertionError: expected BU018: expected { refused: false, code: null, …(3) } to match object { refused: true, code: 'BU018' }
```

## Scope, cleanup and limits

- No unrequested implementation feature found. Owner carry exemption, suggestion refusal,
  no member UPDATE, per-year side lookup, duplicate bulk semantics and owner field-level audit
  are all explicit brief decisions, not extra product features.
- B3b split cleanup, hold carry, expiry cleanup, UI and item-progress computations are not approved
  by this verdict. No real bank request, production connection, real-data directory or credential file
  was used. The Edge Function's bank endpoint was checked to be the local test stub without
  printing its secrets.
- Rollback SQL tests leave no changes. Committed HTTP/race fixture suites use `snapshotPublic`
  and `dropUsers`, never plan deletion for cleanup. The disposable DB is dropped and the ordinary
  local database reset at the end; only migration-defined settings/manual-item seed rows remain.
- Initial red runs were fixture errors (split JSON key names, immutable own-transfer fixture,
  pairing prerequisites, audit timestamp column name, and a side-row FK dependency). Fixtures
  were corrected; no failing product assertion was weakened or deleted.
- Unrelated briefs appeared under `.ai/review/` during this run; this verifier did not alter them.
  Existing lint warning: `tests/split-s2/figures.test.ts:156`, unused `_raw`.

## Validation output

Final outputs and empty-database proof follow.

### Final targeted suite — exit 0

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run budget-b3a


 RUN  v4.1.12 /path/to/finhub


 Test Files  3 passed (3)
      Tests  70 passed (70)
   Start at  21:26:31
   Duration  2.84s (transform 38ms, setup 0ms, import 122ms, tests 2.50s, environment 0ms)
```

### Restored mutation copy, final SQL/race suites — exit 0

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run budget-b3a-db budget-b3a-races


 RUN  v4.1.12 /path/to/finhub


 Test Files  2 passed (2)
      Tests  55 passed (55)
   Start at  21:26:34
   Duration  1.15s (transform 44ms, setup 0ms, import 107ms, tests 853ms, environment 0ms)
```

### npm run check — exit 0; typecheck/lint output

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

### npm run check — exit 0; tail -20

```text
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

 Test Files  217 passed (217)
      Tests  3652 passed | 1 skipped (3653)
   Start at  21:26:42
   Duration  184.09s (transform 1.53s, setup 0ms, import 4.92s, tests 165.84s, environment 8ms)
```

### npm run db:reset — exit 0; complete output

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
Restarting containers...
Finished supabase db reset on branch budget-db.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

### Post-reset public/auth counts and disposable-database absence — exit 0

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
 budget_approve_requests  |    0
 budget_baseline          |    0
 budget_category_sides    |    0
 budget_drobne_members    |    0
 budget_item_payments     |    0
 budget_item_refunds      |    0
 budget_items             |    0
 budget_line_months       |    0
 budget_lines             |    0
 budget_one_offs          |    0
 budget_pins              |    0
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
(40 rows)

 auth_users 
------------
          0
(1 row)

 mutation_databases 
--------------------
                  0
(1 row)
```

`git diff --check` exited 0 with no output. No tests were skipped in the 70-test B3a suite.
The full suite has one pre-existing skipped test; the sole lint warning is recorded above.
The database contains no household or test rows; only the three manual-item seeds and one pairing-settings seed created by migrations remain.

Does this step meet its criteria? **Yes.**
