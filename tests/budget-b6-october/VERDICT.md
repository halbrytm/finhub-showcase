# B6 October-only (#131) — independent verification

**Round 1** (Codex, against 020a034) follows unchanged. **Round 2** (Claude, against cff1d25) is at the end.

Target: `git diff ab477fb 020a034`, present in checkout `1f255ce`. Only tests were changed; no commit, implementation edit, production connection, bank request, credential-file read or real-data fixture.

## Findings

1. **Blocking: apply cannot write changed cells.** `scripts/budget-import-2026/index.ts:462` binds `JSON.stringify(rows)` to a JSONB-typed parameter. With the installed `postgres` driver this reaches PostgreSQL as a JSON **string**, not an array. `jsonb_to_recordset` raises SQLSTATE **22023**. An ordinary nine-cell run exits 1 with the generic rollback message. Dry run succeeds. `json-shape.test.ts` independently reproduces the parameter shape and SQLSTATE using read-only queries; `diagnostic.log` observes the CLI's SQLSTATE without printing parameters.
2. **Hand-edited cells are not listed first.** They appear after both ordinary October sections: heading offsets 586 versus 279. This contradicts the brief's confirmed reading, not a formatting preference inferred from implementation.
3. **The preview is not a stored basis across invocations.** Apply rereads the database, so a real member's `budget_save_line` grid edit between dry run and apply becomes the new basis, rather than causing the required refusal. This is masked by finding 1 in the submitted CLI. An explicitly counterfactual external copy, with only the JSON binding corrected, commits and overwrites the member's October cell (12345 → 0). This copy is diagnostic evidence, **not** acceptance of submitted code.
4. **Latent aggregate money-bound bypass**, detailed below. In the submitted CLI it is also masked by finding 1.

The external diagnostic copy is created and removed by `diagnostic-copy.mjs`; repository implementation remains untouched. A mutation/counterfactual is never reported here as the submitted implementation passing.

## Per-criterion verdicts

Test names below are unique substrings in `october.test.ts` unless prefixed `pure:`.

| Criterion | Verdict | Evidence |
|---|---|---|
| Separate owner-run mode; no re-import; requires an existing draft | **Satisfied** for routing/refusals | `refuses missing plan and never re-imports or accepts an input file`; `refuses an approved plan without any writes`. Genuine member approval uses `budget_approve`, not a fabricated status. |
| Refuses before 2026-11-01 Warsaw time | **Satisfied** | `refuses before Warsaw midnight` tests 1 ms before boundary and explicit +01:00; pure boundary test accepts exactly 2026-10-31T23:00:00Z. Invalid/zoneless clocks also refuse. |
| Dry run by default; old → new by line, totals, no writes | **Satisfied** | `dry preview independently lists exact October nets...` snapshots all columns and rows; nine enumerated cells, names and amounts, stale and dependent refunds reported. |
| Every line's October becomes its October base net, including hand edits | **Not satisfied** | `dry run and apply list identical exact cells...` expects apply exit 0, receives 1 (22023). Pure computation test passes: signed nets, split remainder/part, pin/flag exclusion; CLI dry previews 8900 expense, 8000 income, 567 retired, 0 empty. |
| Hand-edited October listed separately **first** | **Not satisfied** | `hand-edited October cells are listed separately FIRST...`: `expected 586 to be less than 279`. |
| Drobne October = sum of member October base nets | **Not satisfied** end to end; pure rule correct | Same apply failure. Pure signed-member test gives −200; database fixture's split member and credit give 100 + 345 = 445. Membership is not recalculated from thresholds. |
| Non-hand-edited refunds follow AC17–AC19; 2027 dependencies follow B7; enumerate each changed refund | **Not satisfied** end to end; computation/report correct | Apply failure. `pure: refunds half up and previous-year fallback...` proves rounding, missing-previous-year zero, manual-refund preservation and next-year dependency. Dry preview lists April/November 2026 and January/March 2027, with old → new. |
| Nothing else changes; identical dry/apply lists; repeated apply changes nothing | **Not satisfied** | The comprehensive snapshot/idempotency test cannot pass the first apply. It snapshots every `budget_*`, every `transaction_*`, `transactions`, `categories`, and activity log, all columns; only nine independently specified month rows may differ, plus source/import actor-null log events. In the JSON-binding-corrected diagnostic copy this test passes, including second apply = zero changes and no new log. |
| Apply atomic; late failure rolls back whole run | **Not satisfied** as a usable apply path | `late write failure rolls back every earlier cell and its activity log` passes, but the submitted CLI already fails before a usable write. The compensated diagnostic passes genuine late cell-limit rollback; mutation to commit/write cells individually is tested separately. |
| Approval during apply refuses; no partial write | **Not satisfied in full; only one overlap ordering verified** | `approval committed while apply is starting...` pauses the live CLI immediately before its plan SELECT; a member commits `budget_approve` while that apply invocation is live, then apply refuses `zatwierdzony`, with all rows unchanged. Approval attempting to commit after apply has already locked the plan was not exercised; do not extrapolate this result to every overlap. |
| Member grid edit **between dry run and apply** causes stored-row refusal and full rollback | **Not satisfied** | `member October edit between dry run and apply must refuse...` uses the member's real `budget_save_line` RPC. Submitted code emits generic 22023, not the guard; compensated copy exits 0 and replaces the edited cell. |
| Stored-row race **inside apply**, after read/before UPDATE | **Not satisfied** in submitted CLI | `stored October row edited after apply reads it...` pauses before the actual UPDATE; an authenticated member directly updates a month row. Submitted code emits 22023, not the required guard. Compensated diagnostic emits `Plan zmienił się w trakcie` and restores every other cell/log; a removed-comparison mutation exercises detection. This direct-row race is intentionally additional to the grid-RPC-between-invocations scenario. |
| Activity log source `import`, no member identity on script writes | **Not satisfied** as delivered | Successful-write assertions in comprehensive test are blocked by 22023. Compensated diagnostic proves new log entries source `import`, actor NULL; member fixture edits/approvals remain separate, pre-existing events. |
| Names/amounts report never writes a repository file | **Satisfied by inspection and observed dry path; apply success blocked** | Script imports only `readFileSync`, contains no file-writing sink, and prints after transaction completion. Apply filesystem test remains failing at the apply-success assertion (not weakened). File-creation mutation tests the directory inventory detector. No real report was persisted. Logs here contain invented amounts only. |

## Money bound — independently measured, not inherited

The local I12 trigger is queued only for `current_user = 'authenticated'`; the script requires `postgres`. All individual cells in the extreme fixtures remain within 999999999999999 grosze.

- **Submitted October mode:** initial plan total 8500000000134404 (below 9007199254740991); the attempted October change is **refused**, but because of JSON recordset error 22023, not because I12 fires. No unreadable state is committed by this submitted run.
- **External diagnostic copy, JSON binding alone corrected:** exits 0 and raises total to **9400719925622682**, above **9007199254740991**. The suite checks the actual stored figures with `exactSum` and the actual `planGrid` calculation: totals become unreadable (safe-integer exception), rather than safely refusing the write. This is a latent production-script defect behind the apply blocker.
- **Original import, unmodified:** `original import independently exposes...` creates two invented expense categories, each with 450000000000000 grosze per January–October month. The November/December fill stays individually valid; combined stored plan total is **10800000000000000**. The original import commits (exit 0) and the grid calculation throws. Thus its same exposure **does matter** at invented extremes. None of these figures represents either real user's finances.

## Added readings / unrequested work

- **Skip stored poza-planem category rows:** does not contradict §7 read with §4.4/AC12; those stored preservation rows are not displayed budget lines. Dry run reports one skipped row, and the complete expected snapshot preserves it.
- **Update a retained retired-category line:** does not contradict §4.4's retained non-zero current-plan line through year end. The fixture retires an already non-zero line and expects October 567; no category is restored or membership changed.
- **Recompute an unrelated stale derived refund:** consistent with §4.4's non-manual refunds following changed amounts and the confirmed grid-save reading. April 2026 and March 2027 are deliberately stale; both are reported, manual December/February refunds remain unchanged. It expands the changed derived cells beyond strictly October-dependent ones, not beyond member-authored data.
- No migrations, screens, dependencies, item/pin/flag mutations or edits to existing shared modules appeared in the target diff. The new pure October module and expanded CLI/help are in scope. No additional unrequested capability found beyond the explicitly requested review of these readings.

## Adversarial cases and limitations

Invented fixtures exercise expense/income direction, a split's part/remainder, October 1/31 and adjacent months, pinned/flagged/excluded/own-transfer/outside pieces, retained retired and empty categories, two Drobne members, manual October and manual refunds, 2025 fallback, 2027 dependency, unrelated stale refunds, mixed October currency (refused), non-October EUR (ignored for October), absent/approved plan, invalid clocks, late per-cell overflow, original-import aggregate overflow and concurrent writes. The snapshot compares row contents, not merely counts. Committed fixtures are explicitly truncated after each test; invented auth membership/user is explicitly removed after the file. No e2e is needed for this owner CLI.

Initial harness corrections: month-label assertions were corrected to the existing capitalised Polish month labels (case is not an acceptance requirement), and nullable query-row TypeScript annotations were fixed. No failing product expectation was removed or weakened.

## Mutation sensitivity

`node tests/budget-b6-october/mutate.mjs` copies the CLI, its pure dependencies and the catalogue constant into an external temporary directory, symlinks installed dependencies, and removes that copy. Each useful mutation first has its selected test run green on that same copy. For write-path mutations, that green baseline explicitly includes the single diagnostic JSON-binding correction; those results do not certify the submitted writer.

| Criterion / mutation | Result / detecting test |
|---|---|
| October base net +1 grosz | Caught by `pure: base net excludes...`, expected 8001, received 8002. |
| Preserve hand-edited October instead of overwrite | Caught by the same pure test's explicit October cell assertion. |
| Drobne total +7 grosze | Caught by the independent signed-member expectation. |
| Overwrite November too | Test fails with the implementation's `changed an amount outside October` invariant. Runner labels it `SURVIVED/INVALID` because it requires AssertionError; this is a thrown-guard rejection, not independent assertion sensitivity. No assertion-kill credit. |
| Suppress same-year refund recomputation | Caught by `pure: refunds half up...`, expected refund changes, received empty list. |
| Suppress next-year refund recomputation | Test fails reading missing `next.refunds` (TypeError). Runner labels `SURVIVED/INVALID`; weaker evidence than a value assertion, no assertion-kill credit. |
| Reject exact Warsaw boundary (`>=` → `>`) | Caught by `pure: refuses no plan/approved...`. |
| Permit approved plans | Caught by that test's explicit `not-draft` assertion. |
| Default dry run writes | Caught: whole-row/log snapshot changes in `dry preview independently...`. Compensated writer baseline. |
| Commit then write cells individually | Caught: late error leaves earlier cell/log changes in `late write failure...`. Compensated baseline. |
| Remove stored-month comparisons | Caught: in-apply concurrent-row test receives successful commit instead of refusal. Compensated baseline. |
| Log source manual | Caught by comprehensive new-log source assertion. Compensated baseline. |
| Stamp an invented member UUID on import writes | Caught by comprehensive actor-NULL assertion. Compensated baseline. |
| Print old amount instead of new | Caught by dry preview's independent `89,00 zł` assertion; submitted baseline. |
| Accept `--file` alongside October mode | Caught by explicit argument-refusal message assertion; submitted baseline. |
| Mutate October flags on second apply | Caught by comprehensive second-run whole-row/log equality. Compensated baseline. |
| Write a repository report file | **Caught by actual file inventory inequality**, compensated baseline. First attempt incorrectly put an import before the CLI shebang, causing a syntax error: that attempt is invalid and earns no credit. The corrected rerun (`mutations-file.log`) really creates the invented file and detects it; cleanup removes it. |
| Omit edited-cell report section | Existing ordering test is already red before mutation; no meaningful kill credit. |
| Remove comparison for cross-invocation-preview criterion | Existing cross-invocation test is already red even on compensated baseline; no meaningful kill credit. |
| Increase October amount at aggregate-bound extreme | Existing bound test is already red on compensated baseline; no meaningful kill credit. |

Reproducible output: `mutations-pure.log`, `mutations-cli.log`, corrected `mutations-file.log`. Already-red criteria are not represented as mutation-proven successes. This suite was not green on its first run.

## Real validation output

Final `npm test -- budget-b6-october` output, verbatim:

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run budget-b6-october


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/budget-b6-october/october.test.ts (18 tests | 5 failed) 7640ms
     × dry run and apply list identical exact cells; all other tables and flags unchanged; import actor; repeat is a no-op 554ms
     × hand-edited October cells are listed separately FIRST, before computed October cells 374ms
     × member October edit between dry run and apply must refuse and roll back, rather than silently replacing the preview 492ms
     × stored October row edited after apply reads it triggers stored-row guard and rolls back ALL cells 436ms
     × reports names and amounts only to stdout, creating no repository file 396ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 5 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b6-october/october.test.ts > October-only owner CLI acceptance > dry run and apply list identical exact cells; all other tables and flags unchanged; import actor; repeat is a no-op
AssertionError: Import przerwany. Transakcja nie została zatwierdzona; szczegóły błędu ukryto, aby chronić dane.
: expected 1 to be +0 // Object.is equality

- Expected
+ Received

- 0
+ 1

 ❯ tests/budget-b6-october/october.test.ts:139:64
    137|     expect(dry.output).toContain('nic nie zapisano');
    138|     expect(await snapshot()).toEqual(before);
    139|     const apply = run(true); expect(apply.status,apply.output).toBe(0);
       |                                                                ^
    140|     expect(reportLines(apply.output)).toEqual(reportLines(dry.output));
    141|     expect(dry.output).toContain('Do zapisania komórki miesięcy: 9');

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/5]⎯

 FAIL  tests/budget-b6-october/october.test.ts > October-only owner CLI acceptance > hand-edited October cells are listed separately FIRST, before computed October cells
AssertionError: expected 586 to be less than 279
 ❯ tests/budget-b6-october/october.test.ts:166:70
    164|   it('hand-edited October cells are listed separately FIRST, before co…
    165|     const r=run(); expect(r.status,r.output).toBe(0);
    166|     expect(r.output.indexOf('Ręcznie wpisane komórki października')).t…
       |                                                                      ^
    167|   });
    168|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/5]⎯

 FAIL  tests/budget-b6-october/october.test.ts > October-only owner CLI acceptance > member October edit between dry run and apply must refuse and roll back, rather than silently replacing the preview
AssertionError: expected 'Import przerwany. Transakcja nie zost…' to contain 'Plan zmienił się w trakcie'

- Expected
+ Received

- Plan zmienił się w trakcie
+ Import przerwany. Transakcja nie została zatwierdzona; szczegóły błędu ukryto, aby chronić dane.
+

 ❯ tests/budget-b6-october/october.test.ts:206:22
    204|     const before=await snapshot(); const r=run(true);
    205|     expect(r.status,r.output).toBe(1);
    206|     expect(r.output).toContain('Plan zmienił się w trakcie'); expect(a…
       |                      ^
    207|   });
    208|   it('approval committed while apply is starting refuses with no Octob…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/5]⎯

 FAIL  tests/budget-b6-october/october.test.ts > October-only owner CLI acceptance > stored October row edited after apply reads it triggers stored-row guard and rolls back ALL cells
AssertionError: expected 'Import przerwany. Transakcja nie zost…' to contain 'Plan zmienił się w trakcie'

- Expected
+ Received

- Plan zmienił się w trakcie
+ Import przerwany. Transakcja nie została zatwierdzona; szczegóły błędu ukryto, aby chronić dane.
+

 ❯ paused tests/budget-b6-october/october.test.ts:270:76
    268|     expect(existsSync(ready),'child reached observed real SQL pause').…
    269|     await change(); const before=await snapshot(); writeFileSync(relea…
    270|     const status=await done; expect(status,output).toBe(1); expect(out…
       |                                                                            ^
    271|   } finally { writeFileSync(release,'go'); await done; }
    272| }
 ❯ tests/budget-b6-october/october.test.ts:212:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/5]⎯

 FAIL  tests/budget-b6-october/october.test.ts > October-only owner CLI acceptance > reports names and amounts only to stdout, creating no repository file
AssertionError: Import przerwany. Transakcja nie została zatwierdzona; szczegóły błędu ukryto, aby chronić dane.
: expected 1 to be +0 // Object.is equality

- Expected
+ Received

- 0
+ 1

 ❯ tests/budget-b6-october/october.test.ts:217:72
    215|   });
    216|   it('reports names and amounts only to stdout, creating no repository…
    217|     const before=files(); const r=run(true); expect(r.status,r.output)…
       |                                                                        ^
    218|     expect(r.output).toContain('Invented October expense'); expect(r.o…
    219|     expect(files()).toEqual(before);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/5]⎯


 Test Files  1 failed | 2 passed (3)
      Tests  5 failed | 18 passed (23)
   Start at  18:50:14
   Duration  7.94s (transform 44ms, setup 0ms, import 98ms, tests 7.66s, environment 0ms)

```

`npm run check` completed (exit 1): typecheck passed, lint had 0 errors and two pre-existing warnings (`tests/push-p4/decide.test.ts:311`, `tests/split-s2/figures.test.ts:156`). All five test failures are the new October CLI assertions; other files passed. Its final 35 lines, verbatim:

```text
    269|     await change(); const before=await snapshot(); writeFileSync(relea…
    270|     const status=await done; expect(status,output).toBe(1); expect(out…
       |                                                                            ^
    271|   } finally { writeFileSync(release,'go'); await done; }
    272| }
 ❯ tests/budget-b6-october/october.test.ts:212:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/5]⎯

 FAIL  tests/budget-b6-october/october.test.ts > October-only owner CLI acceptance > reports names and amounts only to stdout, creating no repository file
AssertionError: Import przerwany. Transakcja nie została zatwierdzona; szczegóły błędu ukryto, aby chronić dane.
: expected 1 to be +0 // Object.is equality

- Expected
+ Received

- 0
+ 1

 ❯ tests/budget-b6-october/october.test.ts:217:72
    215|   });
    216|   it('reports names and amounts only to stdout, creating no repository…
    217|     const before=files(); const r=run(true); expect(r.status,r.output)…
       |                                                                        ^
    218|     expect(r.output).toContain('Invented October expense'); expect(r.o…
    219|     expect(files()).toEqual(before);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/5]⎯


 Test Files  1 failed | 336 passed (337)
      Tests  5 failed | 5684 passed | 1 skipped (5690)
   Start at  18:39:41
   Duration  525.60s (transform 1.87s, setup 0ms, import 7.61s, tests 496.92s, environment 12ms)

```

The external diagnostic copy separately reports `3 failed | 15 passed (18)` — ordering, cross-invocation concurrency and aggregate bound remain red after the JSON-binding blocker is removed. See `diagnostic-copy.log`; not a substitute for the submitted-code run. Typecheck/lint were also rerun after mutation-harness edits and passed with those same two existing warnings.

## Cleanup

Explicit cleanup, not production rollback: each committed invented fixture is truncated after its test; its invented household member/auth user is deleted after the file. `database-after.log` records zero budget plans, transactions, categories, bank connections, activity-log rows and October test users. `database-empty.log` additionally executes a count assertion over every `budget_*` and `transaction_*` table after the final acceptance rerun; all are empty, and the October test-user count is 0. Temporary mutation trees and deliberately created invented report file were removed. `git status --short` shows only `tests/budget-b6-october/`; no tracked implementation changes and no commit.

Round 1 conclusion (020a034): Does this step meet its criteria? **No.**

---

# Round 2 — re-verification of cff1d25 (2026-10-28)

Verifier: a fresh Claude (the owner's same-vendor exception, 2026-10-28). Target: `git diff c4c34b4 cff1d25`
(`scripts/budget-import-2026/index.ts`, `supabase/functions/_shared/budget/october.ts`), checked out at a0f6544,
with no later implementation change (`git diff cff1d25 HEAD -- scripts supabase` is empty). I changed only files under
`tests/budget-b6-october/`. I made no commit, connected to no production database, called no bank, read no
credential or real-data file. All data is invented.

## The four round-1 findings

| # | Round-1 finding | Fixed? | Evidence (test names in `october.test.ts`) |
|---|---|---|---|
| 1 | Apply fails with 22023 (`JSON.stringify` bound to jsonb) | **Fixed.** The writer now binds `tx.json(rows)`. | `dry run and apply list identical exact cells; all other tables and flags unchanged; import actor; repeat is a no-op` passes: 9 exact cells, every other `budget_*`/`transaction_*`/`transactions`/`categories` row unchanged, new log rows have `source='import'` and `actor IS NULL`. The second cycle writes 0 cells and leaves the snapshot equal. Mutation „jsonb parameter back to JSON.stringify” is caught. |
| 2 | Hand-edited cells listed after the ordinary sections | **Fixed.** | `hand-edited October cells are listed separately FIRST, before computed October cells` passes. Mutation „hand-edited section printed after the refund sections” is caught: `expected 600 to be less than 293`. |
| 3 | Preview is not the basis: a member's edit between dry run and apply became the new basis | **Fixed.** `--apply <16 hex>` must equal the fingerprint recomputed inside apply's locked transaction. | `member October edit between dry run and apply must refuse and roll back, rather than silently replacing the preview` passes with „Plan zmienił się od podglądu”, and the whole snapshot is unchanged. The in-apply guard stays: `stored October row edited after apply reads it triggers stored-row guard and rolls back ALL cells` passes with „Plan zmienił się w trakcie”. Mutations „fingerprint comparison removed” and „stored-month comparison removed” are each caught. |
| 4 | Money bound bypass (script runs as postgres; I12 silent) | **Fixed for October mode.** The check runs before the write (dry run and apply) and again after the write under I12's own advisory lock. | `money bound: October cannot commit a plan total greater than MAX_SAFE_INTEGER` passes: the dry run refuses with „suma kwot planu 2026 przekroczyłaby 9007199254740991” and prints no fingerprint; stored total unchanged at 8500000000134404. The round-2 bound tests are below. **Not fixed for the original `--file` import** (out of round-2 scope; see the money-bound finding). |

## Round-1 tests changed, and why

Every change is a consequence of `--apply` now requiring the fingerprint, unless marked otherwise. I removed no
assertion and weakened none.

1. `run()` helper: its `apply` argument is now the fingerprint string (`false` = dry run). New helpers: `fp(output)`
   parses „Odcisk planu zapisu: <16 hex>”; `dryFp()` runs a dry run, asserts exit 0 and returns the fingerprint;
   `ANY_FP` is a well-formed fingerprint no dry run produced.
2. `dry run and apply list identical…`: apply takes the dry run's fingerprint. The second apply now needs a fresh dry
   run (0 cells) and that run's fingerprint. *Added:* reusing the first fingerprint after apply refuses, with nothing
   written.
3. `refuses before Warsaw midnight` (×2) and `refuses invalid or zoneless clock` (×3): `--apply ANY_FP`, not bare
   `--apply`. Without this they would test a malformed invocation, not the clock.
4. `refuses an approved plan without any writes`: `--apply ANY_FP` (an approved plan's dry run yields no
   fingerprint). *Added:* the dry run refuses too.
5. `refuses missing plan and never re-imports or accepts an input file`: `--apply ANY_FP` in both invocations.
6. `mixed counted October currencies refuse atomically…`: `--apply ANY_FP` (that dry run also yields none).
7. `late write failure rolls back every earlier cell and its activity log`: apply takes the dry run's fingerprint.
   *Added:* the dry run must exit 0, so the failure really happens at the write.
8. `member October edit between dry run and apply must refuse…`: the dry run's fingerprint. The expected message is
   now „Plan zmienił się od podglądu”, as the brief requires.
9. `paused()` helper (used by `approval committed while apply is starting…` and `stored October row edited after
   apply reads it…`): spawns `--apply <dry-run fingerprint>`. The test timeout is now 30 s: when the fingerprint was
   missing these timed out at Vitest's 5 s default.
10. `reports names and amounts only to stdout, creating no repository file`: the dry run's fingerprint. *Also
    strengthened* after a mutation showed a gap in my first adaptation: the directory inventory is now taken
    **before** the dry run, because the dry run prints the same report. A dry run that created a file had been
    slipping into the „before” list. With the fix, the inventory itself catches the mutation (`expected [ …(24) ] to
    deeply equal [ …(23) ]`).
11. `money bound: October cannot commit…`: **not only a fingerprint change.** The dry run now refuses at the bound,
    so there is no fingerprint to take. The test asserts the dry run's refusal message and that no fingerprint is
    printed, then runs `--apply ANY_FP`. That apply is refused by the fingerprint check, which comes first, not by
    the bound. The bound **on the apply path** is proved by the round-2 tests `apply path: …` and `member raise
    committed after the pre-check…`, not by this one.
12. `original import independently exposes…`: *added* a characterization only (see the money-bound finding).
13. `mutate.mjs`: rewritten. Every round-1 target string had changed in cff1d25, so the old harness would only have
    stopped at „missing target”. It keeps round 1's rules: an external copy, a green baseline on that copy first,
    and credit only for an `AssertionError`.

`diagnostic-copy.mjs` (round 1) is now obsolete: its replacement target `JSON.stringify(rows)` no longer exists, so it
would run the unmodified copy. I did not use it. `pure.test.ts`, `json-shape.test.ts`, `probe.mjs` and `diagnose.mjs`
are unchanged. `json-shape.test.ts` still only diagnoses the driver; it does not exercise the script.

New files: `probe-round2.mjs` (pauses the CLI before the first query matching a pattern and parameter; logs nothing)
and `db-empty.mjs` (read-only per-table row counts on the local stack).

## Per-criterion verdict (cff1d25)

| Criterion (§7 as amended, /pm-cpo readings) | Verdict | Tests |
|---|---|---|
| A separate mode; no re-import of the draft | **Satisfied** | `refuses missing plan and never re-imports or accepts an input file`; `malformed apply (import --apply with a value) refuses before connecting` |
| Owner-run on or after 2026-11-01 Warsaw; refuses before | **Satisfied** | `refuses before Warsaw midnight: …` (×2), `refuses invalid or zoneless clock: …` (×3); pure `refuses no plan/approved, and Warsaw instant boundary…`. Every CLI run uses exactly 2026-10-31T23:00Z = 1 Nov 00:00 Warsaw. |
| Sets every line's October to its October base net (hand edits overwritten) | **Satisfied** | `dry run and apply list identical exact cells…` (expense 777 hand-edited → 8900, income 8000, retired 567, empty 0, edited flag cleared); pure `base net excludes pins/flags…` |
| Hand-edited October cells listed separately, first | **Satisfied** | `hand-edited October cells are listed separately FIRST…` |
| Drobne's October = Σ members' October base net | **Satisfied** | `dry run and apply list identical…` (Drobne 2000 → 445 = split part 100 + 345); pure test (signed −200) |
| Non-hand-edited refunds follow AC17–AC19; 2027's dependent months via B7; the dry run lists each, old → new | **Satisfied** | `dry preview independently lists exact October nets, Drobne and all derived refunds including stale months` (Kwiecień/Listopad 2026, Styczeń/Marzec 2027), `dry run and apply list identical…`; the hand-edited refunds (Dec 2026, Feb 2027) are unchanged in the whole-row snapshot |
| Changes nothing else (Nov–Dec, items, pins, flags, Drobne membership untouched) | **Satisfied** | `dry run and apply list identical…`: a whole-row snapshot of every `budget_*` and `transaction_*` table plus `transactions` and `categories` equals the independently specified 9-cell change. `a member edit of a cell that is neither listed nor an input keeps the fingerprint; apply keeps that edit` |
| Dry run lists = apply lists; second apply changes nothing | **Satisfied** | `dry run and apply list identical…` (report lines equal; a fresh dry run and apply write 0 cells; the snapshot stays equal; the stale first fingerprint is refused) |
| Refuses on an approved plan | **Satisfied** | `refuses an approved plan without any writes` (dry run and apply) |
| Dry run by default | **Satisfied** | `dry preview independently lists…` (snapshot equal, including `activity_log`) |
| Apply is one transaction; a late failure rolls back all of it | **Satisfied** | `late write failure rolls back every earlier cell and its activity log` (the dry run passes, the apply fails at the cell CHECK, the whole snapshot is unchanged) |
| Approval during apply | **Satisfied, both orderings** | Approval committing before apply reads the plan: `approval committed while apply is starting refuses with no October writes`. Approval requested after apply locked the plan: `approval requested after apply has locked the plan waits for the run; no deadlock; October applied while still a draft`. The approval waits, then succeeds over the already-written October; there is no deadlock. |
| A member's grid edit between dry run and apply: refused, whole run rolled back | **Satisfied** | `member October edit between dry run and apply must refuse…` (real `budget_save_line` RPC) |
| Stored-row guard during apply | **Satisfied** | `stored October row edited after apply reads it…`; `member holding a row lock on a listed cell: apply waits, member commits, apply refuses, member edit kept; no deadlock` (apply waited on `transactionid`, then „Plan zmienił się w trakcie przebiegu”; member's 12345 kept; no other cell written) |
| Activity log: source `import`, no member identity | **Satisfied** | `dry run and apply list identical…` (every new log row `source='import'`, `actor IS NULL`) |
| Report never writes a file into the repository | **Satisfied** | `reports names and amounts only to stdout, creating no repository file` (inventory before the dry run and after the apply; source has no write sink) |
| Implementer's added readings (poza planem skipped; retired category updated; unrelated stale refund follows) | **Unchanged since round 1; round 1's conclusion stands: none contradicts §7 or AC17–AC19.** Round 2 did not touch them. | `dry preview independently lists…` („poza planem, pominięte bez zmian: 1”, „wycofanych kategorii ze zmienionym październikiem: 1”, April 2026 / March 2027 stale refunds listed) |

### Round-2 probes the implementer did not test

| Probe | Result | Test |
|---|---|---|
| Fingerprint stable over two dry runs of an unchanged plan; 16 hex; printed inside the exact apply command | Holds | `is 16 hex digits, stable across two dry runs…` |
| Fingerprint changes when any listed cell's stored state changes | Holds for **all 32 storable changes**: 9 cells × {amount+1, edited flipped, refund+1, refund_edited flipped}. The 4 refund+1 changes on non-refunded October lines are refused by the database's own CHECK. Restoring each field brings the original fingerprint back. | `changes when any field of any listed cell's stored state changes, and returns when it is restored` |
| Same new value, different stored state (hand-edited 777 re-typed as 778; target still 8900) | Refused, nothing written | `a hand-edited October re-typed between runs changes the fingerprint…` |
| A new October transaction between runs | Refused, nothing written | `a new October transaction between runs (base net moves) refuses the old fingerprint…` |
| Fingerprint from another plan (2026 re-seeded with identical invented content, new ids) | Refused, nothing written | `a fingerprint from another plan…` |
| Fingerprint from a plan year since replaced (2027 deleted and recreated identically) | Refused, nothing written | `a fingerprint taken against a since-replaced 2027 plan is refused…` |
| Stale fingerprint (reused after its apply) | Refused, nothing written | `dry run and apply list identical…` |
| Well-formed fingerprint never printed | Refused, nothing written | `a well-formed fingerprint no dry run printed is refused…` |
| Malformed apply: missing, `--apply --october-only`, upper case, 15/17 digits, non-hex, `--apply` twice, import `--apply <value>` | Each refuses **before connecting**: the DB URL points at port 1, and each output is the argument refusal, not a connection error | `malformed apply (…) refuses before connecting` (×8) |
| Post-write advisory-lock re-check vs a member's concurrent write: deadlock? | **No deadlock in any ordering tried**: C-A, C-B, C-C, C-D and both approval orderings (test names below) | |

The fingerprint covers cells only: year, line id, month, the stored month and the new values. It does not include
the plan id. Line UUIDs make collisions across plans impossible in practice. The one shared value is the empty plan
(0 cells), which is harmless because applying it writes nothing. Items are not in the fingerprint. A member's item
change between runs is caught by the money bound (below), and items are never written.

## Money-bound finding (round 2, measured independently)

I computed I12's total with **the trigger's own SQL** (`check_budget_plan_total`, 20261027130000 §6). The October
change comes from the independently specified expected cells, not from october.ts. The tests then place a filler so
that the post-October total is exactly MAX = 9007199254740991, or MAX + 1:

| Fixture | Exactly MAX | MAX + 1 |
|---|---|---|
| 2026, item payments | dry run 0, apply 0, stored I12 total = MAX, `planGrid` on the stored plan (items included) does not throw | dry run refuses „suma kwot planu 2026 przekroczyłaby 9007199254740991”, no fingerprint, nothing written |
| 2026, **suggestion** item payments (I12 counts them; `planGrid` skips them) | — | refuses |
| 2026, **2025 items' year-offset-1 refunds** (count into 2026) | applies, = MAX, readable | refuses |
| 2027, item payments (the October change raises 2027 Jan/Mar refunds) | applies, = MAX, readable | refuses „planu 2027” |

Tests: `plan %i at MAX with %s filler, over by %s: …` (×7).

- **Apply path:** `apply path: fingerprint taken at MAX, a member raise of 1 grosz in between, apply refuses on the bound
  with nothing written`. The fingerprint still matches (items are not cells), and the pre-write check refuses.
- **Post-write re-check (C-A):** `member raise committed after the pre-check, before the write: the re-check refuses,
  nothing of the run written`. The member's 1 grosz commits while apply is paused before its UPDATE; I12 lets it through
  because October has not been raised yet. The run then writes, re-reads under the advisory lock, and refuses. Stored
  total ≤ MAX.
- **Advisory lock (C-B):** `member raise committing while the run holds the 2026 advisory lock queues on it, then I12
  refuses the member; no deadlock`. The member's commit is observed waiting on `Lock/advisory`. The run commits at
  exactly MAX, then the member gets **BU062**.
- **planGrid as a second line:** with the I12 sum check mutated away, the extreme fixture is still refused, by
  „ekran planu 2026 nie mógłby policzyć”. Within the I12 bound, every `planGrid` figure (line rows, planned, net,
  cumulative net) is bounded by the I12 total, so I found no fixture where the sum passes and `planGrid` throws for
  amount reasons. I did not prove that branch unreachable; it is a backstop.
- **The original `--file` import still has the exposure.** `original import independently exposes…` still commits a
  plan totalling 10800000000000000 (exit 0), and `planGrid` throws on it. Round 2 did not change the import. A new
  characterization: October mode over such a plan **refuses** (exit 1, nothing written), so it cannot repair a plan
  the import left past the bound. This matters only at invented extremes: MAX grosze is about 90 trillion zł. It is
  outside this step's criteria and does not affect the verdict, but the import should get the same check if the bound
  is meant to hold for owner scripts.

## Concurrency outcomes (observed, from test output)

```text
C-A member settled before release: true; error: none
C-B member settled before release: false; waits: [{"wait_event_type":"Lock","wait_event":"advisory"}]
C-B member outcome: BU062
C-C apply waiting on: [{"wait_event":"transactionid"}]
C-C apply exit 1; refusal: Plan zmienił się w trakcie przebiegu
C-D member save settled before release: false
C-D member save outcome: BU051 BU051: the line changed meanwhile
C-E approval settled before release: false
C-E approval outcome: approved
```

C-D is `member grid save of a listed line while the run holds its locks waits and settles after commit; no deadlock`:
the member's `budget_save_line` waits on the run's line lock. Once the run commits, the member's save is refused
BU051 because its basis is stale, so there is no lost update.

## Mutations (one or more per criterion)

Run with `node tests/budget-b6-october/mutate.mjs` on an external copy in the OS temp dir, which is removed
afterwards. Each mutation's selected test first passed on the unmutated copy (`baseline Tests 1 passed`). **All 27
were caught by an `AssertionError`.**

| Criterion | Mutation | Caught by |
|---|---|---|
| separate mode, no re-import | October mode accepts `--file` | `refuses missing plan and never re-imports` |
| refuses before 1 Nov Warsaw | `>=` → `>` at the first Warsaw instant | pure `refuses no plan/approved` |
| dry run by default | dry run writes | `dry preview independently` (snapshot differs) |
| October = base net | base net +1 grosz | `dry run and apply list identical` |
| hand edits overwritten | hand-edited October preserved | `dry run and apply list identical` |
| hand edits listed first | hand-edited section printed last | `hand-edited October cells are listed separately FIRST` |
| Drobne = Σ members | Drobne +7 grosze | `dry run and apply list identical` |
| refunds follow (AC17–AC19) | 2026 refunds not recomputed | `dry run and apply list identical` |
| 2027 dependent refunds (B7) | 2027 refunds not recomputed | `dry run and apply list identical` |
| changes nothing else / repeat no-op | empty apply sets October edited flags | `dry run and apply list identical` |
| one transaction | commit, then a statement per cell | `late write failure` |
| refuses on approved plan | approved plan allowed | `refuses an approved plan` |
| approval during apply | plan row not locked by apply | `approval requested after apply has locked the plan` |
| member edit between runs refuses | fingerprint comparison removed | `member October edit between dry run and apply` |
| fingerprint covers stored state | stored (before) month dropped from the fingerprint | `a hand-edited October re-typed between runs` |
| stored-row guard in apply | stored-month comparison removed from the UPDATE | `stored October row edited after apply reads it` |
| log source import | `finhub.source='manual'` | `dry run and apply list identical` |
| no member identity | invented member uuid stamped | `dry run and apply list identical` |
| no report file | CLI writes a report file | `reports names and amounts only to stdout` (inventory; after the fix in change 10) |
| finding 1 | jsonb binding back to `JSON.stringify` | `dry run and apply list identical` |
| money bound before writing | pre-write check removed | `plan 2026 at MAX with payments filler, over by 1n` |
| post-write re-check | re-check removed | `member raise committed after the pre-check` |
| I12 advisory lock | lock taken on a different key | `member raise committing while the run holds the 2026 advisory lock` |
| bound counts suggestions | suggestions skipped | `… suggestion filler, over by 1n` |
| bound counts previous-year refunds | offset-1 refunds of Y−1 skipped | `… previous-year refunds filler, over by 1n` |
| bound checks 2027 | 2027 never checked | `plan 2027 … over by 1n` |
| planGrid backstop | I12 sum check removed | `money bound: October cannot commit` (refused by the planGrid message instead) |

## Unrequested work in cff1d25

None beyond the round-2 brief. One small side change: the original import now refuses `--apply <value>` explicitly
(„Nieprawidłowe argumenty”). The same argv was refused before as an unknown argument, so behaviour is equivalent. The
header comment and usage text describe the fingerprint flow, as the brief asked.

## Validation output

`npx vitest run tests/budget-b6-october/` (final):

```text
 Test Files  3 passed (3)
      Tests  52 passed (52)
```

`npm run check`, tail verbatim:

Exit code 0. Typecheck passed. Lint gave 0 errors and the same two pre-existing warnings as round 1
(`tests/push-p4/decide.test.ts:311`, `tests/split-s2/figures.test.ts:156`), none in `tests/budget-b6-october/`. The tail
is the Supabase restarts done by other suites, then:

```text
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  337 passed (337)
      Tests  5718 passed | 1 skipped (5719)
   Start at  21:24:05
   Duration  577.63s (transform 2.34s, setup 0ms, import 8.44s, tests 547.78s, environment 13ms)


[exited with code 0]
```

## Cleanup

Every test truncates its committed invented fixture (`wipe`) in `afterEach`. The invented member is dropped in
`afterAll`. The second connection used by the concurrency tests is closed after each test. Mutation copies and the
deliberately created mutant report file are removed. Database state after the final run (`node
tests/budget-b6-october/db-empty.mjs`, read-only):

Right after the full `npm run check`, `db-empty.mjs` reported every table at 0 **except `activity_log: 433`**. Those rows
are left by other suites, which ran after this one; it is not this step's defect, but whoever owns those files should
know. I then ran `npx vitest run tests/budget-b6-october/` (52 passed). Its `afterEach` `wipe` truncates `activity_log`,
so it also removed those leftover invented rows. The final state:

```text
activity_log: 0
bank_connections: 0
budget_approve_requests: 0
budget_baseline: 0
budget_category_sides: 0
budget_drobne_members: 0
budget_item_payments: 0
budget_item_refunds: 0
budget_items: 0
budget_line_months: 0
budget_lines: 0
budget_one_offs: 0
budget_pins: 0
budget_plans: 0
categories: 0
transaction_cleared: 0
transaction_comments: 0
transaction_pair_breaks: 0
transaction_pair_members: 0
transaction_pairs: 0
transaction_split_parts: 0
transactions: 0
auth.users: 0
EMPTY
```

`git status --short`: only `tests/budget-b6-october/` changed (`VERDICT.md`, `mutate.mjs`, `october.test.ts` modified;
`probe-round2.mjs`, `db-empty.mjs` new). `.ai/review/budget-b6-october.verdict.md.tmp` was already untracked before I
started; it is not mine and I did not touch it.

Round 2 conclusion (cff1d25). Does this step meet its criteria? **Yes.**
