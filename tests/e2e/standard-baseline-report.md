# Standard adoption 0.0 — verifier report

Date: 2026-11-08. Spec: `.ai/specs/2026-11-08-finhub-standard-adoption.md`, step 0.0 / AC3 proof.
No application implementation is being approved in this step. Only files under `tests/` changed.

## Commands

Run from the repository root, sequentially, with no other database suite running:

```sh
# Record (already completed on this machine; do not update when checking task 46).
FINHUB_BASELINE_DIR="$HOME/finhub-baseline-0" npx playwright test --config tests/e2e/standard-baseline.playwright.config.ts --update-snapshots
# Compare 1.
FINHUB_BASELINE_DIR="$HOME/finhub-baseline-0" npx playwright test --config tests/e2e/standard-baseline.playwright.config.ts
# Compare 2: identical command, no snapshot updates.
FINHUB_BASELINE_DIR="$HOME/finhub-baseline-0" npx playwright test --config tests/e2e/standard-baseline.playwright.config.ts
```

The server and every browser page use `2026-11-08T07:30:00+01:00`. Fixture calendar dates and
JavaScript UUIDs are fixed while seeding; real timers and local GoTrue's TOTP clock stay live.
The shared seed helpers now supply transaction UUIDs explicitly, so the baseline can control
same-day ordering instead of leaving it to random database defaults. Ordinary suites still use random UUIDs.
Visible shared-fixture names, the split stamp and the close date are normalized to invented fixed values.

73 PNG references / screenshot assertions, with 69 distinct names: 68 phone and 5 desktop.
All comparisons require `threshold: 0` and `maxDiffPixels: 0`; both completed comparisons had zero differing pixels.
No reference was updated by either comparison. The reference files remain at
`/Users/second/finhub-baseline-0`, outside the repository, for task 46.

## Per-criterion verdict

| Criterion | Verdict | Evidence |
|---|---|---|
| S1 | Satisfied for every reachable state; the five future states below are not testable today, as S5 permits | `standard-baseline.shots.spec.ts`: 73 `toHaveScreenshot` assertions; production build, existing server-clock preload, browser clock, invented support fixtures; no added dependency |
| S2 | Satisfied | `standard-baseline.test.ts` rejects missing/relative/internal paths, normalized traversal, files, symlinks into the repo and missing descendants of those symlinks; config writes only to the canonical external directory; no `.gitignore` edit or new tracked binary |
| S3 | Satisfied | `webkit-iphone` at 390 × 852 for all areas; B4 also runs on `webkit-desktop-planning` at 1440 × 900 with an actual hovered cell |
| S4 | Satisfied | Recording: 9 passed; comparison 1: 9 passed; comparison 2: 9 passed; exact commands above and real tails below |
| S5 | Satisfied | Five unreachable states are listed explicitly below. Missing-directory run: 9 skipped with no server/global setup. Default Vitest: 438 files passed. Default Playwright: 330 passed / 117 skipped, including all eight baseline cases. |

## State inventory

Names below are the PNG stems after the area's prefix. B4's hover is a desktop state; the phone
captures the grid at rest. Its toast is a failed-save toast on the phone and a successful drag toast on desktop.

- **B1 (21 references):** `category-filter`, `category-screen`, `comment-sheet`, `details-plain`, `details-uncategorised`, `edytuj`, `filtry`, `list-filtered`, `list-full`, `list-mixed`, `list-searching`, `list-selection`, `podziel`, `polacz`, `przypnij`, `split-current-one-off-menu`, `split-current-pinned-menu`, `split-current-unpinned-menu`, `toast-category-pick`, `toast-failed-save`, `toast-widziane`.
- **B2 (11 references):** `consent`, `day-lists`, `earlier-expanded`, `header`, `konta`, `red-one-liner`, `savings-card`, `swipe-midway`, `sync-act`, `sync-check`, `sync-nothing`.
- **B3 (14 references):** `budget-list`, `close-despite-gaps`, `closed-banner`, `item-form-error`, `item-form-refunds`, `item-inflow-above-plan`, `item-over-plan`, `item-progress`, `oszczednosci`, `pozostale-expanded`, `previous-to-close`, `przeplyw-current`, `savings-position`, `unlock-sheet`.
- **B4 (10 references):** `cell-editing`, `dialog`, `grid-hover`, `side-panel`, `toast`, `toast-failed-save`.
- **B5 (11 references):** `balance-edit`, `balance-list`, `balance-new`, `cash-error`, `cofnij-toast`, `delete-sheet`, `kategorie`, `polaczenia`, `powiadomienia`, `sprzedawcy`, `wiecej-sync-problem`.
- **B6 (6 references):** `brak-dostepu`, `error-screen`, `kod`, `login`, `not-found`, `wlacz-kod`.

## Unreachable as specified (S5)

- B1: actions **inline under an unpinned, a one-off and a pinned split part** (three states).
  Today's `budget-section.tsx` renders a separate `data-piece-menu` after the parts card;
  the inline Expand is future AC70–AC75, so no inline frame is manufactured here.
- B1: the split expansion **mid-opening** (one state). There is no such expansion yet.
- B3: the **Przepływ ↔ Budżet slide** (one state). Today's segmented control changes routes
  instantly; the slide is future AC34. The two resting routes are covered separately.

The three `split-current-*-menu` references preserve today's actual action menus as supplemental
baseline evidence. They do not stand in for the five unavailable frames above.

## Masks and adversarial checks

Only the local enrolment screen's generated key (`.copyable`) and QR image are masked.
GoTrue generates both randomly for every invented new member; their contents cannot be deterministic.
Their surrounding layout, buttons and fields remain compared. No time, amount, banner or other region is masked.
CSS animations are disabled and the caret is hidden on every comparison.

Adversarial cases exercised:

- Failed save: abort a local Server Action; the actual failure toast is required before capture.
- Failed plan save on a phone: abort its action, require the failure toast and retain the real panel/dialog states.
- Error screen: temporarily revoke local `accounts` SELECT, require the actual boundary's message and retry
  button, then restore SELECT in `finally`. The expected server permission-error diagnostic in the tails
  is from this deliberate B6 test.
- Close a month with an uncategorised row, require the gaps sheet, close through its real confirmation,
  capture the closed banner and unlock sheet.
- Delete an invented balance through its real confirmation, require Cofnij, undo it and require the row back.
- Reject repository-relative paths, repository root/nested paths, normalized traversal, regular files,
  symlinks back into the repository and not-yet-existing children below those symlinks.
- The first comparison during development caught same-day random transaction ordering: 41,675 pixels
  differed. Expectations were retained; fixture UUID generation was made deterministic and the baseline
  was recorded again before the two successful comparisons reported here.

## Mutation checks on an external copy

The copied spec/config and copied compiled CSS live under
`/var/folders/l_/s88cyjj926qdrzl000_hbqqr0000gp/T/finhub-standard-mutation-g_fffc19`.
Only that copy routes the browser's CSS request to its copied stylesheet; application source is unchanged.
Both negative runs use the original reference directory and never use `--update-snapshots`.

```sh
FINHUB_BASELINE_DIR="$HOME/finhub-baseline-0" FINHUB_MUTATION_CSS=/var/folders/l_/s88cyjj926qdrzl000_hbqqr0000gp/T/finhub-standard-mutation-g_fffc19/canvas.css npx playwright test --config /var/folders/l_/s88cyjj926qdrzl000_hbqqr0000gp/T/finhub-standard-mutation-g_fffc19/tests/e2e/standard-baseline.playwright.config.ts --project webkit-iphone -g 'B1 list, details' --output=/tmp/finhub-mutation-canvas
FINHUB_BASELINE_DIR="$HOME/finhub-baseline-0" FINHUB_MUTATION_CSS=/var/folders/l_/s88cyjj926qdrzl000_hbqqr0000gp/T/finhub-standard-mutation-g_fffc19/radius.css npx playwright test --config /var/folders/l_/s88cyjj926qdrzl000_hbqqr0000gp/T/finhub-standard-mutation-g_fffc19/tests/e2e/standard-baseline.playwright.config.ts --project webkit-iphone -g 'B1 list, details' --output=/tmp/finhub-mutation-radius
```

- Canvas changed to magenta: `B1-list-full.png` caught 228,918 differing pixels; exit 1, one test failed.
- Button/link radii set to zero: the same assertion caught 1,969 differing pixels; exit 1, one test failed.
- SHA-256 comparison: all 73 original baseline PNGs unchanged after both negative runs.

## Verbatim comparison tails

Comparison 1 (`/tmp/finhub-baseline-compare-1.log`):

```text
  ✓  4 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B2 sync banners and B5 sync problem (1.8s)
  ✓  5 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B3 flow, close sheets, budget, items, form and savings (3.1s)
  ✓  6 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:220:1 › B4 plan grid: hover, editor, toast, panel, dialog (940ms)
  ✓  7 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B5 settings, cash refusal, balance forms, deletion and undo (2.0s)
[WebServer] ⨯ Error: accounts: permission denied for table accounts
[WebServer]     at v (.next/server/chunks/ssr/src_lib_195bfq535cbj4._.js:1:9206) {
[WebServer]   digest: '3575440038'
[WebServer] }
  ✓  8 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B6 login, code, enrolment, refusal and not-found (1.4s)
(node:89968) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  9 [webkit-desktop-planning] › tests/e2e/standard-baseline.shots.spec.ts:220:1 › B4 plan grid: hover, editor, toast, panel, dialog (2.3s)

  9 passed (51.2s)
```

Comparison 2 (`/tmp/finhub-baseline-compare-2.log`):

```text
  ✓  4 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B2 sync banners and B5 sync problem (1.8s)
  ✓  5 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B3 flow, close sheets, budget, items, form and savings (3.1s)
  ✓  6 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:220:1 › B4 plan grid: hover, editor, toast, panel, dialog (967ms)
  ✓  7 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B5 settings, cash refusal, balance forms, deletion and undo (2.0s)
[WebServer] ⨯ Error: accounts: permission denied for table accounts
[WebServer]     at v (.next/server/chunks/ssr/src_lib_195bfq535cbj4._.js:1:9206) {
[WebServer]   digest: '3575440038'
[WebServer] }
  ✓  8 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B6 login, code, enrolment, refusal and not-found (1.5s)
(node:90189) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  9 [webkit-desktop-planning] › tests/e2e/standard-baseline.shots.spec.ts:220:1 › B4 plan grid: hover, editor, toast, panel, dialog (2.3s)

  9 passed (50.6s)
```

## Scope and cleanup

Unrequested application work: none. Supplemental captures: the three existing separate split menus,
explicitly named above. The shared seed UUID change is test infrastructure needed for deterministic ordering.
No `src/`, `supabase/`, production, bank API, secret file, dependency, `.gitignore` or primitive-shot file changed.

Cleanup is explicit, not rollback: the existing Playwright global teardown resets the local database
through its migration chain after every run (including negative mutation runs) and removes its auth-state files.
The temporary privilege change has its own `finally`; the balance deletion is undone in the UI.
The external reference directory is deliberately retained.

## Default-suite validation

```sh
npm run typecheck
npm run lint
printf '<dummy-redact-token>\n' > /tmp/finhub-redact.txt
FINHUB_REDACT_LIST=/tmp/finhub-redact.txt npm test
FINHUB_REDACT_LIST=/tmp/finhub-redact.txt npx playwright test
```

Typecheck passed. Lint passed with three existing warnings in `push-p4/decide.test.ts`,
`ship-check/pre-push.test.ts`, and `split-s2/figures.test.ts`; none is in the changed files.
The full default Vitest suite passed, including the three new directory-guard tests.
Vitest's default glob selects `.test.ts` files, so it does not run the screenshot `.spec.ts`.

Verbatim Vitest tail (`/tmp/finhub-baseline-unit.log`):

```text
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  438 passed | 1 skipped (439)
      Tests  7735 passed | 1 expected fail | 2 skipped (7738)
   Start at  17:48:17
   Duration  630.89s (transform 2.86s, setup 0ms, import 11.44s, tests 598.22s, environment 15ms)

```

Default Playwright passed: 330 passed and 117 skipped (447 total). All eight baseline cases were skipped.
The new desktop baseline case is selected only by its opt-in config, not the default desktop planning glob.

Verbatim default Playwright tail (`/tmp/finhub-baseline-default-playwright.log`):

```text
  -  442 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:247:1 › E5 round 2 phone: after a category pick in W5 the grid keeps its sideways and vertical scroll
  ✓  443 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:261:1 › E5 round 2 W4 reopened after another month got both amount and refund hand-edited names it once and goes through (638ms)
  ✓  444 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:277:1 › E5 round 5 wide: the month field opens a dropdown under it; arrows and Enter pick; Escape and a press outside close it, W5 stays (567ms)
  -  445 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:293:1 › E5 round 5 phone: the month field keeps the sheet
  -  446 [webkit-desktop-planning] › tests/e2e/plan-sort-214-shots.spec.ts:14:1 › #214 the three orders, items spanning two years and one suggestion
  -  447 [webkit-desktop-planning] › tests/e2e/plan-sort-214-shots.spec.ts:42:1 › #215 „Przelew własny” rename sheet locked

  117 skipped
  330 passed (8.5m)
```

Verbatim baseline skip lines in that default run:

```text
  -  233 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B1 list, details and edit routes
  -  234 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B1 split actions in today’s menu and Przypnij
  -  235 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B1 comment sheet and toasts; B2 header, cards, day lists, earlier and swipe
  -  236 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B2 sync banners and B5 sync problem
  -  237 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B3 flow, close sheets, budget, items, form and savings
  -  238 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:220:1 › B4 plan grid: hover, editor, toast, panel, dialog
  -  239 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B5 settings, cash refusal, balance forms, deletion and undo
  -  240 [webkit-iphone] › tests/e2e/standard-baseline.shots.spec.ts:47:112 › B6 login, code, enrolment, refusal and not-found
```

Independent PNG-header check: all 68 phone references are 390 px wide (viewport captures are 852 px high;
full-page captures extend to their content height). All five desktop references are 1440 × 900.
Final hash check: all 73 recorded PNGs retained and unchanged after both comparisons, both mutations and default suites.

Final local cleanup check after Playwright teardown: `transactions`, `bank_connections`, `manual_balances`,
`auth.users` and `household_members` each contain zero rows. Migrations' own seed state remains.

Does this step meet its criteria: yes.
