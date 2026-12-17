# SE2 (#226), round 2 — NO

Verified implementation commit `433f223`. Start HEAD was `44b86f9`; concurrent documentation-only commits advanced HEAD to `0faa2a0f`. Final `git diff 433f223 HEAD -- src supabase` is empty, as is the working-tree implementation diff. The amended spec governs; the round-1 brief's contradictory exception does not. Only `tests/` changed. No implementation fixes, dependencies, commits, deployment, production access, real financial fixtures or real bank requests.

## F1 — AC17: a row without a stored figure can still carry a balance note

Spec §4.7, frame `values.md`, and round-2 item 1 require a row with no stored figure to show **„—” and no note**. A successful balances call can return an empty list (§6), so a recorded arrival does not imply a stored figure.

Reproduction using invented rows through the real local member/aal2 loader:
1. Active Lazur account, no balance rows.
2. Yesterday's 20:00 finished run brought all its parts (a successful empty balances response).
3. Today's 07:00 balances call fails with `network_error`.
4. The card row shows `amount: '—', note: 'stan z wczoraj 20:00'`; required `note: null`.

The real-row test `AC17 round 2: a successful empty balance response followed by failure still has no stored figure or note` fails at [`sync-errors-SE2.test.ts:154`](sync-errors-SE2.test.ts). The independent pure test `no stored figure is a dash without a note (arrival 1793905200000)` fails at [`../home/home-view.test.ts:504`](../home/home-view.test.ts).

Cause: `src/lib/home/view.ts:379–382`, `gapOf`, returns the known-arrival note even when `storedDay` is null because there is no figure. This is not a remaining acceptance conflict, and neither failing assertion was weakened or removed.

The actual out-of-window fix **passes**: own/debt rows, summed bank rows and Pozostałe show the stored date, remain muted, and keep their amounts in the sum. The no-figure branch passes when its arrival is also unknown, but fails when an arrival is known.

## Justified test-contract changes

- Revised the round-1 61-run assertion from `note: null` to `stan z 3.10`, using a fixed invented stored balance date distinct from its fetched date. This is explicitly required by the amended §4.7 and this brief, not a weakened test to accommodate implementation. Its title still omits the unknown run moment, and its amount still counts.
- Added only `sync_failed` and `sync_limit` to `tests/usage/contract.ts`, independently transcribed from usage-events §2. No other usage expectation changed.

## Per-criterion verdicts

Evidence keys (all rerun in this round):
- **U**: [`sync-errors-SE2.test.ts`](sync-errors-SE2.test.ts), real local rows → loaders/views.
- **V**: [`../home/home-view.test.ts`](../home/home-view.test.ts), `SE2 AC17–19` and `SE2 round 2 AC17–18`.
- **E**: [`../usage/sync-errors-SE2.test.ts`](../usage/sync-errors-SE2.test.ts), actual Home component and actual error hook with a test scheduler and transport spy, plus real sanitizer; no network.
- **H/W**: existing `SE2` tests in [`../e2e/home.spec.ts`](../e2e/home.spec.ts) / [`../e2e/wiecej.spec.ts`](../e2e/wiecej.spec.ts), production-build phone WebKit, including both opt-in frame clocks.

| Criterion | Verdict | Proof |
|---|---|---|
| Round-2 item 1 / AC17 amended §4.7 | **Not satisfied** | F1; U and V both fail for no stored figure with a known arrival. Stored-date fallback and aggregation tests pass. |
| Round-2 item 2 / usage-events §2 | Satisfied | E failure and act-tier cases emit exactly one `sync_failed`; limit emits one `sync_limit`; fallback and dead schedule retain one `sync_stale`. Re-rendering does not duplicate events. Clearing/reappearing is a new occurrence. Empty/consent-only input emits none. Catalogue/contract tests pass, reject unapproved kinds and drop private extra fields. |
| Round-2 item 3 / regressions | Satisfied as a regression check, not a green full suite | Full Vitest and round-1 targeted/browser suites rerun. Only the two **new** F1 assertions fail; all previously passing assertions pass, with the explicitly justified changed expectation above. |
| AC1 | Satisfied | U `card balance alone, persistence and recovery; running newest is ignored`; H red failure, one banner, no ×. |
| AC2 (screens only) | Satisfied | U/H recovery removes banners and notes without a recovery message. Push excluded from SE2. |
| AC3 | Satisfied | U/H balance-only failure has balance title, not „brak nowych danych”. |
| AC4 | Satisfied | U title/streak cases and P7-balance-over-P2-transactions headline; H worked-case exact titles. |
| AC5 | Satisfied | U bank-equal/duplicate-label one-account forms. |
| AC6 (screen wording requested in round 1) | Satisfied | U exact detail strings, H both frame clocks, including strict access-budget next slot. |
| AC12 | Satisfied | U budget-skip/persistence/recovery; H clocked limit banner, red skipped state and no ×. |
| AC13 | Satisfied | U expired/rejected/consent-expired/unreached never-synced fallback branches. |
| AC14 | Satisfied | U/H no fallback beside failure or limit, including old last-success timestamps. |
| AC15 | Satisfied | U fallback uses „Iskra”. |
| AC16 | Satisfied | U order and uncapped connections; H dead schedule then act, two-banner cap. |
| AC17 | **Not satisfied** | F1. Known/unknown-arrival stored figures and own/summed/Pozostałe notes pass U/V/H; no-figure known-arrival exception fails U/V. |
| AC18 | Satisfied | U/V literal own, grouped, Pozostałe and zero-figure sums retain all grosze. |
| AC19 | Satisfied | V today/yesterday/date header cases and existing other branches; H never-synced Iskra header. |
| AC24 | Satisfied | U state precedence and healthy recovery; H/W red failure/limit/dead states, never amber. |
| AC25 | Satisfied | U/W uncapped ordered problems and P7-only stored error code; H three banks on Połączenia despite Home's cap. |
| AC26 | Satisfied | U BANKI precedence; W real overflowing text has a two-line clipping box while its unclamped clone needs more than two lines. |
| AC27 | Satisfied | U card-balance worked case; H at 07:30 exact balance title/detail and muted debt-row note. |
| AC28 | Satisfied | U partial-page case; H 07:30 exact second-failure title/detail. |
| AC29 | Satisfied | U dead failure/limit omit next attempt and use check tier; U/H dead P6 retains act sentence and working renewal link. |
| AC30 | Satisfied | H/W active P6 shows renewal box despite far-away consent date. |
| AC32 | Satisfied | U actual four access rows; H 20:30 exact „jutro o 13:00” limit detail. |
| AC33 | Satisfied | U/H never-synced Iskra act case and header. |
| AC34 | Satisfied | U nonbreaking text; H/W sentence geometry at 320/390/430 px, whole short tier sentences while surrounding detail wraps. |

AC20–23/push delivery is outside this verification. This is not /pm-cpo's frame approval, a ship-check stamp, or approval to deploy.

## Adversarial checks

- **No figure, prior successful empty call:** fails F1 through both pure view and real loader. **No figure, unknown arrival:** passes (dash, no note).
- **61 runs, success only in run 61:** passes stored-date fallback, title without run moment, unchanged debt amount/sum, uploaded Sosna excluded from evaluation.
- **Reference date differs from fetched date:** stored reference date wins. **No reference date:** a fetched instant at 22:30 UTC resolves to the next Warsaw day. **Zero balance:** a stored zero gets a dated note, not mistaken for absence.
- **Several old balances mixed with a known run arrival:** summed row chooses the oldest date, including reversed source order. **Pozostałe:** oldest note survives folding and every figure counts.
- Existing round-1 adversarial fixtures pass: newer running run ignored; recovery clears; ambiguous account labels; stored partial page not a completed chain; P7 wins over P2; expired/superseded connection fallback; dead schedule plus P6 plus other failing banks; Home cap does not cap Połączenia; long BANKI title actually overflows.
- Event probes cover act/non-act, repeated fresh props, mixed failure/limit, empty/consent-only input, disappearance/reappearance, fallback/dead schedule, unapproved kinds and private extra properties. Only approved screen/kind fields leave the hook/sanitizer seam. No live PostHog claim is made.

## Mutation audit

[`sync-errors-SE2-r2-mutations.py`](sync-errors-SE2-r2-mutations.py) copies application/shared code and the two pure test files to `/tmp`, never mutating repository implementation. It first proves a green baseline for the ten selected date/event cases; the known F1 cases are not selected. Every mutation then produces **assertion failures**, not setup or import errors. Complete per-mutation logs are in [`sync-errors-SE2-r2-evidence/`](sync-errors-SE2-r2-evidence/).

| Mutation | Catching test(s) |
|---|---|
| Remove old-balance dated fallback | stored-reference/Warsaw/zero, summed bank, Pozostałe |
| Ignore the stored reference date | stored-reference, summed bank, Pozostałe |
| Drop failure event | ordinary and act failure, mixed banners, reappearance |
| Drop limit event | limit/mixed banners |
| Exempt act-tier failure from telemetry | act failure |
| Send new kind for stale/schedule | both original `sync_stale` cases |
| Remove new catalogue kinds | real sanitizer assertion and exact approved-kind cases |

Verbatim mutation output:

```text
baseline PASS (selected pure cases; known no-figure failures not selected)
remove-old-date CAUGHT (assertion failure)
ignore-reference-date CAUGHT (assertion failure)
drop-failure-event CAUGHT (assertion failure)
drop-limit-event CAUGHT (assertion failure)
act-not-error CAUGHT (assertion failure)
stale-new-kind CAUGHT (assertion failure)
catalogue-old-kinds CAUGHT (assertion failure)
Copy: /tmp/finhub-se2-r2-mutations-vhxfrfxl
```

## Commands and real output

Complete unchanged stdout/stderr is retained in the evidence directory. Excerpts below are copied verbatim. No assertion or timeout was changed to obtain a pass.

### Full Vitest (required single full run)

Command: `npm test`. [Full output](sync-errors-SE2-r2-evidence/full-vitest.log).

```text
 FAIL  tests/health/sync-errors-SE2.test.ts > SE2 local rows → screens > AC17 round 2: a successful empty balance response followed by failure still has no stored figure or note
AssertionError: expected { …(7) } to match object { amount: '—', note: null }
(5 matching properties omitted from actual)

- Expected
+ Received

  {
    "amount": "—",
-   "note": null,
+   "note": "stan z wczoraj 20:00",
  }

 ❯ tests/health/sync-errors-SE2.test.ts:154:42
    152|     await screenRun(sql, prev, [screenOutcome(m)]);
    153|     await screenRun(sql, current, [screenOutcome(m, [partFailure(m, 0)…
    154|     expect((await cards())[0]!.lines[0]).toMatchObject({ amount: '—', …
       |                                          ^
    155|   });
    156|   it('AC16: act, then oldest (never arrived first), then consent; Home…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/home/home-view.test.ts > SE2 round 2 AC17–18 out-of-window balances > no stored figure is a dash without a note (arrival 1793905200000)
AssertionError: expected Object{ id: 'a', …(6) } to match object { amount: '—', note: null }
(5 matching properties omitted from actual)

- Expected
+ Received

  {
    "amount": "—",
-   "note": null,
+   "note": "stan z wczoraj 20:00",
  }

 ❯ tests/home/home-view.test.ts:504:27
    502|     const a = {...dated('a','a',100,'2026-10-03'),balances:[]};
    503|     const card = buildBalanceCards([active('a','Invented A',null)],[a]…
    504|     expect(card.lines[0]).toMatchObject({amount:'—',note:null});
       |                           ^
    505|     expect(card.sums).toEqual(['—']);
    506|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  2 failed | 422 passed (424)
      Tests  2 failed | 7312 passed | 1 expected fail | 1 skipped (7316)
   Start at  14:49:27
   Duration  696.98s (transform 3.14s, setup 0ms, import 12.34s, tests 659.07s, environment 17ms)

```

### Targeted rerun

Command: `npm test -- tests/import-history/import-categories.test.ts tests/health tests/home tests/speed-114 tests/usage`. [Full output](sync-errors-SE2-r2-evidence/recheck.log).

```text
 Test Files  2 failed | 26 passed (28)
      Tests  2 failed | 1152 passed (1154)
   Start at  15:01:15
   Duration  22.72s (transform 751ms, setup 0ms, import 1.32s, tests 19.73s, environment 1ms)

```

The initial targeted run, before adding the real-loader reproduction, also found F1 in the pure test: [output](sync-errors-SE2-r2-evidence/targeted.log), 1 failed / 1141 passed. Both final reruns above include both F1 assertions. Round 1’s unrelated import-categories timeout did not recur.

### Typecheck and lint

Commands: `npm run typecheck`, `npm run lint`. [Typecheck output](sync-errors-SE2-r2-evidence/typecheck.log), [lint output](sync-errors-SE2-r2-evidence/lint.log).

```text
> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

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

The first typecheck exposed my new heterogeneous `Map` fixture’s overly narrow inferred type; I annotated the fixture with the existing `BalanceNote` type, without changing expectations. The repeat above is green, independently confirming /cto’s typecheck claim. The three lint warnings are outside this round’s changed files.

### Production-build WebKit regression

Command: `npx playwright test home.spec.ts wiecej.spec.ts --output tests/health/sync-errors-SE2-r2-evidence/browser-artifacts`. [Full output](sync-errors-SE2-r2-evidence/browser-regression.log).

```text
  5 skipped
  60 passed (1.7m)
```

Three skips are existing no-VAPID push cases; two are the opt-in exact-clock cases exercised separately below. No acceptance case is passed on a skip.

### Exact frame-clock reruns

Commands (with the computed environment values recorded below):

- `npx playwright test --config tests/e2e/sync-screens.playwright.config.ts --output tests/health/sync-errors-SE2-r2-evidence/browser-0730-artifacts`
- `npx playwright test --config tests/e2e/sync-screens.playwright.config.ts --output tests/health/sync-errors-SE2-r2-evidence/browser-2030-artifacts`

`FINHUB_SE2_SCREEN_NOW` was computed with Python `datetime.now(ZoneInfo("Europe/Warsaw"))`: today's calendar date at 07:30, then yesterday's at 20:30, both with the zone's actual offset. A past evening avoids advancing the app clock past local auth. No test or fixture date was hard-coded for the browser run. The opt-in config builds and runs the production application, pinning only the server's Date.

07:30 ([full output](sync-errors-SE2-r2-evidence/browser-0730.log)):

```text
FINHUB_SE2_SCREEN_NOW=2026-11-06T07:30:00+01:00
  1 skipped
  4 passed (34.6s)
```

20:30 ([full output](sync-errors-SE2-r2-evidence/browser-2030.log)):

```text
FINHUB_SE2_SCREEN_NOW=2026-11-05T20:30:00+01:00
  1 skipped
  4 passed (34.5s)
```

Each clock skips only the other clock's exact-string case; together all five SE2 browser tests execute. All 60 ordinary browser regressions and both exact-clock runs passed.

## Independent measurements and cleanup

- Independently confirmed /cto's green typecheck; output above. Lint also passes with only the three existing warnings shown.
- Re-ran the actual fetch-tracing assertions in `tests/speed-114/rounds.test.ts`: Home reads connections once, runs with `limit=60`, accesses with a 48-hour lower bound, all in round 1; its two accounts reads remain distinct. Home remains three data rounds, Więcej two. The real 61-run fixture separately exercises the bounded-arrival fallback rather than trusting a constant.
- Vitest cases snapshot/restore public tables after each test and explicitly delete invented users/memberships. Browser cases restore their shared fixture in `finally`; global teardown resets the **local** database by replaying migrations. No production state was touched.

Final count-only local SQL, with `ON_ERROR_STOP=1` ([verbatim output](sync-errors-SE2-r2-evidence/cleanup.log)):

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

## Unrequested work and limitations

No unrequested implementation additions found: `433f223` changes only the four named files for the dated-note fallback and two new telemetry kinds. Pre-existing untracked `.ai/` material was not changed by this verifier (another session committed the SE3 brief during the run). Round-1 evidence/verdicts remain intact. Generated passing-browser artifact directories (including unrelated existing tests’ screenshots) were removed; complete text logs remain. New tests, the mutation runner, this report and evidence are all under `tests/`; no dependencies were added, no application code repaired, and no commits made.

No live PostHog, push-delivery, production-data or /pm-cpo frame-approval claim is made. The finding is supported by a real local loader reproduction, not only by a mocked/pure input. Database and browser checks were serial; only the network-free mutation tests, typecheck and lint ran while full Vitest was active.

Does this step meet its criteria? No.
