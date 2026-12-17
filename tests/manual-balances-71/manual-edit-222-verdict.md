# #222 ED 2.3 — verifier verdict

**No.** Undo behavior satisfies the named ED criteria, but the ED7 failure toasts do not match the approved frame: all three lack their icons. Four retained assertions fail on that discrepancy (conflict tested at each touched date).

Scope: implementation commit `3028062`, checkout `56426cd`; spec `.ai/specs/2026-10-31-manual-balance-edit-delete-undo.md` §§4, 7, 8, ED14–ED19/ED21/ED21a; HTML export and ED5/ED6/ED7 PNGs inspected. No implementation files changed. No separate re-audit of #220/#221; their existing tests ran as part of the required full check.

## Finding

**F1 — ED7 failure icons absent.** The frame `jxOE2` shows a 16 px white `circle-x` on conflict and archived refusals and a 16 px white `wifi-off` on the connection failure. The production-build screenshots show text only. Each affected alert contains zero SVGs; the tests require one. See `tests/e2e/wiecej.spec.ts:1019`, `:1044`, `:1063`.

`src/components/category-drawer/toast.tsx:47–65` restricts both icon branches to `!failed`. `BalanceUndoProvider` uses that component's failed phase without another failure-icon mechanism. This is a presentation defect, not a failed undo transaction.

The implementing brief also explicitly required leaving `UndoToast`'s look unchanged. That instruction conflicts with matching ED7 using the existing component unchanged. /cto and /pm-cpo need to resolve the implementation constraint versus the approved frame; I have not silently treated either as a frame pass or changed either one.

## Per-criterion verdicts

Test references below are the new `ED222 …` titles in the existing screen specs. For ED19/ED21/ED21a the behavioral assertions all passed; those tests remain red because of their additional ED7 icon assertion. Soft icon assertions allow the conflict state and successful retry to be checked afterwards without suppressing the failure.

| Criterion | Verdict | Evidence |
|---|---|---|
| ED14 | **satisfied** | Więcej tests `ED14: save/edit/delete toast …` verify exact words, landing route, enabled Cofnij, visibility before expiry and absence by 4.1 s; edit uses the new date. `ED14: new-item …` proves no toast. Savings `ED14/15 …` verifies the `?wroc=` landing toast and retained mode. |
| ED15 | **satisfied** | `ED15: save adds …` restores the list balance and shows no added-date history row when the item is reopened. Savings `ED14/15 …` additionally restores the header, chart text and monthly figures without reload, and reopening the form shows no added-date row. |
| ED16 | **satisfied** | Both `ED16: overwrite save …` and `ED16: same-date edit …` restore the previous amount and nonempty note, with exactly one history row. |
| ED17 | **satisfied** | Both `ED17: moving edit …` variants restore the source date, amount and note. The empty target vanishes; the occupied target regains its previous amount and nonempty note. |
| ED18 | **satisfied** | `ED18: delete Cofnij …` restores the row with its original date, amount and note in place, without navigation. |
| ED19 | **satisfied** | Two `ED19: other member …` tests change either touched date through a second aal2 member's browser. Cofnij shows the exact refusal, no Cofnij/Ponów, and both dates retain their post-conflict screen states. |
| ED21 | **satisfied** | `ED21: failed restore …` aborts the real Server Action request. The deleted row stays absent; exact offline words and Ponów appear. Unblocking the connection and tapping Ponów restores the row; two POST attempts total. |
| ED21a | **satisfied** | `ED21a: archived meanwhile …` archives through the second member's browser after deletion. Cofnij gives the exact archived refusal without Ponów; the row stays absent. |
| Cofnij once | **satisfied** | `Cofnij once: real double tap …` uses two phone taps, observes one POST, disabled Cofnij while the request is held for >4 s, then the restored row. |
| Frames ED5/ED6 placement and reuse | **satisfied** | Save/edit/delete toast tests measure the toast entirely above the tab bar and inside the phone width; inspected production-build screenshots. The source reuses `UndoToast`. |
| Frames ED7 | **not satisfied** | All three failure states lack their frame icon: expected SVG count **1**, received **0**. Four failing cases, including conflict at either touched date. |

No criterion in this brief was classified as not testable. Database invariants remain in the existing Vitest coverage rather than duplicated as new e2e SQL assertions; the new browser tests cover UI state, action wiring, navigation and refresh.

## Adversarial cases

- **Second write within 4 s:** a write to a different item replaces the first toast. Cofnij restores only the second item; the first write remains visible.
- **Another tab before Cofnij:** the same test taps Home, verifies both affected item balances there, then verifies that Cofnij refreshes only the intended item on Home.
- **Late/expired toast:** save, edit and delete toasts disappear after the four-second window. Advancing another four seconds sends no restore, and the saved/deleted state remains.
- **Concurrent change at either touched date:** tested both the removed source and overwritten target of a moving edit, not just the newest date. Neither date is partially restored.
- **Slow double tap:** one restore even with a response held beyond the initial toast lifetime.
- **Savings figures:** the return route retains Zmiana; undo restores the pre-save header, chart text and month-by-month figures without reload. The fixture uses WrzosBank, which has no current-month entry even on the month's first day.
- **Offline versus final refusal:** offline alone offers Ponów and can succeed on retry; conflict and archived refusals offer no retry.

## Mutation evidence

Only `/tmp/finhub-222-mutation/` was modified. It is an independent copy with cloned, not symlinked, dependencies. The repository implementation was never mutated. The two independent defects were applied together and exercised by disjoint tests:

| Mutation | Test that caught it | Observed failure |
|---|---|---|
| `TOAST_MS = 4000` → `5000` | `ED222 ED14: save toast …` | At the bounded expiry check: expected toast count 0, received 1. The check does not auto-wait until five seconds and turn this green. |
| Replace the call to `restoreManualBalances` with `{ ok: true }`, sending no restore | `ED222 ED18: delete Cofnij …` | Original history row never reappears; expected `12 345,67 zł`, element not found. |

Command: `npx playwright test --config /tmp/finhub-222-mutation.config.ts tests/e2e/wiecej.spec.ts --grep 'ED222 ED14: save|ED222 ED18:'` — exit 1, both mutations caught. The config points only the production server at the temporary copy and retains the original browser fixtures/cleanup. Initial temporary-build sandbox/font/cache failures were resolved before these tests; they are not counted as mutation detections.

## Implementation choices and unrequested work

- Mounting the holder in `(app)/layout.tsx` is allowed by §7 and the cross-tab test proves the intended lifetime.
- A failed toast lasting four seconds from failure, with Ponów for retryable failures, is the implementing brief's stated default. No timing change to other toast providers was found.
- `undo_used` with `action: "other"` and the added `balance-undo-retry` tracking name are beyond the ED acceptance wording but explicitly requested by the implementing brief's usage section. I did not run the separate usage-events configuration or claim browser telemetry verification.
- No unrelated functional implementation changes found. Existing unrelated untracked files were left alone.

## Validation and cleanup

- `npm run check`: exit 0, 418 files passed, 7,095 tests passed, one expected failure and one skipped. The reported `iskra-1/push` timeout did not reproduce.
- Required production-build Playwright command: exit 1, 71 passed, four ED7-icon failures, three pre-existing VAPID-build-dependent skips. No new test is skipped.
- Both new mutation checks failed for the intended assertions.
- Final changed test files passed `npx tsc --noEmit`, targeted ESLint and `git diff --check`.
- Invented fixtures only; no production, bank API, real export, or protected credential directory was accessed. Per-test cleanup deletes entries before their trigger-written logs. Each browser run's global teardown resets the local database by replaying migrations, including auth fixture cleanup. Final SQL cleanup confirmation follows the outputs.
- Production-build screenshots were written by the new tests under `test-results/` and inspected: `ed222-save.png`, `ed222-edit.png`, `ed222-delete.png`, `ed222-savings.png`, both conflict screenshots, `ed222-offline.png` and `ed222-archived.png`. These are verification evidence, not a replacement for /pm-cpo's later whole-frame approval.

## Verbatim command output

`npm run check` — exit 0 (`tail -n 14 /tmp/finhub-222-check.log`):

```text
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.121.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.121.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  418 passed (418)
      Tests  7095 passed | 1 expected fail | 1 skipped (7097)
   Start at  21:46:21
   Duration  656.62s (transform 2.54s, setup 0ms, import 11.77s, tests 619.04s, environment 17ms)

```

`npx playwright test tests/e2e/wiecej.spec.ts tests/e2e/savings.spec.ts` — exit 1, final run (`tail -n 65 /tmp/finhub-222-e2e-final.log`):

```text
    > 1044 |   await expect.soft(failure.locator('svg'), 'ED7 offline toast has the frame’s wifi-off icon').toHaveCount(1, { timeout: 500 });
           |                                                                                                ^
      1045 |   offline = false; await failure.getByRole('button', { name: 'Ponów', exact: true }).click();
      1046 |   await expect(failure).toHaveCount(0); await edSourceBack(page); expect(posts).toBe(2);
      1047 | });
        at /path/to/finhub/tests/e2e/wiecej.spec.ts:1044:96

    Error Context: test-results/wiecej-manual-balances-ED2-cef23-ow-ED7-failure-has-its-icon-webkit-iphone/error-context.md

    Error Context: test-results/wiecej-manual-balances-ED2-cef23-ow-ED7-failure-has-its-icon-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/wiecej-manual-balances-ED2-cef23-ow-ED7-failure-has-its-icon-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/wiecej-manual-balances-ED2-cef23-ow-ED7-failure-has-its-icon-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  4) [webkit-iphone] › tests/e2e/wiecej.spec.ts:1049:1 › manual balances › ED222 ED21a: archived meanwhile gives final archived toast with no retry; ED7 refusal has its icon 

    Error: ED7 archived refusal has the frame’s circle-x icon

    expect(locator).toHaveCount(expected) failed

    Locator:  getByRole('alert').filter({ hasText: 'Nie cofnięto — pozycja jest zarchiwizowana' }).locator('svg')
    Expected: 1
    Received: 0
    Timeout:  500ms

    Call log:
      - ED7 archived refusal has the frame’s circle-x icon getByRole('alert').filter({ hasText: 'Nie cofnięto — pozycja jest zarchiwizowana' }).locator('svg') with timeout 500ms
      - waiting for getByRole('alert').filter({ hasText: 'Nie cofnięto — pozycja jest zarchiwizowana' }).locator('svg')
        7 × locator resolved to 0 elements
          - unexpected value "0"


      1061 |     await expect(undoButton(page)).toHaveCount(0); await expect(page.getByRole('button', { name: 'Ponów', exact: true })).toHaveCount(0);
      1062 |     await edShot(page, 'archived');
    > 1063 |     await expect(failure.locator('svg'), 'ED7 archived refusal has the frame’s circle-x icon').toHaveCount(1, { timeout: 500 });
           |                                                                                                ^
      1064 |   } finally { await other.close(); }
      1065 | });
      1066 |
        at /path/to/finhub/tests/e2e/wiecej.spec.ts:1063:96

    Error Context: test-results/wiecej-manual-balances-ED2-80a14-ry-ED7-refusal-has-its-icon-webkit-iphone/error-context.md

    Error Context: test-results/wiecej-manual-balances-ED2-80a14-ry-ED7-refusal-has-its-icon-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/wiecej-manual-balances-ED2-80a14-ry-ED7-refusal-has-its-icon-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/wiecej-manual-balances-ED2-80a14-ry-ED7-refusal-has-its-icon-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  4 failed
    [webkit-iphone] › tests/e2e/wiecej.spec.ts:1003:58 › manual balances › ED222 ED19: other member changes moving edit's source; final failure has no retry and neither date is undone 
    [webkit-iphone] › tests/e2e/wiecej.spec.ts:1003:58 › manual balances › ED222 ED19: other member changes moving edit's target; final failure has no retry and neither date is undone 
    [webkit-iphone] › tests/e2e/wiecej.spec.ts:1031:1 › manual balances › ED222 ED21: failed restore offers Ponów; retry with connection back restores the row; ED7 failure has its icon 
    [webkit-iphone] › tests/e2e/wiecej.spec.ts:1049:1 › manual balances › ED222 ED21a: archived meanwhile gives final archived toast with no retry; ED7 refusal has its icon 
  3 skipped
  71 passed (1.9m)
```

Mutation run — exit 1 (verbatim tail from its first assertion failure):

```text

  1) [webkit-iphone] › tests/e2e/wiecej.spec.ts:901:59 › manual balances › ED222 ED14: save toast is on the landing screen, above tabs, and expires after four seconds without a restore 

    Error: The toast has expired by 4.1 s, not eventually at 5 s

    expect(received).toBe(expected) // Object.is equality

    Expected: 0
    Received: 1

      927 |   await page.clock.fastForward(3000); await expect(toast).toBeVisible();
      928 |   await page.clock.fastForward(1100); await page.clock.runFor(32);
    > 929 |   expect(await toast.count(), 'The toast has expired by 4.1 s, not eventually at 5 s').toBe(0);
          |                                                                                        ^
      930 |   let posts = 0; page.on('request', r => { if (r.headers()['next-action']) posts++; });
      931 |   await page.clock.fastForward(4000); expect(posts).toBe(0);
      932 |   await page.clock.resume();
        at /path/to/finhub/tests/e2e/wiecej.spec.ts:929:88

    Error Context: ../../../../../tmp/finhub-222-mutation-results/wiecej-manual-balances-ED2-7e86a-r-seconds-without-a-restore-webkit-iphone/error-context.md

    Error Context: ../../../../../tmp/finhub-222-mutation-results/wiecej-manual-balances-ED2-7e86a-r-seconds-without-a-restore-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    ../../../../../tmp/finhub-222-mutation-results/wiecej-manual-balances-ED2-7e86a-r-seconds-without-a-restore-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace ../../../../../tmp/finhub-222-mutation-results/wiecej-manual-balances-ED2-7e86a-r-seconds-without-a-restore-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2) [webkit-iphone] › tests/e2e/wiecej.spec.ts:996:1 › manual balances › ED222 ED18: delete Cofnij restores the row, date, amount and note without leaving the item screen 

    Error: expect(locator).toContainText(expected) failed

    Locator: locator('[data-entry="2026-10-30"]')
    Expected substring: "12 345,67 zł"
    Timeout: 5000ms
    Error: element(s) not found

    Call log:
      - Expect "toContainText" locator('[data-entry="2026-10-30"]') with timeout 5000ms
      - waiting for locator('[data-entry="2026-10-30"]')


      892 | }
      893 | async function edSourceBack(page: Page, day = edDay(1)) {
    > 894 |   await expect(edRow(page, day)).toContainText('12 345,67 zł');
          |                                  ^
      895 |   await expect(edRow(page, day)).toContainText('Invented source note');
      896 | }
      897 | async function edShot(page: Page, name: string) {
        at edSourceBack (/path/to/finhub/tests/e2e/wiecej.spec.ts:894:34)
        at /path/to/finhub/tests/e2e/wiecej.spec.ts:999:67

    Error Context: ../../../../../tmp/finhub-222-mutation-results/wiecej-manual-balances-ED2-bfc40-out-leaving-the-item-screen-webkit-iphone/error-context.md

    Error Context: ../../../../../tmp/finhub-222-mutation-results/wiecej-manual-balances-ED2-bfc40-out-leaving-the-item-screen-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    ../../../../../tmp/finhub-222-mutation-results/wiecej-manual-balances-ED2-bfc40-out-leaving-the-item-screen-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace ../../../../../tmp/finhub-222-mutation-results/wiecej-manual-balances-ED2-bfc40-out-leaving-the-item-screen-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2 failed
    [webkit-iphone] › tests/e2e/wiecej.spec.ts:901:59 › manual balances › ED222 ED14: save toast is on the landing screen, above tabs, and expires after four seconds without a restore 
    [webkit-iphone] › tests/e2e/wiecej.spec.ts:996:1 › manual balances › ED222 ED18: delete Cofnij restores the row, date, amount and note without leaving the item screen 
```

Final cleanup confirmation — read-only query in `supabase_db_FinHubClaude`, with `psql -v ON_ERROR_STOP=1`, exit 0:

```text
 manual_balances 
-----------------
               0
(1 row)

 manual_balance_log_rows 
-------------------------
                       0
(1 row)

 verifier_items 
----------------
              0
(1 row)

 e2e_auth_users 
----------------
              0
(1 row)

```

Does this step meet its criteria? **No.**
