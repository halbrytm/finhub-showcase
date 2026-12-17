# #129 B4b part 2, round 2 — verifier verdict

**No.** Commit `73987f9` closes the three original regressions, but two direct member routes still leave a plan the month calculation cannot read. Both failing regression tests are retained. No implementation was changed.

## Findings

1. **High — deleting the Drobne line retains its memberships.** In
   `20261024140000_budget_edits.sql:989–991`, `check_budget_category_placed()` returns immediately for a null category.
   A member's DELETE of the Drobne line therefore passes deferred constraint validation, with memberships still present.
   `budgetMonthView` throws **`budget: the plan has Drobne members but no Drobne line`**, even with no transactions in the
   month. `round2-invariants.test.ts`, **“DELETE Drobne line must not commit members with no Drobne line…”**, accepts either
   refusal or a readable final state; the implementation achieves neither. This violates §4.4's single Drobne line
   structure and the round's readable-plan objective, not access control against outsiders.
2. **High — replacing an outside side through DELETE + INSERT bypasses BU062.** Starting from a legal `poza_planem`
   category with no line, a member can delete its side row and insert a `wydatki` side row. The active category then has
   neither a line nor a membership, and deferred validation accepts it. The new side trigger watches **UPDATE**, not
   INSERT (`20261024140000_budget_edits.sql:1049–1054`). `round2-invariants.test.ts`, **“replace outside side via DELETE
   and INSERT counted side…”**, observes the month calculation throwing **“has no line”** for a counted piece, then fails
   the required BU062 refusal. The proposed event list is insufficient to enforce the decision's final-state invariant.
   The legal outside starting state is itself reachable by a member (covered by the outside-deletion positive test).

Neither finding requires a privileged function, forged membership, an owner repair, or two concurrent callers.

## Decisions and criteria

Test names below are under `tests/budget-b4b2/` unless qualified otherwise.

| Decision / requirement | Verdict | Evidence |
|---|---|---|
| Refunded category-line INSERT on non-Wydatki → BEFORE BU057 | **satisfied** | `round2-invariants`: “INSERT refunded on przychody/poza_planem: exact BEFORE refusal…”; p=0/n=0 still refused, without forcing deferred validation. `round2-races`: “INSERT refunded queues behind side UPDATE…” observes a real lock wait and refusal against the committed side. |
| Drobne membership INSERT on non-Wydatki → BEFORE BU055 | **satisfied** | Matching “INSERT drobne…” tests for both non-Wydatki sides and the real side-lock race. |
| BU062 prevents an active counted category ending without a category line or Drobne membership | **not satisfied** | Original direct line DELETE regression now passes; line DELETE on both counted sides, membership DELETE, and outside→counted UPDATE all refuse with BU062. But “replace outside side via DELETE and INSERT counted side…” accepts precisely that forbidden final state. |
| The enumerated DELETE / outside→counted UPDATE events are deferred, permitting legal atomic moves | **satisfied for those events; incomplete boundary** | “hand move: DELETE line then INSERT membership…” passes; “DELETE only membership…” passes after replacement by a zero line; “side outside → …” refuses direct orphaning but `budget_set_side` creates twelve zeros. Drobne-line DELETE remains unreadable (finding 1). |
| Section 6 checks member/invoker writes, while postgres retains repair/import access | **satisfied for the named guards, not a cure for the missing events** | “postgres repair/import…” inserts both otherwise-forbidden side shapes and deletes placements; validation succeeds. “WHEN runs at the member row event…” proves RESET ROLE before flushing does not cancel a queued member check. “security-definer context really bypasses WHEN…” proves the opposite definer context with a rolled-back invented function. Existing `rpc.test.ts` and B4b1 tests verify the actual RPCs are invokers and enforce member/TOTP access. |
| BU062 maps to action `invalid` | **satisfied** | `actions.test.ts`: “member: BU062 becomes action outcome invalid, without revalidation”. Real `requireMember`, only the budget RPC error injected. Removing this mapping in a temporary source copy makes this assertion fail. |
| Restore racing line DELETE must not leave an active orphan; 40P01 maps to `retry` | **satisfied in tested interleavings** | `round2-races`: pending retired DELETE + committed restore → real COMMIT rejects with BU062; retired DELETE committing first → restore gives twelve zeros; forced category/side-vs-line deadlock → exactly one 40P01 and one commit, no active orphan. `actions.test.ts` checks 40P01→retry and 40001→retry, without revalidation. |
| B6 postgres writes are not blocked by section 6 | **satisfied for section 6** | “postgres repair/import…”; no claim to verify the future import itself or bypass older section 1 constraints. |

Original application-path ACs were re-run, not inferred from round 1's report:

| Spec §5 criterion | Verdict in this round | Tests |
|---|---|---|
| AC2 — draft edit survives reload; AC5 — approved current amount changes | **satisfied** | `edits.test.ts`: “draft edit reloads through readPlanLines…” and “all ten edit paths work after approval, leave baseline byte-for-byte and log member/time”. |
| AC17–AC19 — percentage/delay, Y−1 reach-back, edited refund kept | **satisfied for the edit paths**, with the already-binding refunded-on re-prefill decision | `edits.test.ts`: “draft edit reloads…”, “missing Y−1 line gives zeros…”, “refunded on and mode switch count edits…”. |
| AC23–AC25 — Drobne in adds, out zeros without changing Drobne, membership only by member action | **satisfied for the named application edits** | `edits.test.ts`: “in adds, out zeros…” and simultaneous moves; `rpc.test.ts` and `actions.test.ts` role matrices. The structural direct-write defects above prevent accepting the task as a whole. |
| AC29 — empty-payment save rejected with the exact Polish message | **satisfied** | `edits.test.ts`: “empty payments on insert/update return exact message…”; member action test. |
| AC42 — changes logged with actor/time | **satisfied for task edit paths** | Approved-edit test; denied/deferred rolled-back changes preserve audit rows in the new direct-write test. |

## The two B1 matrix rows

**Both claims survive. No assertion changed.** Only the `member` rows for `budget_lines` and
`budget_drobne_members` retire their target category before the matrix runs, with a one-line BU062 comment.
The same SELECT/UPDATE/DELETE/INSERT verbs, caller, filters, returned-row counts and status assertions remain.
A member is allowed to delete a retired category's line/membership; a positive test of RLS DELETE permission need
not assert permission to violate a structural invariant. All other caller rows remain untouched.
The unmodified baseline independently reproduced **567 passed, 2 failed**, both 400/BU062 versus expected 200.
After the legal fixture adjustment all 42 HTTP matrix-file tests pass.

## Security-definer audit

Live `pg_proc` inventory: **43** public security-definer functions; only `is_household_member` has authenticated
EXECUTE. All **eight** definers whose bodies mention these three tables were inspected:
`apply_budget_approve_request`, `budget_add_category_to_plans`, `budget_drobne_line_exclusive`,
`budget_line_drobne_exclusive`, `budget_line_refund_side`, `budget_restore_category_in_plans`,
`budget_side_rules`, `check_budget_category_placed`.

The complete **writer** list for `budget_lines` / `budget_drobne_members` / `budget_category_sides` is:

| Function | Writes | Member reachability / safety |
|---|---|---|
| `budget_add_category_to_plans()` | INSERT sides, unrefunded category lines and zero months | Revoked from all application roles; reached as `categories_budget_add`, AFTER INSERT on categories. Derives the side; inserts no arbitrary refunded line or membership. |
| `budget_restore_category_in_plans()` | INSERT missing sides, unrefunded category lines and zero months | Revoked from all application roles; reached as `categories_budget_restore`, only false→true active. Locks side rows, skips existing line/membership or outside side. Real member restore and concurrency tested. |

No security-definer writer of `budget_drobne_members` exists. The other six table-referencing definers read these
tables; approval writes baseline/items/approval state, not the three guarded tables. The new guards/check functions
are not callable by application roles. The temporary invented definer deletion probe confirms `current_user` really
becomes `postgres` and the WHEN is bypassed; the function and its writes are always rolled back. This is why merely
seeing `authenticated` in the WHEN is not sufficient security evidence. No existing arbitrary definer-write bypass
was found; the two reported holes are ordinary member writes.

## Adversarial cases and limits

- Both non-Wydatki sides, including 0% refund and zero delay; exact immediate codes verified.
- Deferred invalid line/membership deletions roll back months and activity logs; hand moves and legal zero-line
  replacements succeed. Counted→counted keeps placement; outside deletion succeeds; retired deletion + restore succeeds.
- Side row locking observed via `pg_stat_activity`, not inferred from elapsed time. Real commit and forced deadlock
  checked separately from injected action error mapping. These interleavings are not a proof of all possible schedules.
- Existing role matrices (member aal2, member aal1, outsider, anon, service_role) and policy inventory re-ran. No RLS or
  grants changed in this commit.
- Initial additional probe assumed the side FK cascaded; it actually refused with 23503 because it is NO ACTION.
  The fixture was corrected to a legally deletable outside side, preserving the BU062 final-state expectation; that
  real INSERT admission hole remains red. An initial action-error interceptor also intercepted the membership RPC;
  it was narrowed to `budget_set_side` so `requireMember` runs for real. No implementation failure was hidden.
- No unrequested implementation features found in the commit: section 6 invariants, their documentation and one
  outcome mapping only. No dependency, screen, import, pin/flag writer, or production change was added.
- Tests change only `tests/budget-b4b2/` and the two permitted B1 matrix fixture rows. Rolled-back SQL probes and
  snapshot-restored committed fixtures use invented values; auth users are explicitly removed. The mutation database
  is schema-only, separate from the main test database, and dropped by the runner. Final local reset/empty check below.
- No real bank API, financial export, production database, forbidden credential/archive path or real financial data was used.

## Evidence

### Independently reproduced original budget baseline

`npm test -- budget-b1 budget-b2 budget-b3a budget-b4b1 budget-b4b2` (before test changes), tail verbatim:

```text

> finhub@0.1.0 test
> vitest run budget-b1 budget-b2 budget-b3a budget-b4b1 budget-b4b2


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/budget-b1/budget-b1-http-concurrency.test.ts (42 tests | 2 failed) 2074ms
     × budget_lines member: SELECT UPDATE DELETE INSERT 20ms
     × budget_drobne_members member: SELECT UPDATE DELETE INSERT 16ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b1/budget-b1-http-concurrency.test.ts > B1 AC9 — PostgREST matrix, all eight tables × five callers × four verbs > budget_lines member: SELECT UPDATE DELETE INSERT
 FAIL  tests/budget-b1/budget-b1-http-concurrency.test.ts > B1 AC9 — PostgREST matrix, all eight tables × five callers × four verbs > budget_drobne_members member: SELECT UPDATE DELETE INSERT
AssertionError: {"code":"BU062","details":null,"hint":null,"message":"BU062: every counted category needs a line or a Drobne membership"}: expected 400 to be 200 // Object.is equality

- Expected
+ Received

- 200
+ 400

 ❯ tests/budget-b1/budget-b1-http-concurrency.test.ts:59:64
     57|       expect(update.status,JSON.stringify(update.data)).toBe(200); exp…
     58|       if(table === "budget_plans" || table === "budget_line_months") e…
     59|       else { expect(remove.status,JSON.stringify(remove.data)).toBe(20…
       |                                                                ^
     60|       // No item-saving RPC is built in B1. A standalone HTTP POST is …
     61|       // so its deferred mandatory-payment refusal is expected rather …

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯


 Test Files  1 failed | 17 passed (18)
      Tests  2 failed | 567 passed (569)
   Start at  09:57:36
   Duration  22.55s (transform 193ms, setup 0ms, import 635ms, tests 20.74s, environment 1ms)

```

### Mutations

`node tests/budget-b4b2/round2-mutate.mjs`, verbatim:

```text
CAUGHT omit refunded INSERT guard -> round2-invariants.test.ts / INSERT refunded on przychody
CAUGHT omit Drobne INSERT guard -> round2-invariants.test.ts / INSERT drobne on przychody
CAUGHT omit category-line DELETE check -> round2-invariants.test.ts / DELETE only category line on wydatki
CAUGHT omit membership DELETE check -> round2-invariants.test.ts / DELETE only membership
CAUGHT omit side UPDATE check -> round2-invariants.test.ts / side outside → wydatki
CAUGHT check owner repairs too -> round2-invariants.test.ts / postgres repair/import
CAUGHT make placement check immediate -> round2-invariants.test.ts / hand move:
CAUGHT drop BU062 invalid mapping -> actions.test.ts / member: BU062
CAUGHT drop deadlock retry mapping -> actions.test.ts / member: 40P01
9/9 mutations caught; every selected unmutated baseline passed.
```

The runner restores each dropped/replaced trigger before the next case and drops the schema-copy database at exit. Source mutations are outside the repository. Seven SQL-boundary mutations and two application outcome mutations were caught. Each selected unmutated baseline was run immediately before its mutation.

### Full check

`npm run check` exits **1**. Typecheck passed; lint has the pre-existing `_raw` warning in `tests/split-s2/figures.test.ts:156`, no errors. `tests/speed-114/outputs.test.ts` did not fail in either full run. The first full run preceded the additional side-INSERT test (1 failure / 3924 passed / 1 skipped); the final run below includes both regressions.

`tail -70 /private/tmp/b4b2-r2-check-final.log`, verbatim:

```text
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

 FAIL  tests/budget-b4b2/round2-invariants.test.ts > round 2 direct-write invariants > DELETE Drobne line must not commit members with no Drobne line (even an empty month must remain readable)
AssertionError: expected [Function] to not throw an error but 'Error: budget: the plan has Drobne me…' was thrown

- Expected:
undefined

+ Received:
"Error: budget: the plan has Drobne members but no Drobne line"

 ❯ tests/budget-b4b2/round2-invariants.test.ts:106:92
    104|       const plan = await planView(t, f.plan);
    105|       // A refusal OR a valid final state is acceptable; silently reta…
    106|       expect(() => budgetMonthView({ plan, month: 1, rows: [], pins: […
       |                                                                                            ^
    107|     } else expect(result.code).toBe('BU062');
    108|   }));
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/budget-b4b2/round2-invariants.test.ts > round 2 direct-write invariants > replace outside side via DELETE and INSERT counted side: cannot commit an active category without placement
AssertionError: An active counted side has neither a line nor a membership: expected { refused: false, code: null, …(3) } to match object { refused: true, code: 'BU062' }
(3 matching properties omitted from actual)

- Expected
+ Received

  {
-   "code": "BU062",
-   "refused": true,
+   "code": null,
+   "refused": false,
  }

 ❯ tests/budget-b4b2/round2-invariants.test.ts:128:82
    126|       }] })).toThrow(/has no line/);
    127|     }
    128|     expect(result, 'An active counted side has neither a line nor a me…
       |                                                                                  ^
    129|   }));
    130|   it('postgres repair/import can insert both non-Wydatki shapes and de…
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed | 234 passed (235)
      Tests  2 failed | 3924 passed | 1 skipped (3927)
   Start at  10:08:56
   Duration  223.50s (transform 1.51s, setup 0ms, import 5.21s, tests 203.76s, environment 9ms)

```

### Migration replay and post-reset recheck

`npm run db:reset` exits **0**. Tail verbatim:

```text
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

`npm test -- budget-b4b2/round2-` after that reset reproduces the same two assertion failures; all five concurrency tests and the other fourteen direct-write tests pass. Tail verbatim:

```text
⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed | 1 passed (2)
      Tests  2 failed | 19 passed (21)
   Start at  10:14:14
   Duration  1.05s (transform 38ms, setup 0ms, import 102ms, tests 828ms, environment 0ms)

```

Final dynamic row-count query over **every** public table, plus auth users and mutation-database existence, verbatim:

```text
 public_tables | nonempty_public_tables | public_rows 
---------------+------------------------+-------------
            40 |                      2 |           4
(1 row)

 auth_users 
------------
          0
(1 row)

 mutation_databases 
--------------------
                  0
(1 row)

```

The two nonempty tables contain only migration seeds: `manual_items` has three item definitions without balances
(`20261004120000_manual_balances.sql:137–140`); `pairing_settings` has its singleton
(`20261004160000_own_transfer_pairs.sql:88`). All other 38 public tables, including every budget table, balances,
transactions, categories, activity log and household membership, are empty; `auth.users` is empty. The seeded
definitions are not test financial data and were left intact. The final SQL probes rolled back; the committed
concurrency probes restored their migration-only snapshot and explicitly removed invented users. No implementation
files were modified.

Does this step meet its criteria? **No.**
