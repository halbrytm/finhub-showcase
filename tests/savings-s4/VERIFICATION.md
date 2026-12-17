# #163 Savings S4 — independent verification

Scope: `392a133` (implementation merge), checkout `197ac0b` (brief only). Only `tests/` changed.
No commits, dependencies, production access, bank calls or private data paths. Fixtures are invented.

## Finding

**Usage events do not satisfy the approved contract.** `window_panned` has the correct `screen`,
`action` and end-month `months_back` bucket, and fires once per moving swipe. But after a direct
reload it lacks `scrolled_before`, `ms_since_ready` and `tap_zone`, required on every action event
by `.ai/design/usage-events.md` §0. The listener in `src/lib/usage/actions.ts` captures clicks only;
the new pan handlers call `trackAction` on pointer release before any click context exists (and
suppress the following click). After a previous click this mechanism can reuse that click's context.
A second test reproduces the missing context with trusted Chrome/CDP touch input, not synthetic
PointerEvents. No implementation repair was made. Both failing browser tests remain.

## Criterion verdicts

Test references below are exact test names/prefixes in `tests/savings-s4/history.test.ts` (V),
`tests/e2e/savings.spec.ts` (E), and existing `tests/savings-s1/{loader,round3-loader}.test.ts` (L).

| Criterion | Verdict | Evidence |
|---|---|---|
| AC12a | satisfied | V `pans six back…`, `clamps at today…`; E `S4 AC12a/b/13…`, `S4 AC12a/b: each swipe moves at most 12 months…`, `S4 trusted phone touch…` |
| AC12b | satisfied | V `pans six back…`, `selection takes precedence…`; E `S4 AC12a/b…` and today action on both screens |
| AC12c | satisfied | V `stan ignores arbitrarily large off-window balances/changes`, same for `zmiana`, including position charts |
| AC12d | satisfied | V `marks only an actual December followed by January…`; E `S4 AC12d: year line sits between Dec/Jan…` measures actual settled geometry in both modes, both screens, default and panned |
| AC13 | satisfied | E `S4 AC12a/b/13…` exercises the two distinct clear paths on both screens |
| AC17 | satisfied | E `S4 AC17: both Back paths…` changes detail mode, month and window before returning; original URL and visual state must survive |
| AC22e | satisfied | E `S4 AC22e/AC23…`: real running snap/return animations, transform only, 150–300 ms, both screens |
| AC23 | satisfied for S4 changes | E `S4 AC22e/AC23…` verifies zero duration/no running pan animation; existing AC23 tests cover selection, clear and mode transitions on both screens |
| §7 whole-history loader | satisfied | L real PostgREST reads, 37-/58-month histories, >1000 rows on both sides of the old read boundary, union uniqueness, unchanged set-based request count; older-upload mismatch still detected |
| §8 ≤12 months | satisfied | V `0/1/11/12 months of history…`, thirteen-month boundary; E `S4 §8: twelve months or fewer…` |
| §4.2 year rule | satisfied | V `names an older year's month…` checks header, list, numbers, interest and detail row labels; screenshots include prior-year selection in both modes |
| §4.2 Stan rolling change | satisfied | V `Stan uses twelve changes ENDING…` and `less than twelve months uses the first month…` assert independently calculated amounts/percentages and the non-retired label |
| §4.3 whole month list | satisfied | V `detail rows cover every month with a balance…`; expanded browser list rewritten to 14 real fixture months, newest first with first seven retained |
| Usage-event additions + §0 properties | **not satisfied** | `tests/e2e/usage-events.spec.ts`: `Savings S4 usage…` and `Savings S4 usage trusted touch…` fail on absent ergonomics properties; exact action/bucket/count assertions pass before those failures |

## Changed superseded tests (each justified by the amended spec)

- `savings-s1/loader.test.ts`, old line 155: include the 2024 transaction, 1106 distinct rows,
  not 1105. It is no longer read just as an oldest-date sentinel (§7).
- Same file, old `rowsFrom`/12-month input assertions: Jan 2023 / 37 months, from first manual data
  in Oct 2023. Assert oldest account row appears exactly once and no earlier rows remain in that seed.
- Same file, old line 205 and downstream numeric indices: retain every original numeric assertion on
  the last 12 cells of the longer series; do not replace expected figures with implementation output.
- Same file, old line 271: `loadSavings` history count derives from today's Warsaw month and the known
  fixture origin, rather than always 12.
- `savings-s1/round3-loader.test.ts`, old line 121: Jan 2022 / 58 months. All 1004 rows belong to full
  history, none to `earlierRows`; exactly one copy crosses the old Jan 2025 read split.
- Same file, old line 142: original 12 latest expected balances are unchanged, asserted on the tail;
  old-upload consistency and paged request-count tests retained.
- `savings-s2/screen.test.ts`, old line 625: age 12 is approved bucket `12+`, not null.
- `e2e/savings.spec.ts`, old line 242: expand to 14 fixture months, not an artificial 12-row cap.
- `usage/contract.ts`: independent specification transcription gains `window_panned`, `window_today`,
  and `12+`; catalogue/sanitizer tests exercise the updated contract.
- `e2e/_support/seed.ts`: optional history length, default unchanged at 14. New screenshots use 20;
  swipe-bound tests use 34 to distinguish a 12-month swipe limit from the history bound.
- New real-loader adversarial test is in `savings-s4/loader.test.ts`, so `npm test -- savings-s4` selects it.
- New S4 tests are under `tests/savings-s4/` and in existing savings/usage/screenshot e2e files.

Initial S4 browser harness corrections (not implementation fixes): do not wait for a numbers line
that §4.3 intentionally omits in Stan detail; wait for the snap animation to finish before measuring
the line against static hit targets. The actual geometry expectations were retained unchanged. The additional loader fixture initially omitted
the schema-required account number and display name; corrected only those fixture fields, retaining
its history-bound and exclusion assertions, then moved it to the S4 filter with an independent seed.

## Adversarial coverage

- Empty, 1-, 11-, 12- and 13-month histories; future-only entries; archived month's invalid entry;
  a non-savings item and an account with no upload cannot extend history.
- 37- and 58-month live-loader histories, >1000 transactions, old/window exact boundary, duplicate
  detection, all uploads reaching consistency checks, unauthorized/aal1 sessions still empty.
- Swipe far beyond either bound, >12-month drag, offscreen selected month, compatibility click,
  selected-tap versus explicit clear, selection taking precedence over today, mode+selection+window
  through both Back paths after detail interactions.
- Trusted Chrome touch input on a 393×852 mobile viewport: horizontal drag, 5 px tap movement and
  actual page scroll from a vertical drag. WebKit phone viewport covers rendering/navigation/motion.
  No claim of testing physical iOS hardware.
- Huge off-window outliers do not alter visible scales; previous-year labels; rolling-12 calculations
  independently computed (e.g. 1200 / 1900 -> +63% versus 1200 / 3100 -> +39%).
- Reduced motion checked for both release-snap and today on both screens.
- Analytics use an invented PostHog key; every `/ingest/**` request is fulfilled locally and requests
  to PostHog domains are blocked. No real analytics or account payload was sent externally.

## Frames and screenshots

Read the export's values, not a picture: O2e `T640IH`, notes `hgeqj`/`PRoXG`, and exported year-marker
nodes. The requested O2e range is May 2025–April 2026; marker line 1 px, muted ink at opacity .45,
120 px plot on O2/O2b/O2e and 100 px on O3/O3b; 11 px year row below month labels.
The conditional placement checks pass (line between bars, years outside plot).

Frame deviations, read directly from the export:

| Frames / marker node | Export plot-line height | Current implementation |
|---|---:|---:|
| O2/O2b/O2e (`X32XY`, `wqgSV`, `N7qGs7`) | 120 px | 120 px |
| O3/O3b (`wxsr9`, `lHwhZ`) | 100 px | 100 px |
| O2c/O2d (`zLvcE`, `LXB1w`) | 116 px | 120 px |
| O3c/O3d (`Mz6Vr`, `s5nRD`) | 110 px | 100 px |

The new lines follow the existing screen plot heights. `git show b40a8a1:…` confirms those same
120/100 constants before S4; this is inherited plot geometry, not a new plot-sizing regression.
It is nevertheless a frame variance for /pm-cpo to judge, not silently counted as pixel fidelity.
Fixture totals/changes/interest differ from the independent frame mock values because they are
computed from the invented 20-month seed; that is not treated as a product defect.

Production-build screenshots, all inspected, under `/tmp/savings-s4-shots/`:

- `S4-O2e-T640IH-panned-six-months.png`
- `S4-O2-default-year-marker-stan.png`
- `S4-O2-default-year-marker-zmiana.png`
- `S4-O3b-default-year-marker-stan.png`
- `S4-O3b-default-year-marker-zmiana.png`
- `S4-O2-previous-year-selected-stan.png`
- `S4-O2-previous-year-selected-zmiana.png`
- `S4-O3b-month-rows-across-year.png`

Extra, unrequested display: `S4-extra-single-year-window.png` shows January–December 2025 with
“2025” at **both** edges and a clipped year-boundary line at the right. The strip draws neighbouring
history markers even when the visible window contains no December→January pair (`chart.ts`, the
`boundaries.map` block); their text leaks inside the clip. No corresponding frame asks for this.
This is reported separately, not called an AC12d failure: that criterion's antecedent is false in
this state. Aside from this extra display, no unrelated feature, schema change or dependency appeared
in the implementation diff.

Full-page screenshots include the fixed tab bar at the viewport fold; this is a capture artifact,
not a claim that rows under it cannot be reached by scrolling.

## Mutations

`tests/savings-s4/mutate.py` applies and restores each mutation on `/tmp/savings-s4-mutation/`, never
on repository implementation. Logs: `/tmp/savings-s4-mutation-logs/`. Nonzero build exits are not
counted as catches: a real assertion failure is required. The first UI attempts were infrastructure
failures (Turbopack refuses an out-of-root `node_modules` symlink), so installed dependencies were
copied, not installed or changed, before rerunning with the normal bundler.

| Criterion | Mutation | Test that catches it |
|---|---|---|
| AC12a | ignore the requested window delta | `pans six back…` |
| AC12b | always return the default section title | `pans six back…` |
| AC12c | return the same 12 bars, but calculate scale from every history bar | both `…ignores arbitrarily large off-window balances/changes` tests |
| AC12d | name the boundary's left year 1999 | `marks only an actual December…` |
| §7 | actual loader uses the default 12-month range again | real PostgREST `reads every uploaded account…`, expected 1106 rows, got 1105 |
| §8 | classify a 12-month history as pannable | `0/1/11/12 months of history: twelve bars and no pan` (classifier mutation; browser no-op separately checked) |
| Year rule | omit the year suffix | `names an older year's month…` |
| Rolling change | anchor the statistic at today rather than shown month | `Stan uses twelve changes ENDING…` |
| §4.3 | cap detail rows at 12 | `detail rows cover every month…` |
| Usage bucket | reject age ≥12 instead of `12+` | `usage bucket boundaries…` |

Verbatim mutation-run output:

```text
AC12a: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/AC12a.log
AC12b: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/AC12b.log
AC12c: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/AC12c.log
AC12d: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/AC12d.log
section7: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/section7.log
section8: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/section8.log
year-rule: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/year-rule.log
rolling-12: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/rolling-12.log
detail-history: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/detail-history.log
usage-bucket: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/usage-bucket.log
```

All 16 mutation probes were caught by real assertion failures. The browser mutations were run
separately, each with a fresh production build and database cleanup:

| Criterion | Mutation | Catch |
|---|---|---|
| AC13 | selected-bar tap also resets the window | `S4 AC12a/b/13…`, visible months no longer equal the saved window |
| AC17 | detail Back link omits the originating window | `S4 AC17…`, expected URL includes `&okno=2026-04`, received URL omits it |
| AC22e | snap duration 0 instead of the permitted range | `S4 AC22e/AC23…`, expected >=150 ms, received 0 |
| AC23 | remove pan from the reduced-motion duration override | `S4 AC22e/AC23…`, expected 0 ms, received 250 |

Verbatim UI mutation output:

```text
AC13: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/AC13.log
AC17: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/AC17.log
AC22e: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/AC22e.log
AC23: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/AC23.log
```

`diff -qr` confirmed repository `src/` and `_shared/` equal the restored copy after the mutations.
Repository implementation was never mutated. A dependency copy was used solely for the disposable
build, not added to the project.

Two additional probes ensure the evidence is not limited to a helper's returned metadata:

| Criterion | Behavioural mutation | Catch |
|---|---|---|
| AC12d | put the left year at plot top instead of under labels | `S4 AC12d…` fails the actual DOM year-row placement assertion |
| §8 | change the real window-size constant from 12 to 11 | `…months of history: twelve bars and no pan` rejects the 11-month windows |

```text
section8-window: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/section8-window.log
AC12d-layout: exit=1; assertion caught=True; log=/tmp/savings-s4-mutation-logs/AC12d-layout.log
```

The earlier AC12d wrong-year and §8 `canPan` classifier probes remain reported as supplemental
unit-contract probes, not the sole proof that the rendered behaviour can be broken and detected.

## Verbatim validation output

### S4-only Vitest filter (includes real loader)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run savings-s4


 RUN  v4.1.12 /path/to/finhub


 Test Files  2 passed (2)
      Tests  21 passed (21)
   Start at  22:54:43
   Duration  1.28s (transform 96ms, setup 0ms, import 183ms, tests 974ms, environment 0ms)
```

### Complete e2e run

Command: `npx playwright test`. No implementation or failing category test was changed. The
unrelated category-scroll test failed with 321 expected / 627 observed; it passed when rerun
unchanged in the focused command below. The full run remains reported as failed, not rounded up.
The known push afterAll timeout did not occur in the first full Vitest run.

```text
  ✓  239 [webkit-iphone] › tests/e2e/wiecej.spec.ts:597:3 › Powiadomienia › N1b/AC5: a stored subscription shows „Powiadomienia włączone na tym telefonie”; „Wyłącz na tym telefonie” deletes the row and unsubscribes, asking nothing (429ms)
  ✓  240 [webkit-iphone] › tests/e2e/wiecej.spec.ts:613:3 › Powiadomienia › AC5b: a browser subscription with no stored row (the sender deleted it) is not „on” (257ms)
  -  241 [webkit-iphone] › tests/e2e/wiecej.spec.ts:619:3 › Powiadomienia › AC1/AC2/AC3: permission not asked yet — „Włącz powiadomienia”; nothing asks on load or on return; the tap asks once, subscribes and stores this member's row
  -  242 [webkit-iphone] › tests/e2e/wiecej.spec.ts:638:3 › Powiadomienia › AC5b: permission granted, not subscribed — the button again; its tap subscribes with no new prompt
  -  243 [webkit-iphone] › tests/e2e/wiecej.spec.ts:652:3 › Powiadomienia › AC2/AC5c: a prompt answered „deny” stores nothing and shows the iOS Settings hint
  ✓  244 [webkit-iphone] › tests/e2e/wiecej.spec.ts:664:3 › Powiadomienia › no VAPID key: the button shows disabled with a not-available caption, and asks nothing (558ms)
  ✓  245 [webkit-iphone] › tests/e2e/wiecej.spec.ts:677:3 › Powiadomienia › §4.1 the member's kinds: a switch, the mode sheet and the threshold sheet show the change and keep it after a reload (950ms)


  1) [webkit-iphone] › tests/e2e/category-picker.spec.ts:162:1 › K-AC1/K-AC2/K-AC5: the category screen hides the shell, starts unfocused, and restores the list's scroll on back and on a pick; the account sheet pins the page 

    Error: expect(received).toBe(expected) // Object.is equality

    Expected: 321
    Received: 627

    Call Log:
    - Timeout 5000ms exceeded while waiting on the predicate

      178 |     }
      179 |     await expect(sheet).toHaveCount(0);
    > 180 |     await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(saved);
          |                                                                  ^
      181 |   }
      182 |   // AC8 removes the unrelated account-choice sheet. Category-screen scroll-lock assertions
      183 |   // above remain; filters are now reached through their address, not a scroll-locked choice sheet.
        at /path/to/finhub/tests/e2e/category-picker.spec.ts:180:66

    Error Context: test-results/category-picker-K-AC1-K-AC-0bf64-account-sheet-pins-the-page-webkit-iphone/error-context.md

    Error Context: test-results/category-picker-K-AC1-K-AC-0bf64-account-sheet-pins-the-page-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/category-picker-K-AC1-K-AC-0bf64-account-sheet-pins-the-page-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/category-picker-K-AC1-K-AC-0bf64-account-sheet-pins-the-page-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/category-picker.spec.ts:162:1 › K-AC1/K-AC2/K-AC5: the category screen hides the shell, starts unfocused, and restores the list's scroll on back and on a pick; the account sheet pins the page 
  48 skipped
  196 passed (7.0m)
```

### Focused browser recheck (all seven S4 checks plus unchanged category-scroll test)

```text
(node:90842) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  1 [webkit-iphone] › tests/e2e/category-picker.spec.ts:162:1 › K-AC1/K-AC2/K-AC5: the category screen hides the shell, starts unfocused, and restores the list's scroll on back and on a pick; the account sheet pins the page (1.8s)
  ✓  2 [webkit-iphone] › tests/e2e/savings.spec.ts:523:3 › S4 whole history › S4 AC12a/b/13: pan changes only the chart; selection is kept even offscreen; selected tap keeps window, × restores today (3.5s)
  ✓  3 [webkit-iphone] › tests/e2e/savings.spec.ts:565:3 › S4 whole history › S4 AC12a/b: each swipe moves at most 12 months and clamps both ends; today action returns the window (1.1s)
  ✓  4 [webkit-iphone] › tests/e2e/savings.spec.ts:581:3 › S4 whole history › S4 AC17: both Back paths keep the originating window, mode and selection after detail interactions (2.4s)
  ✓  5 [webkit-iphone] › tests/e2e/savings.spec.ts:606:3 › S4 whole history › S4 AC12d: year line sits between Dec/Jan, labels below months outside plot, both modes on both screens (2.5s)
  ✓  6 [webkit-iphone] › tests/e2e/savings.spec.ts:637:3 › S4 whole history › S4 AC22e/AC23: swipe snap and today use only transform, 150–300 ms; reduced motion is immediate on both screens (2.9s)
  ✓  7 [webkit-iphone] › tests/e2e/savings.spec.ts:675:3 › S4 whole history › S4 trusted phone touch: horizontal pans without a click-selection, sub-8 px selects, vertical scrolls the page (3.5s)
  ✓  8 [webkit-iphone] › tests/e2e/savings.spec.ts:710:1 › S4 §8: twelve months or fewer retain twelve bars and disable panning on both screens (742ms)

  8 passed (52.1s)
```

### Usage failure with trusted input

Command: `npx playwright test -c tests/e2e/usage.playwright.config.ts --grep 'Savings S4 usage'`.
All event counts, end-month buckets and both-screen properties passed before the missing-ergonomics
assertions failed. The relevant verbatim assertion excerpt is:

```text
    Error: §0: first trusted swipe must have fresh action context, not a previous click

    expect(received).toHaveProperty(path, value)

    Expected path: "scrolled_before"
    Received path: []

    Expected value: "0"
```

Verbatim tail:

```text

  2 failed
    [webkit-iphone] › tests/e2e/usage-events.spec.ts:1297:1 › Savings S4 usage: one window_panned per moving swipe, end-month bucket including 12+, window_today; both screens 
    [webkit-iphone] › tests/e2e/usage-events.spec.ts:1337:1 › Savings S4 usage trusted touch: first pan after reload carries every required action property 
```

### Production screenshots

Command: `FINHUB_SHOT_DIR=/tmp/savings-s4-shots npx playwright test tests/e2e/screens.shots.spec.ts --grep 'fidelity shots S4'`.

```text
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  1 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:578:1 › fidelity shots S4: O2e, year markers and older-year labels on both screens (3.8s)

  1 passed (35.4s)
```


### Final `npm run check`

Typecheck and lint completed; lint emitted only the two existing unused-variable warnings in
`tests/push-p4/decide.test.ts` and `tests/split-s2/figures.test.ts`. The full command is **not green**:
three unchanged `push-p4/function.test.ts` cases failed. None of the Savings tests failed.

Verbatim tail:

```text
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/push-p4/function.test.ts > switched on: (b), (c) once and only once, even from two concurrent checks > the pushes are valid, decryptable, titled FinHub, carry their kind, TTL 24 h
AssertionError: expected [ …(4) ] to include 'Kopia zapasowa: 10 dni bez kopii'
 ❯ tests/push-p4/function.test.ts:268:20
    266|     expect(bodies).toContain("Lazur: dane nieaktualne od 20 godz.");
    267|     expect(bodies).toContain("Synchronizacja nie działa od 20 godz.");
    268|     expect(bodies).toContain("Kopia zapasowa: 10 dni bez kopii");
       |                    ^
    269|     expect(bodies.some((x) => /^Zgoda Lazur wygasa za 10 dni \(\d\d\.\…
    270|     for (const r of received.filter((x) => x.path.startsWith("/ok/")))…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯

 FAIL  tests/push-p4/function.test.ts > AC21 again, with a new occurrence waiting > switch off → a new backup occurrence is neither claimed nor sent; switched on → sent once
AssertionError: expected [] to have a length of 2 but got +0

- Expected
+ Received

- 2
+ 0

 ❯ tests/push-p4/function.test.ts:369:75
    367|     await switchTo(true);
    368|     await check(false);
    369|     expect((await sent()).filter((r) => r.occurrence_key === backup!.i…
       |                                                                           ^
    370|     await switchTo(false);
    371|   }, 30_000);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯

 FAIL  tests/push-p4/function.test.ts > 200 after the gates whatever happens > a subscription whose keys cannot be used does not break the check or the other device
AssertionError: expected 4 to be 5 // Object.is equality

- Expected
+ Received

- 5
+ 4

 ❯ tests/push-p4/function.test.ts:385:64
    383|     const r = await call('{"evening":false}');
    384|     expect(r.status).toBe(200);
    385|     expect(received.filter((x) => x.path === "/ok/a1").length).toBe(be…
       |                                                                ^
    386|     await switchTo(false);
    387|   }, 30_000);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯


 Test Files  1 failed | 304 passed (305)
      Tests  3 failed | 5359 passed | 1 skipped (5363)
   Start at  22:58:59
   Duration  487.44s (transform 2.24s, setup 0ms, import 8.16s, tests 459.43s, environment 12ms)

```

The unchanged push cases fail alone too; this is not labelled a random flake. Focused command:
`npm test -- push-p4/function.test.ts savings-s4`. The two S4 files pass (21 tests); the three failures
are in the push file:

```text

 Test Files  1 failed | 2 passed (3)
      Tests  3 failed | 32 passed (35)
   Start at  23:07:53
   Duration  2.37s (transform 116ms, setup 0ms, import 222ms, tests 1.93s, environment 0ms)

```

Independent diagnosis, not a supplied claim: the push fixtures (`function.test.ts:165–166`,
`:360–361`, `:379–380`) subtract whole 24-hour periods. `backupAgeDays` uses **Warsaw calendar days**
(`_shared/health/labels.ts:327–329`); the push condition is strictly `days > 8`
(`_shared/notify/decide.ts:695–700`). Across today's end of DST, at 23:07 CET the “10 days” fixture
is nine calendar days old (wrong expected text), and the “9 days” fixtures are eight (no backup
push is due). An explicit dependency-free Node replay produced:

```text
{"now":"2026-10-25T21:35:00.000Z","elapsed24hDays":10,"warsawCalendarDays":10,"sendsBackup":true}
{"now":"2026-10-25T21:35:00.000Z","elapsed24hDays":9,"warsawCalendarDays":9,"sendsBackup":true}
{"now":"2026-10-25T22:07:00.000Z","elapsed24hDays":10,"warsawCalendarDays":9,"sendsBackup":true}
{"now":"2026-10-25T22:07:00.000Z","elapsed24hDays":9,"warsawCalendarDays":8,"sendsBackup":false}
```

Those unrelated tests and implementation were not changed. The first full run (before 23:00 local)
had passed these push cases; its sole failure was my no-upload account fixture's missing required
account fields, corrected without changing assertions (then moved to the step's own filter).

### Independently reproduced superseded baseline

Before rewriting the named old expectations, `npm test -- savings-s1 savings-s2` ended:

```text

 Test Files  3 failed | 2 passed (5)
      Tests  6 failed | 111 passed (117)
   Start at  22:27:36
   Duration  3.23s (transform 119ms, setup 0ms, import 285ms, tests 2.65s, environment 0ms)

```

### Cleanup and final state

Vitest loader tests restore a public-table snapshot and delete invented auth users. E2e teardown
replays local migrations. After the final full check, an explicit `npm run db:reset` succeeded;
the final layout mutation's e2e teardown replayed them again. The local owner SQL count below was
run with `-v ON_ERROR_STOP=1` after the final run. Seed catalogue/configuration rows remain as the
migrations define them; no test household records/users remain in the checked tables.

```text
 transactions | accounts | connections | manual_balances | uploads | activity_log | members | test_users 
--------------+----------+-------------+-----------------+---------+--------------+---------+------------
            0 |        0 |           0 |               0 |       0 |            0 |       0 |          0
(1 row)
```

`git diff --check` passes. `git status --short` shows changes under `tests/` only. Implementation
`src/` and `_shared/` compare equal to the restored mutation copy. No commits, dependency additions,
production changes, real bank API calls or private financial-data reads were made.

## Conclusion

The named chart/history/year criteria are satisfied. The approved usage contract is not satisfied;
the single-year window has an extra display not requested by a criterion/frame. Global validation
is separately non-green for the documented unchanged category-scroll and push-DST test failures.

Does this step meet its criteria? **No.**
