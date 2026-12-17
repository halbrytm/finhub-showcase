# SE2 (#226) verification — NO: conflicting acceptance for the old-balance note

Implementation: `1a48604`. The application code remains identical through `21a25c6`; subsequent commits change documentation only. Only `tests/` was changed by this verifier. No implementation repair, dependency, commit, push, deployment, production access, real bank call, or real financial fixture.

## F1 — AC17 cannot be signed off against both supplied requirements

The verifier brief explicitly says, under **Settled, test as stated**:

> A balance that never arrived in the 60 runs read: row muted, no note.

The spec and frame values were subsequently amended in `b4272f1`. The current spec, `.ai/specs/2026-11-06-sync-errors-told-apart.md:197–199`, instead requires a date-form note from `balanceDay` when the last arrival is outside the 60-run read. The implementation brief and original verifier brief predate this amendment.

These demand different output for the same stored balance. The actual loader/view test `60-run bound: a part last arriving in run 61 is never-arrived; uploaded Sosna is not evaluated` proves the brief's output: the stored 50 zł figure remains, muted, with `note: null`. `src/lib/home/view.ts:227` explicitly returns a null note for an unknown arrival moment. It does **not** implement the revised date-form fallback.

I retained the brief's explicit expectation rather than silently replacing it. I asked which requirement governs; no resolution was received during this pass. This is an acceptance conflict, not a claim that the implementation violates the brief's settled exception. **AC17 as a combined contract is not testable as written; it is not rounded up to satisfied.** If the revised spec governs, the date-form fallback remains implementation work and needs its own failing assertion. If the brief governs, the corresponding test already passes.

## Per-criterion verdicts

References:
- **U** — [`sync-errors-SE2.test.ts`](sync-errors-SE2.test.ts), real local PostgREST under a member's aal2 session, literal expectations from the criteria.
- **V** — [`../home/home-view.test.ts`](../home/home-view.test.ts), `SE2 AC17–19 header day and balance aggregation`.
- **H** — [`../e2e/home.spec.ts`](../e2e/home.spec.ts), the four `SE2` tests.
- **W** — [`../e2e/wiecej.spec.ts`](../e2e/wiecej.spec.ts), `SE2 AC24–26,30,34`.

| Criterion | Verdict | Evidence |
|---|---|---|
| AC1 | Satisfied | U `card balance alone, persistence and recovery; running newest is ignored`; H renders the failure, alarm ink/background, no dismiss button, exactly one banner. |
| AC2 | Satisfied, screens | U later complete run clears banner and note; H successful-run rows and last-success timestamp clear the banner slot and notes, with no recovery message. Push is outside SE2. |
| AC3 | Satisfied | U/H card-balance-only case uses `saldo nieaktualne`, not `brak nowych danych`. |
| AC4 | Satisfied | U bank/card titles, partial-chain moment and most-serious P7 balance over P2 transactions; H exact worked-case titles. SE1's title-table tests also passed. |
| AC5 | Satisfied | U bank-equal current label and duplicate card labels use the one-account forms. |
| AC6, screen wording requested in the brief | Satisfied | U exact N=1/N=2, budget and dead-schedule details; H exact case-2 and limit details at their pinned clocks. |
| AC12 | Satisfied | U budget skip and later worked recovery; H limit banner, no ×, one banner, red `Ostatnia próba pominięta`. |
| AC13 | Satisfied | U expired, rejected, consent-expired and unreached never-synced Iskra cases show fallback only; superseded expired connection is excluded. |
| AC14 | Satisfied | U/H failure and limit cases contain no parallel stale banner for that bank, including a stale last-success timestamp. |
| AC15 | Satisfied | U fallback reads `Iskra`, never `Iskra Bank`. |
| AC16 | Satisfied | U act → oldest → consent, Home cap and uncapped connections; H dead schedule first, P6 act next, exactly two banners. |
| AC17 | **Not testable as one consistent contract** | F1. Known-arrival own/card/summed/Pozostałe notes and muted figures pass U/V/H; expired rows retain #190's note. The out-of-window branch has contradictory instructions. |
| AC18 | Satisfied | U real-row own debt, summed bank and Pozostałe totals; V literal totals with oldest-note aggregation. The excluded-muted-sum mutation is caught. |
| AC19 | Satisfied | V today `7:05`, `wczoraj 20:00`, `26.09 13:00`; existing never-synced/no-active/scheduling branches pass; H Iskra never-synced header. |
| AC24 | Satisfied | U green/failure/limit/dead/fallback precedence; H/W rendered failure/limit/dead states are red, not amber. |
| AC25 | Satisfied | U/W ordered uncapped bank blocks; H three banks remain on Połączenia when Home shows two banners. `http_403` has `Kod błędu`; P2/P3/P6 do not. |
| AC26 | Satisfied | U dead schedule / first sync title / consent / healthy branches; W actual overflowing long title has a two-line clipping box and `-webkit-line-clamp: 2`, while the unclamped clone needs more than two lines. |
| AC27 | Satisfied | H at 07:30 renders the exact card-balance title/detail and muted debt-row note; U proves the same from rows. |
| AC28 | Satisfied | U stored-page-1 case; H at 07:30 renders frame SE2's exact title and second-failure detail. |
| AC29 | Satisfied | U dead failure/limit omit the next-attempt sentence and take check tier; U/H P6 retains its act text and working `Odnów` link while dead. |
| AC30 | Satisfied | H/W active P6 with an otherwise healthy, far-away consent shows the renewal box inside Iskra's card; H follows `Odnów` to it while the schedule is dead. Existing consent-level renewal tests also pass. |
| AC32 | Satisfied | U four actual accesses at 07:00:10/13:00:10/14:00/16:00; H at 20:30 renders the exact `Kolejna próba jutro o 13:00` detail. |
| AC33 | Satisfied | H P6 Iskra act banner, `Odnów`, and never-synced Iskra header, including the dead-schedule exception. |
| AC34 | Satisfied | H/W DOM Range geometry at 320/390/430 px keeps both short tier sentences on one line while the detail wraps. U asserts the specified NBSP text and catches its removal. Więcej carries a title, not a tier sentence; its overflowing title is covered by W. |

AC20–23/push delivery are not verified here. This is not /pm-cpo's screenshot/frame approval, and no ship-check stamp or deployment approval is claimed.

## Independently checked /cto claims and old tests

- Real fetch tracing in `tests/speed-114/rounds.test.ts` confirms Home has **one** `bank_connections` read; `sync_runs` and `connection_accesses` each occur in round 1; runs request `limit=60`; accesses request a 48-hour lower bound. Two account reads have distinct projections/filters. Home remains at 3 data rounds, Więcej at 2.
- The 61-run fixture verifies the accepted history bound behaviour rather than merely reading the constant. The limit example verifies the access rows affect the displayed next attempt.
- Read `syncScreens.ts` and the complete changed screen/loader/view paths: composition uses SE1's reading, ordering, labels and cause/detail strings; the I/O module does not recreate the failure/streak/tier rules.
- Independently ran typecheck and lint. Lint has zero errors and three existing unused-variable warnings outside the changed tests.
- Checked every named expected-break test. `home-view.test.ts` needed the new pure import in its isolation harness and the day on an existing cross-day assertion. Added explicit header/aggregation tests. Extended `rounds.test.ts` to assert the two new bounded reads. The old job-3 helper tests remain green because their legacy exports remain; they do not stand in for the new loader/UI tests. Existing Home/Więcej browser tests pass without weakening their assertions. `screens.shots.spec.ts` has no old sync-string assertion requiring replacement; the opt-in frame shots remain /cto's subsequent work, not a claimed result of this pass.

## Adversarial cases

- A newer `running` run: previous finished failure remains.
- A complete later run: banner and note disappear; the browser fixtures also advance `last_successful_sync_at`, as the real sync does.
- Bank-equal and duplicate labels: ambiguous account names are not presented as identifying an account.
- Partial transactions page stored: last complete-chain moment remains yesterday 13:00.
- P7 balance plus P2 transactions: serious balance is the headline; stored P7 code remains visible.
- Oldest arrival outside the read (61 runs): title has no `od`, figure stays muted, no crash, no Sosna reading; null-note result recorded under F1.
- Two ordinary failed banks plus P6 and a dead schedule: Home caps to schedule + act; Połączenia retains all bank blocks. Live schedule plus consent: consent follows sync banners.
- Superseded expired connection: does not affect the counted bank's banners or sync-card state.
- Grouped real balances: one missing account reaches a summed bank row and then Pozostałe; all grosze remain in both totals.
- A deliberately long invented bank title: actual overflow, not a clamp class checked against text that fits.

## Mutation audit

`python3 tests/health/sync-errors-SE2-mutations.py` copied only the app, shared code, local-stack config and invented tests to `/tmp/finhub-se2-mutations-ys76wwmf`. Each mutation was applied and reverted **there**, never in the repository. All eight caused real assertion failures, not collection/setup errors. Per-mutation complete output is in [`sync-errors-SE2-evidence/`](sync-errors-SE2-evidence/).

| Mutation | Tests catching it |
|---|---|
| Read 61 runs instead of 60 | `60-run bound…` |
| Ignore the actual access times | `AC12,32: budget-skipped last run…` |
| Cap Połączenia at Home's two | dead/act/all-bank problem list; act/oldest/consent order |
| Remove short-sentence NBSPs | exact problem-line detail assertion in the balance case |
| Restore amber failure state | failure-state precedence assertion |
| Exclude muted rows from totals | own debt, real grouped/Pozostałe totals, pure aggregate totals, existing expired-balance tests |
| Lose the header day | yesterday/date header cases and existing cross-day assertion |
| Turn dead-schedule P6 into check | exact dead P6 act detail assertion |

Verbatim audit output:

```text
runs61 CAUGHT (assertion failure)
ignore-access-budget CAUGHT (assertion failure)
cap-connections CAUGHT (assertion failure)
split-tier-sentence CAUGHT (assertion failure)
amber-failure CAUGHT (assertion failure)
exclude-muted-sum CAUGHT (assertion failure)
lose-header-day CAUGHT (assertion failure)
dead-p6-check CAUGHT (assertion failure)
Copy: /tmp/finhub-se2-mutations-ys76wwmf
```

## Commands and real output

Complete, unchanged stdout/stderr is retained in the linked evidence files. Excerpts below are verbatim, not reconstructed summaries.

### Full Vitest — one timeout, NOT a green full run

Command: `npm test`. [`Full output`](sync-errors-SE2-evidence/full-vitest.log).

```text
 FAIL  tests/import-history/import-categories.test.ts > import-categories: boundaries and refusals > leaves repository files and git status unchanged in dry run and apply (AC26)
Error: Test timed out in 5000ms.
If this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".
 ❯ tests/import-history/import-categories.test.ts:326:3
```

```text
 Test Files  1 failed | 422 passed (423)
      Tests  1 failed | 7299 passed | 1 expected fail | 1 skipped (7302)
   Start at  14:19:23
   Duration  757.27s (transform 2.98s, setup 0ms, import 13.21s, tests 716.25s, environment 18ms)
```

### Unchanged timeout test + affected suites recheck

Command: `npm test -- tests/import-history/import-categories.test.ts tests/health tests/home tests/speed-114`. No timeout or assertion was changed. [`Full output`](sync-errors-SE2-evidence/recheck.log).

```text
 Test Files  17 passed (17)
      Tests  952 passed (952)
   Start at  14:32:09
   Duration  22.97s (transform 906ms, setup 0ms, import 1.20s, tests 20.56s, environment 1ms)
```

This recheck does not retroactively make the full run green; the timeout was not reproduced.

### Production-build WebKit

Command: `npx playwright test home.spec.ts wiecej.spec.ts`. [`Full output`](sync-errors-SE2-evidence/browser-regression.log).

```text
  5 skipped
  60 passed (1.6m)
```

Three skips are pre-existing VAPID-dependent tests in this no-VAPID build; two are the explicit clock cases run below.

Commands: `FINHUB_SE2_SCREEN_NOW=<computed Warsaw instant> npx playwright test --config tests/e2e/sync-screens.playwright.config.ts`, once at today's 07:30, once at the previous calendar day's 20:30. Dates and DST offsets are computed from today, not hard-coded. This opt-in config builds the production app and applies a test-only Date preload to the server; local GoTrue retains its real clock.

07:30 ([full output](sync-errors-SE2-evidence/browser-0730.log)):

```text
  1 skipped
  4 passed (38.2s)
```

20:30 ([full output](sync-errors-SE2-evidence/browser-2030.log)):

```text
  1 skipped
  4 passed (34.6s)
```

Each clock skips the case for the other clock; together they execute all five SE2 screen tests. No acceptance case is claimed on the strength of a skip.

### Typecheck and lint

Commands: `npm run typecheck`, `npm run lint`. [`Typecheck output`](sync-errors-SE2-evidence/typecheck.log), [`lint output`](sync-errors-SE2-evidence/lint.log).

```text
> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

```text
✖ 3 problems (0 errors, 3 warnings)
```

### Test-construction failures, not hidden implementation repairs

Initial probes exposed the existing Home isolation harness's missing import and old dayless assertion. New-fixture probes also rejected an invalid sync status, a non-existent account column and an invalid uploaded-account shape; corrected them to the schema's actual stored shape. Corrected two mistaken fixture expectations (transactions had succeeded in the immediately prior run; a bank with no earlier successful part is oldest). Browser clamp probing initially selected the wrapper rather than its clamped child, then used text that did not overflow; retained the overflow assertion and supplied a longer invented institution. The Date preload needed explicit static Date methods for Next's sandbox. A future 20:30 clock failed the real local-auth setup with HTTP 307; the past, computed 20:30 clock avoids that test-clock/auth mismatch. Its first recovery fixtures omitted the sync's last-success timestamp update; added the legitimate successful-run write, leaving the zero-banner and selected-title assertions unchanged. No application code or failing acceptance assertion was weakened or deleted.

## Cleanup and unrequested work

Vitest snapshots and restores the public tables after each case, then explicitly deletes its invented auth users/memberships. Browser cases restore their shared snapshot in `finally`; global teardown resets the local database by replaying migrations. Mutation runs use the same snapshot cleanup. Final local SQL was run with `ON_ERROR_STOP=1`; [`verbatim output`](sync-errors-SE2-evidence/cleanup.log):

```text
     table_name      | count 
---------------------+-------
 bank_connections    |     0
 accounts            |     0
 balances            |     0
 sync_runs           |     0
 connection_accesses |     0
 transactions        |     0
 household_members   |     0
 auth.users          |     0
(8 rows)
```

No unrequested implementation additions found in `1a48604`. The later acceptance amendment is F1, not implementation written by this verifier. Pre-existing untracked `.ai/` material was left untouched. All added or edited source, tests, audit scripts and evidence are under `tests/`.

Does this step meet its criteria? No.
