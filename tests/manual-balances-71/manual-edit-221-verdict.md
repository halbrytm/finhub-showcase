# #221 ED 2.1–2.2 — verifier verdict

Implementation reviewed: `285e17a`. Source: the epic spec §4/7/8 and this task's acceptance criteria,
ED1–ED4 HTML export and ED2 PNG. Implementation unchanged; verifier changes are under `tests/` only.
Database rules from #220 were not independently re-verified; new database assertions exercise the actions.

## Findings

**High — ED2 and ED7 are not satisfied: history controls move during the interaction and lose the click/tap.**

1. Open an item, tap a history pencil. The amount is now populated and focused.
2. Tap trash without first moving focus elsewhere. No confirmation opens.
3. In the instrumented real-touch reproduction, trash moves from y=534.75 to y=587.75 (53 px).
   Pointer-down/up and mousedown target trash; blur follows; mouseup and click target MAIN instead.
   The expected delete heading never appears. Both mouse and touchscreen regressions remain failing.
4. Switching from the twelfth row's pencil to the first row's pencil also loses the interaction: the
   date stays on the twelfth row (19.10), not the requested first row (30.10), on the execution date.
   Test dates are computed from Warsaw today, not hard-coded.

The relevant rendering path is `item-screen.tsx:311–315` (amount blur sets `settled`) and `:343–353`
(the change bar appears above history). The measured displacement and captured event targets establish
this failure's conditions; it is not a conjecture about an iPhone engine.

Tests: `wiecej.spec.ts:652` (switch pencils), `:801` (real phone tap), `:835` (delete while editing).
The original failed expectations were not weakened or removed. Extra focused tests cover the criteria
that the early failures prevented those combined tests from reaching.

## Per-criterion verdicts

`U` = `tests/manual-balances-71/manual-edit-221.test.ts`; `E` = `tests/e2e/wiecej.spec.ts`.

| Criterion | Verdict | Evidence |
|---|---|---|
| ED1 | **satisfied** | E `ED1/2/6/6a`: all 12 listed history rows have both controls; every button measures 32×40 and every SVG 16×16. These assertions pass before the later, distinct ED2 failure. |
| ED2 | **not satisfied** | E `ED1/2/6/6a`: second pencil leaves `Stan na` on the previously edited row. E `ED2/6/6a: first pencil…` separately passes initial date/amount/note, bar, contrasting row highlight and cancel-to-opening-state checks. |
| ED3/ED4 end to end | **satisfied** | E two `edit same/empty date` tests: no sheet, list navigation, reopened row has saved amount and one history row. U `edit-own`/`move` assert exact database date/amount/note results. |
| ED5 | **satisfied** | E `unlisted target asks…`: fourteenth/hidden target, exact title/body, raw hard-space text, cancel sends zero action POSTs; reconfirmed replacement navigates to list. |
| ED5c | **satisfied** | E `unlisted target asks…`: another real member saves while the sheet is open; first confirmation reopens with current amount, second succeeds. U `a second member changes…`: first attempt changes neither date, rereads null-note target, second saves. |
| ED5b | **satisfied** | E `failed edit request…`: aborting edit POST shows exact failure line, keeps form/history. U `refused edit…`: injected database refusal maps the same line and leaves both database dates unchanged. Atomic database behavior belongs to #220. |
| ED6 | **satisfied** | E `first pencil, live full-history warnings…`: warning under date includes hidden fourteenth row, exact hard-space amount, changes with date, submit enabled; also works for plain save. U all-date replacement rule test. |
| ED6a | **satisfied** | Same E: warning absent on own/empty date and disappears when date returns to own date. U also covers empty entries. |
| ED7 | **not satisfied** | Normal trash/cancel copy and zero-write cancellation pass in E `delete confirmation ignores…`, but E real-phone-tap test cannot open the required sheet while editing with amount focused. |
| ED8 | **satisfied** | E `delete confirmation ignores…`: after confirmation, no history row, `Brak wpisów`, still on item URL. U `delete` proves database row removed and exact returned changes. ED7 separately records the unreachable-sheet defect. |
| ED9 | **satisfied** | Same E: only-entry deletion leaves item on balances list with `—`; Home has no row for that item. |
| MB009 | **satisfied** | E both `other member deletes first…` tests: distinct exact edit/delete messages, empty refreshed history, no Cofnij. U MB009 test: both action results and refreshes, no remaining row. |
| 2.1 words: ED14/ED19/ED21/ED21a | **satisfied** | U exact success/conflict/offline/archived wording and `Ponów`; restore MB010/MB008/08006 mapping tests. Toast rendering and undo end to end remain #222. |
| Actions and plain-save regression | **satisfied** | U real guard × save/edit/delete/restore × anonymous/aal1 (with and without factor)/aal2 outsider; real proxy GET/POST return 307 `/login`; malformed unknown/date/expectedTarget/changes including duplicate dates make no write or refresh; save/replace/edit/move/delete return database changes unaltered with exact rows. E existing AC2/AC6/AC10/AC11 flow and new edit flows retain today default and list return. |

## Adversarial checks

- Fourteenth entry outside 12-row history: warning and replacement sheet work.
- Amounts containing thousands and U+00A0: exact shared strings and raw warning/sheet text pass.
- Whitespace-only saved note becomes null; null target notes survive expected-target handling.
- Other member changes target: no first write, current amount shown, second confirmation succeeds.
- Other member deletes source first: exact edit/delete lines and refreshed history; no undo offered.
- Date moves onto occupied date and back to own/empty date: warning follows and disappears correctly.
- Duplicate change dates and malformed unknown objects: refused before manual RPC, rows unchanged.
- Real second phone taps while the first confirmation request is held: one action POST for both replace
  and delete, busy button disabled, one successful resulting UI transition.
- Deleting the entry currently being edited: **fails before confirmation opens** (finding above).

## Mutation sensitivity

Only throwaway copies outside the repository were changed. The same 19-test U suite ran for each mutation.

| Mutation | Detection |
|---|---|
| Remove edit action's `requireMember()` | Four role tests fail (anonymous, aal1 without factor, aal1 with factor, outsider). |
| Discard save/edit/delete RPC changes (`changes: []`) | Six tests fail: five exact-success outcomes and the successful stale-target retry. |
| Replace the edit-success Polish wording | Exact words test fails. |
| Remove own-date exclusion from replacement rule | ED6/ED6a rule test fails. |

All four mutation runs exit 1 for the intended assertions, not startup errors. No repository implementation
file was mutated. Mutation output is reproduced below.

## Test development, cleanup and scope

- Initial browser run had three ambiguous `role=alert` selectors also matching Next's route announcer.
  These were scoped to `main p[role=alert]`, preserving exact expectations; all three then passed.
- Initial full check found five leftover update-log rows. This was **my new fixture cleanup defect**,
  not an implementation finding: update logs hold scalar values, unlike full insert/delete records.
  Cleanup now recovers entry IDs from current rows and full records (including moved/deleted rows),
  deletes entries first, then all logs by entry ID. Unit `afterAll` explicitly asserts no own items/logs
  remain. After local reset, focused verifier plus seed suite passes **28/28**.
- Vitest and Playwright ran serially. Fixtures are invented; member identities explicitly removed.
  Browser cleanup covers already-deleted/moved entry IDs and their scalar update logs; global teardown
  resets the local database. No real bank endpoint, production operation or prohibited data path was used.
- Extra implementation beyond requested scope: **none found**. Busy labels and icon aria-labels were
  disclosed in the brief. No toast/provider/layout work appeared.
- The three skipped existing notification browser tests require a VAPID-key build and are outside #221.
  No #221 test is skipped. Full visual frame approval by /pm-cpo is a later gate, not claimed here.

## Verbatim command output

Final `npm run check` exit 0 (tail):

```text
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.121.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.121.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  418 passed (418)
      Tests  7095 passed | 1 expected fail | 1 skipped (7097)
   Start at  20:58:13
   Duration  682.89s (transform 3.09s, setup 0ms, import 11.25s, tests 645.46s, environment 15ms)

```

Final `npx playwright test tests/e2e/wiecej.spec.ts` exit 1 (tail, including the phone diagnostic and all failures):

```text
ED7 phone tap diagnostic {"before":{"x":328.5,"y":534.75,"width":32,"height":40},"after":{"x":328.5,"y":587.75,"width":32,"height":40},"events":[{"type":"pointerdown","target":"Usuń wpis z 30.10.2026","y":546.75},{"type":"pointerup","target":"Usuń wpis z 30.10.2026","y":546.75},{"type":"mousedown","target":"Usuń wpis z 30.10.2026","y":546.75},{"type":"blur","target":"INPUT","y":305.75},{"type":"mouseup","target":"MAIN","y":0},{"type":"click","target":"MAIN","y":0}]}
  ✘  20 [webkit-iphone] › tests/e2e/wiecej.spec.ts:801:1 › manual balances › ED7: a real phone tap on trash while the edited amount is focused opens the sheet (5.4s)
(node:3672) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  21 [webkit-iphone] › tests/e2e/wiecej.spec.ts:820:1 › manual balances › ED5b: failed edit request shows failure line, keeps form and history (573ms)
  ✘  22 [webkit-iphone] › tests/e2e/wiecej.spec.ts:835:1 › manual balances › ED7/8/9: trash asks, cancel sends no write; deleting the edited only entry resets the form, stays here, leaves a balance-less list item and no Home row (5.4s)
(node:3689) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  23 [webkit-iphone] › tests/e2e/wiecej.spec.ts:853:39 › manual balances › MB009: other member deletes first, edit shows its exact line, reloads history and offers no undo (790ms)
  ✓  24 [webkit-iphone] › tests/e2e/wiecej.spec.ts:853:39 › manual balances › MB009: other member deletes first, delete shows its exact line, reloads history and offers no undo (777ms)
  ✓  25 [webkit-iphone] › tests/e2e/wiecej.spec.ts:898:3 › Powiadomienia › Więcej links to Powiadomienia (310ms)
  ✓  26 [webkit-iphone] › tests/e2e/wiecej.spec.ts:906:3 › Powiadomienia › AC4/AC2: in a Safari tab — whatever the permission — where notifications work and no button; the kinds stay editable; nothing asks (975ms)
  ✓  27 [webkit-iphone] › tests/e2e/wiecej.spec.ts:923:3 › Powiadomienia › AC5c/AC2: the home-screen app with permission denied shows how to allow it in iOS Settings, and no button (542ms)
  ✓  28 [webkit-iphone] › tests/e2e/wiecej.spec.ts:933:3 › Powiadomienia › N1b/AC5: a stored subscription shows „Powiadomienia włączone na tym telefonie”; „Wyłącz na tym telefonie” deletes the row and unsubscribes, asking nothing (289ms)
  ✓  29 [webkit-iphone] › tests/e2e/wiecej.spec.ts:949:3 › Powiadomienia › AC5b: a browser subscription with no stored row (the sender deleted it) is not „on” (209ms)
  -  30 [webkit-iphone] › tests/e2e/wiecej.spec.ts:955:3 › Powiadomienia › AC1/AC2/AC3: permission not asked yet — „Włącz powiadomienia”; nothing asks on load or on return; the tap asks once, subscribes and stores this member's row
  -  31 [webkit-iphone] › tests/e2e/wiecej.spec.ts:974:3 › Powiadomienia › AC5b: permission granted, not subscribed — the button again; its tap subscribes with no new prompt
  -  32 [webkit-iphone] › tests/e2e/wiecej.spec.ts:988:3 › Powiadomienia › AC2/AC5c: a prompt answered „deny” stores nothing and shows the iOS Settings hint
  ✓  33 [webkit-iphone] › tests/e2e/wiecej.spec.ts:1000:3 › Powiadomienia › no VAPID key: the button shows disabled with a not-available caption, and asks nothing (519ms)
  ✓  34 [webkit-iphone] › tests/e2e/wiecej.spec.ts:1013:3 › Powiadomienia › §4.1 the member's kinds: a switch, the mode sheet and the threshold sheet show the change and keep it after a reload (810ms)
  ✓  35 [webkit-iphone] › tests/e2e/wiecej.spec.ts:1054:1 › budget-e4 E4-b: Więcej asks once, creates next year, opens its grid (1.2s)
  ✓  36 [webkit-iphone] › tests/e2e/wiecej.spec.ts:1068:1 › #191: a Kategorie row opens Transakcje filtered to it for the month it counts; „⋯” only opens the menu (415ms)


  1) [webkit-iphone] › tests/e2e/wiecej.spec.ts:652:1 › manual balances › ED1/2/6/6a: every row has 32×40 actions with 16px icons; pencil highlights and prefills; warning includes the unlisted date and clears on own/empty date; cancel resets 

    Error: expect(locator).toHaveValue(expected) failed

    Locator:  getByLabel('Stan na')
    Expected: "2026-10-30"
    Received: "2026-10-19"
    Timeout:  5000ms

    Call log:
      - Expect "toHaveValue" getByLabel('Stan na') with timeout 5000ms
      - waiting for getByLabel('Stan na')
        14 × locator resolved to <input type="date" max="2026-10-31" value="2026-10-19" aria-invalid="false" id="_R_9bsnpfiuqmbrb_-date" class="min-w-0 flex-1 bg-transparent text-[16px] text-ink outline-none placeholder:text-ink-muted"/>
           - unexpected value "2026-10-19"


      666 |   await expect(page.getByLabel('Notatka (opcjonalnie)')).toHaveValue('');
      667 |   await edPencil(page, edDay(1)).click();
    > 668 |   await expect(page.getByLabel('Stan na')).toHaveValue(edDay(1));
          |                                            ^
      669 |   await expect(page.getByLabel('Kwota')).toHaveValue('12 345,67');
      670 |   await expect(page.getByLabel('Notatka (opcjonalnie)')).toHaveValue('Invented source note');
      671 |   await expect(page.getByTestId('manual-edit-bar')).toContainText(`Edytujesz wpis z ${edFull(edDay(1))}`);
        at /path/to/finhub/tests/e2e/wiecej.spec.ts:668:44

    Error Context: test-results/wiecej-manual-balances-ED1-e54a3-wn-empty-date-cancel-resets-webkit-iphone/error-context.md

    Error Context: test-results/wiecej-manual-balances-ED1-e54a3-wn-empty-date-cancel-resets-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/wiecej-manual-balances-ED1-e54a3-wn-empty-date-cancel-resets-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/wiecej-manual-balances-ED1-e54a3-wn-empty-date-cancel-resets-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2) [webkit-iphone] › tests/e2e/wiecej.spec.ts:801:1 › manual balances › ED7: a real phone tap on trash while the edited amount is focused opens the sheet 

    Error: expect(locator).toHaveText(expected) failed

    Locator: getByRole('dialog').getByRole('heading')
    Expected: "Usunąć wpis z 30.10.2026 (12 345,67 zł)?"
    Timeout: 5000ms
    Error: element(s) not found

    Call log:
      - Expect "toHaveText" getByRole('dialog').getByRole('heading') with timeout 5000ms
      - waiting for getByRole('dialog').getByRole('heading')


      815 |   await trash.tap();
      816 |   console.log('ED7 phone tap diagnostic', JSON.stringify({ before, after: await trash.boundingBox(), events: await page.evaluate(() => (window as unknown as { edEvents: unknown[] }).edEvents) }));
    > 817 |   await expect(page.getByRole('dialog').getByRole('heading')).toHaveText(`Usunąć wpis z ${edFull(edDay(1))} (12 345,67 zł)?`);
          |                                                               ^
      818 | });
      819 |
      820 | test('ED5b: failed edit request shows failure line, keeps form and history', async ({ page }) => {
        at /path/to/finhub/tests/e2e/wiecej.spec.ts:817:63

    Error Context: test-results/wiecej-manual-balances-ED7-ca0a7--is-focused-opens-the-sheet-webkit-iphone/error-context.md

    Error Context: test-results/wiecej-manual-balances-ED7-ca0a7--is-focused-opens-the-sheet-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/wiecej-manual-balances-ED7-ca0a7--is-focused-opens-the-sheet-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/wiecej-manual-balances-ED7-ca0a7--is-focused-opens-the-sheet-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  3) [webkit-iphone] › tests/e2e/wiecej.spec.ts:835:1 › manual balances › ED7/8/9: trash asks, cancel sends no write; deleting the edited only entry resets the form, stays here, leaves a balance-less list item and no Home row 

    Error: expect(locator).toHaveText(expected) failed

    Locator: getByRole('dialog').getByRole('heading')
    Expected: "Usunąć wpis z 30.10.2026 (12 345,67 zł)?"
    Timeout: 5000ms
    Error: element(s) not found

    Call log:
      - Expect "toHaveText" getByRole('dialog').getByRole('heading') with timeout 5000ms
      - waiting for getByRole('dialog').getByRole('heading')


      837 |   await edPencil(page, edDay(1)).click(); await edTrash(page, edDay(1)).click();
      838 |   const sheet = page.getByRole('dialog');
    > 839 |   await expect(sheet.getByRole('heading')).toHaveText(`Usunąć wpis z ${edFull(edDay(1))} (12 345,67 zł)?`);
          |                                            ^
      840 |   await expect(sheet).toContainText('Zaraz po usunięciu możesz to cofnąć.');
      841 |   let posts = 0; page.on('request', r => { if (r.method() === 'POST' && r.headers()['next-action']) posts++; });
      842 |   await sheet.getByRole('button', { name: 'Anuluj' }).click(); await expect(sheet).toHaveCount(0); expect(posts).toBe(0);
        at /path/to/finhub/tests/e2e/wiecej.spec.ts:839:44

    Error Context: test-results/wiecej-manual-balances-ED7-1aabb-s-list-item-and-no-Home-row-webkit-iphone/error-context.md

    Error Context: test-results/wiecej-manual-balances-ED7-1aabb-s-list-item-and-no-Home-row-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/wiecej-manual-balances-ED7-1aabb-s-list-item-and-no-Home-row-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/wiecej-manual-balances-ED7-1aabb-s-list-item-and-no-Home-row-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  3 failed
    [webkit-iphone] › tests/e2e/wiecej.spec.ts:652:1 › manual balances › ED1/2/6/6a: every row has 32×40 actions with 16px icons; pencil highlights and prefills; warning includes the unlisted date and clears on own/empty date; cancel resets 
    [webkit-iphone] › tests/e2e/wiecej.spec.ts:801:1 › manual balances › ED7: a real phone tap on trash while the edited amount is focused opens the sheet 
    [webkit-iphone] › tests/e2e/wiecej.spec.ts:835:1 › manual balances › ED7/8/9: trash asks, cancel sends no write; deleting the edited only entry resets the form, stays here, leaves a balance-less list item and no Home row 
  3 skipped
  30 passed (1.3m)
```

Mutation output (source copies only):

```text
guard: exit 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/manual-balances-71/manual-edit-221.test.ts > Actions: anon refused before a write or refresh
 FAIL  tests/manual-balances-71/manual-edit-221.test.ts > Actions: aal1 refused before a write or refresh
 FAIL  tests/manual-balances-71/manual-edit-221.test.ts > Actions: aal1-factor refused before a write or refresh
 FAIL  tests/manual-balances-71/manual-edit-221.test.ts > Actions: outsider refused before a write or refresh
 Test Files  1 failed (1)
      Tests  4 failed | 15 passed (19)
changes: exit 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 6 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/manual-balances-71/manual-edit-221.test.ts > Actions AC10/11 ED3/4/8: save returns the database changes unaltered, with real rows and refresh
 FAIL  tests/manual-balances-71/manual-edit-221.test.ts > Actions AC10/11 ED3/4/8: replace returns the database changes unaltered, with real rows and refresh
 FAIL  tests/manual-balances-71/manual-edit-221.test.ts > Actions AC10/11 ED3/4/8: edit-own returns the database changes unaltered, with real rows and refresh
 FAIL  tests/manual-balances-71/manual-edit-221.test.ts > Actions AC10/11 ED3/4/8: move returns the database changes unaltered, with real rows and refresh
 FAIL  tests/manual-balances-71/manual-edit-221.test.ts > Actions AC10/11 ED3/4/8: delete returns the database changes unaltered, with real rows and refresh
 FAIL  tests/manual-balances-71/manual-edit-221.test.ts > ED5c: a second member changes the target after confirmation; no write, reread current null-note target, reconfirm succeeds
 Test Files  1 failed (1)
      Tests  6 failed | 13 passed (19)
words: exit 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/manual-balances-71/manual-edit-221.test.ts > 2.1 words: all exact Polish success, conflict, offline/retry and archived lines
 Test Files  1 failed (1)
      Tests  1 failed | 18 passed (19)
own-date: exit 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/manual-balances-71/manual-edit-221.test.ts > ED6/6a: all dates, including the fourteenth, count; own and empty date never warn; target preserves null note
 Test Files  1 failed (1)
      Tests  1 failed | 18 passed (19)
```

Focused tests after cleanup correction:

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run manual-edit-221 manual-balances-db


 RUN  v4.1.12 /path/to/finhub


 Test Files  2 passed (2)
      Tests  28 passed (28)
   Start at  20:57:41
   Duration  1.76s (transform 92ms, setup 0ms, import 159ms, tests 1.47s, environment 0ms)

```

Final local database cleanup confirmation (after Playwright reset):

```text
 manual_balances 
-----------------
               0
(1 row)

 manual_log_rows 
-----------------
               0
(1 row)

 verifier_items 
----------------
              0
(1 row)

```

Does this step meet its criteria? **No.**
