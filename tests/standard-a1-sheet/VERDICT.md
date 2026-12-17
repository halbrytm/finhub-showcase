# Standard adoption A.1 — Sheet verifier report

Scope: `d8cf9674` (implementation `9d8bcd53`), plus verifier changes under `tests/` only.
During this run another session advanced HEAD to `50b9df03` and edited `.ai/` documents/design. Comparison of `d8cf9674` to that HEAD for `src/`, `supabase/`, package.json and its lockfile is empty; AC10–AC16 did not change. Those unrelated edits were not made or reverted by this verifier.
Sources: AGENTS.md, the A.1 brief, adoption spec §5/§9, standard tokens, Sheet README and preview.
No implementation, schema, configuration, dependency or production change was made.

## Findings

1. **High — busy requests can lose their sheet after two rapid Escapes.** Reproduced on the busy demo and on the live unlock sheet with its real server action held in the browser. The sheet disappears before the held request is released. `sheet.tsx:89–95,110–116` routes the native close directly to `finish`, which does not check `busy`. A single Escape, or spaced Escapes, is not the same test as two rapid Escapes.
2. **High — becoming busy during an already-running exit still invokes `onClose`.** `lifecycle.test.ts` starts dismissal, advances 100 ms, supplies `busy=true`, and advances beyond the exit. Expected zero callbacks and an open sheet; received one callback. `sheet.tsx:74–77,89–103` updates the busy ref but neither cancels the pending exit nor guards its completion. This is the brief's explicitly named race, not a new requested feature. This assertion uses a hook/platform harness, not a real browser render.
3. **Medium — two rapid Escapes bypass the required exit duration.** The browser test observes DOM removal in 16 ms in two runs, against a lower bound of 330 ms for the required approximately 350 ms exit. Ordinary cancel, dim and single-Escape closes do wait for the exit.
4. **Medium — the demo never demonstrates ×.** All six demo states were opened; none has an × close button or an accessible close button. This is not a request to add × to ConfirmSheet: the brief explicitly requires demonstrating the primitive's separate × path.
5. **Additional focus findings in configured iPhone WebKit.** Focus starts inside, but after the first Tab `document.activeElement` is `body` while the modal/page lock remains. After an Escape close, the opener is not focused. The latter test explicitly asks for restoration to the trigger, which is stronger than merely proving the page ceases to be inert. These are browser observations, not a claim about the owner's physical iPhone.

The accepted wave-B exception (successful callers unmounting directly without an exit) was **not** counted as a failure.

## Per-criterion verdicts

| Criterion | Verdict | Evidence |
|---|---|---|
| AC10 | **satisfied** | Demo `AC10 dim fades…`: both computed animations equal duration-slow/500 ms and ease-enter; seeking time zero puts the sheet below the viewport and the dim at opacity 0; the completed dim is backdrop at opacity 1. |
| AC11 | **not satisfied** | Normal exit's duration/easing, downward travel, fade, continued presence and delayed removal pass, with motion events suppressed. The `AC14 adversarial Escape twice…` assertion instead observes removal before 330 ms. |
| AC2, sheet scope | **satisfied** | Demo `AC2/AC11 reduced motion…`: sheet and ::backdrop are both 0 s and close completes without motion events. Lifecycle reduced-motion test passes too. Independently checked, not accepted from /cto's measurement. |
| AC12 | **satisfied** | Demo `AC12 ground…` checks canvas, both radius-sheet corners, shadow-sheet, 16 px gutters, 40 × 4 handle at top 9 px in line/radius-xs, all four headline properties, and the card's one internal 1 px line divider. |
| AC13 | **not satisfied** | Ordinary dim/Escape/Anuluj/action completion pass; static error remains inside the open sheet. Rapid repeated Escape dismisses busy demo and live action; busy-during-exit unit assertion fails; × demo is absent. |
| AC14 | **satisfied** | Direct lifecycle callback counts are exactly one for repeated dim/Escape/mixed requests. Browser caller-event test counts UnlockSheet's actual `month_close` onClose effect, including a dim tap during the rise. Early removal from double Escape is attributed to AC11, not misreported as a duplicate callback. |
| AC15 | **satisfied for simulated viewport sizing** | Demo `AC15 simulated keyboard…`: visual viewport shrinks by 300 px; computed --sheet-bottom lifts the sheet, max-height is capped to 92% of the visual height, the field stays above the simulated keyboard, and the normal sizing returns. Physical iOS keyboard/panning could not be checked; that portion remains for the owner's phone, not certified here. |
| AC15, physical iOS keyboard | **not testable in this environment** | The owner’s phone is required; no device check is claimed. |
| AC16, demo variant | **satisfied** | All six demo states' fills and actual pressed computed colours checked: destructive warning-ink/warning-pressed, otherwise accent/accent-pressed. The busy state is also captured disabled, then enabled for its pressed check. |
| Full regression gate / npm run check | **not satisfied** | Full browser and Vitest runs were executed; the acceptance bugs remain failing. Detailed counts and original output are below and in the evidence files. |

## Adversarial coverage

- Dim twice during the 500 ms rise: closes, can reopen, no stuck dialog; exactly one callback in lifecycle test and one caller event in the browser.
- Escape twice quickly: closes prematurely; also defeats busy. Escape followed by dim: closes normally and once.
- Busy changing to true 100 ms into exit: fails, one callback instead of zero.
- Error state: visible inside the sheet and remains open.
- Unmount during close timer: no callback; mutation removing cleanup is caught.
- Focus: initial focus inside passes; Tab containment and trigger restoration fail in the configured WebKit project, with the qualification above.
- Reduced motion and suppression of animation/transition events: end state still reached.

## Test maintenance, not weakened expectations

- Existing `wiecej.spec.ts` assertions are all retained. Added waits for dialog removal after Anuluj, and stable geometry before coordinate-based taps. The multi-row category test needs 60 s instead of 30 s (it took 46.2 s on its passing recheck) because it intentionally exercises many 500/350 ms sheet lifecycles. The first full run failed four old timing assumptions; the next full run passed the manual archive/delete/replace tests but the category loop exhausted 30 s. It was then rechecked separately with the lifecycle-appropriate timeout.
- Existing iOS font-size guard did not understand `t-field`, so the full Vitest run falsely rejected the demo field. It now reads actual @utility font-size declarations, still requires a size >=16, and additionally checks that t-field=16, t-body=14 and an unknown utility is not accepted. The targeted recheck passes this guard; the busy-race assertion remains failing.
- Verifier-test calibration corrected a raw shadow-vs-Tailwind transparent-layer serialization mismatch, inspected the actual internal divider independently of which adjacent row owns the border, and scoped the error alert to the sheet rather than Next's separate route announcer. No implementation defect's assertion was removed or relaxed.
- No dependency added. Reserved shots, Expand and swipe files were not edited.

## Mutation checks

`node tests/standard-a1-sheet/mutations.mjs` creates and deletes a copy outside the repository. Each selected assertion first passed unchanged, then failed on its mutation; the real implementation was never edited.

| Mutation | Caught by |
|---|---|
| Exit wait forced to 0 | AC11 deferred-callback test |
| Busy dismissal guard removed | AC13 busy-refusal test |
| Closing/finished deduplication removed | All three AC14 exactly-one-callback cases |
| Timer cleanup removed | Unmount-during-exit test |

See `evidence/mutations.log` for the verbatim baseline and mutant results.

## Scope, screenshots and cleanup

- No unrequested implementation work found in the A.1 diff. The separate committed A.3 work was not attributed to this task.
- Demo screenshots of all six states were generated and inspected from the production build. A live busy unlock screenshot was also generated and inspected. Artifacts: `/tmp/finhub-a1-demo-final-results/` and `/tmp/finhub-a1-default-results/`. These are evidence of observation, not /pm-cpo's required visual approval.
- No physical iOS keyboard check or /pm-cpo approval was performed.
- Database started with zero auth users and bank connections. Browser suites use invented fixtures and run the existing global teardown, replaying local migrations even after failures. The added live tests restore their changed month in `finally`; no held action is sent to the server. Final counts are recorded in `evidence/db-clean.log`. No production or real bank data was read or changed.

## Commands and real output

The files under `evidence/` preserve command output verbatim; selected summaries are appended below. The full `npm run check` ran once (all Vitest), and the full default Playwright suite ran twice. No green whole-suite result is claimed after targeted test maintenance.

### Final independently run validation

`npm run typecheck` (exit 0):

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

`npm run lint` (exit 0, three existing warnings, not warning-free):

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

### Full Vitest run through `npm run check` (exit 1)

Full output: [evidence/check.log](evidence/check.log). The original font-guard failure is included, not hidden; its targeted recheck below resolves that test incompatibility without changing the field or its >=16 px requirement.

```text
 FAIL  tests/ios-zoom/fields.test.ts > every field is at least 16 px on the phone, so focusing it does not zoom an iPhone > src/app/(auth)/login/standard/sheet/page.tsx:186 <input type="text">
AssertionError: the field sets no font size of its own: expected [] to not have a length of +0
 ❯ tests/ios-zoom/fields.test.ts:103:67
    101|       const base = list!.filter((token) => !token.includes(":")).map(p…
    102|       const sizes = (coarse.some((size) => size !== null) ? coarse : b…
    103|       expect(sizes, "the field sets no font size of its own").not.toHa…
       |                                                                   ^
    104|       expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16);
    105|     });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/standard-a1-sheet/lifecycle.test.ts > AC13 becoming busy during exit must not leave an in-flight action without its sheet
AssertionError: expected "vi.fn()" to not be called at all, but actually been called 1 times

Received:

  1st vi.fn() call:

    Array []


Number of calls: 1

 ❯ tests/standard-a1-sheet/lifecycle.test.ts:81:21
     79|   render(); dim(); vi.advanceTimersByTime(100); render(true);
     80|   vi.advanceTimersByTime(1000);
     81|   expect(close).not.toHaveBeenCalled();
       |                     ^
     82|   expect(element.open).toBe(true);
     83| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  2 failed | 438 passed | 1 skipped (441)
      Tests  2 failed | 7749 passed | 1 expected fail | 2 skipped (7754)
   Start at  23:30:43
   Duration  687.53s (transform 3.25s, setup 0ms, import 12.28s, tests 647.63s, environment 16ms)

```

### Final targeted Vitest recheck (exit 1)

Command: `npm test -- standard-a1-sheet ios-zoom`. Verbatim output:

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run standard-a1-sheet ios-zoom


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/standard-a1-sheet/lifecycle.test.ts (8 tests | 1 failed) 5ms
   × AC13 becoming busy during exit must not leave an in-flight action without its sheet 2ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/standard-a1-sheet/lifecycle.test.ts > AC13 becoming busy during exit must not leave an in-flight action without its sheet
AssertionError: expected "vi.fn()" to not be called at all, but actually been called 1 times

Received:

  1st vi.fn() call:

    Array []


Number of calls: 1

 ❯ tests/standard-a1-sheet/lifecycle.test.ts:81:21
     79|   render(); dim(); vi.advanceTimersByTime(100); render(true);
     80|   vi.advanceTimersByTime(1000);
     81|   expect(close).not.toHaveBeenCalled();
       |                     ^
     82|   expect(element.open).toBe(true);
     83| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 43 passed (44)
   Start at  23:43:45
   Duration  162ms (transform 18ms, setup 0ms, import 39ms, tests 8ms, environment 0ms)

```

### Final demo suite (exit 1)

Command: `npx playwright test --config tests/e2e/standard-demo.playwright.config.ts sheet.spec.ts --output /tmp/finhub-a1-demo-final-results`.
Full output including every failing assertion: [evidence/demo.log](evidence/demo.log).

```text
  5 failed
    [webkit-iphone] › tests/e2e/standard-demo/sheet.spec.ts:152:1 › AC13 primitive demo exposes a working × close 
    [webkit-iphone] › tests/e2e/standard-demo/sheet.spec.ts:173:1 › AC13 busy blocks dim, repeated Escape and cancel 
    [webkit-iphone] › tests/e2e/standard-demo/sheet.spec.ts:207:3 › AC14 adversarial Escape twice does not stick or close early 
    [webkit-iphone] › tests/e2e/standard-demo/sheet.spec.ts:263:1 › focus stays in the modal through Tab, then returns to its trigger 
    [webkit-iphone] › tests/e2e/standard-demo/sheet.spec.ts:272:1 › after close focus returns to the trigger and the page is usable 
  19 passed (1.3m)
```

The early-close assertion verbatim:

```text
    Expected: >= 330
    Received:    16
```

### Both full default Playwright runs (both exit 1)

Command: `npx playwright test`. First output: [evidence/default-initial.log](evidence/default-initial.log). Second output: [evidence/default-final.log](evidence/default-final.log).

First run:

```text
  5 failed
    [webkit-iphone] › tests/e2e/miesiac.spec.ts:1017:1 › standard A.1 live unlock cannot dismiss while the action is in flight 
    [webkit-iphone] › tests/e2e/wiecej.spec.ts:193:1 › Kategorie AC7/§4.1: every menu in a scrolling iPhone list works; inactive rows dim their text and dot but not their menu 
    [webkit-iphone] › tests/e2e/wiecej.spec.ts:583:1 › manual balances › manual AC4/AC5/AC12/AC13/AC25/AC26: the item screen focuses the amount, shows the change bar after it, keeps history, refuses bad renames, and archives only after confirmation 
    [webkit-iphone] › tests/e2e/wiecej.spec.ts:779:35 › manual balances › ED5/7/8/9: delete confirmation ignores a second phone tap while pending 
    [webkit-iphone] › tests/e2e/wiecej.spec.ts:779:35 › manual balances › ED5/7/8/9: replace confirmation ignores a second phone tap while pending 
  117 skipped
  328 passed (10.0m)
```

Second run (manual archive/delete/replace now pass; category loop still hit its old 30 s timeout, and the genuine live busy-dismissal assertion remains failing):

```text
  2 failed
    [webkit-iphone] › tests/e2e/miesiac.spec.ts:1017:1 › standard A.1 live unlock cannot dismiss while the action is in flight 
    [webkit-iphone] › tests/e2e/wiecej.spec.ts:193:1 › Kategorie AC7/§4.1: every menu in a scrolling iPhone list works; inactive rows dim their text and dot but not their menu 
  117 skipped
  331 passed (9.8m)
```

Category-loop recheck with the lifecycle-appropriate timeout (exit 0):

`npx playwright test wiecej.spec.ts -g 'Kategorie AC7' --output /tmp/finhub-a1-category-results`

```text
Running 1 test using 1 worker

(node:9479) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  1 [webkit-iphone] › tests/e2e/wiecej.spec.ts:193:1 › Kategorie AC7/§4.1: every menu in a scrolling iPhone list works; inactive rows dim their text and dot but not their menu (46.2s)

  1 passed (1.3m)
```

### Actual caller-close event count (exit 0)

`npx playwright test --config tests/e2e/usage.playwright.config.ts usage-events.spec.ts -g 'standard A.1' --output /tmp/finhub-a1-callback-results`

Uses the existing dummy-key build and interception; no telemetry reaches PostHog. One caller event per dismissal sequence, not just one dialog removal:

```text
Running 1 test using 1 worker

(node:9048) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  1 [webkit-iphone] › tests/e2e/usage-events.spec.ts:1934:1 › standard A.1 repeated dismissals produce exactly one caller close event (26.5s)

  1 passed (57.5s)
```

### Mutation results (driver exit 0, all four mutations detected)

Full unabridged output: [evidence/mutations.log](evidence/mutations.log).

```text
=== immediate-close: BASELINE; exit=0 ===
 Test Files  1 passed (1)
      Tests  1 passed | 7 skipped (8)
=== immediate-close: MUTATED; exit=1 ===
 Test Files  1 failed (1)
      Tests  1 failed | 7 skipped (8)
=== allow-dismiss-while-busy: BASELINE; exit=0 ===
 Test Files  1 passed (1)
      Tests  1 passed | 7 skipped (8)
=== allow-dismiss-while-busy: MUTATED; exit=1 ===
 Test Files  1 failed (1)
      Tests  1 failed | 7 skipped (8)
=== duplicate-close-events: BASELINE; exit=0 ===
 Test Files  1 passed (1)
      Tests  3 passed | 5 skipped (8)
=== duplicate-close-events: MUTATED; exit=1 ===
 Test Files  1 failed (1)
      Tests  3 failed | 5 skipped (8)
=== callback-after-unmount: BASELINE; exit=0 ===
 Test Files  1 passed (1)
      Tests  1 passed | 7 skipped (8)
=== callback-after-unmount: MUTATED; exit=1 ===
 Test Files  1 failed (1)
      Tests  1 failed | 7 skipped (8)
```

### Final local cleanup counts (exit 0)

```text
 test_users 
------------
          0
(1 row)

 test_connections 
------------------
                0
(1 row)

```

Does this step meet its criteria? No.
