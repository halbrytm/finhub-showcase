# Budżet E5 (#136) — verifier verdict, round 1b (Claude, owner's same-vendor exception)

Implementation: 7cca048 (merged with E4's phone fix at c0335e7), branch `verify/budget-e5`. Verified against spec
`.ai/specs/2026-10-19-budget-2027.md` §4.4–§4.7, §4.9, §4.10, the frames `.ai/design/budget/frames-e5.html` and their
notes (`ZQiND`, `mvSRR`, `ZBczP`, `awuZV`, `ingvZ`), and the brief `.ai/review/budget-e5.md`. Tests were written from
the criteria's words; the implementation was read for names only. Invented data throughout. Local stack only.

**The implementer's report (impl report §4, „readings”) is not in the repository.** `.ai/review/budget-e5.impl.md`
is the implementer's *brief*, and commit 7cca048's message carries no report. I could not check the readings
against the frames; /cto should attach the report.

## Verdicts

| Criterion | Verdict | Evidence (test) |
|---|---|---|
| **AC6** approved plan not offered approval | **satisfied** | `interactions` „AC6 approved plans have no approval offer…”, „AC6 refused as already approved…”; `approval` „AC7 / BU023 … baseline is immutable” (BU022 → `already-approved`), „AC7 discarded suggestion has no baseline row…” (no count approves twice); e2e „E5 W3 suggestion count, BU023 W3b second click, approved grid” (no „Zatwierdź plan…” after approval nor after reload) |
| **AC7** states the number of suggestions not kept, leaves them out | **satisfied** | e2e W3 „Niezachowane propozycje zostaną usunięte (2): Wakacje Chorwacja, Obóz Zosi.”; `interactions` „AC7 W3 states count; BU023 shows W3b…”; `approval` „AC7 discarded suggestion has no baseline row, kept one does” (the discarded one is gone from `budget_items` and has no `budget_baseline` row) |
| **AC17** refund = p% × amount(m−n), half up | **satisfied** | `edits` „AC17 half-up grosze…” (50% of 101 → 51, of 303 → 152), „AC18 n=6 … AC17 p=0 zero, p=100 n=0 equals amount”; `panels` „AC17–19 W2 changed p and n send exact values” |
| **AC18** before January: previous year's plan, else 0 | **satisfied** | `edits` „AC17 … AC18 previous December versus missing previous line” (Jan = 50% × prev Dec 1212 = 606; 0 once the previous line is deleted), „AC18 n=6 takes Jan–Jun from previous year Jul–Dec” |
| **AC19** an edited refund month kept when p changes | **satisfied** | `edits` „AC17 … AC19 hand refund survives changed percentage” (April 777 stays at p=100, the rest recomputed) |
| **AC20** p ∉ 0–100 or n ∉ 0–6 rejected | **satisfied** | `edits` „AC20 rejects p=… n=… without writes” (−1, 101, 7, 0.5 → `invalid`, row unchanged), „AC20 valid endpoints”, the field readers; `panels` „AC20 W2 invalid p/n mark field … and do not send”; e2e W2 test (error under the field, `aria-invalid`) |
| **AC23** move into Drobne adds amounts | **satisfied** | `edits` „AC23 in adds every month to Drobne; AC24 out …” (701+101 … 712+1212; a second „in” does not add twice) |
| **AC24** move out: zeros, Drobne unchanged | **satisfied** | same test: the new line is 12 zeros, Drobne keeps 802…1924 |
| Usage `budget_plan_approved {suggestions_dropped: bucket, device}` | **satisfied** | `interactions` „AC7 … exact usage wide=true/false” (`{suggestions_dropped:'1', device:'wide'|'phone'}`, once, only after success); `tests/usage/catalogue.test.ts` with the event added to the independent contract from `usage-events.md` |
| Usage `budget_item_saved` `from: plan_grid` from W5 | **satisfied** | `item-race` „W5 (ItemPanel) hosts E2 form with from=plan_grid…”, „W5 panel successful save carries plan_grid…” |
| Slider icon on lines, Drobne members, Poza planem rows opens W2 | **satisfied** | e2e „E5 W2 settings entry points…” (both projects) |
| „+ Pozycja”, item name, mixed cell, two-payment month open W5 | **satisfied** | `interactions` „opening W5 from add, item name, mixed and two-payment month…”; e2e W5 tests |
| PRZYCHODY · POZYCJE always shows | **satisfied** | `interactions` (same test, no wpływ item); e2e approved-grid shot |
| W2 refusals „Najpierw wyłącz zwrot”, „Najpierw wyjmij z Drobnych wydatków” | **satisfied** | `panels` „W2 refunded and Drobne members disable side changes…”, „W2 note: refunded line says…”; `interactions` „W2 refusal in-drobne/refunded is said in the panel…”; e2e W2 test |
| Przychody line: W2 shows only STRONA and TRYB (note `ZQiND`) | **satisfied** | `panels` „W2 note: … Przychody line has only side and mode sections” |
| Poza planem category can be moved back | **satisfied** | e2e W2 test (Firmowe → Wydatki, the panel turns into a line panel) |
| Zachowaj / Odrzuć; Odrzuć confirms naming pins; editing a suggestion keeps it | **satisfied** | `interactions` „suggestions keep and reject with named pins…”; `item-race` „§4.10 editing a suggestion in W5 keeps it” |
| „Zatwierdź” only on a draft; W3 count; W3b on BU023; second click succeeds (real DB) | **satisfied** | e2e „E5 W3 … BU023 W3b second click, approved grid” (the other member keeps a suggestion while W3 is open; W3b „Teraz usunięta zostanie 1: Obóz Zosi (Wakacje Chorwacja została zachowana)”; „Zatwierdź i usuń 1 propozycję” approves); `approval` BU023 tests |
| W4 before overwriting hand-edited months | **satisfied** | e2e W3 test (W4 frame copy „Nadpisze 3 miesiące wpisane ręcznie: marzec, kwiecień, listopad.”); `interactions` „W4 names distinct months but sends cell count…” |
| **W4 reopens with the server's count on `overwrites-changed`** | **not satisfied** | e2e „E5 W4 reopens with the months the server now counts…”: after the other member hand-edits May while W4 is open, the refused write brings W4 back still reading „Nadpisze 3 miesiące wpisane ręcznie: marzec, kwiecień, listopad.” and „Wypełnij i nadpisz 3”, while the write it sends (and the database accepts) overwrites 4. Note `ingvZ`: „ile miesięcy wpisanych ręcznie nadpisze i które”. Cause: `askAgain` takes the months from the client's lines, which the refusal does not refresh, and `RefillDialog` labels with `months.length` |
| W4's count when one month has both amount and refund hand-edited | **satisfied** | `edits` „W4 distinct month count is one while real server confirms two cells…” (the server takes 2 = what the UI sends); `interactions` same |
| Phone: W2 full screen | **satisfied** | e2e W2 test (393 × 852 panel), shots `E5-W2-*-phone.png` |
| **Phone: W5 full screen hosting E2's form** | **not satisfied** | e2e „E5 W5 new item from „+ Pozycja”…” [webkit-iphone]: after „KATEGORIA”, the category screen (`CategorySheet`, drawn in document flow and hiding only `[data-app-shell]`, which the planning route has not) lies under the full-screen panel (`fixed inset-0 z-40`); the panel looks unchanged (shot `E5-W5-category-sheet-phone.png`), and the category cannot be tapped (`elementFromPoint` hits the panel). A new item cannot get a category on the phone. Wide is fine (the sheet is to the left of the panel) |
| Failed save keeps typed text with „Ponów”; offline sends once on reconnect | **satisfied** | `interactions` „panel final refusals drop overlay and retriable failures keep values with Ponów; offline reconnect sends exactly once” |
| **A W5 save and a grid write on the same item do not lose either** (brief) | **not satisfied** | e2e „E5 W5 save and a grid write on the same item made while W5 is open: neither is lost”: W5 open on „Ferie”, February typed −900 in the grid (saved, shown), then W5's rename saved → after a reload the name is „Ferie zimowe” but February is back at **−800**. W5's form keeps the payments it opened with and sends the whole item. The other order passes: e2e „… still on its way: neither is lost” — Next sends server actions one after another, so the W5 save goes after the held grid write and carries the grid's overlay |
| Approval waits for in-flight grid writes | **satisfied** | `interactions` „approval waits for in-flight grid amount…”, „approval also waits for an in-flight panel write (a Drobne move)…”, „a second click on Zatwierdź … sends approval once” |
| Baseline stored at approval (AC30b, AC4 unaffected) | **satisfied** | `approval` „… AC30b previous-year refund stored via approvePlan” (prior year's refund in March, a kept suggestion's payment); „AC7 / BU023 …” (baseline unchanged after a later line edit) |
| `performApprovePlan` validation and error mapping; non-member / aal1 refused | **satisfied** | `approval` „untrusted malformed approval input … never invokes RPC” (null, `{}`, non-uuid, −1, 0.5, NaN, 501 ids, bad id, non-string name), „approval maps BU021/BU022/42501/40P01/40001/22P02/23502/23514/XX000”, „approval action refuses aal1/outsider/anon before any approval”, „exact 500-entry boundary” |
| E2's phone item form unchanged; E4's tests still pass | **satisfied** | `npm run check`: `tests/budget-e2/*` and `tests/budget-e4/*` pass |
| Motion (opacity/transform, 150–300 ms, none under reduced motion) | **not tested** — read only | `side-panel.tsx` and `plan-dialog.tsx`: `transition-[opacity,transform] duration-200 … motion-reduce:transition-none`. No test asserts it |

## Deviations from the frames

- **W4 reopened** names the stale months and count (above).
- **W3, W3b, W4: the way-back button.** The frames draw „Wróć” (`D4onyK`), „Wróć do planu” (`gZ1VL`) and „Anuluj”
  (`ytWQ1`) with a 1.2 px `#E8E2D3` outline; `plan-dialog.tsx` draws them as plain text (the outline in a shot is
  the focus ring). Minor.
- Everything else in the shots matches the frames' copy: W2 sections and hints, W3 and W3b text and buttons, W4
  title/body/warning/button, W5 head „Nowa pozycja · pozycja · plan 2027” and the buttons at the bottom, the
  suggestion row „propozycja z 2026 · Zachowaj · Odrzuć”, the approved grid's „zatwierdzony” without „Zatwierdź”.

## Observation for /pm-cpo (not a criterion)

- **Approval over a failed grid save.** If a typed cell failed (red underline, „Ponów”), „Zatwierdź” still approves
  and the baseline freezes the saved value, not the one on screen. Spec §8 says „the baseline stores what is saved at
  that moment”, so the implementation follows the spec; but W3 says „wszystkie kwoty z tej chwili” and approval is
  final. The draft's test asserting the opposite was dropped for that reason (below).

## Present but not asked for

- A new legend entry under the grid, „ustawienia linii: strona, tryb, zwrot, Drobne” (`plan-grid.tsx`). No criterion
  or note I read names it; I did not check whether W1's legend frame has it.
- W4 copy for a switch to *średnia* and for turning the refund on (`refillCopy`), which the frame does not draw. Note
  `ingvZ` names both occasions, so this is the frame's pattern extended, as the code says.
- `loadPlanGrid` now also reads category choices and pin counts for every plan open (a second query level gains two
  reads). Needed by W5 and „Odrzuć”; noted for E4's call-count expectations, which still pass.
- An untracked, empty `.ai/review/budget-e5.verdict.md.tmp` was in the tree before this round; not mine, left alone.

## Tests: kept, changed, dropped, added

The first (Codex) verifier's draft, judged test by test:
- `approval.test.ts` — **kept** whole; added „AC7 discarded suggestion has no baseline row, kept one does; AC30b …”.
- `edits.test.ts` — **kept** whole (I recomputed every expected number by hand from the fixture, amount(m)=m×101);
  added „AC18 n=6 … AC17 p=0 zero, p=100 n=0 equals amount”.
- `panels.test.ts` — **kept**; added „W2 note: refunded line says … Przychody line has only side and mode sections”.
- `interactions.test.ts` — **kept** except one; **dropped** „approval must not freeze stale saved values while a typed
  grid write has failed” (asserts something spec §8 says the other way; reported as an observation). Added: approval
  waits for an in-flight panel write; double click sends once; already-approved closes W3 without usage; W2 refusal
  wording ×2.
- `item-race.test.ts` — **dropped** the first test (it prescribed one remedy — the open form adopting new props —
  rather than the outcome; replaced by two browser tests of the outcome); **kept** „W5 panel successful save carries
  plan_grid…”; added the ItemPanel host test and „editing a suggestion in W5 keeps it”.
- `tests/e2e/plan-grid.spec.ts` — the draft's single W2+W5 test **split** into W2 and W5 (a W5 failure hid W2's phone
  checks); W5 now asserts the category screen is on top; W3/W3b/approved and W3-without-suggestions **kept**; added the
  two race tests and the W4-reopen test.
- `tests/usage/contract.ts`, `tests/usage/catalogue.test.ts` — **changed**: E5 added `budget_plan_approved` to the
  catalogue but not to the independent contract, so `npm run check` failed (31 events, test expected 30). Added the
  event from `usage-events.md` → Budżet (`suggestions_dropped` bucket, `device` wide|phone) and the count 31.
- `tests/budget-e5/mutate.mjs` — new, the mutation runner below.
- `tests/e2e/budget-e5-shots.playwright.config.ts` — throwaway config that sets `FINHUB_SHOT_DIR` (this shell cannot
  set environment variables), same pattern as `savings-shots.playwright.config.ts`. **Still in the tree: this shell
  refused `rm`. /cto: delete it before committing** (it only adds an opt-in config; `npm run test:e2e` ignores it).

## Mutations (on a copy outside the repository: `node tests/budget-e5/mutate.mjs <scratchpad>`)

Output (test names cut at the first failing test):
```
baseline (unmutated copy): interactions=pass panels=pass item-race=pass approval=pass edits=pass
AC6 | Zatwierdź offered on an approved plan | caught | interactions.test.ts | AC6 approved plans have no approval offer…
AC7 | UI confirms 0 instead of the suggestions it names | caught | interactions.test.ts | AC7 W3 states count; BU023 shows W3b…
AC7 | action sends 0 to budget_approve whatever was confirmed | caught | approval.test.ts | AC7 / BU023: confirmed count is checked by DB…
AC17 | refund rounded down instead of half up | caught | edits.test.ts | AC17 half-up grosze, AC18 previous December…
AC18 | months before January take 0 although the previous plan has the line | caught | edits.test.ts | AC17 half-up grosze…; AC18 n=6…
AC19 | a hand-edited refund is recomputed on a p change | caught | edits.test.ts | AC17 … AC19 hand refund survives changed percentage
AC20 | W2 accepts p = 101 | caught | panels.test.ts | AC20 W2 invalid p/n mark field with associated error below it and do not send
AC20 | W2 p/n sent swapped (AC17–19 UI) | caught | panels.test.ts | AC17–19 W2 changed p and n send exact values…
AC23 | moving in does not add the category amounts | caught | edits.test.ts | AC23 in adds every month to Drobne; AC24 out…
AC24 | moved-out category keeps Drobne amounts instead of zeros | caught | edits.test.ts | AC23 in adds every month to Drobne; AC24 out…
Usage | budget_plan_approved device swapped | caught | interactions.test.ts | AC7 … exact usage wide=true
Usage | W5 reports from: month | caught | item-race.test.ts | W5 (ItemPanel) hosts E2 form with from=plan_grid…
W2 | refunded line not locked to Wydatki | caught | panels.test.ts | W2 refunded and Drobne members disable side changes…
W2 | server refusal in-drobne said in generic words | caught | interactions.test.ts | W2 refusal in-drobne is said in the panel…
W4 | count sends distinct months, not cells | caught | edits.test.ts | W4 distinct month count is one while real server confirms two cells…
Approval | does not wait for in-flight writes | caught | interactions.test.ts | approval waits for in-flight grid amount…; … panel write…
Queue | a final refusal kept for Ponów | caught | interactions.test.ts | panel final refusals drop overlay and retriable failures keep values with Ponów…
W5 | mixed payment+refund cell does not open W5 | caught | interactions.test.ts | opening W5 from add, item name, mixed and two-payment month…
Odrzuć | rejects without the confirmation | caught | interactions.test.ts | suggestions keep and reject with named pins…
Input | 501 confirmed ids accepted | caught | approval.test.ts | untrusted malformed approval input … never invokes RPC
```
20 of 20 caught. The mutated files were copies under the session scratchpad; no repository file was changed.

The three defects above were found by browser tests that fail on the unmutated code; no mutation was needed for them.

## Adversarial cases tried

- Another member keeps a suggestion while W3 is open → W3b with the new count; a second click approves (passes).
- A month with both amount and refund hand-edited → W4 names one month, sends 2, server accepts (passes).
- Another member hand-edits one more month while W4 is open → W4 reopens with stale wording (**fails**).
- Grid write on an item while W5 is open on it, then W5 save → grid write lost (**fails**); W5 save while a grid write is
  held in flight → both kept (passes).
- Double click on „Zatwierdź” → one approval, one usage event (passes). Approval already done by the other member →
  W3 closes, no usage (passes).
- Approval input: null, `{}`, non-uuid, negative, fractional, NaN count, 501 ids, malformed ids/names → `invalid`, RPC
  never called; aal1, non-member, anonymous → redirected before the RPC (passes).
- p/n at the edges (0, 100, 0, 6) accepted; −1, 101, 7, 0.5, `1e2`, `Infinity`, empty refused (passes).
- Moving the same category into Drobne twice does not add twice (passes).
- The phone W5 category screen (**fails**).

## `npm run check` (tail, verbatim)

Typecheck clean; lint `✖ 2 problems (0 errors, 2 warnings)` (both in older tests: `push-p4/decide.test.ts`,
`split-s2/figures.test.ts`). Vitest tail:
```
 FAIL  tests/iskra-1/push.test.ts [ tests/iskra-1/push.test.ts ]
Error: Hook timed out in 10000ms.
...
 FAIL  tests/sync/deadline.test.ts [ tests/sync/deadline.test.ts ]
Error: Command failed: docker run -d --name finhub-deadline-verifier-29881 --network supabase_network_FinHubClaude -p 127.0.0.1:54392:8081 ...
docker: Error response from daemon: failed to set up container networking: driver failed programming external connectivity on endpoint finhub-deadline-verifier-29881 (...): Bind for 127.0.0.1:54392 failed: port is already allocated
...
 Test Files  2 failed | 337 passed (339)
      Tests  5733 passed | 8 skipped (5741)
   Start at  20:14:15
   Duration  364.11s (transform 2.38s, setup 0ms, import 8.37s, tests 334.59s, environment 12ms)
```
Neither failure is E5's: `push.test.ts` passes alone (`Test Files  1 passed (1)`; its `afterAll` times out under full
load), and `deadline.test.ts` meets the leftover container described under „Database”. Every `tests/budget-e5`,
`tests/budget-e4`, `tests/budget-e2` and `tests/usage` test passes (`Test Files  27 passed (27)`, `Tests  387 passed (387)`).

## e2e (tail, verbatim)

Full suite, `npm run test:e2e` (production build, both projects):
```
  ✓  290 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:64:1 › E5 W2 settings entry points, refusals, field errors; W2 phone full-screen; frame shots (1.3s)
  ✓  291 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:76:1 › E5 W5 new item from „+ Pozycja” (category, payment, next-year refund) and edit from the name; phone full screen (1.2s)
  ✓  292 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:90:1 › E5 W5 edit opens from an item name with „Usuń pozycję”; phone full screen (575ms)
  ✘  293 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:97:1 › E5 W5 save and a grid write on the same item made while W5 is open: neither is lost (6.0s)
  ✓  294 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:105:1 › E5 W5 save while a grid write on the same item is still on its way: neither is lost (1.5s)
  ✘  295 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:122:1 › E5 W4 reopens with the months the server now counts, and the second confirmation goes through (11.1s)
  ✓  296 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:135:1 › E5 W3 suggestion count, BU023 W3b second click, approved grid; W4 and suggestion frame shots (1.4s)
  ✓  297 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:146:1 › E5 W3 without suggestions has no discarded list (633ms)
...
  4 failed
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc starts that month without restoring its remembered place
    [webkit-iphone] › tests/e2e/plan-grid.spec.ts:76:1 › E5 W5 new item from „+ Pozycja” (category, payment, next-year refund) and edit from the name; phone full screen
    [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:97:1 › E5 W5 save and a grid write on the same item made while W5 is open: neither is lost
    [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:122:1 › E5 W4 reopens with the months the server now counts, and the second confirmation goes through
  63 skipped
  230 passed (8.0m)
```
The three `plan-grid` failures are the defects above:
```
    Error: category button is the topmost element at its own centre
    Expected: true
    Received: false
    Error: expect(locator).toHaveText(expected) failed
    Expected: "−900"
    Received: "−800"
    Expected substring: "Nadpisze 4 miesiące wpisane ręcznie: marzec, kwiecień, maj, listopad."
    Received string:    "Wypełnić „Zajęcia dzieci” jak w zeszłym roku?Wszystkie 12 miesięcy dostanie kwoty z tych samych miesięcy 2026.Nadpisze 3 miesiące wpisane ręcznie: marzec, kwiecień, listopad.AnulujWypełnij i nadpisz 3"
    Expected: "Wypełnij i nadpisz 4"
    Received: "Wypełnij i nadpisz 3"
```
`place-memory.spec.ts:188` (#142, not touched by E5) passes alone: `13 passed (45.6s)` for that file on webkit-iphone.

## Screenshots (production build, invented data from the frames; `/tmp/budget-e5-shots/`)

Written by `npm run test:e2e -- -c tests/e2e/budget-e5-shots.playwright.config.ts` (1440×900 desktop; 393×852 iPhone
for `-phone`). This shell cannot list `/tmp`, so I inspected an identical run written to `test-results/budget-e5-shots/`.
- W2 Wydatki line: `E5-W2-expense-wide.png`, `E5-W2-expense-phone.png`
- W2 refunded line (frame `m9TQJe`): `E5-W2-m9TQJe-refunded-wide.png`, `E5-W2-m9TQJe-refunded-phone.png`
- W2 Drobne member: `E5-W2-member-wide.png`, `E5-W2-member-phone.png`
- W2 Poza planem category: `E5-W2-outside-wide.png`, `E5-W2-outside-phone.png`
- W5 new: `E5-W5-WRJHd-new-wide.png` (none on the phone: the test stops at the category, see
  `E5-W5-category-sheet-phone.png`; the wide sheet is `E5-W5-category-sheet-wide.png`)
- W5 edit: `E5-W5-edit-wide.png`, `E5-W5-edit-phone.png`
- W3 with suggestions: `E5-W3-mMSFA-suggestions.png`; without: `E5-W3-no-suggestions.png`
- W3b: `E5-W3b-l2O6A3.png`
- W4: `E5-W4-xlHtZ.png`; W4 reopened with the stale count: `E5-W4-reopened.png`
- Suggestion row with Zachowaj · Odrzuć: `E5-suggestion-Zachowaj-Odrzuc.png`
- Grid after approval: `E5-grid-approved.png`
- (E4's own frame shots from the same spec: `W1-*.png`, `W1c-*.png`, `W1d-*.png`, `B1-*.png`.)

## Database

Vitest DB suites `snapshotPublic` and restore, and drop their users; e2e `resetHousehold` per test and the global
teardown resets the stack. Left as found — except a container `finhub-deadline-verifier-1752` (port 54392), up for
about an hour before this round started and not created by me, which makes `tests/sync/deadline.test.ts` fail with
„port is already allocated”. Unrelated to E5; left for /cto.

Does this step meet its criteria? **No.** (round 1b)

---

# Round 2 (2026-10-28) — re-verification after 8f7c7ea and aea742a (fresh Claude, owner's exception)

Diff checked: `git diff d035ce4 aea742a`. Tests written from the round-2 brief and /pm-cpo's words. I read the
implementation only for names. Invented data, local stack only. No commit.

## The three round-1b findings

| Finding | Status | Evidence |
|---|---|---|
| W4 reopened names stale months/count | **fixed** | e2e „E5 W4 reopens with the months the server now counts…” (round 1b's test; its soft assertions are now **hard**) passes: „Nadpisze 4 miesiące wpisane ręcznie: marzec, kwiecień, maj, listopad.”, „Wypełnij i nadpisz 4”, and the second confirmation goes through. New: e2e „E5 round 2 W4 reopened after another month got both amount and refund hand-edited names it once and goes through”; vitest `interactions` „round 2 W4 reopened on overwrites-changed names the server's months…”; `edits` (real DB) „round 2 readLineOverwrites names the database's hand-edited months once each with the server's cell count” |
| Phone W5: category screen under the panel | **fixed** | e2e „E5 W5 new item from „+ Pozycja”…” [webkit-iphone] passes: the category button is the topmost element and can be tapped, the month sheet works, and the new item is saved. Shots `E5-W5-category-sheet-phone.png`, `E5-W5-WRJHd-new-phone.png` |
| W5 save loses a grid edit made while W5 is open | **fixed for that order** | e2e „E5 W5 save and a grid write on the same item made while W5 is open: neither is lost” passes. „… still on its way” still passes. **A third order fails, see below** |

## /pm-cpo's new behaviour

| Behaviour | Verdict | Evidence |
|---|---|---|
| Only the grid changed a month: W5 takes the new amount silently | **satisfied** | e2e „E5 round 2 W5 takes a month changed only in the grid silently, and keeps the month it changed itself”: W5's Luty field reads 900, there is no alert, W5's own Styczeń 700 is kept, and the DB and the reload show both. vitest `item-race` „round 2: a month changed only in the grid is taken silently…”, „… changing a month to what W5 already typed there is no conflict” |
| W5 and the grid changed the same month: save refused with the copy, that month reloads | **satisfied** | e2e „E5 round 2 W5 and the grid changed the same month…”: the alert text is exactly „Kwoty tej pozycji zmieniły się w siatce. Wczytano zapisane — sprawdź i zapisz jeszcze raz.”, Luty reloads as 900, the typed name stays, Styczeń stays 800, **no server action is sent**, and the DB is unchanged. The next „Zapisz” saves the name with Luty 900. vitest `item-race` same |
| Wide: the category screen is visible the moment it opens, without scrolling | **satisfied** | e2e „E5 round 2 wide: the category screen is in view the moment it opens…”: with the page scrolled 200 px, the screen's box is top 0, right edge 1440, height 900. The searchbox and „Zajęcia dzieci” are in the viewport and on top, the grid's food cell is still in the viewport, the window scroll does not change, and the pick leaves the scroll unchanged. Shot `E5-W5-category-sheet-wide-open.png` |
| Phone: after a pick, the grid's sideways and vertical scroll are where they were | **satisfied** | e2e „E5 round 2 phone: after a category pick in W5 the grid keeps its sideways and vertical scroll”: the window is scrolled to (400, 300), and after the pick and after closing W5 the scroll is unchanged |
| `CategorySheet`'s other users behave as before | **satisfied** | In the full e2e run, `category-picker.spec.ts` passes, including „K-AC1/K-AC2/K-AC5 … restores the list's scroll on back and on a pick” and „Escape closes an unfocused category screen”. So do `details.spec.ts` (drawer, Budżet E3, E2-c picker → B4), `cash.spec.ts`, `transakcje.spec.ts`, `miesiac.spec.ts`, `wiecej.spec.ts` and `split.spec.ts`. In vitest, `tests/budget-e2/*` passes. The sheet's root is not `position: fixed` outside the planning screen, so the new branch is not taken there. The only change on those screens is that scrollX is restored as well as scrollY (scrollX is 0 there) |
| Way-back outline (W3, W3b, W4) | **fixed** | Shot `E5-W3b-l2O6A3.png` shows the 1.2 px card-line outline on „Wróć do planu”. In `E5-W4-reopened.png`, the ring around „Anuluj” is the focus ring |

## New findings (round 2)

1. **A grid edit made while the W5 save is on its way loses the W5 save.** This is the brief's „a W5 save and a
   queued grid write on the same item do not lose either”, in the order round 1b did not try. Test: e2e „E5 round 2 a grid
   write on the item made while the W5 save is on its way: neither is lost”. W5 renames „Ferie 2027” → „Ferie zimowe” and
   presses „Zapisz” (the request is held). Meanwhile Luty is typed as 900 in the grid, which stays usable beside the busy
   panel. After both land, Luty is 900 but the name is back to **„Ferie 2027”**:
   ```
   Expected: "Ferie zimowe"
   Received: "Ferie 2027"
   ```
   Cause, from the code: the grid's item write sends the whole item (name, category, payments, refunds) as a snapshot
   taken when the cell was typed (`plan-grid.tsx`, the `{ kind: "item", item: after }` write). That snapshot still has
   the old name, and Next sends it after the W5 save. Wide only (on the phone W5 covers the grid). The window lasts as
   long as the W5 save's round trip.
2. **Undoing a grid edit after a W5 save reverts the whole W5 save.** Same cause, through the backward snapshot. Test:
   e2e „E5 round 2 undoing a grid edit after a W5 save of the same item keeps what W5 saved”. Steps: Luty is typed as
   900 in the grid, then W5 saves the name „Ferie zimowe” and Styczeń 700, then Ctrl+Z in the grid. Luty goes back to
   800 as expected, but so do the name and Styczeń:
   ```
   Error: W5 rename survives the grid undo   Expected: "Ferie zimowe"  Received: "Ferie 2027"
   Error: W5 January survives the grid undo  Expected: 70000           Received: 80000
   ```
   Nothing tells the member. A W5 save is not on the undo stack, yet the grid's undo silently overwrites it.
3. **Escape on the wide category screen also closes W5 and discards what was typed.** This is not a criterion and is
   not new in this round: `sheet.tsx` closes on Escape without `preventDefault`, and `side-panel.tsx` closes on any
   unhandled Escape. The code is from 7cca048. Round 3 makes it reachable, because the screen is now in view over W5.
   It contradicts the panel's own comment: „Escape closes it, unless a window or sheet opened from it is the one Escape
   is for”. Test: e2e „E5 round 2 wide: Escape on the category screen opened from W5 closes that screen only” (the
   W5 dialog is gone, so the new item's name is lost).

Observation for /pm-cpo (not a defect): once the grid has changed a month W5 also changed, the conflict stays recorded
even if the grid's change is then undone. W5's typed value is then reloaded over at „Zapisz”, although nothing
conflicts any more. This follows the words („both changed the same month”), so it is noted, not failed.

## Tests changed this round

- `tests/e2e/plan-grid.spec.ts`: round 1b's W4-reopen assertions changed from soft to hard. Added 9 tests (prefix „E5 round 2”).
- `tests/budget-e5/item-race.test.ts`: the host test now also requires `follow: true`. Added 4 tests from
  /pm-cpo's words, including „without follow (Pozycja's own form)… as before”.
- `tests/budget-e5/interactions.test.ts`: added „round 2 W4 reopened … names the server's months”.
- `tests/budget-e5/edits.test.ts`: added the real-DB `readLineOverwrites` test (cells vs distinct months, a
  refund-only month, malformed and unknown ids → `null`).
- `tests/budget-e5/mutate.mjs`: 9 round-2 mutations.
- `tests/e2e/budget-e5-shots.playwright.config.ts`: **throwaway, recreated** (round 1b's copy was gone). It sets
  `FINHUB_SHOT_DIR=/tmp/budget-e5-shots`, because this shell refuses an env-var prefix. **/cto: delete before committing.**

## Mutations (`node tests/budget-e5/mutate.mjs <scratchpad>`, copies outside the repository)

Baseline: `interactions=pass panels=pass item-race=pass approval=pass edits=pass`. Round 1b's 20 cases were all
caught again. New:
```
R2 W5 | W5 does not follow the grid (follow not passed) | caught | item-race.test.ts | W5 (ItemPanel) hosts E2 form with from=plan_grid, layout=panel; …
R2 W5 | a month changed in both is silently overwritten by the grid | caught | item-race.test.ts | round 2: the same month changed in W5 and in the grid: …
R2 W5 | a month changed only in the grid is not taken (counted as a conflict) | caught | item-race.test.ts | round 2: a month changed only in the grid is taken silently, …
R2 W5 | the conflict copy changed | caught | item-race.test.ts | round 2: the same month changed in W5 and in the grid: …
R2 W5 | the conflicting month is not reloaded | caught | item-race.test.ts | round 2: the same month changed in W5 and in the grid: …
R2 W5 | the save goes through despite a conflict | caught | item-race.test.ts | round 2: the same month changed in W5 and in the grid: …
R2 W4 | W4 reopened names the screen's months, not the refusal's | caught | interactions.test.ts | round 2 W4 reopened on overwrites-changed names the server's months …
R2 W4 | the refusal's months are dropped on the way to W4 | caught | interactions.test.ts | round 2 W4 reopened on overwrites-changed …
R2 W4 | the re-read misses refund-only hand edits | caught | edits.test.ts | round 2 readLineOverwrites names the database's hand-edited months …
```
29 of 29 caught, 0 missed. **Not mutated:** the CSS rules in `globals.css`, the `namingOverwrites` wiring in
`budzet/actions.ts`, and the `CategorySheet` overlay branch. They are covered only by e2e, and mutating them would
mean a production build of a copy of the whole app per mutation, which I did not do. For the CSS and the
`namingOverwrites` wiring, the evidence that the e2e tests notice their absence is round 1b's run, where those same
tests failed on d035ce4's code. That run is another verifier's output, which I have not re-derived.

## `npm run check` (tail, verbatim)

Typecheck clean. Lint `✖ 2 problems (0 errors, 2 warnings)`, both in older tests, the same as round 1b.
```
 Test Files  339 passed (339)
      Tests  5746 passed | 1 skipped (5747)
   Start at  22:25:47
   Duration  532.21s (transform 2.41s, setup 0ms, import 8.65s, tests 502.17s, environment 13ms)
```
(Round 1b's `deadline.test.ts` failure is gone: there is no leftover `finhub-deadline-verifier` container now.)

## e2e (tail, verbatim) — `npm run test:e2e`, production build, both projects

```
  ✓  301 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:97:1 › E5 W5 save and a grid write on the same item made while W5 is open: neither is lost (981ms)
  ✓  302 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:105:1 › E5 W5 save while a grid write on the same item is still on its way: neither is lost (1.2s)
  ✓  303 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:122:1 › E5 W4 reopens with the months the server now counts, and the second confirmation goes through (877ms)
  ✓  304 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:135:1 › E5 W3 suggestion count, BU023 W3b second click, approved grid; W4 and suggestion frame shots (1.2s)
  ✓  305 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:146:1 › E5 W3 without suggestions has no discarded list (575ms)
  ✓  306 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:156:1 › E5 round 2 W5 takes a month changed only in the grid silently, and keeps the month it changed itself (980ms)
  ✓  307 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:168:1 › E5 round 2 W5 and the grid changed the same month: the save is refused with the copy, that month reloads, the next save goes (826ms)
  ✘  308 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:186:1 › E5 round 2 a grid write on the item made while the W5 save is on its way: neither is lost (1.7s)
  ✘  309 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:197:1 › E5 round 2 undoing a grid edit after a W5 save of the same item keeps what W5 saved (1.2s)
  ✓  310 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:207:1 › E5 round 2 wide: the category screen is in view the moment it opens; the grid stays visible and where it was (939ms)
  ✘  311 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:225:1 › E5 round 2 wide: Escape on the category screen opened from W5 closes that screen only (5.9s)
  ✓  313 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:246:1 › E5 round 2 W4 reopened after another month got both amount and refund hand-edited names it once and goes through (1.0s)
...
  3 failed
    [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:186:1 › E5 round 2 a grid write on the item made while the W5 save is on its way: neither is lost 
    [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:197:1 › E5 round 2 undoing a grid edit after a W5 save of the same item keeps what W5 saved 
    [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:225:1 › E5 round 2 wide: Escape on the category screen opened from W5 closes that screen only 
  71 skipped
  239 passed (8.0m)
```
On webkit-iphone: „E5 W2 …”, „E5 W5 new item …”, „E5 W5 edit …” and „E5 round 2 phone: after a category pick …” pass.
The only failures are the three findings above. Round 1b's `place-memory.spec.ts:188` passed in this run.

## Screenshots (`/tmp/budget-e5-shots/`, production build, invented data)

Written by `npx playwright test -c tests/e2e/budget-e5-shots.playwright.config.ts` (1440×900; 393×852 for `-phone`).
This shell's file tools cannot read `/tmp`, so I inspected an identical run written to `test-results/budget-e5-shots/`.
- New for /pm-cpo: `E5-W5-category-sheet-wide-open.png` (just opened, no scroll), `E5-W4-reopened.png` (server's
  months: marzec, kwiecień, maj, listopad; „Wypełnij i nadpisz 4”), `E5-W5-conflict-toast.png` (the copy at the bottom
  of the panel; Luty reloaded to 900,00).
- Round 1b's set, taken again: `E5-W2-expense-{wide,phone}`, `E5-W2-m9TQJe-refunded-{wide,phone}`, `E5-W2-member-{wide,phone}`,
  `E5-W2-outside-{wide,phone}`, `E5-W5-WRJHd-new-{wide,phone}` (the phone one now exists), `E5-W5-edit-{wide,phone}`,
  `E5-W5-category-sheet-{wide,phone}`, `E5-W3-mMSFA-suggestions`, `E5-W3-no-suggestions`, `E5-W3b-l2O6A3`, `E5-W4-xlHtZ`,
  `E5-suggestion-Zachowaj-Odrzuc`, `E5-grid-approved` (all `.png`).

## Database

Vitest DB suites snapshot and restore `public` and drop their users. In e2e, `resetHousehold` runs per test and the
global teardown resets the stack. Left as found.

## Present but not asked for (round 2)

- In `CategorySheet`, the close now restores scrollX as well as scrollY on every screen, not only the planning one.
  It makes no difference where scrollX is 0.
- The untracked empty `.ai/review/budget-e5.verdict.md.tmp` is still there. It is not mine and I left it alone.

Does this step meet its criteria? **No.** The three round-1b findings and /pm-cpo's new behaviour hold, but a W5 save
can still be lost to a grid write on the same item: a cell typed while the save is on its way, or a grid undo after it.
The brief checks for exactly this, and nothing tells the member.
