# Budget E1 (#132), independent verification — 2026-10-28

Working tree: `verify/budget-e1`, HEAD `16a40c3`; implementation diff `7db2fb5..e412bcc` read. Only `tests/` changed; no commit. Invented fixtures only. No production or bank access. This report lives under `tests/` to respect the brief's write boundary.

## Findings

1. **R3 — hidden lines are appended, not merged back into annual order.** `src/app/(app)/miesiac/budzet/lines-card.tsx:119` builds `[...shown, ...hidden]`. A category with the largest annual plan, but zero planned/actual in the shown month, moves below smaller annual lines when revealed. `components.test.ts`, **R3 expanded hidden lines occupy their YEAR-order slots**, fails with expected `[Bez planu, Żywność i chemia, Drobne wydatki]`, actual `[Żywność i chemia, Drobne wydatki, Bez planu]`. The fixture has the large amount in January and zero in June: this is a reachable state, not an inconsistent annual total.
2. **R1 — future-month preservation is not implemented by Przepływ.** The switch carries the correct URL, but `src/app/(app)/miesiac/page.tsx` still uses `resolveMonth`, whose `calendar.ts:163` clamps future months to today. Browser reproduction: expected “Listopad 2026”, received “Październik 2026”; exact output below.
3. **AC56 remains unverified.** Spec §11 explicitly requires /cto's post-deploy production measurement, ten opens, tap to visible figures, median < 1 s. This verifier must not access real household data. Local timing is diagnostic only, never a substitute.
4. **Installed dependencies do not match the pinned release.** Local Next is `16.3.8`; package.json pins `16.4.3`. The production-mode build and screenshots therefore cannot certify the pinned runtime. No dependency/configuration was changed.

## Per-criterion verdicts

Test paths below are under `tests/budget-e1/`, unless qualified.

| Criterion | Verdict | Evidence |
|---|---|---|
| AC40 | satisfied | `screen.test.ts`: **AC40/R6 flagged expense is separate under its category and outside**; `page.test.ts`: **render the values and links, not just the view model**. Separate one-off row and outside entry both rendered. |
| AC49 | satisfied | `screen.test.ts`: **AC49/R2 exact grosze feed each summary and line** and **AC49 full §4.8 totals**. Includes line refund, item payment/refund, flagged expense, both directions of cross-side pinning. Actual and planned rendered by `page.test.ts`. |
| AC51 | satisfied | **AC51 only flagged expenses, zero-plan debits, retired-without-line pieces**. Exact membership, sign and net total; credits of zero-plan lines, pinned, excluded, uncategorised and outside-side entries stay absent. |
| AC52 | satisfied | **AC52 uncategorised pieces counted, filtered link**; zero hidden, positive count and `bez=1`/month link rendered; mixed currencies retain the count. |
| AC53 | satisfied | **AC53 Drobne exposes every member actual including zero and refund**; browser expansion evidence below. |
| AC54 | satisfied | **AC54 frozen baseline beside changed current plan; never shown on a draft** plus baseline rendered by `page.test.ts`. Both sides round independently. |
| AC55 | satisfied | **AC55 pin-only items from previous and next year**. Own-year payment/refund-only entries and other-year pinned entries included once; irrelevant entries absent; status and foreign-year text retained. Previous-year refunds in B2 are expressly deferred to #165. |
| AC56 | not testable as written in this environment | Requires production, per the spec's clarified method. No production access attempted. Local build timing does not satisfy it. No valid production timing mutation was possible. |
| §4.10 B2 | satisfied | Component callback uses the requested year and emits `from=empty_month`; e2e exercises actual creation on March without navigating away. |
| R1 | **not satisfied** | Cookie/recognition unit test; historical round-trip and future-month browser test. Future Przepływ is clamped; URL preservation alone is insufficient. |
| R2 | satisfied | `money.test.ts` half-up boundaries ±.49/±.50, ±1.49/±1.50, sub-50 amounts, thousand separator; default formatter and transaction amounts retain grosze. Totals round exact sums, not displayed rows. |
| R3 | **not satisfied** | Annual-net read test and visible-line order test pass; hidden-line reveal test fails (finding 1). |
| R4 | satisfied | Three plan/actual boundary cases on both sides in `screen.test.ts`; correct zero and over-plan copy, signs and tone flags. Real JSX applies red to expense overrun and accent to inflow surplus. Screenshots below. |
| R5 | satisfied | `components.test.ts`: **create refusal plan-exists retains copy and plan-exists refreshes**. Checks exact copy and refresh callback. |
| R6 | satisfied | **AC40/R6** asserts multi-piece category AND month URL. Single-piece details link is rendered by `page.test.ts`. |
| R7 | satisfied | **R7 retired flagged inflow appears exactly once with date, plus amount and net total**. |
| R8 | satisfied | **R8 B1e boundary dates**: 31 October, 1 November, 31 December, non-current month, next-year draft and approved. |
| R9 | satisfied | **R9 sheet includes only plan years plus current**; B2 suggestion clause conditional; four refusal copy cases; mixed-currency count; usage tests cover all accepted enums and actual month event callbacks, both device widths for creation. |

## Test changes and adversarial cases

- Added `tests/budget-e1/{fixtures.ts,screen.test.ts,money.test.ts,components.test.ts,page.test.ts,entry.test.ts,year-totals.test.ts,mutate.mjs}`. Tests derive expected money from the spec's arithmetic, not the implementation's return values. React callback harness replaces scheduling/I/O only; the page/line render test uses real React static rendering.
- Updated `tests/usage/{contract.ts,catalogue.test.ts}` from the approved usage-event document: exactly two new events, independent property/enum transcription, navigation classification. Existing assertions retained.
- Extended existing `tests/e2e/miesiac.spec.ts` for cookies, month navigation, focus, expansion, one B2 happy path and an explicitly local-only timing diagnostic. No new task-named e2e file.
- Supplied an unset-cookie request context in `tests/speed-114/rounds.test.ts`: E1 adds a `cookies()` dependency to the directly called page. Preserved every original round/count assertion.
- Extended existing auth page/RSC matrices with `/miesiac/budzet`; added screenshot case to existing `screens.shots.spec.ts` and invented frame seed in `_support/budget.ts`.
- Adversarial cases: 49-grosze rows summing past the half-złoty boundary; negative half-up; zero with no sign; refunds; opposite-side pins; flagged + retired overlaps/deduplication; zero-plan credit retained in a line; a pinned zero-plan debit absent outside; uncategorised and excluded input; zero Drobne members; mixed currencies; year-net ties, negative annual total, and hidden high-ranked category; old/next-year pin-only items; approved vs draft; duplicate-plan refusal; November boundary; cookie invalid values; month event deduplication/privacy.
- First authoring run exposed invalid fixtures (uncategorised split with no remainder category; Drobne members without a Drobne line; a transaction whose date did not follow the tested month). Corrected those impossible/mismatched fixtures, not valid failing expectations. The actual hidden-order assertion remains failing.

## Mutation checks

`node tests/budget-e1/mutate.mjs`: source copies outside the repository, restored/deleted afterwards. Every selected test first passes on its unmodified external copy. No implementation in the checkout changed.

| Criterion | Mutation | Outcome |
|---|---|---|
| AC40 | omit rendered one-off rows | caught |
| AC49 | display planned instead of actual expenses | caught |
| AC51 | omit outside-plan entries | caught |
| AC52 | force count to zero | caught |
| AC53 | force all Drobne actuals to zero | caught |
| AC54 | use current plan as frozen baseline | caught |
| AC55 | omit pin-only items | caught |
| AC56 | not attempted: production performance gate unavailable | not testable |
| §4.10 | create the wrong year | caught |
| R1 | ignore budget cookie | caught |
| R2 | round exact .50 down | caught |
| R3 | reverse annual ordering | caught |
| R4 | restore negative-shortfall wording | caught |
| R5 | omit duplicate-plan refresh | caught |
| R6 | serialize wrong month on category links | caught |
| R7 | omit retired-category outside rows | caught |
| R8 | show card from October | caught |
| R9 | omit current year from sheet | caught |

Two initial, ineffective mutations survived and are not hidden: suppressing the null-line one-off *fallback* made no difference because the supplied loader already lists that piece in `outsidePlan`; removing current year from *bounds* did not mutate the sheet criterion. Retargeted the actual behaviours (retired outside rows and sheet years), and both were caught. The fallback-only branch is not independently proven by this run.

## Frames, scope and environment

- User-visible deviations already declared by the implementer remain: no `Plan roku ›` link; B9 goes to January's month screen instead of the planning grid; no item add/navigation controls; refunded-line metadata omits the percentage/delay (`refundowana · plan netto` rather than `refundowana 80%, po 1 mies. · plan netto`). These are not pixel-only deviations. E2/E4 deferrals must not be mistaken for fully matching B1/B2/B9; /pm-cpo still needs to review the supplied screenshots.
- R2/R3/R4 supersede the older exported formatting/order note, so whole-złoty and annual order are not frame defects.
- Frame summary amounts and detailed rows are not an arithmetically consistent complete dataset. Seeded the frame's category/item rows and amounts, with dates moved to today's Warsaw month; let the actual loader compute totals. Did not forge summary figures to match the drawing.
- No unrequested feature or dependency found in the implementation diff. New view cookie, formatter option, annual-total read, route/catalogue entries and creation controls serve the requested screen/decisions. The declared missing controls above are omissions, not bonus work.

## Browser results and test-authoring corrections

- Actual budget route access tests pass for anon, aal1, aal2 non-member and revoked cookies; both ordinary page redirects and raw RSC are exercised. The Miesiąc tab remains highlighted.
- Historical cookie round-trip, explicit keyboard focus return, Drobne expansion and B2 creation pass. Future switch remains a real failure in repeated runs.
- The first focus probe assumed a Safari tap focused its button; it did not. Corrected the input to focus the trigger and open with Enter, preserving the focus-return assertion. The explicit keyboard case passes.
- One broad text replacement accidentally inserted that *new* budget focus assertion into two old month-close tests. The expanded regression run caught this. Restored those old test bodies verbatim, scoped the new assertion to the budget case, and reran the whole files: only the real future-month failure remains. No original assertion was removed or relaxed.
- Initial full `npm run check`: 9 failed / 5404 passed / 1 skipped. Three errors were the new page-cookie request context missing from the old direct-page harness; after adding that context, all 29 speed tests passed. The other two speed-output failures also passed unchanged in that isolated rerun; the condition explaining the full-run difference is not identified, so the later green is **not** a retraction of the earlier red. Three push-P4 failures concerned backup age/delivery; no change made there. The final full run is recorded below separately.

## Screenshot paths

All ten production-mode screenshots were captured and the representative approved/expanded, sheet and surplus states visually inspected. These are from the installed Next 16.3.8 runtime, not proof of the pinned 16.4.3 build. The full-page capture keeps fixed bars/dialog backdrops at viewport coordinates; that artefact is not a member-facing layout defect.

```text
/tmp/budget-e1-shots/B1-pxP5T-approved-current.png
/tmp/budget-e1-shots/B1-pxP5T-draft.png
/tmp/budget-e1-shots/B1-pxP5T-drobne-expanded.png
/tmp/budget-e1-shots/B1-pxP5T-expenses-over-plan.png
/tmp/budget-e1-shots/B1-pxP5T-inflows-over-plan.png
/tmp/budget-e1-shots/B1b-jdgvW-month-sheet.png
/tmp/budget-e1-shots/B1c-F0ZlHh-mixed.png
/tmp/budget-e1-shots/B2-pbuSC-no-plan.png
/tmp/budget-e1-shots/B9-XEjhc-more-create-plan.png
/tmp/budget-e1-shots/B9-XEjhc-more-existing-plan.png
```

The fixture includes the frame's seven Drobne categories (all shown on expand), 11 quiet lines, amounts for lines/items, previous-month paid language item with overdue refund, a previous-month unpaid car item, foreign-year deposit, one-off, zero-plan debit, retired piece and three uncategorised entries. B2 is the allowed no-source-plan variant (no suggestions clause). No November-only card was forced into production code in October.

## Verbatim validation evidence


### Static checks (`npm run typecheck`; `npm run lint`)

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/push-p4/decide.test.ts
  311:21  warning  '_closed' is assigned a value but never used  @typescript-eslint/no-unused-vars

/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 2 problems (0 errors, 2 warnings)

```

### Production-mode build (`npm run build`, exit 0)

```text

> finhub@0.1.0 build
> next build

▲ Next.js 16.3.8 (Turbopack)
- Environments: .env.local
✓ Running next.config.ts took 61ms
- Experiments (use with caution):
  · serverActions

  Creating an optimized production build ...
✓ Compiled successfully in 1794ms
  Running TypeScript ...
  Finished TypeScript in 16.0s ...
  Collecting page data using 9 workers ...
  Generating static pages using 9 workers (0/29) ...
  Generating static pages using 9 workers (7/29) 
├ ƒ /miesiac/budzet


ƒ Proxy (Middleware)

○  (Static)   prerendered as static content
ƒ  (Dynamic)  server-rendered on demand

```

### First `npm run check` tail (exit 1, before cookie harness correction)

```text
     48|   }
 ❯ measure tests/speed-114/rounds.test.ts:125:3
 ❯ tests/speed-114/rounds.test.ts:200:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[8/9]⎯


 Test Files  4 failed | 305 passed (309)
      Tests  9 failed | 5404 passed | 1 skipped (5414)
   Start at  23:52:42
   Duration  531.22s (transform 2.46s, setup 0ms, import 9.47s, tests 500.93s, environment 13ms)

```

### Isolated unchanged speed-output and corrected-context round tests (exit 0)

```text

 Test Files  2 passed (2)
      Tests  29 passed (29)
   Start at  00:02:41
   Duration  6.04s (transform 310ms, setup 0ms, import 466ms, tests 5.43s, environment 0ms)

```

### Focused `npx vitest run tests/budget-e1 tests/usage` (exit 1)

```text

 RUN  v4.1.12 /path/to/finhub

 ❯ tests/budget-e1/components.test.ts (10 tests | 1 failed) 141ms
   × budget-e1 R3 expanded hidden lines occupy their YEAR-order slots, not appended after smaller lines 9ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-e1/components.test.ts > budget-e1 R3 expanded hidden lines occupy their YEAR-order slots, not appended after smaller lines
AssertionError: expected [ 'Żywność i chemia', …(2) ] to deeply equal [ 'Bez planu', …(2) ]

- Expected
+ Received

  [
-   "Bez planu",
    "Żywność i chemia",
    "Drobne wydatki",
+   "Bez planu",
  ]

 ❯ tests/budget-e1/components.test.ts:42:16
     40|  const f=()=>LinesCard({title:'WYDATKI · LINIE',section,remainingLabel…
     41|  const lines=nodes(render(f)).filter(n=>n.props.line).map(n=>(n.props.…
     42|  expect(lines).toEqual(['Bez planu','Żywność i chemia','Drobne wydatki…
       |                ^
     43| });
     44| it.each(['aal1','non-member'])('budget-e1 route refuses %s before any …

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 15 passed (16)
      Tests  1 failed | 208 passed (209)
   Start at  23:59:15
   Duration  2.90s (transform 372ms, setup 0ms, import 671ms, tests 521ms, environment 1ms)

```

### Mutation runner tail (exit 0)

```text
AssertionError: expected true to be false // Object.is equality
R9: CAUGHT
 FAIL  tests/budget-e1/screen.test.ts > budget-e1 independently derived §4.8 display contract > R9 sheet includes only plan years plus current, descending; B2 suggestion clause only with previous plan
AssertionError: expected [ 2028, 2024 ] to deeply equal [ 2028, 2027, 2024 ]
§4.10: CAUGHT
 FAIL  tests/budget-e1/components.test.ts > budget-e1 §4.10 create success requests same year and reports from empty_month; wide=false
 FAIL  tests/budget-e1/components.test.ts > budget-e1 §4.10 create success requests same year and reports from empty_month; wide=true
AssertionError: expected "vi.fn()" to be called with arguments: [ { year: 2028 } ]
Mutations caught: 17/17
```

### Auth and raw RSC checks, from the first production-mode phone run

```text
  ✓  1 [webkit-iphone] › tests/e2e/auth.spec.ts:367:1 › access: anon, a member at aal1 and an aal2 non-member get no page and no route handler; a member's malformed or unknown ids are refused (7.9s)
  ✓  2 [webkit-iphone] › tests/e2e/auth.spec.ts:400:1 › #114: all five screens return no household payload for anon, aal1, outsider or revoked cookies (1.2s)
```

### Final phone regression / screenshot run tail (exit 1)

```text
  ✓  18 [webkit-iphone] › tests/e2e/wiecej.spec.ts:153:1 › Kategorie AC7/§4.1: every menu in a scrolling iPhone list works; inactive rows dim their text and dot but not their menu (3.9s)
  ✓  19 [webkit-iphone] › tests/e2e/wiecej.spec.ts:216:1 › Sprzedawcy AC9/§4.2/§9/AC17: one row per pair and per settings-only merchant, counts that ignore paired and expired holds, name and kind from the latest visible row, texts, order, and chips that count what they show (874ms)
  ✓  20 [webkit-iphone] › tests/e2e/wiecej.spec.ts:321:1 › Sprzedawcy AC10/AC11/AC14: change a merchant's category and turn always-ask on and off through the sheet; forget a pair and a settings-only row (1.3s)
  ✓  21 [webkit-iphone] › tests/e2e/wiecej.spec.ts:375:1 › Połączenia AC10: a renewal box with the four steps verbatim and the command for the card's own bank, which Kopiuj copies (319ms)
  ✓  22 [webkit-iphone] › tests/e2e/wiecej.spec.ts:428:1 › manual balances › manual AC2/AC3/AC6/AC7/AC14/AC23: Więcej creates an item in each group, refuses bad names, and Home shows it in a row that is not a control (3.0s)
  ✓  23 [webkit-iphone] › tests/e2e/wiecej.spec.ts:468:1 › manual balances › manual AC4/AC5/AC12/AC13/AC25/AC26: the item screen focuses the amount, shows the change bar after it, keeps history, refuses bad renames, and archives only after confirmation (3.3s)
  ✓  24 [webkit-iphone] › tests/e2e/wiecej.spec.ts:562:3 › Powiadomienia › Więcej links to Powiadomienia (391ms)
  ✓  25 [webkit-iphone] › tests/e2e/wiecej.spec.ts:570:3 › Powiadomienia › AC4/AC2: in a Safari tab — whatever the permission — where notifications work and no button; the kinds stay editable; nothing asks (1.1s)
  ✓  26 [webkit-iphone] › tests/e2e/wiecej.spec.ts:587:3 › Powiadomienia › AC5c/AC2: the home-screen app with permission denied shows how to allow it in iOS Settings, and no button (570ms)
  ✓  27 [webkit-iphone] › tests/e2e/wiecej.spec.ts:597:3 › Powiadomienia › N1b/AC5: a stored subscription shows „Powiadomienia włączone na tym telefonie”; „Wyłącz na tym telefonie” deletes the row and unsubscribes, asking nothing (399ms)
  ✓  28 [webkit-iphone] › tests/e2e/wiecej.spec.ts:613:3 › Powiadomienia › AC5b: a browser subscription with no stored row (the sender deleted it) is not „on” (338ms)
  -  29 [webkit-iphone] › tests/e2e/wiecej.spec.ts:619:3 › Powiadomienia › AC1/AC2/AC3: permission not asked yet — „Włącz powiadomienia”; nothing asks on load or on return; the tap asks once, subscribes and stores this member's row
  -  30 [webkit-iphone] › tests/e2e/wiecej.spec.ts:638:3 › Powiadomienia › AC5b: permission granted, not subscribed — the button again; its tap subscribes with no new prompt
  -  31 [webkit-iphone] › tests/e2e/wiecej.spec.ts:652:3 › Powiadomienia › AC2/AC5c: a prompt answered „deny” stores nothing and shows the iOS Settings hint
  ✓  32 [webkit-iphone] › tests/e2e/wiecej.spec.ts:664:3 › Powiadomienia › no VAPID key: the button shows disabled with a not-available caption, and asks nothing (613ms)
  ✓  33 [webkit-iphone] › tests/e2e/wiecej.spec.ts:677:3 › Powiadomienia › §4.1 the member's kinds: a switch, the mode sheet and the threshold sheet show the change and keep it after a reload (942ms)


  1) [webkit-iphone] › tests/e2e/miesiac.spec.ts:434:2 › budget-e1 phone navigation › R1 switch to Przepływ must preserve a FUTURE budget month on screen, not just in the URL 

    Error: expect(locator).toContainText(expected) failed

    Locator: getByRole('group', { name: 'Wybór miesiąca' })
    Expected substring: "Listopad 2026"
    Received string:    "Październik 2026"
    Timeout: 5000ms

    Call log:
      - Expect "toContainText" getByRole('group', { name: 'Wybór miesiąca' }) with timeout 5000ms
      - waiting for getByRole('group', { name: 'Wybór miesiąca' })
        2 × locator resolved to <div role="group" aria-busy="false" aria-label="Wybór miesiąca" class="flex shrink-0 gap-1.5">…</div>
          - unexpected value ""
        12 × locator resolved to <div role="group" aria-busy="false" aria-label="Wybór miesiąca" class="flex items-center gap-1.5">…</div>
           - unexpected value "Październik 2026"


      436 |   await gotoHydrated(page,`/miesiac/budzet?miesiac=${future}`);
      437 |   await page.getByRole('navigation',{name:'Widok miesiąca'}).getByRole('link',{name:'Przepływ',exact:true}).click();
    > 438 |   await expect(page.getByRole('group',{name:'Wybór miesiąca'})).toContainText(monthLabel(future));
          |                                                                 ^
      439 |  });
      440 |  test('§4.10 B2 create stays on the shown month, now draft',async({page})=>{
      441 |   const y=Number(warsawToday().slice(0,4))+1;
        at /path/to/finhub/tests/e2e/miesiac.spec.ts:438:65

    Error Context: test-results/miesiac-budget-e1-phone-na-f29ad--screen-not-just-in-the-URL-webkit-iphone/error-context.md

    Error Context: test-results/miesiac-budget-e1-phone-na-f29ad--screen-not-just-in-the-URL-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/miesiac-budget-e1-phone-na-f29ad--screen-not-just-in-the-URL-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/miesiac-budget-e1-phone-na-f29ad--screen-not-just-in-the-URL-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/miesiac.spec.ts:434:2 › budget-e1 phone navigation › R1 switch to Przepływ must preserve a FUTURE budget month on screen, not just in the URL 
  3 skipped
  29 passed (1.4m)
```

### Local diagnostic only — budget-e1-e2e.log

```text
{"scenario":"budget-e1-local-production-build","samples":[120,122,112,124,143,143,138,139,134,114],"medianMs":129,"method":"Playwright click start to summary visible plus two animation frames, WebKit, local DB"}
```

### Local diagnostic only — budget-e1-e2e-recheck.log

```text
{"scenario":"budget-e1-local-production-build","samples":[108,111,111,112,110,110,113,113,114,113],"medianMs":111.5,"method":"Playwright click start to summary visible plus two animation frames, WebKit, local DB"}
```

### Local diagnostic only — budget-e1-e2e-final.log

```text
{"scenario":"budget-e1-local-production-build","samples":[149,129,115,139,120,124,109,110,128,122],"medianMs":123,"method":"Playwright click start to summary visible plus two animation frames, WebKit, local DB"}
```

## Final full suite and cleanup

Final `npm run check` exits 1: **3 failed, 5413 passed, 1 skipped (5417)**. Typecheck passed; lint has only the same two existing warnings. The remaining failures are the E1 hidden-line ordering assertion and the two unchanged `tests/speed-114/outputs.test.ts` assertions (extra new id; extra changed-filter row). Both repeated in the final full run, despite passing in isolation. Their full-run condition remains unexplained and their failures are retained, not waived. Push-P4 passed in this final run; its earlier failure is still recorded above.

Final phone run: **1 failed, 29 passed, 3 skipped**. Only the future-month R1 assertion fails. The three notification-permission cases are existing skips, not E1 exclusions. Auth's two actual-route/RSC tests passed in the preceding targeted run. No complete all-screen e2e suite was run: the reported regression scope is the Miesiąc/Więcej specs, budget shots, and the named auth matrices.

Cleanup is an **explicit local database reset**, not an assumed rollback. The final `npm run db:reset` exited 0 and replayed the migration chain; row counts below prove no transaction/account/connection, budget fixture, activity, membership or auth-user rows remain. Migration seed/settings rows remain as designed. No tests ran after this reset. Only `tests/` is modified; nothing is staged or committed.


### Final `npm run check`: verbatim failure tail (exit 1)

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-e1/components.test.ts > budget-e1 R3 expanded hidden lines occupy their YEAR-order slots, not appended after smaller lines
AssertionError: expected [ 'Żywność i chemia', …(2) ] to deeply equal [ 'Bez planu', …(2) ]

- Expected
+ Received

  [
-   "Bez planu",
    "Żywność i chemia",
    "Drobne wydatki",
+   "Bez planu",
  ]

 ❯ tests/budget-e1/components.test.ts:42:16
     40|  const f=()=>LinesCard({title:'WYDATKI · LINIE',section,remainingLabel…
     41|  const lines=nodes(render(f)).filter(n=>n.props.line).map(n=>(n.props.…
     42|  expect(lines).toEqual(['Bez planu','Żywność i chemia','Drobne wydatki…
       |                ^
     43| });
     44| it.each(['aal1','non-member'])('budget-e1 route refuses %s before any …

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯

 FAIL  tests/speed-114/outputs.test.ts > #114 AC4 — Home's open_app dependency and preserved new rule > uses the returned opening baseline: fresh rows appear once, then clear at the next later successful sync
AssertionError: expected [ Array(1) ] to deeply equal []

- Expected
+ Received

- []
+ [
+   "566f7dbc-4640-4f13-8eb8-b3e3bd10a1f4",
+ ]

 ❯ tests/speed-114/outputs.test.ts:95:32
     93|     await sql`update public.bank_connections set last_successful_sync_…
     94|     const second = await loadHome();
     95|     expect(second.data.newIds).toEqual([]);
       |                                ^
     96|     expect(second.recent.map((row) => row.id).sort()).toEqual([old, fr…
     97|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯

 FAIL  tests/speed-114/outputs.test.ts > #114 AC1 — manual histories and independent expected figures > changed/gap filters cannot leak new ids from broader cleared lookups or share clears across members
AssertionError: expected [ …(3) ] to deeply equal [ …(2) ]

- Expected
+ Received

  [
    "26f759a1-4280-4b1a-b257-e73cbc0039d0",
    "45ca7e4f-cc8c-4226-8071-2ad2db29c98c",
+   "356e6d2e-a5d4-4a5f-ba51-fca7355f1189",
  ]

 ❯ tests/speed-114/outputs.test.ts:221:48
    219|     await sql`insert into public.transaction_cleared (user_id, transac…
    220|     const filtered = await loadMonth(previous, { changedAfterClose: tr…
    221|     expect(filtered.rows.map((row) => row.id)).toEqual([cleared, kept]…
       |                                                ^
    222|     expect(filtered.newIds).toEqual([kept]);
    223|     expect(filtered.newIds).not.toContain(outside);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯


 Test Files  2 failed | 309 passed (311)
      Tests  3 failed | 5413 passed | 1 skipped (5417)
   Start at  00:08:35
   Duration  474.57s (transform 2.21s, setup 0ms, import 8.18s, tests 447.64s, environment 12ms)

```

### Final local `npm run db:reset` tail (exit 0)

```text
Applying migration 20261025180000_notify_large_spend_since.sql...
Restarting containers...
Finished supabase db reset on branch verify/budget-e1.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
{"transactions" : 0, "accounts" : 0, "bank_connections" : 0, "budget_plans" : 0, "budget_items" : 0, "budget_pins" : 0, "activity_log" : 0, "household_members" : 0, "auth_users" : 0}
```

Does this step meet its criteria? **No.**
