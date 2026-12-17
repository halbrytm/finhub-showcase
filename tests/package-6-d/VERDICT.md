# Verdict — Package 6 D (AC11–AC15): items Otwarte / Zrealizowane, marked realised by hand

Verifier: Claude, same vendor as the implementer by the owner's explicit exception (2026-10-28), fresh context.
Implementation verified: `git diff 38d9ee4 f274032` (on `cloud/p6-d-verify`, head a145324). Brief:
`.ai/review/package-6-d.md`. Criteria read in full in `.ai/specs/2026-10-28-package-6-user-tests.md` (D, data note,
„Usage events”), frames `.ai/design/package-6/frames.html` (B7c `k5Rcm`, B3b `GrjWq`, notes `ovKE9`, `oCulp`), §4.5 of
`.ai/specs/2026-10-19-budget-2027.md`.

Environment: cloud sandbox, local stack started from zero (`npx supabase start`, every migration applied, the new one
included). **e2e ran on the preinstalled Chromium with Playwright's „iPhone 15” profile, not WebKit** (WebKit cannot be
downloaded here), through a throwaway config outside the repo (`/tmp/p6d-pw/playwright.config.ts`: the repo's config
with the project swapped to `{...devices["iPhone 15"], browserName: "chromium"}`). Invented data only; nothing under
`~/.config/finhub/`, `~/.local/share/finhub/`, `spike/eb/raw/`, `spike/eb/report.md` or `docs/Rachunki.xlsx` was read.

## Verdict per criterion

| Criterion | Verdict | Proved by |
|---|---|---|
| **AC11** B7/B8: „OTWARTE” first, then „Zrealizowane · n” collapsed, a tap expands; order inside a section as today; suggestions unchanged | **satisfied** | `item-list.test.ts` (all 9: section order, heading „OTWARTE · WYDATKI (WPŁYWY NIŻEJ)”, count over both kinds without suggestions, collapsed → tap → open → tap → closed, statuses per section, order category→year→name in both sections, no control without realised items, search filters both); `loader.test.ts` „B7/B8 picker items …” (marked item reads *zrealizowana* in `loadPickerItems`, which feeds both B7 and B8's `loadBulkBudget`); e2e `details.spec.ts` „package 6 D AC11/AC15 …” (real picker: OTWARTE item visible, „Zrealizowane · 1” below it, `aria-expanded=false`, marked item hidden until the tap). An item realised automatically lands there too (`B7c-k5Rcm-*` shots; `item-list.tsx` splits on status, which is *zrealizowana* by figures or by hand). |
| **AC12** B3 offers „Oznacz jako zrealizowaną” at its end, with B3b's explanation line, while not *zrealizowana* | **satisfied** | `loader.test.ts` „B3 item screen …” (`realisation` = `open` for *zaległa* and *planowana*; `auto` — nothing offered — for one realised by its figures); e2e `miesiac.spec.ts` „package 6 D AC12–AC14 …” (button below the pinning hint, the frame's explanation text exactly, nothing with text below it). |
| **AC13** marked → *zrealizowana* everywhere a status shows, never *zaległa* (ZALEGŁE included), under „Zrealizowane” in B7/B8; payments, plan and baseline unchanged | **satisfied** (one reading for /pm-cpo below: *zwrot zaległy*) | `status.test.ts` (6 tests: *zaległa*/*w trakcie*/*planowana*/two-currency → *zrealizowana*; same payments, refunds, progress, pieces; `monthItems` drops a marked overdue item from today's month and shows *zrealizowana* in POZYCJE); `loader.test.ts` (B3 chip only „zrealizowana”, payments unchanged; B1 today's month no longer lists it, POZYCJE status *zrealizowana*; an approved plan's baseline rows and month figures identical before/after); `db.test.ts` „approved plan: mark then reopen leave every plan, item, payment, refund, baseline and pin row identical” (11 tables snapshotted; the only log rows written are the mark's own); e2e `miesiac.spec.ts` (chip *zrealizowana*, no *zaległa*; Budżet's ZALEGŁE no longer lists it). |
| **AC14** marked by hand → „Przywróć jako otwartą”, which removes the mark; status computed as before (§4.5) | **satisfied** | `status.test.ts` „AC14 …” (absent and `false` give the identical view; §4.5's automatic rule still realises at spent ≥ Σ payments and not at Σ − 1 gr); `loader.test.ts` (open → hand → open; the screen after reopen deep-equals the screen before the mark; an auto-realised item marked then reopened returns to `auto`); `db.test.ts` „reopen …”; e2e `miesiac.spec.ts` (reopen → button and note back, chip *zaległa*, row deleted, ZALEGŁE lists it again). |
| **AC15** a marked item still accepts pins | **satisfied** | `db.test.ts` „AC15 a marked item accepts a single pin, a moved pin and a bulk pin; the mark stays” and „AC15 unpinning from a marked item leaves the mark”; e2e `details.spec.ts` (picks the marked item under „Zrealizowane” and pins it through the real picker). |
| Data note: a stored per-item mark (who, when); §4.5's automatic rule unchanged | **satisfied** | `db.test.ts` „marked_by/marked_at cannot be forged …” (a member's INSERT naming the other member and year 2000 is stored as `auth.uid()` and `now()`), „marked_by cannot be changed … UPDATE is refused” (plain UPDATE of each column and an upsert's DO UPDATE, by either member: 42501), „mark: one row, stamped with the marking member; a repeat … is a no-op with no log”; automatic rule: `status.test.ts` as AC14. The migration is not on production (owner's `db push` after a yes). |
| „Usage events”: item marked realised / reopened | **satisfied** | `EVENTS.budget_item_realised` `{ on: BOOL }`, documented in `.ai/design/usage-events.md` under Budżet; `tests/usage/catalogue.test.ts` and its contract now cover it (changed test below). „Zaznacz wszystkie” used belongs to item C, not this task. |

### What the brief asked to check

- **RLS and grants** — `pg_policies` for `budget_item_realised` (listed, then asserted in `db.test.ts`): exactly
  `budget_item_realised_select` (SELECT, `using is_household_member()`), `_insert` (INSERT, `with check
  is_household_member()`), `_delete` (DELETE, `using is_household_member()`), all `to authenticated`; no UPDATE policy;
  RLS on. Privileges: anon none; authenticated SELECT/INSERT/DELETE only; **service_role SELECT only** (insert, update,
  delete, both RPCs: 42501); RPCs executable by `authenticated` only, both SECURITY INVOKER; guard and log functions
  executable by none of the app roles. A **non-member (aal2), an aal1 member and anon** can neither read (0 rows / anon
  42501), insert, delete, mark nor reopen, directly or through the RPCs; the stored row is unchanged afterwards. Also
  through PostgREST: `loader.test.ts` „a member without a TOTP session (aal1) is refused and nothing is stored” (mark and
  reopen). `marked_by` cannot be forged on INSERT nor changed by UPDATE (above).
  *Observation, not a defect:* an authenticated outsider's direct INSERT is refused with **BU063** rather than 42501 —
  the BEFORE guard runs before the policy's WITH CHECK and, reading `budget_items` under the caller's RLS, sees no item.
  The test asserts the refusal, and that the code is identical for a non-existent item, so the refusal tells an outsider
  nothing about which ids exist.
- **Activity log** — insert and delete logged with the actor (the marking member; the reopening member — a different
  one — on delete), entity `budget_item_realised`, entity_id the item, source `manual`, whole-row new/old values.
  Repeats of mark or reopen log nothing. The replaced `activity_log_entity_check`: every one of the 18 values the
  previous definition (parsed from `20261024100000_budget_pins.sql`) allowed still inserts; `budget_item_realised`
  inserts; `budget_item_realized`, `nonsense`, `''` are refused (23514).
- **AC13 refund status** — the code: `viewOf` computes *zwrot zaległy* (`refundOverdue`) exactly as before; the mark
  changes only the §4.5 status. So a marked item whose planned refund is overdue still appears on today's month under
  **ZALEGŁE**, with chips „zrealizowana” + „zwrot zaległy” (`status.test.ts` „a marked item keeps zwrot zaległy …”).
  Its *status* is *zrealizowana* and never *zaległa*, so AC13 as written holds; and the same row already exists today
  for an item realised by its figures (frame B1's „Zajęcia językowe (zwrot)”). But AC13's „(month screen ZALEGŁE
  included)” could be read as „never listed under ZALEGŁE”; **/pm-cpo should confirm** that a refund still owed keeps
  the item there. Not counted as a failure.
- **AC14 / AC15** — above.
- **Suggestions** — BU064 for the RPC, a member's direct INSERT and even `postgres`; a kept suggestion
  (`suggestion=false`) can be marked; the write path maps BU064 → `invalid`, a missing item → `not-found`. **Cascade:**
  deleting a marked item removes the mark, logged as a delete with the deleting member as actor and the old row.
- **AC11** — above. Both B7 and B8 use the same `ItemList`; B8 checked by screenshot (below) and its loader
  `loadBulkBudget` → `loadPickerItems`.
- **Migration replay** — `npm run db:reset` from zero (also 9 further resets during the SQL mutations): green. Then
  `npx vitest run tests/budget-b7 tests/budget-b4b1 tests/budget-b4b2` (the B7/B4b money-bound and concurrency suites):
  **20 files, 243 tests passed**.
- **Races (added):** `races.test.ts` — two members marking at once (one held 400 ms): both succeed, one row, one logged
  insert stamped by the first; a mark racing the item's deletion, both orders: never a mark on a missing item (delete
  first → the mark is refused BU063/23503 and nothing is logged; mark first → mark then cascade delete, both logged).

## Tests written or changed

New, `tests/package-6-d/` (`npm test -- package-6-d` selects them):
- `status.test.ts` — 11 pure tests of §4.5 with the mark (`_shared/budget/items.ts`).
- `db.test.ts` — 19 SQL tests in rolled-back transactions: policies, grants, outsiders, service_role, forging, RPCs,
  guard, cascade, log, entity constraint, AC13 snapshots, AC15 pins.
- `races.test.ts` — 2 race tests on committed rows; `snapshotPublic` restores every public table, the invented users are
  deleted afterwards.
- `loader.test.ts` — 9 tests through a real local member's HTTP (B3, B1, B7/B8 loaders and `performSetItemRealised`);
  `snapshotPublic` restores, `dropUsers` removes the users.
- `item-list.test.ts` — 9 tests of the B7/B8 list (React state harness, as `tests/budget-e2/components.test.ts`).

e2e (added to the spec files of the screens they exercise, per contract 6a):
- `tests/e2e/miesiac.spec.ts` — „package 6 D AC12–AC14: B3 … at its end; marked leaves ZALEGŁE; „Przywróć jako
  otwartą” brings it back” (layout: button below the hint, nothing below its note; navigation to Budżet and back).
- `tests/e2e/details.spec.ts` — „package 6 D AC11/AC15: B7 lists OTWARTE, then „Zrealizowane · n” collapsed; a tap
  opens it and a marked item takes the pin”.
- `tests/e2e/screens.shots.spec.ts` — „package-6-d …” (opt-in via `FINHUB_SHOT_DIR`, the screenshots for /pm-cpo).

Changed, with reason:
- `tests/usage/catalogue.test.ts` — the event count 29 → 30 and its title, naming `budget_item_realised`. The spec's
  „Usage events” requires this new event, so the old count of 29 is stale, not violated. Without the change the
  suite fails on `toHaveLength(29)`.
- `tests/usage/contract.ts` — `budget_item_realised: { on: true }` added to `VALID`. The catalogue test requires
  `EVENTS`' keys to equal `VALID`'s; it also puts the new event through every sanitiser test (valid props kept,
  free text, wrong types and inherited props refused). This is a strengthening, not a weakening.

No test was weakened or deleted.

## Mutations (one per criterion at least; each on a copy outside the repo or on the local test database only)

TypeScript, on `/tmp/p6d-mut` (a copy of the tree), one at a time:

| Mutation | Criterion | Result |
|---|---|---|
| M1 `byHand \|\|` removed from §4.5's status | AC13 | **caught** — 6 `status.test.ts` tests |
| M2 `realisation` never `hand` (B3 never offers the reopen) | AC14 | **caught** — 2 `loader.test.ts` |
| M3 month loader passes `realisedByHand: false` | AC13 (B1) | **caught** — 2 `loader.test.ts` |
| M4 picker loader passes `realisedByHand: false` | AC11/AC13 (B7/B8) | **caught** — 1 `loader.test.ts` |
| M5 „Zrealizowane” opens expanded | AC11 | **caught** — 2 `item-list.test.ts` |
| M6 no split, everything under OTWARTE | AC11 | **caught** — 4 `item-list.test.ts` |
| M7 order inside a section without the piece's-category rule | AC11 („order is today's”) | **survived at first** (my fixture's names sorted the same either way); fixture strengthened → **caught** |
| M8 reopen calls the mark RPC | AC14 | **caught** — 4 `loader.test.ts` |
| E1 the control moved above the pinning hint (copy built with `next build`, e2e on Chromium) | AC12 „at its end” | **caught** — `miesiac.spec.ts` package 6 D (`expect(b.y).toBeGreaterThan(…)`) |

SQL, applied to the local test database with `psql`, undone by `supabase db reset` after each:

| Mutation | Criterion | Result |
|---|---|---|
| S1 guard no longer stamps `marked_by`/`marked_at` | data note (who/when), RLS | **caught** — 4 `db.test.ts` |
| S2 guard lets a suggestion be marked | BU064 | **caught** — 1 |
| S3 SELECT policy `using (true)` | RLS | **caught** — 3 |
| S4 log writes no actor | activity log | **caught** — 2 |
| S5 mark RPC renames the item | AC13 | **survived — the mutation was a no-op**: a trigger on `budget_items` trims the name, so nothing changed. My mutation was at fault, not the test. Replaced by S5′ |
| S5′ mark RPC adds 1 grosz to the item's payments | AC13 | **caught** — „approved plan: mark then reopen leave every … row identical” |
| S6 a pin onto a marked item is refused (trigger on `budget_pins`) | AC15 | **caught** — 1 |
| S7 reopen RPC does nothing | AC14 | **caught** — 2 |
| S8 entity check forgets `budget_one_off` | activity log | **caught** — 1 |

## Adversarial cases tried

Outsiders (non-member aal2, member aal1, anon, service_role) on every path: refused, and the refusal code does not
reveal whether an item exists; forged `marked_by`/`marked_at` on INSERT; UPDATE of each column and an upsert DO
UPDATE by either member; repeat mark by the *other* member (no change of `marked_by`, no log); reopen of an unmarked
item; mark of a missing item, a null id, a suggestion (also as `postgres`), a kept suggestion; cascade delete; two
concurrent marks; mark racing the item's deletion in both orders; a marked item on an approved plan (baseline frozen);
a marked item with pieces in two currencies (status *zrealizowana*, no other status); a marked item with an overdue
refund (above); a pin moved *onto* a marked item from another item, a bulk pin, an unpin; invalid write-path inputs
(non-uuid, non-boolean, missing field, null) → `invalid`; search filtering both sections and the count. All behaved as
the criteria require.

## Unrequested changes in the diff

- `data-track="budget-picker-done"` on the „Zrealizowane · n” control, added to `DATA_TRACK_NAMES`. The spec's
  „Usage events” names only the mark/reopen event and „Zaznacz wszystkie”. It is harmless (an allow-list name),
  but nobody asked for it.
- Inside the expanded „Zrealizowane” the list has sub-headings „ZREALIZOWANE · WYDATKI” / „· WPŁYWY” (see
  `B7c-k5Rcm-open.png`). The frame B7c draws only the collapsed state, so /pm-cpo should judge this against the frame.
- `ItemScreenView`'s new `realisation` prop defaults to `"auto"` (nothing shown) when absent. Only the item page
  passes it.

## Validation output

`npm run check` (typecheck, lint, the whole Vitest suite) on the final tree — tail verbatim:

```
> next typegen && tsc --noEmit
✓ Types generated successfully
✖ 2 problems (0 errors, 2 warnings)

 Test Files  30 failed | 303 passed (333)
      Tests  179 failed | 5485 passed | 1 skipped (5665)
   Start at  22:13:27
   Duration  807.64s (transform 8.99s, setup 0ms, import 29.98s, tests 730.38s, environment 38ms)
```

The two lint warnings predate this diff (`tests/push-p4/decide.test.ts:311`, `tests/split-s2/figures.test.ts:156`).

Failing files classified (none is this task's):
- **Edge Function tests (known in the cloud: Deno distrusts the proxy's TLS CA; the worker answers `503`
  `{"code":"BOOT_ERROR","message":"Worker failed to boot"}`)** — 26 files: `activity-log/sync-idempotence`,
  `bootstrap/fix-48-reauth` (1), `budget-b3b/expiry-and-races` (2, both `expected 503 to be 200` at the sync call),
  `cash-origin/cash-origin-sync`, `categorise-sync`, `categorise/sprzedawcy-next-sync`, `holds-db/holds-sync`,
  `iskra-1/push`, `iskra-1/sync`, `iskra-2/sync`, `iskra-4/readers`, `month-lock/month-lock-sync`, `normalise-lazur` (1),
  `normalise-orbita` (1), `pairs-ac24a/sync`, `pairs-holds-141/sync`, `push-p3/sync`, `push-p4/function`,
  `soft-close-67/ac11-sync`, `sync/balances`, `sync/consent-expiry`, `sync/deadline`, `sync/eb-fetch`,
  `sync/schedule`, `sync/sync-isolation`, `sync/sync-run`.
- **Environment, known:** `redaction/redaction-guard` (2, running as root), `backup-schedule` (2, macOS),
  `iskra-1/consent-health` (1, `spawnSync /bin/zsh ENOENT`).
- **`month-lock/month-lock.test.ts` (1)** — „writes exactly one log per close and unlock …” found 4 `month` log rows
  instead of 2: committed rows with `actor null` written at 22:23–22:25 by other suites in the same run. The test
  did not fail in the first full run. After `npm run db:reset` it passes alone (`Tests  9 passed (9)`). This is a
  cross-file leftover (most likely a sync suite that stops on the 503 before it cleans up), not this diff, which
  writes no `month` entity.
- The one failure this diff did cause in the first full run, `usage/catalogue.test.ts` (`expected [ Array(30) ] to
  have a length of 29`), is the changed test above. It passes now.

The package's own tests, separately (`npx vitest run tests/package-6-d/ tests/usage/`):

```

 Test Files  15 passed (15)
      Tests  230 passed (230)
   Start at  22:28:03
   Duration  12.48s (transform 1.09s, setup 0ms, import 1.82s, tests 8.54s, environment 2ms)
```

e2e on Chromium + iPhone 15 profile (`npx playwright test -c /tmp/p6d-pw/playwright.config.ts tests/e2e/miesiac.spec.ts
tests/e2e/details.spec.ts tests/e2e/transakcje.spec.ts`) — tail verbatim:

```
  ✓  18 [chromium-iphone15] › tests/e2e/details.spec.ts:542:1 › package 6 D AC11/AC15: B7 lists OTWARTE, then „Zrealizowane · n” collapsed; a tap opens it and a marked item takes the pin (1.2s)
  ✓  32 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:463:1 › budget E2-a/b B1 item and overdue chevrons open B3; add opens B4; month survives Back (2.3s)
  ✓  34 [chromium-iphone15] › tests/e2e/miesiac.spec.ts:486:1 › package 6 D AC12–AC14: B3 „Oznacz jako zrealizowaną” at its end; marked leaves ZALEGŁE; „Przywróć jako otwartą” brings it back (2.6s)
  ✓  85 [chromium-iphone15] › tests/e2e/transakcje.spec.ts:1498:3 › list-6 filters flow › §4.9 category search field has a pressed state (1.4s)

  85 passed (5.1m)
```

Screenshots run (`FINHUB_SHOT_DIR=/tmp/package-6-d-shots npx playwright test -c /tmp/p6d-pw/playwright.config.ts
tests/e2e/screens.shots.spec.ts -g package-6-d`):

```
  ✓  1 [chromium-iphone15] › tests/e2e/screens.shots.spec.ts:682:1 › package-6-d B3b open and marked, B1 after marking, B7c collapsed and open, B8 Pozycja (5.7s)
  1 passed (53.7s)
```

## Screenshots (for /pm-cpo; Chromium, iPhone 15 viewport, invented frame data)

- `/tmp/package-6-d-shots/B3b-GrjWq-open.png` — B3 „Przegląd auta” *zaległa*, „Oznacz jako zrealizowaną” with its line
- `/tmp/package-6-d-shots/B3b-GrjWq-marked.png` — after the tap: *zrealizowana*, „Przywróć jako otwartą”
- `/tmp/package-6-d-shots/B1-pxP5T-after-mark.png` — the month screen after marking
- `/tmp/package-6-d-shots/B7c-k5Rcm-collapsed.png` — B7 OTWARTE, then „Zrealizowane · 1” collapsed
- `/tmp/package-6-d-shots/B7c-k5Rcm-open.png` — expanded. The chevron is caught mid-rotation by the screenshot
  (a 150 ms transition), which is timing, not a defect
- `/tmp/package-6-d-shots/B8-JMU9P-pozycja-collapsed.png`, `/tmp/package-6-d-shots/B8-JMU9P-pozycja-open.png` — the
  bulk drawer's Pozycja mode, collapsed and open

## Database

SQL probes ran in rolled-back transactions. The committed fixtures in the loader and race tests were restored by
`snapshotPublic` and their users deleted. Playwright's global teardown resets the e2e data, and the SQL mutations
were undone by `supabase db reset`. Afterwards `budget_item_realised` holds 0 rows (after a final `npm run db:reset`: 0 marks, 0 activity_log rows, 0 auth users).

Does this step meet its criteria? **Yes.**
