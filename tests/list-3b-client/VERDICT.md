# #107 / list 3b — verifier verdict

Verified `be00ea6` and `b34fefe` on the main tree (HEAD `5e2f294`). Only `tests/` changed. No implementation fix, dependency, production operation or bank call.

## Findings

1. **§4.1 does not provide fresh comments after this member has commented.** The other member saves a replacement comment, and the first member's next range response contains that replacement (asserted before the UI assertion). The row nevertheless continues to display `Invented first comment`. `provider.tsx:285,295,321` keeps and applies `commentPatches` for the entire address; `ListSync.settle` settles category patches, not comment patches. Failing test: `§4.1: a comment changed by the other member replaces my standing comment after the next refresh`, `tests/e2e/transakcje.spec.ts`.
2. **Returning from cash editing loses the held run.** Starting on the current month, load 121 rows down into two older months, edit the older cash row and save. The source URL returns, but the row is absent: the list has reopened at its opening page. Removing `cashRevision` prevents refresh-only remounts, not the unmount while navigating to the form (`cash-form.tsx:201–206`, list state is local to `TransactionList`). Failing test: `cash edit inside held range returns without restarting at the opening page`. The narrower refresh-only cash insertion succeeds. This return-navigation issue is not asserted to have been introduced by this commit; it is an unmet end-to-end requirement of the brief. The spec's package-1 exclusion of Back restoration does not prove the brief's explicit cash-return requirement.
3. **Owner-phone evidence remains missing.** WebKit iPhone emulation measures 0 px displacement, but this is not the owner's touch-drag test on iOS Safari.

## Per-criterion verdict

All browser names below belong to `tests/e2e/transakcje.spec.ts`, describe `3b held stream`, project `webkit-iphone`. All helper names belong to `tests/list-3b-client/held.test.ts` unless stated otherwise.

| Criterion | Verdict | Test and mutation evidence |
|---|---|---|
| AC2, no jump | **Not testable as written in this session** for the owner's phone; **satisfied** for the automated half | `AC2: prepend preserves visible anchor within 1 px, reaches today in order and stops requesting`: 0 px displacement, ordered newer rows. `no-anchor` mutation failed the ±1 px assertion. Phone unavailable; no phone pass claimed. |
| AC2, reaches today and stops | **Satisfied** | Same AC2 test reaches the newest row with exactly two newer requests (50 + 10), re-enters the sentinels and sees no additional request. `never-stop` mutation: expected 2 requests, received 3. |
| Empty opening page | **Satisfied** | `empty opening automatically loads newer rows and never draws an empty state`. `no-newer` mutation leaves zero rows and fails the automatic-load assertion. |
| AC1, client | **Satisfied** | `AC1: scrolling down crosses both month boundaries without a tap`: all 120 rows, three months. `no-older` mutation fails the increasing-row-count assertion. |
| §4.1, fresh held state | **Not satisfied** | Category portion passes `§4.1/AC34: older row pick never flashes back; other member wins after refresh; whole-day net changes`, including reload and a delayed stale response after a second pick. `drop-newer-patches` mutation makes the MutationObserver detect `Bez kategorii` (expected true, received false). The comment test fails on the unmutated implementation (finding 1). |
| Cash without restart | **Not satisfied** | `cash added by another session enters held range on refresh without a jump or restart` passes (121 held rows and stable anchor); `no-range` mutation fails (expected one range request, got zero). `cash edit inside held range returns without restarting at the opening page` fails on the unmutated code (finding 2). Adding and returning in the same first session was not separately verified. |
| AC31, client | **Satisfied** | `AC31: select-all includes unseen months; manual selection spans months; address resets selection`: select-all over 120 rows in three months, bulk success and every held badge checked; manual pick across two months also succeeds. `no-months` mutation leaves the bulk drawer unable to load its picker. |
| AC34, client | **Satisfied** | The §4.1/AC34 test changes an older month's whole-day net from −20,00 zł to −19,00 zł. `stale-net` browser mutation leaves −20,00 zł and fails that header assertion. Pure `range replacement deletes missing rows, inserts a new row in order, replaces rows and whole-day nets` catches the corresponding helper mutation. Existing `AC17: three keyset pages, ties at both boundaries, and an insert above the cursor` also checks the whole-day net while only part of the day is held. |
| Failed re-read | **Satisfied** | `failed re-read preserves rows and standing patch silently; the next render retries`: first request is 503, 120 rows and the chosen badge remain, no list error appears, next pick triggers a successful read. `bad-failure` mutation deletes the rows and fails the badge assertion. |

### Miesiąc supplement

`tests/list-3b-client/month-address.test.ts`, `Miesiąc provider address bounds select-all to the shown month, not the whole stream`, proves the provider query contains both the month and `zakres=miesiac`. Removing `zakres` on the copy fails (expected `miesiac`, got null).

Browser `Miesiąc select-all is bounded despite uncategorised rows in other months` follows Miesiąc's overflow link, selects all, and obtains 40 rows, not the household's 120. The direct instruction “on Miesiąc, Wszystkie bez kategorii” is **not testable as written**: `miesiac/uncategorised-list.tsx` explicitly has no selection gesture or selection bar. I did not invent that UI; the test covers the existing link flow and the automatic test covers the separately declared provider fix.

## Deviations judged

| Declared deviation | Judgment |
|---|---|
| Open range edges at the real ends | Accepted: admits newly synced/new cash rows beyond an exhausted edge. `empty run has no range; bounded edges use inclusive held keys; completed edges admit newly synced rows` passes; closing the top edge mutation fails. |
| Anchor visible rows rather than the first held row | Accepted: matches the row-on-screen requirement more directly. Real browser measurement and removal-of-compensation mutation demonstrate it. |
| Selection months forwarded on all screens without scope | Accepted for the exercised list and existing Home flows; declared Miesiąc provider query is separately tested. Details' months forwarding was not independently exercised. |
| serverCategories only for sort=kategorie | Accepted for chronological stream state, including other-member category changes and stale-answer races. No separate amount-sort freshness browser test was added. |

## Adversarial cases

- **Stale response after a second pick:** the first response is fetched before the second pick, delayed, then delivered; observers on both acted rows detect no old-category flash. Removing the sequence guard is caught.
- **Second member changes an older month's category:** visible after the first member's next refresh; passes.
- **Second member changes my comment:** the range response is correct but the drawn comment remains mine; fails.
- **New cash row inside the held run:** added through the other member's form, waited for its saved list UI, then first-session refresh inserts it without moving the anchor; passes.
- **Cash form return after paging:** loses the held run; fails.
- **Duplicate/overlapping page rows and tied dates:** helper merge produces no duplicates; removing deduplication is caught.
- **Range response arrives after both page directions:** helper preserves the pages outside the requested range; range-replacement mutation is caught. This is a pure interleaving test, not a measured browser race.
- **Missing/deleted row and a cash row moving into the range:** helper removes missing rows and keeps the moved row exactly once; caught by range-replacement mutation. A browser measurement of deletion's scroll compensation was not performed.
- **Selection across months followed by an address change:** new browser test checks full navigation reset; existing `selection: all uncategorised reaches beyond page one under a filter, and a changed address ends the selection` additionally exercises a client-side filter change; both pass.
- A simultaneous fast-fling pair of newer requests and all page/read race permutations were not independently browser-tested.

## Mutations — outside the repository only

Pure copies: `/tmp/list3b-mutants/{duplicates,no-newer,no-range-replace,stale-day-net,closed-edges}`. Browser copy: `/tmp/list3b-browser-mutant` (source, tests, local config/environment and an APFS clone of installed dependencies; not a linked worktree). No dependency installation. Each browser mutation is enabled only by that copy's test `addInitScript` and localStorage flag.

| Mutation | Result |
|---|---|
| Remove helper deduplication | 1 helper test failed, 5 passed. |
| Remove helper newer rows | 2 helper tests failed, 4 passed. |
| Keep old rows instead of replacing the range | 4 helper tests failed, 2 passed. |
| Keep old range day nets | 1 helper test failed, 5 passed. |
| Close the exhausted top edge | 1 helper test failed, 5 passed. |
| Remove Miesiąc provider's zakres | 1 month-address test failed. |
| Disable layout scroll compensation | AC2 failed its pixel bound: expected ≤1 px, received 4070 px. |
| Disable newer fetching | Empty-opening test failed. |
| Disable older fetching | AC1 failed. |
| Let an older read retire newer patches | Fresh-category test's no-flash observer failed. |
| Delete held rows on range-read failure | Failed-read test failed. |
| Omit bulk months | AC31 failed; the drawer's category searchbox never appeared. |
| Retain a non-null terminal newer cursor | **Initially survived** the single-top-visit test. I strengthened the test, without altering any implementation: exactly two requests and re-enter both sentinels. Re-run failed, expected 2 / got 3. |
| Keep stale day nets in the browser range merge | Older-day header assertion failed: expected −19,00 zł, displayed −20,00 zł. |
| Disable range re-read on refresh | Cash-insertion test failed: expected one range request, got zero. |

The comment and cash-return failures need no artificial mutation: they fail against the original code. No passing result is claimed for those criteria.

## Existing tests changed intentionally

- `tests/e2e/home.spec.ts`, #52: Transakcje now sends the selected row's month, rather than omitting `months` (§4.9/design item 7). All other checks retained.
- `tests/e2e/cash.spec.ts:121`, #82/§4.4: moving the row to a newer month keeps it visible in the stream (§4.2), not absent. All other return/details checks retained.
- `tests/month/smooth-95.test.ts` and `tests/split-s2/plain-baseline.test.ts`: historical byte captures additionally normalize only the deliberately added `&zakres=miesiac` in the provider's `query`, as they already do for links. Historical fixture/hash unchanged; a new explicit month-address test asserts the new query contract and catches its removal. These are intentional address-design changes, not weakened financial expectations.
- No failing implementation test removed or skipped. Initial test-authoring errors (dialog name, Next's empty route-announcer alert, and attempting a selection gesture on Miesiąc's compact preview) were corrected to the actual accessible screen flow. Both genuine failures remain.
- Known `home.spec.ts:46` flake: not reproduced in these full runs; no fix. I did not repeat the implementer's 40-run experiment.

## Independent measurements, scope and cleanup

- Current full Vitest: 2551 passed, 1 skipped = the existing 2544 passing tests plus seven added pure tests. All 3a route/data suites were run, not accepted from the prior verdict.
- Browser suite: 101 tests = the existing 86 executable tests, five opt-in skips, and ten new tests. Existing executable tests pass; two new tests fail. The historical commit `39fff84` itself was not rerun.
- Browser logged `3b WebKit prepend delta px: 0 overflow-anchor support: true`. This is installed WebKit emulation, not evidence of support on the owner's actual iOS Safari.
- Shared-data changes use invented fixtures; every new browser test resets the household after itself. Every browser run's global teardown replays local migrations. No real-data or credential directory was opened. App Supabase URL was checked to be local without displaying keys.
- First raw `npm test` had three failures: two deliberate Miesiąc-query baseline changes above, and the verifier wrapper test inherited this run's `FINHUB_CODEX_VERIFIER_EFFORT=medium` while expecting its default `high`. Final full run used `env -u FINHUB_CODEX_VERIFIER_EFFORT npm test`; all 2551 tests passed. The wrapper test was not changed.
- Lint has one existing warning in `tests/split-s2/figures.test.ts:156` (`_raw` unused); zero errors.
- **Unrequested implementation work:** none found in the two implementation commits. The declared deviations and separate Miesiąc fix are above. No month headers, switcher-following, filter-screen change, database migration or extra dependency appeared.

## Verbatim command output

### npm run typecheck

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

### npm run lint

```text

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)

```

### env -u FINHUB_CODEX_VERIFIER_EFFORT npm test

```text
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]

 Test Files  185 passed (185)
      Tests  2551 passed | 1 skipped (2552)
   Start at  14:53:56
   Duration  161.78s (transform 879ms, setup 0ms, import 3.53s, tests 146.53s, environment 7ms)

```

### npm run test:e2e

```text
  ✓   85 [webkit-iphone] › tests/e2e/transakcje.spec.ts:639:3 › 3b held stream › AC1: scrolling down crosses both month boundaries without a tap (689ms)
  ✓   86 [webkit-iphone] › tests/e2e/transakcje.spec.ts:646:3 › 3b held stream › §4.1/AC34: older row pick never flashes back; other member wins after refresh; whole-day net changes (5.9s)
  ✘   87 [webkit-iphone] › tests/e2e/transakcje.spec.ts:695:3 › 3b held stream › §4.1: a comment changed by the other member replaces my standing comment after the next refresh (6.9s)
(node:3765) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   88 [webkit-iphone] › tests/e2e/transakcje.spec.ts:723:3 › 3b held stream › failed re-read preserves rows and standing patch silently; the next render retries (1.5s)
  ✓   89 [webkit-iphone] › tests/e2e/transakcje.spec.ts:743:3 › 3b held stream › AC31: select-all includes unseen months; manual selection spans months; address resets selection (5.0s)
  ✓   90 [webkit-iphone] › tests/e2e/transakcje.spec.ts:770:3 › 3b held stream › Miesiąc select-all is bounded despite uncategorised rows in other months (1.6s)
  ✓   91 [webkit-iphone] › tests/e2e/transakcje.spec.ts:785:3 › 3b held stream › cash added by another session enters held range on refresh without a jump or restart (1.8s)
  ✘   92 [webkit-iphone] › tests/e2e/transakcje.spec.ts:820:3 › 3b held stream › cash edit inside held range returns without restarting at the opening page (7.2s)
(node:3810) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   93 [webkit-iphone] › tests/e2e/wiecej.spec.ts:21:1 › AC13: Więcej shows healthy banks, today's backup, the signed-in member by name, the household when set, and the job-4 links; the other member sees their own name (716ms)
[WebServer] category add failed FH001
[WebServer] category add failed FH002
[WebServer] category add failed FH003
  ✓   94 [webkit-iphone] › tests/e2e/wiecej.spec.ts:70:1 › Kategorie AC1/AC2/AC18: add names three distinct failures, offers Inne, then the category appears in the list and the drawer in its group's colour (1.2s)
[WebServer] category rename failed FH001
  ✓   95 [webkit-iphone] › tests/e2e/wiecej.spec.ts:107:1 › Kategorie AC2/AC3/AC6/AC7: a rename shows on the row, the drawer and Miesiąc; retiring leaves the old transactions their badge but the picker without it; restoring brings it back (1.9s)
  ✓   96 [webkit-iphone] › tests/e2e/wiecej.spec.ts:153:1 › Kategorie AC7/§4.1: every menu in a scrolling iPhone list works; inactive rows dim their text and dot but not their menu (4.2s)
  ✓   97 [webkit-iphone] › tests/e2e/wiecej.spec.ts:216:1 › Sprzedawcy AC9/§4.2/§9/AC17: one row per pair and per settings-only merchant, counts that ignore paired and expired holds, name and kind from the latest visible row, texts, order, and chips that count what they show (915ms)
  ✓   98 [webkit-iphone] › tests/e2e/wiecej.spec.ts:321:1 › Sprzedawcy AC10/AC11/AC14: change a merchant's category and turn always-ask on and off through the sheet; forget a pair and a settings-only row (1.4s)
  ✓   99 [webkit-iphone] › tests/e2e/wiecej.spec.ts:375:1 › Połączenia AC10: a renewal box with the four steps verbatim and the command for the card's own bank, which Kopiuj copies (319ms)
  ✓  100 [webkit-iphone] › tests/e2e/wiecej.spec.ts:428:1 › manual balances › manual AC2/AC3/AC6/AC7/AC14/AC23: Więcej creates an item in each group, refuses bad names, and Home shows it in a row that is not a control (2.5s)
  ✓  101 [webkit-iphone] › tests/e2e/wiecej.spec.ts:468:1 › manual balances › manual AC4/AC5/AC12/AC13/AC25/AC26: the item screen focuses the amount, shows the change bar after it, keeps history, refuses bad renames, and archives only after confirmation (2.8s)


  1) [webkit-iphone] › tests/e2e/transakcje.spec.ts:695:3 › 3b held stream › §4.1: a comment changed by the other member replaces my standing comment after the next refresh 

    Error: expect(locator).toContainText(expected) failed

    Locator: getByText('invented-3b-8f0bc0c9-103', { exact: true }).locator('xpath=ancestor::li')
    Expected substring: "Invented other member comment"
    Received string:    "invented-3b-8f0bc0c9-103Bez kategoriiINVENTED_HOUSEHOLD_MARKER_05776454−1,00 złInvented first comment"
    Timeout: 5000ms

    Call log:
      - Expect "toContainText" getByText('invented-3b-8f0bc0c9-103', { exact: true }).locator('xpath=ancestor::li') with timeout 5000ms
      - waiting for getByText('invented-3b-8f0bc0c9-103', { exact: true }).locator('xpath=ancestor::li')
        14 × locator resolved to <li class="relative overflow-hidden rounded-[10px] select-none [-webkit-touch-callout:none] [touch-action:pan-y_pinch-zoom] ">…</li>
           - unexpected value "invented-3b-8f0bc0c9-103Bez kategoriiINVENTED_HOUSEHOLD_MARKER_05776454−1,00 złInvented first comment"


      717 |     const answer = await response.json() as { rows: { id: string; comment: { body: string } | null }[] };
      718 |     expect(answer.rows.find(r => r.id === target.id)?.comment?.body).toBe('Invented other member comment');
    > 719 |     await expect(row(page, target.label)).toContainText('Invented other member comment');
          |                                           ^
      720 |     await expect(row(page, target.label)).not.toContainText('Invented first comment');
      721 |   });
      722 |
        at /path/to/finhub/tests/e2e/transakcje.spec.ts:719:43

    Error Context: test-results/transakcje-3b-held-stream--85aa8-ment-after-the-next-refresh-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-3b-held-stream--85aa8-ment-after-the-next-refresh-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/transakcje-3b-held-stream--85aa8-ment-after-the-next-refresh-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/transakcje-3b-held-stream--85aa8-ment-after-the-next-refresh-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2) [webkit-iphone] › tests/e2e/transakcje.spec.ts:820:3 › 3b held stream › cash edit inside held range returns without restarting at the opening page 

    Error: expect(locator).toContainText(expected) failed

    Locator: getByText('invented-3b-ac385e24-cash', { exact: true }).locator('xpath=ancestor::li')
    Expected substring: "−8,00 zł"
    Timeout: 5000ms
    Error: element(s) not found

    Call log:
      - Expect "toContainText" getByText('invented-3b-ac385e24-cash', { exact: true }).locator('xpath=ancestor::li') with timeout 5000ms
      - waiting for getByText('invented-3b-ac385e24-cash', { exact: true }).locator('xpath=ancestor::li')


      829 |     await page.getByRole('button', { name: 'Zapisz', exact: true }).click();
      830 |     await expect(page).toHaveURL(address(marker, month));
    > 831 |     await expect(row(page, label)).toContainText('−8,00 zł');
          |                                    ^
      832 |     await expect(page.locator('main li')).toHaveCount(121);
      833 |     expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
      834 |   });
        at /path/to/finhub/tests/e2e/transakcje.spec.ts:831:36

    Error Context: test-results/transakcje-3b-held-stream--d2027-tarting-at-the-opening-page-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-3b-held-stream--d2027-tarting-at-the-opening-page-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/transakcje-3b-held-stream--d2027-tarting-at-the-opening-page-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/transakcje-3b-held-stream--d2027-tarting-at-the-opening-page-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2 failed
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:695:3 › 3b held stream › §4.1: a comment changed by the other member replaces my standing comment after the next refresh 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:820:3 › 3b held stream › cash edit inside held range returns without restarting at the opening page 
  5 skipped
  94 passed (3.0m)
```

### Local database cleanup check

```text
transactions=0
accounts=0
bank_connections=0
activity_log=0
household_members=0
auth.users=0
```

## Verbatim mutation output tails

### Pure mutation: duplicates

```text


 Test Files  1 failed (1)
      Tests  1 failed | 5 passed (6)
   Start at  14:42:36
   Duration  87ms (transform 15ms, setup 0ms, import 20ms, tests 4ms, environment 0ms)

```

### Pure mutation: no-newer

```text


 Test Files  1 failed (1)
      Tests  2 failed | 4 passed (6)
   Start at  14:42:37
   Duration  82ms (transform 13ms, setup 0ms, import 18ms, tests 4ms, environment 0ms)

```

### Pure mutation: no-range-replace

```text


 Test Files  1 failed (1)
      Tests  4 failed | 2 passed (6)
   Start at  14:42:37
   Duration  84ms (transform 13ms, setup 0ms, import 19ms, tests 5ms, environment 0ms)

```

### Pure mutation: stale-day-net

```text


 Test Files  1 failed (1)
      Tests  1 failed | 5 passed (6)
   Start at  14:42:37
   Duration  85ms (transform 14ms, setup 0ms, import 19ms, tests 4ms, environment 0ms)

```

### Pure mutation: closed-edges

```text


 Test Files  1 failed (1)
      Tests  1 failed | 5 passed (6)
   Start at  14:42:38
   Duration  81ms (transform 13ms, setup 0ms, import 18ms, tests 4ms, environment 0ms)

```

### Pure mutation: month

```text


 Test Files  1 failed (1)
      Tests  1 failed (1)
   Start at  14:48:31
   Duration  155ms (transform 66ms, setup 0ms, import 88ms, tests 4ms, environment 0ms)

```

### Six isolated browser mutations

```text

  6 failed
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:603:3 › 3b held stream › AC2: prepend preserves visible anchor within 1 px, reaches today in order and stops requesting 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:632:3 › 3b held stream › empty opening automatically loads newer rows and never draws an empty state 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:640:3 › 3b held stream › AC1: scrolling down crosses both month boundaries without a tap 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:647:3 › 3b held stream › §4.1/AC34: older row pick never flashes back; other member wins after refresh; whole-day net changes 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:724:3 › 3b held stream › failed re-read preserves rows and standing patch silently; the next render retries 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:744:3 › 3b held stream › AC31: select-all includes unseen months; manual selection spans months; address resets selection 
```

### Terminal cursor mutation after strengthening

```text
(node:3354) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
3b WebKit prepend delta px: 0 overflow-anchor support: true
  ✘  1 [webkit-iphone] › tests/e2e/transakcje.spec.ts:603:3 › 3b held stream › AC2: prepend preserves visible anchor within 1 px, reaches today in order and stops requesting (1.2s)


  1) [webkit-iphone] › tests/e2e/transakcje.spec.ts:603:3 › 3b held stream › AC2: prepend preserves visible anchor within 1 px, reaches today in order and stops requesting 

    Error: expect(received).toBe(expected) // Object.is equality

    Expected: 2
    Received: 3

      622 |     await page.evaluate(() => window.scrollBy(0, -100000));
      623 |     await expect(row(page, entries[0]!.label)).toBeVisible();
    > 624 |     expect(requests).toBe(2); // Exactly the 50 + 10 newer rows, not a duplicate terminal request.
          |                      ^
      625 |     const labels = await page.locator('main li').allTextContents();
      626 |     expect(labels.map(text => entries.find(e => text.includes(e.label))!.id)).toEqual(entries.slice(0,110).map(e => e.id));
      627 |     const atTop = requests;
        at /private/tmp/list3b-browser-mutant/tests/e2e/transakcje.spec.ts:624:22

    Error Context: test-results/transakcje-3b-held-stream--841f0--order-and-stops-requesting-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-3b-held-stream--841f0--order-and-stops-requesting-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/transakcje-3b-held-stream--841f0--order-and-stops-requesting-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/transakcje-3b-held-stream--841f0--order-and-stops-requesting-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:603:3 › 3b held stream › AC2: prepend preserves visible anchor within 1 px, reaches today in order and stops requesting 
```

### Stale browser net

```text
    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:647:3 › 3b held stream › §4.1/AC34: older row pick never flashes back; other member wins after refresh; whole-day net changes 
```

### No cash range re-read

```text
    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:789:3 › 3b held stream › cash added by another session enters held range on refresh without a jump or restart 
```

Does this step meet its criteria? No.
