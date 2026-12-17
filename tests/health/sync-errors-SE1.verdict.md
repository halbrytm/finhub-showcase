# SE1 (#225) verification — no

Verified implementation commit `78ccf2e` against `.ai/specs/2026-11-06-sync-errors-told-apart.md`, the implementation brief, and the verifier brief. Only files under `tests/` were added. No implementation repair, dependency, commit, production access, real bank call, or real-data fixture.

## Finding F1 — a demonstrably worked run is ignored, leaving an obsolete limit banner

**Not satisfied: §4.1's definition of worked; AC12.**

`syncRunParts.ts:217–225` reads absent `failures` and `windows` as empty, then returns `ignored` whenever `pages_fetched` is positive. But §4.1 defines a worked run as one that claimed an access **or** recorded a failure. A positive fetched-page count proves work/access, even without those arrays. The verifier brief explicitly asks for absent-array adversarial cases.

Reproduction, with invented records: a completed successful run at 20:00, a budget skip at 07:00, then a completed manual run at 07:20 whose outcome is `{ connection_id: "invented-connection", pages_fetched: 1 }`. At 07:30:

- `readRunForConnection` returns `ignored`, expected `worked`.
- `evaluateBankSync` still returns `limit`. AC12 says the limit lasts **until a run works on the bank**. `syncBanner.ts:403–405` passes over that later run because of the erroneous classification.

Tests at `sync-errors-SE1.test.ts:154` and `:208` fail. They deliberately do **not** guess which individual parts arrived when historical windows are absent; only the fact of work and the impossibility of retaining the previous budget-skip limit are asserted. The implementation brief's “failure or window” shortcut is narrower than the spec's explicit definition; the spec decides the expectation.

## Per-criterion verdicts

All “satisfied” verdicts below concern **pure rules only**, the task's expressly limited scope, not rendered screens or delivered pushes. Test references are in [`sync-errors-SE1.test.ts`](sync-errors-SE1.test.ts).

| Criterion | Verdict | Test evidence |
|---|---|---|
| §4.1 worked / parts | **Not satisfied** | F1: `positive fetched pages prove the run worked…`; ordinary chains, partial pages, stoppers, throws, and missing-array evidence otherwise pass in the `stored runs to arrived parts` group. |
| §4.1 scheduled | Satisfied | 18 Warsaw slot/window cases, including both sides of spring and autumn DST; slot −1 ms, slot, +4:59.999, +5:00. |
| AC1 | Satisfied, rule half | `balance failure appears on first run; persists on repeated reads…`; finished/running precedence tests. Red ink / × rendering is SE2. |
| AC2 | Satisfied, rule half | Same test's manual recovery, and worked cases 1/2 clearing banner and balance-note metadata. Push delivery is SE3. |
| AC3 | Satisfied | All balance-only title cases and worked case 1 use saldo, never brak nowych danych. |
| AC4 | Satisfied | All eight title rows, first-match precedence, oldest covered part, never-arrived date omission, connection-level date, and headline tests. |
| AC5 | Satisfied | Current-account bank-equal labels and duplicate card labels, for transactions and balances. |
| AC6 | Satisfied | Exact detail strings in N=1/2/3, worked cases 1–7, causes and next-slot groups. |
| AC7 | Satisfied | `N=1 omits streak, N=2 includes it, N=3 changes last sentence…`; manual success of a part ends its streak. |
| AC8 | Satisfied | `manual failures add no N, budget skips neither add nor end it…`; first manual failure N=0. |
| AC9 | Satisfied, excluding the expressly excluded P6/dead branch | P1–P4 N=0/1/2/3/4; P6 act and P7 check; limit age 24 h −1 ms / exactly / +1 ms and no worked history. |
| AC10 | Satisfied | P7 balance outranks P2 transactions and supplies title/detail; kind, streak, then account-order tie breakers. |
| AC11 | Satisfied | 429/time-budget unreached parts; per-connection catch; thrown balance/transaction step isolated to its own part; first stopper/cause. |
| AC12 | **Not satisfied** | `AC12: a later run with stored pages ends a limit, even with absent legacy arrays` receives `limit`. Other priority/persistence/clearing and exact-text cases pass. |
| AC13 | Satisfied, rule half | Expired/rejected, consent level expired, and never-synced/never-worked all return fallback-1, with no new balance notes. Screen half excluded. |
| AC14 | Satisfied, rule half | `failure/limit suppress stale fallback even after thirteen hours`; exactly one returned kind. Screen half excluded. |
| AC15 | **Not testable as written in SE1** | Explicitly assigned to SE2: fallback rendering is not wired here. Shared Iskra → Iskra label and legacy re-exports pass, but do not prove this screen criterion. |
| AC16 | Satisfied, rule half | Dead first, act next, never-arrived oldest, failure/limit/fallback age sorting, stable health-order ties, consent order, home cap two, uncapped connections, empty input. |
| AC19 | Satisfied, formatting half | Header H:MM / wczoraj / dd.mm; Warsaw midnight and a 25-hour yesterday. Unchanged header wiring is SE2, not asserted here. |
| AC27 | Satisfied, pure outputs | Worked case 1 exact title/detail and `stan z wczoraj 20:00` for the card's account id; recovery clears both. Row placement/ink is SE2. |
| AC28 | Satisfied | Worked case 2 at 20:30 and next 07:30; stored page 1 does not advance the title's {when}; exact second-run detail. |
| AC29 | **Not testable as written in full under this brief** | Non-P6 dead failure and limit exact strings pass: no retry sentence, check ending. The brief expressly forbids testing P6 while dead, so that branch is unverified, not rounded up to satisfied. |
| AC31 | Satisfied, pure banner half | Failed **and** abandoned empty-outcome runs fail each of two active unexpired banks as connection-level P7; expiry/status exclusions; exact title/detail. Push half is SE3. |
| AC32 | Satisfied | Worked case 5 exact 07:00:10 / 13:00:10 / 14:00 / 16:00 accesses → jutro o 13:00 and exact limit detail. |

§4.11 cases 1–7 all have concrete exact-string tests, including case 6's **account 2 balances** 429. §4.8's pure time formatter passes. §4.2–4.6's ordinary current-shape rules pass except F1's worked-run classification effect on the limit rule.

## Adversarial checks

- Duplicate account labels and Lazur's current-account label equal to the bank: pass.
- P7 balance with P2 transactions; tier, kind, longest streak, account ordering: pass.
- Stored page 1 followed by failed page 2: pass; no false arrival.
- 429/time-budget/per-connection stop propagation versus isolated per-account throws: pass.
- Non-429 hold errors (including time_budget) fail no already reached part; hold 429 fails that account's transactions: pass.
- Absent arrays with zero pages: active/unexpired budget skip; exact expiry instant or non-active status is not a budget skip: pass.
- Absent arrays with positive pages: **F1, two failures**.
- Unlisted-bank run, running success/failure/skip, unknown http_418, invalid whole-code prefixes, null/empty code: pass.
- Four/five access histories, duplicate access timestamps, future accesses ignored, exact strict −24 h boundary ±1 s, late manual burst beyond tomorrow, DST: pass.
- A 134-test intermediate suite also passed under `TZ=Pacific/Honolulu`; its transcript is retained. The two later F1 tests were not part of that timezone run.

## Mutation checks — outside the repository

Copied only `_shared`, the legacy account-label module, Vitest configuration/package metadata, and the then-current 134-test file to `/private/tmp/finhub-se1-mutations-op9s8_qo`; linked installed dependencies, without adding any. Restored each copied source file after its individual mutation. The untouched scratch baseline passed **134/134**. This was before adding F1's two regression tests, so those intentional baseline failures cannot make the mutation results falsely look caught.

| Mutation | Tests that caught it | Failing assertions/tests |
|---|---|---:|
| M1 Treat a stored transactions window/page as arrival despite a chain failure | Partial-page case, worked case 2, transaction-title/streak tests | 22 |
| M2 Remove unreached-part stopper propagation | 429/time budget/catch cases and worked case 6 | 5 |
| M3 Read scheduled times in UTC instead of Warsaw | All 18 boundary/DST cases and streak cases | 25 |
| M4 Count failed manual runs in N | Manual retries and first-ever manual failure | 2 |
| M5 Make a budget skip end N | Manual/budget-skip streak sequence | 1 |
| M6 Rank lower severity before higher | P7 balance versus P2 transactions; oldest-covered case | 2 |
| M7 Replace strict > window-start with >= | Exact −24 h boundary | 1 |
| M8 Remove Home's cap | Dead/act/order/cap test | 1 |
| M9 Use newest instead of oldest covered {when} | Oldest-covered balance title | 1 |
| M10 Call all HTTP 4xx bank errors | 401/403/418/499 causes and P7 headline/case 3 | 7 |
| M11 Let the part reader process a running run | Direct running-run ignored assertion | 1 |

An additional preliminary mutation removed only `evaluateBankSync`'s running filter and survived: this is equivalent for these outputs because `readRunForConnection` still ignores running runs. I then added a direct reader assertion and tested its actual running guard (M11 above); that non-equivalent mutation was caught. No failing expectation was weakened to obtain a pass.

[Mutation runner output](sync-errors-SE1-evidence/mutations.log), [scratch baseline](sync-errors-SE1-evidence/mutation-baseline.log), and the individual M1–M11 full assertion logs are retained beside them.

## Commands and real output

Initial sandboxed `npm test -- sync-errors-SE1` could not reach Docker. It was rerun with approved local-Docker access. The first functional run found one inconsistent **verifier fixture**: the 13:00 recovery record had not advanced the connection's last-success timestamp. I corrected the stored fixture, not its expected recovery behavior. Test TypeScript initially also needed two non-null assertions on fixed fixture-array entries. The 134-test suite then passed; further absent-array adversarial checks produced F1 and remain failing.

Final `npm test -- sync-errors-SE1`, exit **1**, verbatim:

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run sync-errors-SE1


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/health/sync-errors-SE1.test.ts (136 tests | 2 failed) 33ms
     × positive fetched pages prove the run worked even if legacy failures/windows arrays are absent 3ms
     × AC12: a later run with stored pages ends a limit, even with absent legacy arrays 1ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/health/sync-errors-SE1.test.ts > §4.1 / AC11,31 — stored runs to arrived parts > positive fetched pages prove the run worked even if legacy failures/windows arrays are absent
AssertionError: expected 'ignored' to be 'worked' // Object.is equality

Expected: "worked"
Received: "ignored"

 ❯ tests/health/sync-errors-SE1.test.ts:159:68
    157|     const legacyRun: SyncRunRecord = { startedAt: CURRENT, status: "co…
    158|       connectionOutcomes: [{ connection_id: conn().id, pages_fetched: …
    159|     expect(readRunForConnection(legacyRun, conn(), accounts).type).toB…
       |                                                                    ^
    160|   });
    161|   it("missing failures or windows arrays independently do not throw or…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/health/sync-errors-SE1.test.ts > AC1,2,12–14 — bank kinds, first matching rule, finished runs only > AC12: a later run with stored pages ends a limit, even with absent legacy arrays
AssertionError: expected 'limit' not to be 'limit' // Object.is equality
 ❯ tests/health/sync-errors-SE1.test.ts:213:60
    211|     // Do not guess which individual parts arrived in the old shape. B…
    212|     // that demonstrably worked cannot leave the previous budget-skip …
    213|     expect(evaluate([run(PREV), skip(), worked]).kind).not.toBe("limit…
       |                                                            ^
    214|   });
    215|   it("failure/limit suppress stale fallback even after thirteen hours"…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed (1)
      Tests  2 failed | 134 passed (136)
   Start at  13:52:09
   Duration  187ms (transform 60ms, setup 0ms, import 86ms, tests 33ms, environment 0ms)

```

`npm test` in full, exit **1**. Its only failures are the same two F1 regressions; [complete verbatim output](sync-errors-SE1-evidence/full.log). Verbatim summary:

```text
 Test Files  1 failed | 420 passed (421)
      Tests  2 failed | 7274 passed | 1 expected fail | 1 skipped (7278)
   Start at  13:39:40
   Duration  712.48s (transform 3.34s, setup 0ms, import 13.86s, tests 669.35s, environment 19ms)

```

Independently rerun rather than accepting the implementer's measurements:

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully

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

Both validation commands exited 0. Lint has three warnings in untouched existing test files, none in the new file. No browser test was appropriate or run: no screen is wired by this step.

## Database and safety

The new test file is entirely pure and creates no database fixtures, so it needs neither rollback nor cleanup. The required existing full suite uses its own database fixture cleanup. After it finished I listed `public` tables through `pg_tables` and counted rows on **local** `supabase_db_FinHubClaude`, with `psql -v ON_ERROR_STOP=1` and `docker exec -i`.

Accounts, connections, balances, transactions, accesses, sync runs, raw payloads and other financial-data tables are empty; all counts are in [database-after.log](sync-errors-SE1-evidence/database-after.log). Nonzero tables are `activity_log=442`, `manual_items=3`, `pairing_settings=1`; the latter two tables have migration seeds. I did not record a pre-suite audit-log baseline, so I **cannot prove byte-for-byte database restoration**, and did not delete unowned audit rows to pretend otherwise. No real financial values, live bank credentials, forbidden directories, real exports, or production database were read.

## Unrequested behavior / exclusions

- No unrequested screen, push, migration or feature change found in the implementation diff. Balance-note metadata and label/consent extraction were expressly requested in the implementation brief.
- `orderBanners` additionally sorts **within** the act group by oldest first. The spec specifies act before other sync banners but no within-act order; this is implementation-defined behavior, not an extra acceptance credit.
- P6 while the schedule is dead remains unverified as the verifier brief expressly directs. The currently read spec has an act-sentence exception, whereas the implementation's `buildBanner` still overrides every tier to check; this pre-existing brief/spec/code conflict needs the requested /pm-cpo resolution. No assertion was added either way, and this is not the basis of F1 or the no verdict.
- Actual Home rendering, link/renewal-box wiring, full header branches, balance-row placement/ink/totals and push delivery were not checked: SE2/SE3 work, not this pure-rule task.

Does this step meet its criteria? No.
