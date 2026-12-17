# Verdict — Package 6 AC16 + AC17a/AC17b (item screen: category pills; over plan, received inflows, saldo)

Verifier: a fresh Claude session (owner's same-vendor exception, 2026-10-28), contract `.ai/review/verifier-contract.md`.
Branch under test: `cloud/p6-ac16` at 0b19c55 (implementation d934d01, d6120e1, 6aae887 on main 89f7203). Diff read:
`git diff 89f7203 6aae887` — `src/components/budget-item/item-screen.tsx`, `src/lib/budget/item-screen.ts`,
`src/lib/budget/item-data.ts` (+ two existing tests adjusted by /cto for the renamed input). Criteria read verbatim from
`.ai/specs/2026-10-28-package-6-user-tests.md` items E, F and the brief's /pm-cpo rulings; frame values from
`git show origin/main:.ai/design/package-6/frames-ac16-17.html` (B3 `wHHcY`, B3b `GrjWq`, B3c `cj7qO`, notes `SJDMw`,
`Bwxz7`).

Run: `npx vitest run tests/package-6-ac16-17` (also selected by `npm test -- package-6-ac16-17`). Pure: invented rows
through the real `itemView` and `buildItemScreen`, and the real `ItemScreenView` rendered as an element tree. No
database touched by the Vitest files.

Browser: **Chromium with the iPhone 15 profile**, not WebKit — WebKit cannot be downloaded in the cloud sandbox. Run
through a throwaway config outside the repo (`/tmp/p6-pw/pw.config.mjs`: the repo's `playwright.config.ts` with
`browserName: "chromium"` on `devices["iPhone 15"]`, same global setup/teardown, production build on port 3100).
Local stack: `npx supabase start -x edge-runtime,studio,mailpit,logflare,vector,imgproxy,supavisor` (registries refused
Edge runtime/Studio/postgrest at first; postgrest came from Docker Hub on the fifth retry). Never production; invented
data only; the database was checked empty afterwards (`transactions`, `budget_items`, `budget_pins`, `categories`,
`accounts`, `auth.users` all 0 — e2e's own `resetHousehold` and global teardown).

## Per criterion

| Criterion | Verdict | Tests (`tests/package-6-ac16-17/…`) |
|---|---|---|
| **AC16** item pill under the name: group tint, group dot, ink 13 px, radius 14, padding 6/11, replacing the grey line | **satisfied** | `render.test.ts` › „AC16 the item pill under its name…”; e2e computed styles (see below) |
| **AC16** each pinned row „{date} · [pill]”: radius 10, padding 3/8, 6 px dot, tint, ink text, meta size | **satisfied** | `render.test.ts` › „AC16 each pinned row reads…”, „AC16 every pinned row has its own pill…” |
| **AC16** split piece „część podziału: [pill of the part's category]” | **satisfied** | `render.test.ts` › „AC16 a split piece…” (part `auto`, transaction `osobiste`) |
| **AC16** heading „Płatności” → „Planowane płatności”; form labels unchanged | **satisfied** | `render.test.ts` › „AC16 the section heading reads „Planowane płatności””; form untouched in the diff (`item-form.tsx` not changed) |
| **AC16** impl report: none → „Bez kategorii” `nieskat`; missing id → „Nieznana kategoria” `neutral`; retired keeps name+group | **satisfied** | `render.test.ts` › „AC16 impl report…”, „every pinned row has its own pill” (a retired category's group drawn) |
| **AC17a** expense over plan: whole width = Σ pinned DBIT, share above Σ payments in the over-plan colour | **satisfied** | `progress.test.ts` › „AC17a frame B3c…”, „exactly at plan is not over”, „one grosz over…”, „under plan the bar is unchanged”, „the spend is the pinned split part”, „a pinned CRDT does not lower the spend (AC36)”, „a pin marked nie liczy się does not push the item over plan”; `render.test.ts` › „AC17a an expense over plan…”, „AC17a under plan: no excess drawn” |
| ruling: *wpływ* over plan → inflow colour, „ponad plan +X zł”, no red | **satisfied** | `progress.test.ts` › „ruling: a wpływ over plan is good news…”; `render.test.ts` › „ruling: a wpływ over plan draws no red…” |
| **AC17b** CRDT pinned or refunds planned → „wpłynęło …” + „saldo ±Y zł”, as in B3c | **satisfied** | `progress.test.ts` › „AC17b frame B3c: wpłynęło +6 200 zł, saldo +1 750 zł…”, „a pinned CRDT on an item with no planned refund shows…”, „no CRDT and no planned refund: no row”, „a split CRDT part counts by its part amount”; `render.test.ts` › „AC17b the row under a hairline…”, „no CRDT and no planned refund: no row and no hairline” |
| saldo = Σ CRDT − Σ DBIT in exact grosze before rounding | **satisfied** | `progress.test.ts` › „three 0,40 zł inflows read +1 zł”, „saldo from exact grosze, not from rounded sums” |
| ruling: „wpłynęło 0 z +500 zł” | **satisfied** | `progress.test.ts` › „planned refunds with nothing received…”, „planned refunds and nothing pinned at all still show the row” |
| ruling: „z +Y zł” counts all planned refunds, next year's included | **satisfied** | `progress.test.ts` › „ruling: „z +Y zł” counts every planned refund…” |
| ruling: zero saldo in ink; negative in ink; positive in the inflow colour | **satisfied** | `progress.test.ts` › „ruling: zero saldo in ink”; `render.test.ts` › „AC17b negative and zero saldo in ink”, „the row under a hairline…” |
| ruling: pins „nie liczy się” don't trigger the row (and are not in the saldo) | **satisfied** | `progress.test.ts` › „ruling: pins marked nie liczy się do not trigger the row…” |
| ruling: row hidden on mixed currencies | **satisfied** | `progress.test.ts` › „ruling: the row is hidden on mixed currencies” (the whole figure is replaced by `MIXED_TEXT`, as before) |
| ruling: *wpływ* gets the row only with a pinned DBIT, „wydano −X zł” + saldo; none with CRDT only | **satisfied** | `progress.test.ts` › „a wpływ with CRDT only gets no row”, „a wpływ with a pinned DBIT reads wydano…”, „a wpływ whose only DBIT is marked nie liczy się gets no row” |
| old „· zwroty … z …” suffix gone everywhere it was; no other screen changed | **satisfied** | `progress.test.ts` › „AC17b replaces the old … suffix”; `render.test.ts` › „no „zwroty” anywhere”; `git grep` at 89f7203 shows the suffix only in `src/lib/budget/item-screen.ts`; the diff touches no other screen |
| Status rules unchanged (§4.5, AC36) | **satisfied** | `progress.test.ts` › „frame B3c” (spent ≥ plan → zrealizowana), „a pinned CRDT does not lower the spend (AC36)”; existing `tests/budget-e2/screen.test.ts` green |

## Changed tests

- New: `tests/package-6-ac16-17/progress.test.ts` (24 tests), `tests/package-6-ac16-17/render.test.ts` (13 tests).
- Added one test at the end of `tests/e2e/miesiac.spec.ts` (the item screen's spec): „package 6 AC16/AC17: B3 pills in their
  group tint with ink text; over plan the bar splits at Σ payments, excess red; inflows row with saldo”. Browser-only facts:
  the pills' computed colours/radii/paddings/dot sizes, the bar's plan/excess widths at 393 px, the inflows row on one
  line. It seeds the existing `seedBudgetItemFrame` plus one invented 4 500 zł pin and resets the household in `finally`.
- No existing test weakened or removed. The implementer's/`/cto`'s edits to `tests/budget-e2/screen.test.ts` and
  `components.test.ts` (rename `categoryNames` → `categories`, add `categoryGroup`) were read: they change inputs only,
  no assertion.

## Mutations (on copies in `/tmp/p6-mut/`, loaded through `FINHUB_P6_AC17_SCREEN_COPY` / `FINHUB_P6_AC16_VIEW_COPY`)

| # | Criterion | Mutation | Caught by |
|---|---|---|---|
| m0 | — | identity copy (harness check) | 37 passed (as expected) |
| m1 | AC17a | over only from 2 grosze above plan (`> planned + 1`) | „one grosz over Σ payments is over” |
| m2 | ruling wpływ | *wpływ* over plan marked `over` (red) | „a wpływ over plan is good news” |
| m3 | AC17b | row only when a CRDT is pinned (planned refunds alone don't show it) | „planned refunds with nothing received”, „…nothing pinned at all…” |
| m4 | ruling zero | saldo ≥ 0 drawn in the inflow colour | „zero saldo in ink”, „…nothing pinned at all…” |
| m5 | AC17b exact grosze | saldo from per-side rounded sums | „saldo from exact grosze, not from rounded sums” |
| m6 | AC16 split | split piece pill uses the transaction's (remainder) category | „AC16 a split piece…” (first run of m6 survived — the render test imported the model directly; fixed to load the copy, then caught) |
| m7 | ruling wpływ row | *wpływ* row shown with CRDT only | „a wpływ with CRDT only gets no row”, „…only DBIT is marked nie liczy się…” |
| m8 | AC16 rows | piece pill tinted in the item's group | „each pinned row reads…”, „a split piece…” |
| m9 | AC16 item | item category back to the plain grey line | „the item pill under its name…” |
| m10 | AC16 heading | heading back to „PŁATNOŚCI” | „the section heading reads „Planowane płatności”” |
| m11 | AC16 dot | piece pill without its dot | „each pinned row reads…” |
| m12 | AC17a colour | excess drawn in ink | „AC17a an expense over plan…” |
| m13 | AC17a caption | caption always ink-muted | „AC17a an expense over plan…”, „a wpływ over plan draws no red…” |
| m14 | AC17b colour | saldo always ink | „the row under a hairline…” |

Every mutation was caught.

## Adversarial cases tried

- Exactly at plan (not over), 1 grosz over (over, plan share exactly 400000/400001), under plan (unchanged).
- A split piece's part (the spend and the inflow are the part's amount, the pill is the part's category).
- Pinned refund on a zrealizowana item (AC36 holds: spend not lowered, status kept).
- Next-year refunds counted in „z +Y”; planned refunds with nothing pinned at all.
- Sub-złoty amounts: three 0,40 zł inflows → „+1 zł” (sum before rounding); 100,49 in − 100,50 out → „saldo 0 zł” in ink;
  100,50 in − 99,49 out → „+1 zł” (rounding each side first would give +2).
- Excluded („nie liczy się”) CRDT and DBIT pins: no row trigger, not in saldo, not in the bar; a *wpływ* whose only
  DBIT is excluded gets no row.
- Mixed currencies: no figure, no row.
- No category / a category id with no row / a retired category.

## Findings (not failures of the criteria)

1. **1–49 grosze over plan reads „przekroczono o 0 zł” in red** (probe: 4 000,01 zł spent on a 4 000 zł plan →
   caption „przekroczono o 0 zł”, `beyond: "over"`; 4 000,50 → „przekroczono o 1 zł”). This follows the caption rule
   that predates AC17 (each figure rounds its own exact grosze, §4.8) and the month screen's words; AC17a does not
   address it. Now that the caption turns red, „przekroczono o 0 zł” in red is a visible oddity for /pm-cpo to rule on.
   At that size the excess share is also invisible (the plan share rounds to `100%`), which is consistent.
2. **Unrequested/unused field:** `progress.excess` (0–1) is computed and documented in `ItemScreen` but the component
   never reads it (the excess span is `flex-1`). Harmless; dead data on the interface.
3. The pills carry both `text-ink` and the group's `text-grp-*-ink` (from `tintClasses`), as the details screen's
   badge already does; which wins is decided by the generated CSS order. Checked in the browser: the computed text colour of both pills is
   ink `rgb(25, 23, 16)`, and the e2e mutation that drops `text-ink` turns it to the group ink `rgb(107, 58, 68)` and
   fails — so it holds today but leans on Tailwind's ordering, not on the class list.
4. Readings the implementer named and I accept: the over-plan red is the literal `#A93425` (B3c `NDjC5`/`e77b2v`, the
   budget month's „przekroczono o”), not the `--color-alarm` token (`#a3342a`); the brief asked for the one the month
   screen uses, which is this literal.

## Test output (tails, verbatim)

```
Test Files  2 passed (2)
      Tests  37 passed (37)
   Start at  22:11:44
   Duration  1.29s (transform 782ms, setup 0ms, import 958ms, tests 63ms, environment 0ms)

$ npx vitest run $(ls -d tests/budget-* tests/package-6-*)     # local stack up, Edge runtime excluded
 Test Files  1 failed | 74 passed (75)
      Tests  2 failed | 1434 passed (1436)
   × §4.5 next actual sync: old expired and newly expired marks dropped, boundary/recent marks kept 386ms
   × §4.5 failing cleanup RPC leaves sync completed, retains mark, next sync retries successfully 262ms
Error: Command failed: docker exec supabase_edge_runtime_FinHubClaude env
Error response from daemon: No such container: supabase_edge_runtime_FinHubClaude
```

Typecheck and lint on the branch with these tests:

```
Generating route types...
✓ Types generated successfully

✖ 2 problems (0 errors, 2 warnings)
# the 2 warnings: tests/push-p4/decide.test.ts:311 and tests/split-s2/figures.test.ts:156 — pre-existing, not this step
```

Both remaining failures (`tests/budget-b3b/expiry-and-races.test.ts`) call the Edge Function through the
`supabase_edge_runtime` container, which is not running in the cloud (the known Edge Function category); they touch
nothing in this diff. A full `npx vitest run` was started but cut by my 590 s command timeout before its summary; up to
the cut its failures were only the known categories (Edge Function/sync suites skipped or failed, 2 redaction-guard
tests as root, 2 backup-schedule tests on macOS assumptions, `tests/bootstrap/fix-48-reauth.test.ts`'s „next real Edge
sync”) — reported as „could not complete”, not as green.

E2E (Chromium, iPhone 15 profile):

```
$ npx playwright test -c /tmp/p6-pw/pw.config.mjs miesiac.spec.ts
  ✓   1 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:74:1 › AC6: one switcher shares its month through both tabs; forward is disabled on the current month, whose link opens its uncategorised rows (2.0s)
  ✓   2 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:106:1 › AC33/AC7/AC38: a complete past month closes in one tap, records who and when, shows closed on both tabs, and the unlock sheet's Anuluj keeps it closed while Odblokuj opens it (1.8s)
  ✓   3 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:150:1 › AC34: closing a month with gaps asks first and names exactly what is missing; Anuluj writes nothing; Zamknij mimo to closes (990ms)
  ✓   4 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:174:1 › soft close AC6–AC9/AC12: the closed line names who, the change count opens exactly the changed rows, the filter clears, re-closing recounts, and the unlock sheet says what it does (2.1s)
  ✓   5 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:214:1 › past open month: a four-row preview, an overflow link to the filtered list, and a pick from the preview updates count and list (1.7s)
  ✓   6 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:252:1 › #95 AC1: the title left and the switcher right on one row, the period beneath (482ms)
  ✓   7 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:263:1 › #95 AC2–AC7: Pozostałe expands in order without navigating, with chevrons and two ways to fold, figures and bar unchanged; a member line opens the month's filtered list (1.9s)
  ✓   8 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:308:1 › #95 AC8: entry, reload, tab re-entry and both directions of month switching start collapsed (1.9s)
  ✓   9 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:348:1 › pressed: Miesiąc's lines get an 8 px rounded #EFEBDF layer that moves nothing; tab bar, month arrows, filter button, a Więcej row, a transaction row and its badge press #EFEBDF; an accent button #185A4A, a disabled one nothing (5.5s)
  ✓  10 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:420:2 › budget-e1 phone navigation › R1 remembered cookie keeps a historical month in both directions; tab highlight, sheet focus and Drobne (2.5s)
  ✓  11 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:436:2 › budget-e1 phone navigation › R1 switch to Przepływ from a FUTURE budget month opens the current month (1.0s)
  ✓  12 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:442:2 › budget-e1 phone navigation › §4.10 B2 create stays on the shown month, now draft (1.3s)
  ✓  13 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:460:2 › budget-e1 phone navigation › package-6 AC4/AC5: the header row reads Plan · Faktycznie · Bilans and stays pinned under the top while its card scrolls, leaving with the card’s end (1.4s)
  ✓  14 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:490:2 › budget-e1 phone navigation › package-6 AC6: expanded „+ n linii bez ruchu” survives leaving through a line and coming Back, for that month only (2.0s)
  ✓  15 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:519:2 › budget-e1 phone navigation › package-6 AC7: while expanded, „Zwiń” at the section’s end collapses it — and it stays collapsed after Back (1.6s)
  ✓  16 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:543:1 › budget-e1 local diagnostic: ten switch opens to painted figures (not the production AC56 gate) (5.8s)
  ✓  17 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:553:1 › budget E2-a/b B1 item and overdue chevrons open B3; add opens B4; month survives Back (2.6s)
  ✓  18 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:564:1 › budget E2 offline form retains edits and sends queued save on reconnect without a second tap (1.8s)
  ✓  19 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:577:1 › package 6 AC16/AC17: B3 pills in their group tint with ink text; over plan the bar splits at Σ payments, excess red; inflows row with saldo (1.3s)
  19 passed (1.5m)
```

E2E mutations (on a `git worktree` copy at `/tmp/finhub-mut`, removed afterwards):

```
e1: pills without text-ink →
    -   "color": "rgb(25, 23, 16)",
    +   "color": "rgb(107, 58, 68)",
  1 failed
e2: excess span w-0 instead of flex-1 →
    Error: expect(received).toBeCloseTo(expected, precision)
    Expected: 326
    Received: 299.90625
  1 failed
```

Screenshots (production build, Chromium iPhone 15, invented frame content) in `/tmp/package-6-ac16-17-shots/`:
`B3-wHHcY-item.png` (full page, list expanded: pills on the item and all four rows, the split piece „część podziału:”,
„PLANOWANE PŁATNOŚCI”, „wpłynęło +300 z +500 zł” / „saldo −1 740 zł” in ink, no „· zwroty” suffix),
`B3b-GrjWq-item-fold.png` (the same at the fold; B3b's „Oznacz jako zrealizowaną” is AC12, not built on this branch and
not judged here), `B3c-cj7qO-over-plan-saldo.png` (B3c's own figures: −4 450 of −4 000 zł, green plan share and red
excess, „przekroczono o 450 zł” red, „wpłynęło +6 200 zł”, „saldo +1 750 zł” green — matches the frame),
`B3c-cj7qO-wplyw-above-plan.png` (a *wpływ* mirror, which no frame draws: accent excess, „ponad plan +450 zł”,
„wydano −200 zł”, no red). For /pm-cpo to judge against the frames.

Does this step meet its criteria? **Yes.**
