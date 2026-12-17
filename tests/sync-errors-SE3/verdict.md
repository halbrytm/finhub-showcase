# SE3 (#227) verification — 2026-11-06

## Verdict

**SE3's named acceptance criteria are satisfied. The whole repository suite is NOT green.**
Its three failures are recorded below and left unchanged; they concern #230, not the seven SE3 implementation files.
This is not a ship-check approval.

Verified implementation commits: `b0e8ba62`, `7e116092`. Checkout at verification start:
`58d8072c`; an unrelated documentation-only commit `aff01af0` appeared during the run.
No implementation, migration, configuration, dependency or spec was changed by this verifier.

Read: `AGENTS.md`, resume/handoff, the SE3 implementation brief, known traps, sync-errors spec
§4.1–§4.9 and AC20–AC23/AC31, and push spec §4.2(b), AC12/AC20.

## Per-criterion verdicts

All test paths below are under `tests/sync-errors-SE3/` unless qualified.

| Criterion | Verdict | Proof |
|---|---|---|
| AC20: scheduled/manual; exactly one per failed bank/run/member; exact body; Połączenia | **satisfied** | `decide.test.ts`: verbatim §4.9 example; manual failure; N=2/N=3; two banks/new run keys. `function.test.ts`: two real local edge runs, two banks, enabled/default members, encrypted requests decrypted and checked; no duplicate stale push. |
| AC21: (b) off | **satisfied** | Decision test with all switches off/empty membership, plus real edge test: member B has a subscription but receives no requests; A and default-settings C do receive them. |
| AC22: no limit/recovery/unworked-bank push | **satisfied** | Decision cases for budget skip, recovery after failure, unworked, missing and running runs. Real edge: targeted run leaves another failing bank alone; four accesses force a budget skip. Main two-bank test also recovers both after two failed runs without another push. |
| AC23: no stale push beside failure/limit; dead schedule/backup unchanged; fallback still pushes | **satisfied** | Decision tests assert exact stale/dead/backup bodies while suppressing only the bannered bank. Real checks after failure send no extra push; real checks after a budget skip remain quiet, then send one stale occurrence after entering fallback, with no repeat. Iskra fallback uses `Iskra`. Existing P4 assertions retained and pass. |
| AC31: pre-connection failure | **satisfied** | Real list read refused temporarily by revoking accounts SELECT; terminal write restores it before notification reads. Recorded outcome is failed with no connection outcomes, and both eligible banks push “brak nowych danych” / “Nieznany błąd”. Pure test excludes old duplicate, expired, rejected and expired-consent connections. |
| Push AC12 (as amended): fallback stale occurrence | **satisfied** | Real limit→fallback test sends one occurrence per enabled member, then none on repeat; P4 stale keys/renewal/dead schedule/backup regression assertions pass. |
| Push AC20: send failure logged, not retried, recorded status unchanged | **satisfied** | Real push stub returns 503: three device attempts, nonzero temporary-failure count logged, HTTP response and persisted run remain failed/finished. Checks do not retry. Pure delivery tests repeat the same run after 503, 429, no answer and a thrown transport port; attempts do not increase and failures are logged. |
| Catch path: `recordSuccessfulSync` throw after a recorded failed run | **satisfied** | Real database trigger refuses only the successful-connection timestamp update in a mixed run: response 500, persisted run failed/finished, exactly three device requests for the failed bank. VM wrapper separately proves exactly one step invocation. |
| Adversarial time/once guard | **satisfied** | Original entrypoint executed in a VM with injected monotonic clock: starts at 125000 ms, skips/logs at 125001 and 140000 ms, returns recorded failed status unchanged. A throw after the first failure-push step enters catch without repeating the step. Concurrent delivery of one occurrence sends one copy per device. |

## Adversarial results and boundaries

- Two failed banks × two enabled members, one with two devices: **four occurrence claims, six device sends per run**.
  A third member with (b) off receives none. Repeating the failure in a new run sends six more; recovery sends none.
- A bank's HTTP 429 failure **does** push, unlike a budget-refused connection; separate cause tests cover
  HTTP 400/599, time budget and HTTP 403. Exact spec punctuation and no “Kolejna próba” are asserted.
- Empty members, switched-off global delivery, running/missing/unworked runs, five failing read ports,
  concurrent/repeated processing, two devices and transport failures were exercised.
- The real edge tests use only the local bank stub on 54390 and encrypted push stub on 54391.
  They verify persisted state and outgoing payloads, not real iOS receipt or an OS notification tap.
- The deadline boundary is verified with the **unchanged entrypoint and an injected clock**, not a real
  150-second platform kill. An initial attempt to induce elapsed time with a 126-second SQL sleep hit
  PostgREST's unrelated statement timeout; that was not evidence about this criterion.
- Initial harness mistakes (a nonexistent settings export, missing mandatory SQL settings fields,
  treating expiry-day as the expired consent level, reading only stdout from Docker logs, and confusing
  transport-failure tally categories) were corrected without changing implementation or relaxing any
  acceptance expectation. The SQL-sleep probe was replaced by the clock harness, preserving the
  skip/log/unchanged-status assertions.

## Changes and database cleanup

Added four Vitest files and `mutations.py` here. Updated only the four legacy test fixtures named in
the brief, supplying empty reading inputs for their pre-existing fallback scenarios. All their existing
assertions remain.

The edge commits fixtures, so it uses **explicit cleanup**, not rollback. All created connections,
accounts, balances, raw payloads, access rows, runs, subscriptions, settings, members, auth users and
activity entries are removed. Temporary fault-injection triggers/functions and SELECT revocation are
restored. `afterAll` compares every public table's count and the accounts ACL to its pre-test value;
both assertions passed. The global switch is restored.

Final local SQL check (verbatim):
```text
        object        | rows 
----------------------+------
 bank_connections     |    0
 sync_runs            |    0
 push_subscriptions   |    0
 notification_sent    |    0
 se3_inject functions |    0
 se3_inject triggers  |    0
(6 rows)

 enabled 
---------
 f
(1 row)
```

## Validation output

### Focused final run — exit 0

Command:
```sh
npm test -- sync-errors-SE3 push-p4/decide.test.ts push-p4/checks.test.ts iskra-4/notify.test.ts pin-guard-digest-181 --reporter=verbose
```

42 SE3 tests plus 137 existing regression tests. Verbatim SE3 test lines and final summary:
```text
 ✓ tests/sync-errors-SE3/wrapper.test.ts > near-spent budget at 125001 ms: log skipped failure-push step, return the recorded run unchanged 58ms
 ✓ tests/sync-errors-SE3/wrapper.test.ts > near-spent budget at 140000 ms: log skipped failure-push step, return the recorded run unchanged 17ms
 ✓ tests/sync-errors-SE3/wrapper.test.ts > at 125000 ms the failure-push step starts, first among optional steps 14ms
 ✓ tests/sync-errors-SE3/wrapper.test.ts > catch path after successful-connection write refusal reaches failure pushes exactly once 13ms
 ✓ tests/sync-errors-SE3/wrapper.test.ts > a throw after the first failure-push step enters catch without running that step twice 12ms
 ✓ tests/sync-errors-SE3/function.test.ts > AC20/21: two banks, two enabled members (one default), two devices; repeat run sends again; checks suppress stale 397ms
 ✓ tests/sync-errors-SE3/function.test.ts > AC22: budget skip, recovery and a bank not worked on send nothing 72ms
 ✓ tests/sync-errors-SE3/function.test.ts > Push AC20: 503 is logged, not retried, and the failed run remains recorded 110ms
 ✓ tests/sync-errors-SE3/function.test.ts > catch: recordSuccessfulSync throws after a mixed failed run; failure pushes are sent exactly once 112ms
 ✓ tests/sync-errors-SE3/function.test.ts > AC31: listing accounts fails before any connection; finished run still pushes every eligible counted bank 84ms
 ✓ tests/sync-errors-SE3/function.test.ts > AC23 and push AC12: a stale bank with a limit banner stays quiet; fallback resumes one stale occurrence 151ms
 ✓ tests/sync-errors-SE3/delivery.test.ts > same run processed twice concurrently: one claim, one copy on each device 7ms
 ✓ tests/sync-errors-SE3/delivery.test.ts > push fails (503): failure logged, no retries for this run 2ms
 ✓ tests/sync-errors-SE3/delivery.test.ts > push fails (429): failure logged, no retries for this run 1ms
 ✓ tests/sync-errors-SE3/delivery.test.ts > push fails (null): failure logged, no retries for this run 1ms
 ✓ tests/sync-errors-SE3/delivery.test.ts > push fails (throw): failure logged, no retries for this run 2ms
 ✓ tests/sync-errors-SE3/delivery.test.ts > global off, or out of send time: nothing is claimed or posted 1ms
 ✓ tests/sync-errors-SE3/delivery.test.ts > a failing readMembers is isolated and logged; no claim 1ms
 ✓ tests/sync-errors-SE3/delivery.test.ts > a failing readConnections is isolated and logged; no claim 0ms
 ✓ tests/sync-errors-SE3/delivery.test.ts > a failing readSyncRuns is isolated and logged; no claim 0ms
 ✓ tests/sync-errors-SE3/delivery.test.ts > a failing readConnectionAccounts is isolated and logged; no claim 0ms
 ✓ tests/sync-errors-SE3/delivery.test.ts > a failing readConnectionAccesses is isolated and logged; no claim 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > §4.9 verbatim example, one per enabled member, kind/title/target/key 2ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code http_400 uses §4.4/§4.5 words (a bank 429 is not a budget skip) 1ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code http_599 uses §4.4/§4.5 words (a bank 429 is not a budget skip) 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code http_429 uses §4.4/§4.5 words (a bank 429 is not a budget skip) 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code time_budget uses §4.4/§4.5 words (a bank 429 is not a budget skip) 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code http_403 uses §4.4/§4.5 words (a bank 429 is not a budget skip) 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > a manual failure still sends; it does not add to the scheduled streak 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > streak 2 has the spec punctuation and severity, no next-attempt sentence 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > streak 3 has the spec punctuation and severity, no next-attempt sentence 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > two failed banks → two per member; a new run has new occurrence keys 1ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > AC21: nobody enabled / no members → none 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > running produces no push for this run 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > missing produces no push for this run 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > unworked produces no push for this run 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > recovered produces no push for this run 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > budget-skip produces no push for this run 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > AC31: pre-connection failure names every active, unexpired counted bank only 1ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC23: suppress only the stale-bank occurrence, not the other alarms > failure suppresses stale; fallback, dead schedule and backup remain 1ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC23: suppress only the stale-bank occurrence, not the other alarms > limit suppresses stale; fallback, dead schedule and backup remain 0ms
 ✓ tests/sync-errors-SE3/decide.test.ts > SE3 AC23: suppress only the stale-bank occurrence, not the other alarms > failure → expired consent fallback resumes stale pushes, without a new run 0ms

 Test Files  11 passed (11)
      Tests  179 passed (179)
   Start at  15:29:27
   Duration  4.19s (transform 180ms, setup 0ms, import 525ms, tests 3.00s, environment 0ms)
```

### Typecheck — exit 0 (independently rerun)

Before fixture updates, typecheck reported missing required inputs only in the four test files the
brief named. After updates:
```text
> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

### Lint — exit 0, three warnings (not warning-free)

```text
> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/push-p4/decide.test.ts
  314:21  warning  '_closed' is assigned a value but never used  @typescript-eslint/no-unused-vars

/path/to/finhub/tests/ship-check/pre-push.test.ts
  11:7  warning  'HOOK' is assigned a value but never used  @typescript-eslint/no-unused-vars

/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 3 problems (0 errors, 3 warnings)
```

`git diff --check` also exited 0 with no output.

### Full Vitest run — exit 1

Command: `npm test`. Verbatim failure section and final summary:
```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/seen-db/seen-db.test.ts > §6 intro, §6.2 own rows and §6.3 profiles > lists every new-table policy and demands membership predicate in each
AssertionError: expected [ …(7) ] to deeply equal [ …(6) ]

- Expected
+ Received

  [
    "member_profiles_select_members",
    "member_seen_insert_own",
    "member_seen_select_own",
    "member_seen_update_own",
+   "transaction_cleared_delete_own",
    "transaction_cleared_insert_own",
    "transaction_cleared_select_own",
  ]

 ❯ tests/seen-db/seen-db.test.ts:170:52
    168|       select tablename, policyname, qual, with_check from pg_policies …
    169|       and tablename in ('member_seen', 'transaction_cleared', 'member_…
    170|     expect(policies.map(x => x.policyname).sort()).toEqual([
       |                                                    ^
    171|       "member_profiles_select_members", "member_seen_insert_own", "mem…
    172|       "member_seen_update_own", "transaction_cleared_insert_own", "tra…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯

 FAIL  tests/seen-db/smooth-98.test.ts > AC21: direct authenticated SQL cannot clear for a forged other user, update or delete clears
AssertionError: expected null to be '42501' // Object.is equality

- Expected:
"42501"

+ Received:
null

 ❯ tests/seen-db/smooth-98.test.ts:22:81
     20|     await tx`insert into transaction_cleared(user_id,transaction_id) v…
     21|     expect((await attempt(tx, sp => sp`update transaction_cleared set …
     22|     expect((await attempt(tx, sp => sp`delete from transaction_cleared…
       |                                                                                 ^
     23|     await becomeOwner(tx);
     24|     expect(await tx`select user_id,transaction_id from transaction_cle…
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ Module.inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/seen-db/smooth-98.test.ts:16:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > contains precisely the 33 events independently counted in §2 and „Added 2026-10-24” (19 + savings_chart, savings_position_opened, savings_action + #146 notifications_enable, notification_setting_changed, plus two E1, two E3, one E2, the E4 grid-filled and the E5 plan-approved budget events, plus package 6 select_all_used and budget_item_realised)
AssertionError: expected [ Array(34) ] to have a length of 33 but got 34

- Expected
+ Received

- 33
+ 34

 ❯ tests/usage/catalogue.test.ts:8:33


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯


 Test Files  3 failed | 425 passed (428)
      Tests  3 failed | 7352 passed | 1 expected fail | 1 skipped (7357)
   Start at  15:16:56
   Duration  689.11s (transform 3.25s, setup 0ms, import 13.50s, tests 646.98s, environment 19ms)
```

These failures were reproduced without changing them:
`npm test -- seen-db/seen-db.test.ts seen-db/smooth-98.test.ts usage/catalogue.test.ts`
(exit 1). Verbatim recheck summary:
```text
 Test Files  3 failed (3)
      Tests  3 failed | 118 passed (121)
   Start at  15:29:52
   Duration  1.12s (transform 38ms, setup 0ms, import 80ms, tests 862ms, environment 0ms)
```

Independent attribution: `20261106100000_seen_swipe_undo.sql:28–36` creates
`transaction_cleared_delete_own` and grants DELETE; the two old tests still require six policies
and DELETE refusal. The catalogue now contains `row_swiped` at
`supabase/functions/_shared/usage/catalogue.ts:244`, while the old test requires 33 events.
Those changes belong to #230 (`df25d4bf` / merge `427c8029`), not SE3. They are regression findings
for /cto, not permission for this verifier to weaken those tests.

## Mutation check

Command: `python3 tests/sync-errors-SE3/mutations.py` — exit 0.
Only isolated temporary copies of source and pure tests are mutated; no repository implementation or
database is changed. Baseline passes before mutations. **11/11 mutations caught, zero survivors.**
The output identifies the tests that caught each mutation (verbatim):
```text
isolated baseline: exit 0
key-ignores-run: CAUGHT (exit 1)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 5 ⎯⎯⎯⎯⎯⎯⎯
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > §4.9 verbatim example, one per enabled member, kind/title/target/key
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > a manual failure still sends; it does not add to the scheduled streak
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > two failed banks → two per member; a new run has new occurrence keys
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > AC31: pre-connection failure names every active, unexpired counted bank only
FAIL  tests/sync-errors-SE3/delivery.test.ts > same run processed twice concurrently: one claim, one copy on each device
Tests  5 failed | 31 passed (36)
ignore-member-switch: CAUGHT (exit 1)
⎯⎯⎯⎯⎯⎯ Failed Tests 12 ⎯⎯⎯⎯⎯⎯⎯
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > §4.9 verbatim example, one per enabled member, kind/title/target/key
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code http_400 uses §4.4/§4.5 words (a bank 429 is not a budget skip)
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code http_599 uses §4.4/§4.5 words (a bank 429 is not a budget skip)
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code http_429 uses §4.4/§4.5 words (a bank 429 is not a budget skip)
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code time_budget uses §4.4/§4.5 words (a bank 429 is not a budget skip)
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code http_403 uses §4.4/§4.5 words (a bank 429 is not a budget skip)
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > a manual failure still sends; it does not add to the scheduled streak
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > streak 2 has the spec punctuation and severity, no next-attempt sentence
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > streak 3 has the spec punctuation and severity, no next-attempt sentence
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > two failed banks → two per member; a new run has new occurrence keys
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > AC21: nobody enabled / no members → none
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > AC31: pre-connection failure names every active, unexpired counted bank only
Tests  12 failed | 24 passed (36)
push-unworked-run: CAUGHT (exit 1)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > missing produces no push for this run
Tests  1 failed | 35 passed (36)
allow-stale-beside-banner: CAUGHT (exit 1)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC23: suppress only the stale-bank occurrence, not the other alarms > failure suppresses stale; fallback, dead schedule and backup remain
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC23: suppress only the stale-bank occurrence, not the other alarms > limit suppresses stale; fallback, dead schedule and backup remain
Tests  2 failed | 34 passed (36)
include-next-attempt: CAUGHT (exit 1)
⎯⎯⎯⎯⎯⎯ Failed Tests 10 ⎯⎯⎯⎯⎯⎯⎯
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > §4.9 verbatim example, one per enabled member, kind/title/target/key
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code http_400 uses §4.4/§4.5 words (a bank 429 is not a budget skip)
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code http_599 uses §4.4/§4.5 words (a bank 429 is not a budget skip)
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code http_429 uses §4.4/§4.5 words (a bank 429 is not a budget skip)
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code time_budget uses §4.4/§4.5 words (a bank 429 is not a budget skip)
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > failure code http_403 uses §4.4/§4.5 words (a bank 429 is not a budget skip)
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > streak 2 has the spec punctuation and severity, no next-attempt sentence
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > streak 3 has the spec punctuation and severity, no next-attempt sentence
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > AC31: pre-connection failure names every active, unexpired counted bank only
FAIL  tests/sync-errors-SE3/delivery.test.ts > same run processed twice concurrently: one claim, one copy on each device
Tests  10 failed | 26 passed (36)
ignore-once-claim: CAUGHT (exit 1)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 5 ⎯⎯⎯⎯⎯⎯⎯
FAIL  tests/sync-errors-SE3/delivery.test.ts > same run processed twice concurrently: one claim, one copy on each device
FAIL  tests/sync-errors-SE3/delivery.test.ts > push fails (503): failure logged, no retries for this run
FAIL  tests/sync-errors-SE3/delivery.test.ts > push fails (429): failure logged, no retries for this run
FAIL  tests/sync-errors-SE3/delivery.test.ts > push fails (null): failure logged, no retries for this run
FAIL  tests/sync-errors-SE3/delivery.test.ts > push fails (throw): failure logged, no retries for this run
Tests  5 failed | 31 passed (36)
ignore-preconnection-failure: CAUGHT (exit 1)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 6 ⎯⎯⎯⎯⎯⎯⎯
FAIL  tests/sync-errors-SE3/decide.test.ts > SE3 AC20–22: finished runs and exact words > AC31: pre-connection failure names every active, unexpired counted bank only
FAIL  tests/sync-errors-SE3/delivery.test.ts > same run processed twice concurrently: one claim, one copy on each device
FAIL  tests/sync-errors-SE3/delivery.test.ts > push fails (503): failure logged, no retries for this run
FAIL  tests/sync-errors-SE3/delivery.test.ts > push fails (429): failure logged, no retries for this run
FAIL  tests/sync-errors-SE3/delivery.test.ts > push fails (null): failure logged, no retries for this run
FAIL  tests/sync-errors-SE3/delivery.test.ts > push fails (throw): failure logged, no retries for this run
Tests  6 failed | 30 passed (36)
omit-catch-push: CAUGHT (exit 1)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
FAIL  tests/sync-errors-SE3/wrapper.test.ts > catch path after successful-connection write refusal reaches failure pushes exactly once
Tests  1 failed | 35 passed (36)
ignore-time-guard: CAUGHT (exit 1)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
FAIL  tests/sync-errors-SE3/wrapper.test.ts > near-spent budget at 125001 ms: log skipped failure-push step, return the recorded run unchanged
FAIL  tests/sync-errors-SE3/wrapper.test.ts > near-spent budget at 140000 ms: log skipped failure-push step, return the recorded run unchanged
Tests  2 failed | 34 passed (36)
ignore-step-once: CAUGHT (exit 1)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
FAIL  tests/sync-errors-SE3/wrapper.test.ts > a throw after the first failure-push step enters catch without running that step twice
Tests  1 failed | 35 passed (36)
omit-failure-step: CAUGHT (exit 1)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯
FAIL  tests/sync-errors-SE3/wrapper.test.ts > near-spent budget at 125001 ms: log skipped failure-push step, return the recorded run unchanged
FAIL  tests/sync-errors-SE3/wrapper.test.ts > near-spent budget at 140000 ms: log skipped failure-push step, return the recorded run unchanged
FAIL  tests/sync-errors-SE3/wrapper.test.ts > at 125000 ms the failure-push step starts, first among optional steps
Tests  3 failed | 33 passed (36)
Mutations caught: 11/11; survived: []
Full mutation outputs: /var/folders/r6/vl1kllz137jf0f_jqzmq760c0000gn/T/finhub-se3-mutations-mq764z1u
```

## Unrequested work

None in the SE3 implementation diff. Shared reading types and exporting the existing detail formatter
support the requested reuse; the bankLabel correction is explicitly required by §4.2.
The separate #230 regressions above are present in the checkout but are not SE3 work.

Does this step meet its criteria: yes.
