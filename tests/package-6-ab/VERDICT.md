# Package 6 A+B — verifier verdict (light tier, cloud)

Spec: `.ai/specs/2026-10-28-package-6-user-tests.md`, items A (AC1–AC2) and B (AC3–AC7).
Code under test: `origin/cloud/p6-ab` (ff745bb A, 237e588 B, merge f07edac), diffed against `origin/cloud/p6-base`.
Verifier: Claude, cloud session, 2026-10-28. Tests written from the criteria's words. Only files under `tests/` changed.

## Verdict per criterion

| AC | Verdict | Tests |
|---|---|---|
| AC1 search ≥ 16 px, no zoom | **satisfied** | e2e `wiecej.spec.ts` › „package-6 AC1: the Kategorie search field is at least 16 px, so focusing it does not zoom an iPhone” (computed font-size 16 px). Real iOS zoom cannot be shown outside an iPhone; the 16 px rule is the check. |
| AC2 Kategorie grouped as K1 | **satisfied** | Vitest `kategorie-groups.test.ts` (5 tests: group order = `COLOR_GROUP_LABELS`, labels, empty groups left out, every row in its own group, inactive rows included, same heading style as K1); e2e `wiecej.spec.ts` › „package-6 AC2: … in the order and words of the category screen K1” (Kategorie's headings against the drawer's own headings, same order and words, same computed style). |
| AC3 order by the month's actual, plan, name | **satisfied** | Vitest `order.test.ts` (10 tests, each built in both input orders); plus the rewritten `budget-e1/screen.test.ts` › „R3→package-6 AC3 …” and `budget-e1/components.test.ts` › „budget-e1 R3→package-6 AC3 expanded hidden lines occupy their slots in the month order …”. |
| AC4 „Bilans”, values and colours unchanged | **satisfied** | Vitest `lines-card.test.ts` › „AC4 both cards head the third column „Bilans” …”, „AC4 the values are still planned − actual …”, „AC4 the colours are unchanged …”; e2e `miesiac.spec.ts` › „package-6 AC4/AC5 …” (header text on both cards). |
| AC5 sticky header row | **satisfied** | e2e `miesiac.spec.ts` › „package-6 AC4/AC5: the header row … stays pinned under the top while its card scrolls, leaving with the card's end”. |
| AC6 expanded survives Back, same month, session | **satisfied** | e2e `miesiac.spec.ts` › „package-6 AC6: expanded „+ n linii bez ruchu” survives leaving through a line and coming Back, for that month only”; Vitest `lines-card.test.ts` › „AC6 expanded, then mounted afresh …”, „AC6 „for the same month” …”. Swipe-back is not reproducible in Playwright; `page.goBack()` is the same history step. |
| AC7 „Zwiń” | **satisfied** | e2e `miesiac.spec.ts` › „package-6 AC7: while expanded, „Zwiń” at the section's end collapses it — and it stays collapsed after Back”; Vitest `lines-card.test.ts` › „AC7 while expanded „Zwiń” sits at the section's end …”. |

AC3's edges, each a named test in `tests/package-6-ab/order.test.ts`:
- ties on actual, then plan, then name: „AC3 ties on actual, then on plan, then by name (Polish alphabet: Ł before M)”; and „AC3 the month's plan, not the year total, breaks a tie on actual …”.
- Drobne: „AC3 Drobne sorts as any line …” and „AC3 Drobne in a tie …”.
- hidden lines: „AC3 the lines behind „+ n linii bez ruchu” keep the rule …” (hidden by name; revealed lines take their own place in the full order).
- inflows: „AC3 WPŁYWY: most money in first, ties by plan then name; money returned (net debit) below a line at 0”.
- a net refund on Wydatki: „AC3 a net refund on WYDATKI is less spending than none …”.
- actual 0 with a plan above 0: „AC3 actual 0 with a plan above 0: shown, below every line with spending, above a net refund …”.
- the month's own order: „AC3 the order is the month's own: another month's figures reorder the same lines”.

### My readings where the spec says nothing
1. **„Largest” Faktycznie on a net refund.** I read „largest first” in each side's direction: most money out on WYDATKI, most money in on WPŁYWY. So a line with a net refund (drawn „+X” on WYDATKI) sorts *below* a line at 0, the largest refund last. The other reading — by the size of the number shown — would put a large refund at the top of WYDATKI. The implementation and my tests follow the first reading. /pm-cpo should confirm it; mutation M3e shows the tests would catch a change either way.
2. **AC2's „order”.** I read „in the groups, order and headings” as the groups' order. The order *inside* a group stays the Kategorie screen's own (active first, by this month's count). K1 sorts inside a group by name. If /pm-cpo meant the inside order too, AC2 is **not** satisfied: Kategorie's inside order differs from K1's.
3. **„within the app session” (AC6).** A full reload starts collapsed (the state lives in the JS module). I did not assert anything about reload.

## Existing tests changed, and why

| Test | Change | Reason |
|---|---|---|
| `tests/budget-e1/screen.test.ts` › „R3 absolute YEAR net, Drobne ordinary position, Polish name tie, stable across months” | Rewritten as „R3→package-6 AC3 the month's actual orders the lines, Drobne an ordinary position, and the order follows each month”. | It asserted the year-total order and the same order in every month. AC3 replaces that on the phone: the order now follows each month's actual. |
| `tests/budget-e1/components.test.ts` › „budget-e1 R3 expanded hidden lines occupy their YEAR-order slots …” | Rewritten as „… occupy their slots in the month order, not appended after the shown ones”. Its React mock now also reads `useSyncExternalStore` through. | It asserted the year order and passed `remainingLabel: 'Zostało'`. AC3 changes the order and AC4 removes the label. The test's real point — a revealed line takes its own place, not a place after the shown lines — is kept. |
| `tests/budget-e1/screen.test.ts` (`screen` helper, R9's two calls) | Dropped the third argument, `new Map()` (year totals). | `buildBudgetScreen` no longer takes year totals (AC3). Signature only; the assertions are unchanged. |
| `tests/budget-e1/order.test.ts` (helper) | Same: dropped `new Map()`. | Signature only. |
| `tests/budget-b7/screen-refunds.test.ts` (5 calls) | Same: dropped `new Map()`. | Signature only. |

No test asserted the old column headers „Zostało”/„Brakuje” on the lines cards. The `zostało …`/`brakuje …` assertions in `screen.test.ts` R4 and AC49 are about the summary's sentence, not the column header, and AC4 does not touch them. They are unchanged and still pass.

**The year grid's order:** no grid test changed. `git diff --name-only origin/cloud/p6-ab` lists only the six files above plus `tests/package-6-ab/`. `tests/budget-b4a` (the grid) passes, and the implementer's diff touches no grid file. `tests/e2e/_support/` is unchanged.

## Mutations

Each mutation was made on a separate worktree outside the repository (scratchpad), then reverted. Vitest mutations ran `tests/package-6-ab` + `tests/budget-e1`. e2e mutations ran the named test against a production build of the mutated worktree. The unmutated worktree was green first for both kinds.

| # | Mutation | Caught? | By |
|---|---|---|---|
| M1 | AC1: search input `text-[16px]` → `15px` | yes | e2e AC1 (`Expected: >= 16, Received: 15`) |
| M2 | AC2: Kategorie groups reversed | yes | „AC2 sections in K1's order …” |
| M2b | AC2: Kategorie not grouped (one section) | yes | same |
| M3a | AC3: plan before actual | yes | 7 tests |
| M3b | AC3: no plan tie-break | yes | 5 tests incl. „the month's plan, not the year total …” |
| M3c | AC3: no name tie-break | yes | 4 tests |
| M3d | AC3: names by code point, not Polish collation | yes | „ties … (Ł before M)” |
| M3e | AC3: by magnitude of actual (refund counted as large) | yes | 5 tests incl. „a net refund on WYDATKI …”, WPŁYWY |
| M3f | AC3: plan tie-break ascending | yes | 6 tests |
| M3g | AC3: Drobne always last | yes | 4 tests |
| M3h | AC3: revealed lines appended after the shown ones | yes | 2 tests |
| M4a | AC4: header back to „Zostało” | yes | „AC4 both cards …” |
| M4b | AC4: over-plan colour lost | yes | „AC4 the colours are unchanged …” |
| M5 | AC5: `sticky` removed from the header row | yes | e2e AC4/AC5 (`Expected: <= 1, Received: 123`) |
| M6a | AC6: month dropped from the store key | yes | „AC6 „for the same month” …” |
| M6b | AC6: store never reports expanded | yes | 3 tests |
| M6c | AC6: store cleared on every fresh mount (expands, but forgets on return) | yes | e2e AC6 (`Zwiń` not found after Back) |
| M7a | AC7: „Zwiń” does nothing | yes | „AC7 while expanded „Zwiń” …” |
| M7b | AC7: no „Zwiń” | yes | same |

A note on M3e: my first M3e matched the Drobne *members* sort, an earlier hit in `screen.ts`, and the run was caught only by an unrelated AC53 test. I re-ran it on the lines sort; the result above is that second run.

## Findings (unrequested or left behind)
- `src/lib/budget/year-totals.ts` is no longer imported by anything in `src/` (the page dropped `readLineYearTotals`). Only `tests/budget-e1/year-totals.test.ts` uses it, and `vi.mock('@/lib/budget/year-totals')` in `budget-e1/page.test.ts` and `components.test.ts` now mocks a module the page no longer loads. It is dead code; whether to remove it is /cto's call.
- Unrequested: revealed lines fade in (`.arrive`) when a tap reveals them. This is small and stated in a code comment, but no AC asks for it.
- `sheet.tsx` (K1) was refactored to use `groupByColour(orderInGroup(…))` instead of its own `GROUP_ORDER` map. I read it as behaviour-preserving: same group order, same inside order, unknown groups dropped as before. The K1 e2e tests in `wiecej.spec.ts` still pass.
- New usage name `budget-hidden-lines-collapse` in `catalogue.ts`. It is needed for the „Zwiń” control's `data-track`; the usage-catalogue tests pass in `npm run check`.

## Environment (this cloud run)
- `npm ci` could not fetch `xlsx` from cdn.sheetjs.com (proxy 403). I installed with `xlsx` taken out of a temporary copy of the manifests, added `xlsx@0.18.5` from npm with `--no-save`, and restored `package.json`/`package-lock.json` (`git status` clean for them).
- WebKit could not be downloaded (cdn.playwright.dev blocked), so the e2e ran on the preinstalled **Chromium with the iPhone 15 device profile**, through a throwaway config in the scratchpad. The repo's `playwright.config.ts` was not changed. WebKit-specific behaviour (iOS zoom itself, Safari sticky quirks) is therefore **not** checked here, and a WebKit run on the owner's Mac is still owed.
- The local stack started on the second attempt (image pulls were rate-limited first). Database left as found: e2e global teardown resets it, and Vitest DB tests use their own rollback/cleanup.

## Test tails, verbatim

`npm run check` (typecheck → lint → test), full suite against the local stack:
```
> npm run typecheck && npm run lint && npm run test
> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit
✓ Types generated successfully
> eslint
  311:21  warning  '_closed' is assigned a value but never used  @typescript-eslint/no-unused-vars
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars
✖ 2 problems (0 errors, 2 warnings)

 Test Files  30 failed | 295 passed (325)
      Tests  179 failed | 5348 passed | 1 skipped (5528)
   Start at  16:48:02
   Duration  839.48s (transform 9.25s, setup 0ms, import 32.48s, tests 759.08s, environment 38ms)
```
The 179 failures, separated:
- **174, known cloud.** Every test that calls the local Edge Function (sync, eb-fetch, push-p3/p4, iskra-*, pairs, holds, normalise-*, budget-b3b expiry, bootstrap fix-48, …) fails with `503 BOOT_ERROR` or „Edge Function did not create a sync run”. The edge runtime log: `Failed loading https://registry.npmjs.org/@supabase%2fsupabase-js … invalid peer certificate: UnknownIssuer` (Deno distrusts the proxy CA).
- **2, known cloud.** `redaction-guard.test.ts` „unreadable denylist” tests (they run as root).
- **2, known cloud.** `backup-schedule.test.ts` (macOS LaunchAgent).
- **1, not package 6.** `month-lock.test.ts` › „writes exactly one log per close and unlock …” (`expected length 2 but got 4`: a table-wide count disturbed by a parallel file). Re-run alone:
  ```
   Test Files  1 passed (1)
        Tests  9 passed (9)
  ```
- **0 in any package-6 test or in any test touching the changed files.**

That check ran before one fix to my own e2e test (`window.scrollY` used in Node). After the fix, typecheck and lint again:
```
✓ Types generated successfully
✖ 2 problems (0 errors, 2 warnings)
```

Relevant Vitest suites (`tests/package-6-ab tests/budget-e1 tests/budget-b7/screen-refunds.test.ts tests/budget-b4a tests/categories tests/color-group`):
```
 Test Files  26 passed (26)
      Tests  341 passed | 1 skipped (342)
   Start at  17:15:33
   Duration  17.37s (transform 1.48s, setup 0ms, import 3.31s, tests 10.29s, environment 3ms)
```

e2e, `wiecej.spec.ts` + `miesiac.spec.ts`, Chromium iPhone 15 profile, production build:
```
  ✓  36 [chromium-iphone] › tests/e2e/wiecej.spec.ts:710:3 › Powiadomienia › no VAPID key: the button shows disabled with a not-available caption, and asks nothing (771ms)
  ✓  37 [chromium-iphone] › tests/e2e/wiecej.spec.ts:723:3 › Powiadomienia › §4.1 the member's kinds: a switch, the mode sheet and the threshold sheet show the change and keep it after a reload (1.5s)

  3 skipped
  34 passed (2.0m)
```
The 3 skipped are the existing `test.skip(!BUILD_HAS_VAPID_KEY)` push tests (this build has no VAPID key); they are not package 6.

Does this step meet its criteria? **Yes.** This holds under readings 1 and 2 above. AC2 becomes a **No** if /pm-cpo meant K1's order inside each group too. The WebKit run is still owed.
