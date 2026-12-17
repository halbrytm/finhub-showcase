# Audit F3 / F11 / F27 — independent tests and screenshot evidence

2026-10-29. Checked commits `bc0be9d` and `98a38b6`, against `.ai/review/audit-f3-impl.md`,
`.ai/review/audit-f11-f27-impl.md` and `.ai/review/audit-f3-f11-f27.md`; findings F3/F11/F27 in the product audit.
No application source, migration, configuration or dependency changed. Authored files are under `tests/` only;
the requested screenshot scenario generated PNGs under `.ai/design/shots-f3-f11-f27/`.

## Verdicts

| Criterion | Verdict | Evidence |
| --- | --- | --- |
| H1 | satisfied | `tests/e2e/home.spec.ts`, `audit-f3 H1 H2 H3`: long-press Dziś, tap Wczoraj, both checkboxes checked, no details; unchecking Wczoraj preserves Dziś. |
| H2 | satisfied | Same test: exactly one selection count, Anuluj and Przypisz bar; select-all checks all three uncategorised rows across both days, not the already categorised fourth row. |
| H3 | satisfied | Same test: one real `Kategoria zaznaczonych` drawer with all three titles, count 3, bulk category appears on each row and remains after reload. Existing Transakcje bulk/undo flow also passes (`highlight` test). |
| H4 | not testable as written | “Everything else unchanged” is an unbounded invariant, with no before/after layout baseline supplied. Named checks pass: day headers and fold, seven-day/earlier expansion, cards/banner flow, highlights, refresh, and ordinary details navigation. Source diff leaves the cards and day-section layout classes unchanged. This is not proof of every other state. Existing #52 also remains red; see below. |
| R1 | satisfied | Seven Vitest cases in `amounts.test.ts` / `outside.test.ts`, plus `miesiac.spec.ts` audit test: real item data reaches the renderer, pending pieces (whole, split part, remainder) carry pending; four surfaces render grey/hourglass/sr-only text. Booked controls omit the marker. Browser additionally checks actual CSS, hourglass placement beneath the amount, and visually hidden screen-reader text. |
| R2 | satisfied | Same Vitest/browser cases: inflows on item, outside-plan, pin and pair rows in ink (pending in muted ink), no amount accent class; both pair directions/candidates exercised. Positive item saldo and planned refund remain accent, including computed CSS. |
| R3 | not testable as written | No unrelated copy edits were found in either implementation diff; existing month/picker navigation tests pass. “Nothing else changes in layout or copy” across every state has no bounded baseline. The five captures are ready for /pm-cpo, not an asserted frame approval. |
| Requested frame captures | satisfied | Opt-in `screens.shots.spec.ts -g audit-f3-f11-f27`, production build (`next build` + `next start`), WebKit iPhone, invented data; all five PNGs inspected. Manual /pm-cpo frame judgement remains outstanding. |

## Outstanding regression — unchanged existing #52 test

The broader browser run is **31 passed, 1 failed**. `tests/e2e/home.spec.ts:216` expects `Zaznaczono 2`.
Its expanded Home also contains the shared fixture's uncategorised February row (inserted after that member's
baseline), besides the two September rows. The new H2 correctly selects all three. The browser failure snapshot
shows `Pokaż 3 nowe z wcześniejszych dni`, all three checked, and `Zaznaczono 3`
(verbatim state in `home-52-state.log`).
This is a conflict between the old test's day-local fixture assumption and the new all-days criterion,
not evidence that H2 should select only two. I have neither changed that existing assertion nor removed the test.
The old test stops there, so its subsequent multi-month request assertions did not run in this pass.
/cto must resolve this test-contract/fixture conflict explicitly; this report does not call the suite green.

## Adversarial cases

- Deselect a cross-day row: the other day's row stays selected; passed.
- Select-all with an already categorised row alongside uncategorised rows: categorised row excluded; passed.
- Three selected rows across two days: one count, one drawer, one bulk action; passed.
- Reload after category choice; ordinary row tap outside selection still opens details; passed.
- Pending and booked inflows coexist on one item; booked is not contaminated by pending; passed.
- Pending split part and remainder inherit their transaction's pending state; unrelated id in pending set creates no piece; passed.
- Pair top row and opposite-direction candidates, pending and booked, CRDT and DBIT; passed in Vitest.
- Computed positive saldo and planned refund stay green while adjacent transaction inflows are ink; passed.
- Full existing Home/month/pairing browser regressions: exposed the unchanged #52 conflict above; all other 31 cases passed.

## Mutations

All mutations were made **only in temporary source copies outside the repository**, with a passing copy baseline first.
`mutate.mjs` exercises actual React rendering, not source-text expectations. `browser-mutate.mjs` builds its own copy
with cloned (not symlinked) dependencies and the normal WebKit/local-stack setup and teardown.

| Mutation | Catch |
| --- | --- |
| R1 item model forces every pending flag false | pending-piece data equality assertion |
| R1 item renderer passes pending=false | missing sr-only pending marker |
| R1 outside-plan renderer passes pending=false | missing sr-only pending marker |
| R1 pin renderer passes pending=false | pending=true pin case missing marker |
| R1 pair top renderer passes pending=false | pending=true pair-top case missing marker |
| R2 item amount gets text-accent | forbidden amount accent class assertion |
| R2 pair candidate amount gets text-accent | forbidden amount accent class assertion in pending and booked cases |
| H family: restore old one-provider-per-day Home | Wczoraj checkbox missing after the cross-day tap; real browser acceptance test fails |

The first browser mutation runner misclassified that failure because its detector expected a URL failure,
while the browser actually failed on the missing checkbox (navigation is asynchronous). The failing assertion
was kept; only the runner's result detector was corrected to recognise either acceptance failure. Raw first
and final runner output are retained separately.

## Screenshot manifest

Directory: `.ai/design/shots-f3-f11-f27/`. Dates derive from Warsaw today, not fixed calendar dates.
No new frame was requested in the implementation contracts; no pen.dev node ids or reference values were supplied.

| PNG | What it shows |
| --- | --- |
| `audit-F3-home-two-day-selection.png` | Dziś and Wczoraj both selected, a single top count and bottom action bar; other rows unselected. Viewport capture. |
| `audit-F11-F27-item-pending-booked-inflows.png` | Expanded item with pending +123 zł grey/hourglass and booked +235 zł ink; positive saldo and planned +200 zł refund still green. Full-page capture. |
| `audit-F11-budget-outside-pending.png` | SPOZA PLANU with pending −346 zł grey/hourglass and booked −457 zł ink. Centred viewport capture. |
| `audit-F11-pin-picker-pending.png` | Pin picker's pending +123,45 zł top row with hourglass, current item and new-item control. Full-page capture. |
| `audit-F11-F27-pair-picker-pending.png` | Pair picker's pending +123,45 zł top row grey/hourglass, booked opposite-side candidate in ink. Full-page capture. |

## First runs and safety

Initial authored-test failures were fixture/harness problems, not application failures: the saldo data-attribute
value was not a boolean; a category with an income line did not create an outside-plan row; the first browser
fixture committed an item before its first payment, then lacked a twelve-month line, then left the pairing
window null. Corrected the fixtures/selectors, kept the original acceptance assertions, and reran. Earlier logs
are retained. A first attempt without Docker socket permission failed before testing; local-only escalation was
then used. No real data or credentials were read, no bank API was called, no production change was made, and no
commit or push was performed.

Vitest database fixtures use the existing snapshot/restore cleanup. Each new browser scenario restores the
household snapshot in `finally`; the normal global teardown resets the local database after each run, including
mutations and failed runs. Database-after counts are recorded below. The broad `npm test` suite was not run;
the 170-test related regression selection was run. RLS policies are unchanged and no “every policy” claim is made.

## Unrequested work

None found in the two implementation diffs beyond the requested provider consolidation, pending propagation,
RowAmount reuse, inflow colour changes, and explanatory comments. Existing unrelated untracked
`.ai/cloud/product-audit.md` and `.ai/design/shots-closed-month/` were left untouched.

## Commands and verbatim output

Full logs in this directory; excerpts below are verbatim, not reconstructed summaries.

### `npm test -- audit-f3-f11-f27 budget-e1 budget-e2 package-6-ac16-17`

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run audit-f3-f11-f27 budget-e1 budget-e2 package-6-ac16-17


 RUN  v4.1.12 /path/to/finhub


 Test Files  17 passed (17)
      Tests  170 passed (170)
   Start at  20:19:26
   Duration  5.47s (transform 302ms, setup 0ms, import 573ms, tests 3.95s, environment 1ms)
```

### Production WebKit browser run (full output from test start; build warnings omitted)

```text
Running 32 tests using 1 worker

(node:98847) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   1 [webkit-iphone] › tests/e2e/home.spec.ts:28:1 › seen: a direct Transakcje visit does not open the app; Home, returning to the foreground and Odśwież do (1.1s)
  ✓   2 [webkit-iphone] › tests/e2e/home.spec.ts:46:1 › highlight: a pick, a bulk pick and an own-transfer mark clear only the editor's new rows, at once, after Cofnij and after reload (4.4s)
  ✓   3 [webkit-iphone] › tests/e2e/home.spec.ts:104:1 › days: Dziś above the 852 pt fold, every day of the week in full, only earlier new rows behind the button, and Odśwież reads without a sync (503ms)
  ✓   4 [webkit-iphone] › tests/e2e/home.spec.ts:147:1 › banners: a red banner has no dismiss; a consent banner dismissed at its level stays away until a worse level, and a renewal does not bring it back (1.5s)
  ✘   5 [webkit-iphone] › tests/e2e/home.spec.ts:193:1 › #52: Home's bulk pick sends the months of the rows it holds and writes only the selected new rows; select-all on a day with none uncategorised adds nothing; Transakcje sends the selected rows’ months (6.5s)
(node:98877) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   6 [webkit-iphone] › tests/e2e/home.spec.ts:248:1 › audit-f3 H1 H2 H3: cross-day selection, one set of bars, select-all and one bulk category drawer (2.5s)
  ✓   7 [webkit-iphone] › tests/e2e/miesiac.spec.ts:74:1 › AC6: one switcher shares its month through both tabs; forward is disabled on the current month, whose link opens its uncategorised rows (909ms)
  ✓   8 [webkit-iphone] › tests/e2e/miesiac.spec.ts:106:1 › AC33/AC7/AC38: a complete past month closes in one tap, records who and when, shows closed on both tabs, and the unlock sheet's Anuluj keeps it closed while Odblokuj opens it (963ms)
  ✓   9 [webkit-iphone] › tests/e2e/miesiac.spec.ts:150:1 › AC34: closing a month with gaps asks first and names exactly what is missing; Anuluj writes nothing; Zamknij mimo to closes (516ms)
  ✓  10 [webkit-iphone] › tests/e2e/miesiac.spec.ts:174:1 › soft close AC6–AC9/AC12: the closed line names who, the change count opens exactly the changed rows, the filter clears, re-closing recounts, and the unlock sheet says what it does (1.1s)
  ✓  11 [webkit-iphone] › tests/e2e/miesiac.spec.ts:214:1 › past open month: a four-row preview, an overflow link to the filtered list, and a pick from the preview updates count and list (861ms)
  ✓  12 [webkit-iphone] › tests/e2e/miesiac.spec.ts:252:1 › #95 AC1: the title left and the switcher right on one row, the period beneath (262ms)
  ✓  13 [webkit-iphone] › tests/e2e/miesiac.spec.ts:263:1 › #95 AC2–AC7: Pozostałe expands in order without navigating, with chevrons and two ways to fold, figures and bar unchanged; a member line opens the month's filtered list (794ms)
  ✓  14 [webkit-iphone] › tests/e2e/miesiac.spec.ts:308:1 › #95 AC8: entry, reload, tab re-entry and both directions of month switching start collapsed (920ms)
  ✓  15 [webkit-iphone] › tests/e2e/miesiac.spec.ts:348:1 › pressed: Miesiąc's lines get an 8 px rounded #EFEBDF layer that moves nothing; tab bar, month arrows, filter button, a Więcej row, a transaction row and its badge press #EFEBDF; an accent button #185A4A, a disabled one nothing (2.3s)
  ✓  16 [webkit-iphone] › tests/e2e/miesiac.spec.ts:421:2 › budget-e1 phone navigation › Miesiąc always opens Przepływ after Budżet was shown; the switch keeps a historical month both ways; tab highlight, sheet focus and Drobne (1.2s)
  ✓  17 [webkit-iphone] › tests/e2e/miesiac.spec.ts:440:2 › budget-e1 phone navigation › Anuluj on a new item returns to the month at the place „+ Dodaj” was tapped (630ms)
  ✓  18 [webkit-iphone] › tests/e2e/miesiac.spec.ts:452:2 › budget-e1 phone navigation › R1 switch to Przepływ from a FUTURE budget month opens the current month (495ms)
  ✓  19 [webkit-iphone] › tests/e2e/miesiac.spec.ts:458:2 › budget-e1 phone navigation › §4.10 B2 create stays on the shown month, now draft (600ms)
  ✓  20 [webkit-iphone] › tests/e2e/miesiac.spec.ts:476:2 › budget-e1 phone navigation › package-6 AC4/AC5: the header row reads Plan · Faktycznie · Bilans and stays pinned under the top while its card scrolls, leaving with the card’s end (763ms)
  ✓  21 [webkit-iphone] › tests/e2e/miesiac.spec.ts:509:2 › budget-e1 phone navigation › package-6 AC6: expanded „+ n linii bez ruchu” survives leaving through a line and coming Back, for that month only (904ms)
  ✓  22 [webkit-iphone] › tests/e2e/miesiac.spec.ts:538:2 › budget-e1 phone navigation › package-6 AC7: while expanded, „Zwiń” at the section’s end collapses it — and it stays collapsed after Back (618ms)
{"scenario":"budget-e1-local-production-build","samples":[134,130,132,130,137,143,135,140,113,112],"medianMs":133,"method":"Playwright click start to summary visible plus two animation frames, WebKit, local DB"}
  ✓  23 [webkit-iphone] › tests/e2e/miesiac.spec.ts:562:1 › budget-e1 local diagnostic: ten switch opens to painted figures (not the production AC56 gate) (2.9s)
  ✓  24 [webkit-iphone] › tests/e2e/miesiac.spec.ts:572:1 › budget E2-a/b B1 item and overdue chevrons open B3; add opens B4; month survives Back (1.0s)
  ✓  25 [webkit-iphone] › tests/e2e/miesiac.spec.ts:583:1 › budget E2 offline form retains edits and sends queued save on reconnect without a second tap (504ms)
  ✓  26 [webkit-iphone] › tests/e2e/miesiac.spec.ts:596:1 › package 6 AC16/AC17: B3 pills in their group tint with ink text; over plan the bar splits at Σ payments, excess red; inflows row with saldo (478ms)
  ✓  27 [webkit-iphone] › tests/e2e/miesiac.spec.ts:641:1 › package 6 D AC12–AC14: B3 „Oznacz jako zrealizowaną” at its end; marked leaves ZALEGŁE; „Przywróć jako otwartą” brings it back (1.2s)
  ✓  28 [webkit-iphone] › tests/e2e/miesiac.spec.ts:671:1 › audit-f11-f27 R1 R2: pending markers and ink inflows across budget and picker screens (2.2s)
  ✓  29 [webkit-iphone] › tests/e2e/pairing.spec.ts:29:1 › Sosna AC10/14/17/12/18/AC5: an upload, a repeat and an older file show the current balance and a masked account, never an alarm; a file over 1 MB is refused before it is sent (858ms)
  ✓  30 [webkit-iphone] › tests/e2e/pairing.spec.ts:125:1 › pairing AC16/31/32/33, T3–T6, S15/16: an offer on both sides, the picker, both sides marked on the list, an immediate break, Cofnij, a broken row offered again; Połącz only in ⋯ for an ordinary row; cash, expired hold, pre-2026 and bad ids never reach the picker; an unsafe wroc is ignored (4.6s)
  ✓  31 [webkit-iphone] › tests/e2e/pairing.spec.ts:212:1 › #141 AC31/44: pending hold offered in picker, details link both ways, hourglass remains, break and Cofnij (1.6s)
  ✓  32 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:777:1 › audit-f3-f11-f27 cross-day selection, pending budget pieces, outside plan and both pickers (2.6s)


  1) [webkit-iphone] › tests/e2e/home.spec.ts:193:1 › #52: Home's bulk pick sends the months of the rows it holds and writes only the selected new rows; select-all on a day with none uncategorised adds nothing; Transakcje sends the selected rows’ months 

    Error: expect(locator).toBeVisible() failed

    Locator: getByText('Zaznaczono 2')
    Expected: visible
    Timeout: 5000ms
    Error: element(s) not found

    Call log:
      - Expect "toBeVisible" getByText('Zaznaczono 2') with timeout 5000ms
      - waiting for getByText('Zaznaczono 2')


      214 |   await longPress(listRow(page, olderA));
      215 |   await page.getByRole("button", { name: "Wszystkie bez kategorii" }).click();
    > 216 |   await expect(page.getByText("Zaznaczono 2")).toBeVisible();
          |                                                ^
      217 |   const bodies: unknown[] = [];
      218 |   page.on("request", (request) => { if (request.url().includes("/transakcje/zbiorcza")) bodies.push(JSON.parse(request.postData() ?? "null")); });
      219 |   await page.getByRole("button", { name: /^Przypisz ·/ }).click();
        at /path/to/finhub/tests/e2e/home.spec.ts:216:48

    Error Context: test-results/home--52-Home-s-bulk-pick--0b559-s-the-selected-rows’-months-webkit-iphone/error-context.md

    Error Context: test-results/home--52-Home-s-bulk-pick--0b559-s-the-selected-rows’-months-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/home--52-Home-s-bulk-pick--0b559-s-the-selected-rows’-months-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/home--52-Home-s-bulk-pick--0b559-s-the-selected-rows’-months-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/home.spec.ts:193:1 › #52: Home's bulk pick sends the months of the rows it holds and writes only the selected new rows; select-all on a day with none uncategorised adds nothing; Transakcje sends the selected rows’ months 
  31 passed (1.4m)
```

Command:

```sh
FINHUB_SHOT_DIR=/path/to/finhub/.ai/design/shots-f3-f11-f27 npx playwright test tests/e2e/home.spec.ts tests/e2e/miesiac.spec.ts tests/e2e/pairing.spec.ts tests/e2e/screens.shots.spec.ts --project=webkit-iphone -g 'home.spec|miesiac.spec|pairing.spec|audit-f3-f11-f27'
```

### `node tests/audit-f3-f11-f27/mutate.mjs`

```text
R1 data: CAUGHT
      Tests  1 failed | 6 skipped (7)
 FAIL  tests/audit-f3-f11-f27/amounts.test.ts > R1 pending data follows each transaction into whole, split-part and remainder pieces, not neighbouring booked pieces
AssertionError: expected [ [ 'booked', false ], …(3) ] to deeply equal [ [ 'booked', false ], …(3) ]
R1 item: CAUGHT
      Tests  1 failed | 6 skipped (7)
 FAIL  tests/audit-f3-f11-f27/amounts.test.ts > R1 R2 item pieces: grey hourglass only when pending; booked inflow ink; computed saldo and planned refund still green
AssertionError: expected '<li data-item-piece="true" class="bor…' to contain '<span class="sr-only"> oczekuje na za…'
R1 outside: CAUGHT
      Tests  1 failed | 6 skipped (7)
 FAIL  tests/audit-f3-f11-f27/outside.test.ts > R1 R2 outside-plan pending inflow grey with accessible hourglass; booked inflow ink without marker
AssertionError: expected '<li class="border-b border-[#EFEBDF]"…' to contain '<span class="sr-only"> oczekuje na za…'
R1 pin: CAUGHT
      Tests  1 failed | 1 passed | 5 skipped (7)
 FAIL  tests/audit-f3-f11-f27/amounts.test.ts > R1 R2 pin picker top inflow pending=true
AssertionError: expected '<div data-picker-row="true" class="fl…' to contain '<span class="sr-only"> oczekuje na za…'
R1 pair: CAUGHT
      Tests  1 failed | 1 passed | 5 skipped (7)
 FAIL  tests/audit-f3-f11-f27/amounts.test.ts > R1 R2 pair picker top and CRDT candidate pending=true
AssertionError: expected '<div data-picker-row="true" class="fl…' to contain '<span class="sr-only"> oczekuje na za…'
R2 item: CAUGHT
      Tests  1 failed | 6 skipped (7)
 FAIL  tests/audit-f3-f11-f27/amounts.test.ts > R1 R2 item pieces: grey hourglass only when pending; booked inflow ink; computed saldo and planned refund still green
AssertionError: expected '<li data-item-piece="true" class="bor…' not to match /\btext-accent\b/
R2 pair candidate: CAUGHT
      Tests  2 failed | 5 skipped (7)
 FAIL  tests/audit-f3-f11-f27/amounts.test.ts > R1 R2 pair picker top and CRDT candidate pending=true
AssertionError: expected '<div class="whitespace-nowrap text-in…' not to match /\btext-accent\b/
 FAIL  tests/audit-f3-f11-f27/amounts.test.ts > R1 R2 pair picker top and CRDT candidate pending=false
AssertionError: expected '<div class="shrink-0 whitespace-nowra…' not to match /\btext-accent\b/
Mutations caught: 7/7
```

### `node tests/audit-f3-f11-f27/browser-mutate.mjs`

```text
Browser copy: /private/tmp/finhub-audit-home-mutation-1vWDJc
baseline: exit 0
  ✓  1 [webkit-iphone] › tests/e2e/home.spec.ts:248:1 › audit-f3 H1 H2 H3: cross-day selection, one set of bars, select-all and one bulk category drawer (2.5s)
  1 passed (39.4s)
per-day-providers: exit 1
  ✘  1 [webkit-iphone] › tests/e2e/home.spec.ts:248:1 › audit-f3 H1 H2 H3: cross-day selection, one set of bars, select-all and one bulk category drawer (6.7s)
    Error: expect(locator).toBeChecked() failed
    Expected: checked
    Error: element(s) not found
      - Expect "toBeChecked" locator('main li').filter({ hasText: 'Audyt · sklep wczoraj' }).getByRole('checkbox') with timeout 5000ms
      259 |     await expect(page).toHaveURL('/');
    > 260 |     for (const r of [a, b]) await expect(r.getByRole('checkbox')).toBeChecked();
      261 |     await expect(page.getByText('Zaznaczono 2', { exact: true })).toHaveCount(1);
      262 |     await expect(page.getByRole('button', { name: 'Anuluj', exact: true })).toHaveCount(1);
      263 |     await expect(page.getByRole('button', { name: /^Przypisz · 2$/ })).toHaveCount(1);
  1 failed
H family per-day providers: CAUGHT (cross-day row was not retained in the selection)
```

### `npm run typecheck`

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

### `npm run lint` (two existing unrelated warnings)

```text

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/push-p4/decide.test.ts
  311:21  warning  '_closed' is assigned a value but never used  @typescript-eslint/no-unused-vars

/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 2 problems (0 errors, 2 warnings)
```

### Local database after teardown (`docker exec ... psql -v ON_ERROR_STOP=1`)

```text
 transactions | budget_plans | budget_pins | budget_one_offs | household_members | auth_users | e2e_snapshots 
--------------+--------------+-------------+-----------------+-------------------+------------+---------------
            0 |            0 |           0 |               0 |                 0 |          0 |             0
(1 row)
```

No acceptance test was weakened or deleted. The existing #52 failure is deliberately retained.
New functional checks pass and captures exist; this is **not** an unconditional acceptance of blanket
H4/R3 invariance or a green full regression suite. /pm-cpo still owns the frame comparison.

Does this step meet its criteria: no.

## /cto, 2026-10-29: ruling

The verifier's tests all pass; its "no" rests only on the pre-existing #52 test (`tests/e2e/home.spec.ts:216`), which
encoded the old day-local selection. With one selection across Home (H2), select-all also takes the shared fixture's
uncategorised row on another day, so /cto re-expressed it (3, not 2; months contain the day's month) under the
standing OK for justified test changes. `npx playwright test tests/e2e/home.spec.ts --project=webkit-iphone`: 6/6.
H4/R3 ("nothing else changes") are judged by /pm-cpo against the frames from the five shots. Verdict: yes, pending
/pm-cpo's frame yes.
