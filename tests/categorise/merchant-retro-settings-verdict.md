# #169 (T1) — verifier verdict

Verified commit `adcf5fd`, against `.ai/review/fix-169-impl.md` M1–M4 and
`.ai/review/fix-169.md`'s Agreement/adversarial requirements. Only files under `tests/` changed.
No production, real records, live credentials or real bank APIs were accessed.

## Findings

### F1 — regression: unknown-source rows at mixed merchants no longer match plain pairs

`supabase/migrations/20261029120000_merchant_retro_respects_settings.sql:40–44` evaluates
`not (t.merchant_source = 'counterparty' and exists (... is_mixed))` to SQL NULL when
`merchant_source IS NULL` and the merchant is mixed. The join therefore rejects the plain pair.
An unknown source is not a counterparty source. M2 says other sources retain today's rule;
M3 says everything else is unchanged. `lookupCategoryId` also uses the plain pair for this input.

Reproduced both directly and through an aal2 member's `pick_category`: the unknown-source
uncategorised row stays NULL despite remembering a plain pair. The two new `M3 unknown source...`
tests fail on the submitted function and **both pass on the pre-fix function**, loaded from a copy
outside the repository within a rolled-back transaction. This is a new regression, not just a
pre-existing SQL/TS disagreement.

### F2 — Agreement's sole documented exception is too narrow; it conflicts with M3

With no settings row, or an explicit `(is_mixed=false, always_ask=false)` row, and only a matching
title pair, the helper returns the transaction; `lookupCategoryId` returns NULL because it reads
only the plain pair. This occurs for counterparty, description and unknown sources: six failing
Agreement-table tests. These are row-set differences, not merely category-precedence differences.

This title-pair behavior predates this fix, and M3 explicitly preserves it. The migration's comment
at lines 16–19 documents only **mixed**, non-counterparty rows as different, exactly the exception
allowed by the verifier brief. It does not cover these non-mixed cases. The parity requirement
cannot be satisfied literally while preserving all of M3. This needs a contract ruling; it is not
permission for the verifier to broaden the exception or change implementation.

## Per-criterion verdict

| Criterion | Verdict | Evidence |
|---|---|---|
| M1 | **Satisfied** | Two `M1 always-ask...` tests: direct helper returns nothing even with plain + title keys; other member sets always-ask; `pick_category` changes only the selected row, writes/replaces the plain pair, leaves three other rows unchanged, including one in a closed month. Tested with and without an older plain pair. Matrix also covers always-ask + mixed together. |
| M2 | **Not satisfied in full** | `M2 mixed plain...`, `M2 mixed title...`, and same-pick mixed-marking tests pass for counterparty/description rows. Its “other sources keep today's rule” clause fails for unknown-source rows: F1, both `M3 unknown source...` tests. |
| M3 | **Not satisfied** | F1 fails the unchanged-behavior requirement. All four pre-existing merchant-retro test files pass unchanged. New empty/duplicate-key, title-wins, invoker, empty search path and grants assertions pass. Existing tests cover excluded, paired, split, categorised, expired/paired HOLD, access refusal, races and closed-month behavior. |
| M4 | **Not satisfied in full** | Structural portion passes: commit diff adds only `20261029120000_merchant_retro_respects_settings.sql` under migrations; no applied migration is edited; `create or replace function`, timestamp after `20261028120000`, lookup-mirroring comment, and local reset replay verified. Its rule-agreement clause fails: F1/F2. |
| Agreement (verifier brief) | **Not satisfied** | 450 combinations: 5 settings states (absent plus both flags' four combinations) × 3 sources × 5 descriptions (matching/nonmatching/null/empty/blank) × 6 pair sets (none/plain/title/both/unmatched title/plain+unmatched title). Seven table tests fail: F1 and F2. Only the documented mixed/non-counterparty title exception is permitted. |

The Agreement tests compare **membership of the returned row set**, not stronger assignment equality;
category priority is asserted separately by M3. No failing assertion was removed or relaxed to pass.
An initial invalid same-pick fixture omitted required RPC fields; only that input shape was corrected
(`isMixed: true, mixedSource: 'automatic'`), after which the adversarial case passed.

## Adversarial checks

- Settings row with both flags false: exercised, yields F2; no-settings defaults also exercised.
- Always-ask set by the other aal2 member: passes, with and without an older plain pair.
- Both always-ask and mixed true: no candidate returned, passes.
- Mixed marking in the same pick: passes; transfer is initially eligible but omitted after marking;
  actual retro writes remain a subset of initial candidates, description-source row is categorised.
- Closed month: always-ask row stays unchanged; existing positive closed-month retro test also passes.
- Null, empty, whitespace-only and different transfer titles at mixed merchant: stay uncategorised.
- Empty keys return nothing; duplicate identical keys return a single row; title wins over plain.
- Existing aal1 and non-member refusal tests pass alongside the positive aal2-member controls.
- Unknown source at mixed merchant: fails directly and through the person-facing RPC (F1).

## Mutation checks

Each mutated SQL definition was written to `/tmp/finhub-169-verifier/`, **outside the repository**,
and applied only inside the same always-rolled-back transaction as its invented fixtures. No
implementation file or persistent function was changed.

| Mutation | Tests that caught it | Result |
|---|---|---|
| Disable always-ask exclusion | Both `M1 always-ask...` tests | 2 failed |
| Disable mixed plain-pair guard | `M2 mixed plain...` | 1 failed |
| Reverse title/plain ordering | `M3 empty/duplicate keys, title precedence and invoker/search_path/grants remain` | 1 failed |
| Make function security definer | Same M3 test's `prosecdef: false` assertion | 1 failed |
| Restore pre-fix helper (regression control, not a required rejection) | Both `M3 unknown source...` tests | 2 passed; confirms F1 was introduced by this migration |

## Unrequested work

No unrequested implementation change found: the implementation commit contains only the migration
and its two briefs. The unrelated untracked `.ai/cloud/product-audit.md` was already present and
was neither read nor modified. No dependency, UI, lookup or other-function change found.

## Commands, output and database cleanup

The first sandboxed reset/test attempts were refused by filesystem/Docker permissions; the same
local-only operations then ran with approved elevated execution. No production command was used.
New tests and mutation fixtures always roll back, including their activity-log writes and DDL.
Pre-existing committed-fixture tests provide their explicit cleanup; a final local reset is recorded
below so the stack is left empty of household fixtures.

### Migration replay (initial run; exit 0, verbatim tail)

```text
Applying migration 20261025160000_notify_checks_schedule.sql...
Applying migration 20261025170000_notify_checks_checklist_reads.sql...
Applying migration 20261025180000_notify_large_spend_since.sql...
Applying migration 20261027120000_merchant_retro.sql...
Applying migration 20261027130000_budget_refunds_next_year.sql...
Applying migration 20261028120000_budget_item_realised.sql...
Applying migration 20261029120000_merchant_retro_respects_settings.sql...
Restarting containers...
Finished supabase db reset on branch main.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

### Mutation runs (verbatim summaries)

`FINHUB_169_MUTATION=/tmp/finhub-169-verifier/no-always-ask.sql node_modules/.bin/vitest run tests/categorise/merchant-retro-settings.test.ts -t <target>`

```text


 Test Files  1 failed (1)
      Tests  2 failed | 21 skipped (23)
   Start at  16:36:36
   Duration  166ms (transform 19ms, setup 0ms, import 30ms, tests 77ms, environment 0ms)

```

`FINHUB_169_MUTATION=/tmp/finhub-169-verifier/no-mixed-guard.sql node_modules/.bin/vitest run tests/categorise/merchant-retro-settings.test.ts -t <target>`

```text


 Test Files  1 failed (1)
      Tests  1 failed | 22 skipped (23)
   Start at  16:36:36
   Duration  168ms (transform 19ms, setup 0ms, import 30ms, tests 58ms, environment 0ms)

```

`FINHUB_169_MUTATION=/tmp/finhub-169-verifier/plain-before-title.sql node_modules/.bin/vitest run tests/categorise/merchant-retro-settings.test.ts -t <target>`

```text


 Test Files  1 failed (1)
      Tests  1 failed | 22 skipped (23)
   Start at  16:36:37
   Duration  145ms (transform 19ms, setup 0ms, import 30ms, tests 57ms, environment 0ms)

```

`FINHUB_169_MUTATION=/tmp/finhub-169-verifier/definer.sql node_modules/.bin/vitest run tests/categorise/merchant-retro-settings.test.ts -t <target>`

```text


 Test Files  1 failed (1)
      Tests  1 failed | 22 skipped (23)
   Start at  16:36:37
   Duration  139ms (transform 20ms, setup 0ms, import 30ms, tests 51ms, environment 0ms)

```

`FINHUB_169_MUTATION=/tmp/finhub-169-verifier/pre-fix.sql node_modules/.bin/vitest run tests/categorise/merchant-retro-settings.test.ts -t <target>`

```text


 Test Files  1 passed (1)
      Tests  2 passed | 21 skipped (23)
   Start at  16:36:37
   Duration  159ms (transform 19ms, setup 0ms, import 30ms, tests 72ms, environment 0ms)

```

Targets, in order: `M1 always-ask`, `M2 mixed plain`, `M3 empty/duplicate`,
`M3 empty/duplicate`, `M3 unknown source`. All mutant rejections exited 1; pre-fix control exited 0.

### Typecheck (exit 0, verbatim output)

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

`npx eslint tests/categorise/merchant-retro-settings.test.ts` and `git diff --check`: exit 0, no output.

### Independent SQL NULL check (exit 0)

Read-only local query:

```sql
select (null::text = 'counterparty') as comparison,
       not (null::text = 'counterparty' and true) as plain_join_predicate;
```

Verbatim output (psql renders NULL as an empty cell):

```text
 comparison | plain_join_predicate 
------------+----------------------
            | 
(1 row)
```

### Final acceptance/regression run (exit 1; verbatim output excerpts)

`npm test -- merchant-retro`

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run merchant-retro


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/categorise/merchant-retro-settings.test.ts (23 tests | 9 failed) 368ms
   × M3 unknown source at mixed merchant keeps the plain-pair rule (not a transfer) 10ms
   × M3 unknown source at mixed merchant is still retro-categorised through pick_category 11ms
   × Agreement table: no settings, source=counterparty 14ms
   × Agreement table: no settings, source=description 13ms
   × Agreement table: no settings, source=null 12ms
   × Agreement table: mixed=false, ask=false, source=counterparty 13ms
   × Agreement table: mixed=false, ask=false, source=description 13ms
   × Agreement table: mixed=false, ask=false, source=null 12ms
   × Agreement table: mixed=true, ask=false, source=null 13ms

```

F1, direct helper and person-facing RPC (verbatim):

```text
 FAIL  tests/categorise/merchant-retro-settings.test.ts > M3 unknown source at mixed merchant keeps the plain-pair rule (not a transfer)
AssertionError: expected [ Array(1) ] to deeply equal [ …(2) ]

- Expected
+ Received

  [
-   "44392de6-8973-49bf-8248-cfb40d0a17da",
    "b18671eb-14a0-4495-8146-3d83d42a8479",
  ]

 ❯ tests/categorise/merchant-retro-settings.test.ts:116:90
    114|   const unknown = await row(tx, h, key, null, null);
    115|   await become(tx, "authenticated", h.memberId);
    116|   expect((await retro(tx, [pair(key, h.categoryId)])).map(r => r.trans…
       |                                                                                          ^
    117|   await pick(tx, h, key);
    118|   expect((await states(tx, [unknown]))[0]!.category_id).toBe(h.categor…
 ❯ tests/categorise/merchant-retro-settings.test.ts:23:5
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ run tests/categorise/merchant-retro-settings.test.ts:15:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/9]⎯

 FAIL  tests/categorise/merchant-retro-settings.test.ts > M3 unknown source at mixed merchant is still retro-categorised through pick_category
AssertionError: expected null to be '516f793c-4b7f-44c3-b6a8-ca019f3f488b' // Object.is equality

- Expected:
"516f793c-4b7f-44c3-b6a8-ca019f3f488b"

+ Received:
null

 ❯ tests/categorise/merchant-retro-settings.test.ts:126:57
    124|   await become(tx, "authenticated", h.memberId);
    125|   const result = await pick(tx, h, key);
    126|   expect((await states(tx, [unknown]))[0]!.category_id).toBe(h.categor…
       |                                                         ^
    127|   expect(result.others).toEqual([{ merchantKey: key, count: 1 }]);
    128| }));
 ❯ tests/categorise/merchant-retro-settings.test.ts:23:5
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ run tests/categorise/merchant-retro-settings.test.ts:15:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/9]⎯

```

F2, first row-set disagreement (verbatim):

```text
 FAIL  tests/categorise/merchant-retro-settings.test.ts > Agreement table: no settings, source=counterparty
AssertionError: expected [ { …(4) } ] to deeply equal []

- Expected
+ Received

- []
+ [
+   {
+     "description": "Invented rent 987",
+     "expected": null,
+     "got": "d9214c70-3d1b-4457-916e-0e11ebd35d81",
+     "pairs": [
+       "INVENTED RENT #",
+     ],
+   },
+ ]

 ❯ tests/categorise/merchant-retro-settings.test.ts:176:24
    174|       }
    175|     }
    176|     expect(mismatches).toEqual([]);
       |                        ^
    177|     await becomeOwner(tx);
    178|   }));
 ❯ tests/categorise/merchant-retro-settings.test.ts:23:5
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ run tests/categorise/merchant-retro-settings.test.ts:15:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/9]⎯

```

Verbatim summary (all four original retro files pass):

```text
 Test Files  1 failed | 4 passed (5)
      Tests  9 failed | 45 passed (54)
   Start at  16:46:48
   Duration  10.35s (transform 60ms, setup 0ms, import 117ms, tests 9.89s, environment 0ms)
```

### Independent full suite (exit 1; verbatim summary)

`npm test`

```text
 Test Files  2 failed | 358 passed (360)
      Tests  10 failed | 6144 passed | 1 skipped (6155)
   Start at  16:37:01
   Duration  579.23s (transform 2.67s, setup 0ms, import 9.29s, tests 547.48s, environment 13ms)
```

This independently rechecks /cto's green-suite claim. Nine failures are the new #169 tests.
The tenth is in an existing, unchanged push-sync test. Its observed difference is the order of
the `acct1` and `acct2` entries in two `windows` arrays. Attribution to a cause is not established;
this is a separate finding, not an excuse for either #169 failure.

Verbatim additional failure:

```text
 FAIL  tests/push-p3/sync.test.ts > AC20: any failure in the step leaves the run exactly as with notifications off > the once-guard insert throws: the run completes and records exactly what the baseline recorded
AssertionError: expected { response: { …(4) }, …(8) } to deeply equal { response: { …(4) }, …(8) }

- Expected
+ Received

@@ -232,16 +232,16 @@
          },
          "pages_fetched": 2,
          "windows": [
            {
              "date_from": "2024-10-29",
-             "endpoint": "/accounts/acct1/transactions",
+             "endpoint": "/accounts/acct2/transactions",
              "resumed": false,
            },
            {
              "date_from": "2024-10-29",
-             "endpoint": "/accounts/acct2/transactions",
+             "endpoint": "/accounts/acct1/transactions",
              "resumed": false,
            },
          ],
        },
      ],
@@ -263,16 +263,16 @@
          },
          "pages_fetched": 2,
          "windows": [
            {
              "date_from": "2024-10-29",
-             "endpoint": "/accounts/acct1/transactions",
+             "endpoint": "/accounts/acct2/transactions",
              "resumed": false,
            },
            {
              "date_from": "2024-10-29",
-             "endpoint": "/accounts/acct2/transactions",
+             "endpoint": "/accounts/acct1/transactions",
              "resumed": false,
            },
          ],
        },
      ],

 ❯ tests/push-p3/sync.test.ts:986:39
    984|       expect(run.status).toBe(200);
    985|       expect(run.body.status).toBe("completed");
    986|       expect(await snapshot(sc, run)).toEqual(baseline);
       |                                       ^
    987|       if (mode.expectSent) {
    988|         // The step did try: (a) to A and B, (e) for the 2 500 zł row …

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[10/10]⎯
```

### Isolated recheck of the extra full-suite failure (exit 0)

`npm test -- tests/push-p3/sync.test.ts`

```text
 Test Files  1 passed (1)
      Tests  21 passed (21)
   Start at  16:47:09
   Duration  29.31s (transform 34ms, setup 0ms, import 53ms, tests 29.20s, environment 0ms)
```

The isolated file passes 21/21. This does **not** invalidate the earlier full-suite red or
establish its root cause; the full run's observed account-window order difference remains recorded.
No existing test was changed.

Final `npm run typecheck`: exit 0, same successful route-generation output as above.
Final test-file ESLint: exit 0, no output.

### Final cleanup (exit 0, verbatim tails)

`npm run db:reset`

```text
Applying migration 20261025160000_notify_checks_schedule.sql...
Applying migration 20261025170000_notify_checks_checklist_reads.sql...
Applying migration 20261025180000_notify_large_spend_since.sql...
Applying migration 20261027120000_merchant_retro.sql...
Applying migration 20261027130000_budget_refunds_next_year.sql...
Applying migration 20261028120000_budget_item_realised.sql...
Applying migration 20261029120000_merchant_retro_respects_settings.sql...
Restarting containers...
Finished supabase db reset on branch main.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

A local-only `docker exec supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1 -U postgres -d postgres`
query counted `public.transactions`, `public.merchant_settings`, `public.merchant_categories`,
`public.closed_months`, `public.household_members` and `auth.users` after reset (no row values read):

```text
    fixture_table    | rows 
---------------------+------
 transactions        |    0
 merchant_settings   |    0
 merchant_categories |    0
 closed_months       |    0
 household_members   |    0
 auth.users          |    0
(6 rows)

```

Database left with the replayed schema and no household/test-user fixtures. The final reset
also reinstates the checked-in function; no mutant persisted.

Does this step meet its criteria: no.
