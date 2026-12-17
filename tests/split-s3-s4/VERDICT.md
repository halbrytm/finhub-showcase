# #92 + #93 — independent verifier report

Implementation examined at `2e403f2` (merged implementation `651af5b`). Only files under `tests/` were changed. Existing edits to `.ai/handoff.md`, `.ai/specs/product-brief.md`, `.ai/specs/product-log.md` were left untouched.

## Findings

**AC6 is not satisfied.** Eight active, non-own-transfer categories not already in the split, but with no prior usage, produce **zero Najczęstsze tiles**. The criterion says eight tiles when eight eligible categories exist; it does not make prior usage an eligibility condition. The positive-usage variant passes. `rankFrequentCategories` (`_shared/categorise/frequent.ts:142`) drops zero-count categories, and Podziel only filters that ranking without filling from other eligible choices (`podziel-screen.tsx:188`). The screen regression remains in `split-s3-s4.spec.ts` (“eight eligible but unused…”). The test temporarily retires unrelated invented categories and restores their active state and pre-existing log rows in `finally`, so existing-suite history cannot mask the failure.

**AC9 is not satisfied.** With whole 248,50 zł, another extra part at 300,00 zł and the first part being edited at 61,00 zł, X = 248,50 − 300,00 − 0,01 = −51,51 zł. The screen shows **Maksymalnie 0,00 zł**. `supabase/functions/_shared/transactions/split-edit.ts:106` adds an unrequested `Math.max(0, …)` clamp. The guard also formats via unsigned `plainAmount` (`podziel-screen.tsx:302`); removing the clamp alone would not preserve a negative sign. The criterion provides no clamp exception. The failing assertions remain in `contracts.test.ts` and `../e2e/split-s3-s4.spec.ts`. No implementation was repaired.

## Per-criterion verdicts

| Criterion | Verdict (this brief’s UI scope) | Evidence in `tests/e2e/split-s3-s4.spec.ts` |
|---|---|---|
| [AC1](#ac1--satisfied-scoped-ui) | satisfied | lines 81,345 |
| [AC2](#ac2--satisfied-scoped-ui) | satisfied | lines 81,89 |
| [AC3](#ac3--satisfied-scoped-ui) | satisfied | lines 190,386 |
| [AC4](#ac4--satisfied-scoped-ui) | satisfied | lines 110 |
| [AC5](#ac5--satisfied-scoped-ui) | satisfied | lines 110 |
| [AC6](#ac6--not-satisfied) | **not satisfied** | lines 137,401 (fails) |
| [AC7](#ac7--satisfied-scoped-ui) | satisfied | lines 110 |
| [AC8](#ac8--satisfied-scoped-ui) | satisfied | lines 110 |
| [AC9](#ac9--not-satisfied) | **not satisfied** | lines 160,392 (fails); contracts:76 |
| [AC10](#ac10--satisfied-scoped-ui) | satisfied | lines 110,177 |
| [AC11](#ac11--satisfied-scoped-ui) | satisfied | lines 190,208,217,235 |
| [AC12](#ac12--satisfied-scoped-ui) | satisfied | lines 110 |
| [AC13](#ac13--satisfied-scoped-ui) | satisfied | lines 226 |
| [AC15](#ac15--satisfied-scoped-ui) | satisfied | lines 190,249 |
| [AC16](#ac16--satisfied-scoped-ui) | satisfied | lines 249,261 |
| [AC17](#ac17--satisfied-scoped-ui) | satisfied | lines 272,345 |
| [AC19](#ac19--satisfied-scoped-ui) | satisfied | lines 272 |
| [AC26](#ac26--satisfied-scoped-ui) | satisfied | lines 298,368 |
| [AC29](#ac29--satisfied-scoped-ui) | satisfied | lines 313,323,379 |
| [AC30](#ac30--satisfied-scoped-ui) | satisfied | lines 333 |
| [AC32](#ac32--satisfied-scoped-ui) | satisfied | lines 345 |

Quotes below are verbatim §5 criteria (line breaks collapsed). Verdicts apply to the **UI scope in this brief only**: database invariants / pairing / figures verified in #90/#91 were not re-verified. The corresponding excluded clauses in AC2/3/11/19/26/29 do not receive a new whole-criterion database verdict here.

### AC1 — satisfied (scoped UI)

> When a booked transaction of at least 0,02 zł that is not paired and whose category is not an own-transfer category is shown on details, the Kategoria card shall show the row „Podziel na kategorie”.

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Entry eligibility: 2 grosze; categorized bank/cash entry used by AC32.

### AC2 — satisfied (scoped UI)

> When the transaction is a pending card hold, is one side of an own-transfer pair, has an own-transfer category, or is under 0,02 zł, the details screen shall not show „Podziel na kategorie”, and the save operation shall reject a split of it.

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Entry eligibility: 0/1 grosz; forbidden hold/own/pair, each direct URL not-found.

### AC3 — satisfied (scoped UI)

> Where a transaction is split, the details screen shall not offer „Połącz z drugą stroną”; automatic pairing shall not take it as a candidate (by category or by own number); the database's pair guard shall refuse a pair that includes it, from either pairing path; and it shall never appear as a gap on the close-month checklist.

Evidence: `tests/e2e/split-s3-s4.spec.ts` — One save / ordered details; split cash details menu has neither pairing action.

### AC4 — satisfied (scoped UI)

> When Podziel opens on a plain transaction, it shall show only the remainder row, in the transaction's category, with the whole amount, and „+ Dodaj kategorię”, with „Zapisz” off (P2).

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Initial / focus / each keystroke / remove / Back.

### AC5 — satisfied (scoped UI)

> When a member chooses a category after „+ Dodaj kategorię”, Podziel shall show a new row in that category with an empty, focused amount input, and the remainder unchanged (P2c).

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Initial / focus: empty input, document.activeElement, unchanged remainder.

### AC6 — not satisfied

> The category choice reached from Podziel shall show no transaction header and no „Zapamiętaj sprzedawcę”, shall not offer categories already in the split or own-transfer categories, and its Najczęstsze shall hold 8 categories when 8 eligible ones exist (P2b).

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Category choice: 8 previously-used eligible tiles, no transaction header/memory, exclusions via Add/remainder/part, picker Back all pass. Eight eligible but unused categories fail: expected 8, received 0.

### AC7 — satisfied (scoped UI)

> While a member types an extra part's amount, the remainder shall equal the transaction's amount minus the sum of the extra parts, updated on every keystroke.

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Each keystroke: 6 → 242,50; 60 → 188,50; 60,5 → 188,00.

### AC8 — satisfied (scoped UI)

> When a member taps „×” on an extra part, the row shall disappear and its amount return to the remainder.

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Remove: row disappears, whole 248,50 restored.

### AC9 — not satisfied

> While the remainder is 0,00 or less, the screen shall show the remainder in red with its sign and „Maksymalnie X zł” under the input being edited, X = the transaction's amount minus the other extra parts minus 0,01, and „Zapisz” shall be off (P5).

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Normal red/sign/guard test passes. Overfull-other-row test fails: expected −51,51, actual 0,00.

### AC10 — satisfied (scoped UI)

> While any extra part's amount is empty or 0,00, or the remainder has no category, or nothing differs from what is saved, „Zapisz” shall be off.

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Empty/zero/invalid amounts; missing remainder; unchanged and equivalent saved values; reverting edit disables.

### AC11 — satisfied (scoped UI)

> When a member taps „Zapisz”, every part shall be saved in one database transaction and the details screen shall show the split; if the save fails, nothing shall be saved and Podziel shall stay open with an error message.

Evidence: `tests/e2e/split-s3-s4.spec.ts` — One POST then details; network failure / retry; wire tampering; cash edit while open → SP008, draft retained. Database atomicity itself belongs to #90.

### AC12 — satisfied (scoped UI)

> When a member leaves Podziel with Back, nothing shall be saved.

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Back discards entered parts, database stays plain; picker Back adds no row.

### AC13 — satisfied (scoped UI)

> When a member saves a split transaction with no extra parts, it shall become a plain transaction in the remainder's category.

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Remove all saved extras and choose another remainder → plain details and chosen category persisted.

### AC15 — satisfied (scoped UI)

> When details show a split transaction, the card „KATEGORIE · PODZIAŁ” shall list every part with its amount, largest first (ties by category name), the line „podzielona ręcznie <d mmm> · <member>” of the last save, and „Edytuj”, which opens Podziel; it shall not show „Zapamiętaj sprzedawcę” (P6).

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Details: all amounts, descending / ties by name (2/3/20 parts), dated Ty source plus frame suffix, Edytuj, no memory.

### AC16 — satisfied (scoped UI)

> When a split transaction is drawn in a list without a category filter, the row shall show the whole amount and the badges of its two largest parts, larger first (ties by category name), plus a „+n” chip when it has n > 0 further parts (P7).

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Unfiltered list: 2/3/20 equal parts, name ordering, whole amount, two badges and +n; 390px long pair.

### AC17 — satisfied (scoped UI)

> When a member taps a badge of a split row, the app shall open Podziel for that transaction.

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Badge opens /podziel, Back to details then originating filtered/category list; plain badge keeps category picker.

### AC19 — satisfied (scoped UI)

> While the Transakcje list is filtered to a category, or shown „po kategorii”, a split transaction shall appear under each of its shown categories with that part's amount and „z <whole amount>” under it, that category's badge first and „+n” for its other parts; and the group total, the totals card and the day header shall count the part only.

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Every category-filtered row and each grouped appearance: part amount, z 248,50 zł, that badge first, +2; selecting one selects all appearances once.

### AC26 — satisfied (scoped UI)

> When bulk categorisation is applied to a selection including split transactions, it shall leave them unchanged and the outcome shall name how many were skipped — counted by the database at the moment of the write, so a row split by the other member after the selection was made is skipped too.

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Bulk with 1/2/5 split rows writes plain rest, preserves split and plural message; split introduced after selection is named as skipped.

### AC29 — satisfied (scoped UI)

> While a transaction is split, any write of its `category_id` other than the split save shall leave it unchanged: `pick_category` shall drop it from its plan (and return it as skipped), and a single pick, `undo_pick` or a cash-sheet write of its category shall be refused.

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Stale single pick; one split via bulk; both only skip/no Cofnij; Cofnij after other member splits gives exact §8 refusal.

### AC30 — satisfied (scoped UI)

> When the cash sheet opens a split cash entry, its category field shall read „Podzielona — edytuj w Podziel”, be read-only and open Podziel; amount, date and note shall stay editable (amount changes per AC27).

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Cash sheet read-only link opens Podziel; amount/date/note edit persists and keeps extras, then amount 60 drops them.

### AC32 — satisfied (scoped UI)

> After „Zapisz”, a Home or Transakcje list already open shall show the transaction's new badges without a reload.

Evidence: `tests/e2e/split-s3-s4.spec.ts` — Home and Transakcje visited before save: client navigation back shows new badges; no document requests; removing split restores plain badge.

## Additional scope / limits

- §4 Lists: two badges, long-name truncation, whole amount, filtered/grouped part drawing, shared transaction selection, badge navigation and client redraw exercised.
- §4 Bulk copy / §8 Cofnij: single/few/many plural forms in e2e (1/2/5), additional 4/12/22 unit boundaries; no success tick/Cofnij when nothing written; exact refused-undo message.
- Native iOS keyboard opening was **not checked**: DOM focus is proved, but the owner’s phone is required for the keyboard. Pixel fidelity remains /pm-cpo’s, not this verdict. No screenshot-fidelity claim.
- Back from Podziel goes to details (the decided “Transakcja” back), then details Back returns to the original list. Both transitions were tested, with `wroc` preserved; no claim that the first Back jumps directly to the list.
- No production, real bank API, real archive, financial export or real credential directory was accessed. All fixtures invented; HOME and archive paths were throwaway directories.

## Adversarial cases

- 0 / 1 / 2 grosze; hold / own category / paired row and forbidden direct URLs.
- Eight eligible zero-history categories: **failed AC6**, 0 tiles instead of 8.
- Empty/zero, malformed negative/three-decimal/text inputs; unchanged/equivalent amounts; absent remainder category.
- Overfull multi-input states; edited-input guard location; exact one-grosz boundary. The negative-X variant **failed AC9**.
- 20 parts, equal-part name ties, long badge pair at 390px: passed.
- Tampered server action: string amount, sum equal to whole, substituted unsplittable transaction id: rejected; original draft retained and neither transaction split. A valid different household transaction is not an unauthorized id: both members may edit all household data.
- Aborted network request: error/draft retained, nothing persisted, retry saves.
- Cash amount lowered while Podziel open: SP008 message/draft retained.
- Another member splits after list/selection opened: stale single and mixed bulk skip correctly; later undo refuses.
- Two real local authenticated member sessions save different drafts: later UI save replaces the entire earlier split, no mixture.
- Split cash amount/date/note edits preserve extras; reduction to no remainder drops them.
- Home/list client return after save/un-split: badges update with zero document reload requests.

## Unrequested work

- The reused frequency ranking adds a positive-usage eligibility condition not stated by AC6; the Podziel screen does not refill with remaining eligible zero-history categories. This is a criterion mismatch, not a new unrelated feature.
- The zero clamp on AC9’s maximum is an unrequested behavioural exception and the finding above.
- No additional unrelated feature was identified in the #92/#93 implementation diff. The shared ordering helper, choice limit, screen heading and toast/row-state changes serve the scoped criteria.

## Break-the-code proof (outside the repository)

Copy: `/private/tmp/finhub-split-verifier-mutant`, tracked app/test sources only, local test publishable key only. Dependencies symlinked, none installed. Mutant/control production builds used Next’s webpack mode to accommodate the external dependency symlink; the final full suite uses the repository’s normal production-build command. Each mutation was applied separately and restored in the copy; the repository implementation was never edited. Each mutant built successfully, so these are behavioural failures, not type-check/build failures.

| Mutation | Before mutation | What caught it | Result |
|---|---|---|---|
| AC9: replace the Maksymalnie render condition by false | AC9 red/guard control passed | “AC9 red signed remainder…” at `split-s3-s4.spec.ts:167` | Expected Maksymalnie 188,49 zł; element not found; exit 1 |
| AC16: BADGES_UNFILTERED 2 → 1 | 3-part badge control passed | “AC15/AC16 3 parts…” at `:254` | Expected 2 badges; received 1; exit 1 |
| AC32: buildCategoryState emits split: null instead of server parts | Both Home and Transakcje controls passed | “AC32 list already visited…” at `:352` | Expected 2 badges after client Back; received 0; exit 1. Home survived this mutation (it redraws by another path), not concealed. |

Control output, verbatim:

```text
  ✓  1 [webkit-iphone] › tests/e2e/split-s3-s4.spec.ts:160:1 › AC9 red signed remainder, exact Maksymalnie guard under edited input, one-grosz boundary (1.3s)
  ✓  2 [webkit-iphone] › tests/e2e/split-s3-s4.spec.ts:249:33 › AC15/AC16 3 parts, tie by name, whole amount, two badges and +n (845ms)
  ✓  3 [webkit-iphone] › tests/e2e/split-s3-s4.spec.ts:345:49 › AC32 home already visited: save and client Back redraw badges, no document reload (1.8s)
  ✓  4 [webkit-iphone] › tests/e2e/split-s3-s4.spec.ts:345:49 › AC32 list already visited: save and client Back redraw badges, no document reload (1.8s)

  4 passed (45.8s)
CONTROL_EXIT=0
```

Mutation outputs (verbatim failure/tail excerpts):

### AC9

```text
    Error: expect(locator).toHaveText(expected) failed

    Locator: getByRole('textbox', { name: 'Kwota części: Invented split 8abb2c7f C', exact: true }).locator('xpath=ancestor::li').locator('[data-podziel-max]')
    Expected: "Maksymalnie 188,49 zł"
    Timeout: 5000ms
    Error: element(s) not found

    Call log:
      - Expect "toHaveText" getByRole('textbox', { name: 'Kwota części: Invented split 8abb2c7f C', exact: true }).locator('xpath=ancestor::li').locator('[data-podziel-max]') with timeout 5000ms

    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/split-s3-s4.spec.ts:160:1 › AC9 red signed remainder, exact Maksymalnie guard under edited input, one-grosz boundary 
MUTATION_EXIT=1
```

### AC16

```text
    Error: expect(locator).toHaveCount(expected) failed

    Locator:  getByText('Invented split 135ea32a', { exact: true }).locator('xpath=ancestor::li').locator('[data-split-badge]')
    Expected: 2
    Received: 1
    Timeout:  5000ms

    Call log:
      - Expect "toHaveCount" getByText('Invented split 135ea32a', { exact: true }).locator('xpath=ancestor::li').locator('[data-split-badge]') with timeout 5000ms

    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/split-s3-s4.spec.ts:249:33 › AC15/AC16 3 parts, tie by name, whole amount, two badges and +n 
MUTATION_EXIT=1
```

### AC32

```text
    Error: expect(locator).toHaveCount(expected) failed

    Locator:  getByText('Invented split c5b36759', { exact: true }).locator('xpath=ancestor::li').locator('[data-split-badge]')
    Expected: 2
    Received: 0
    Timeout:  5000ms

    Call log:
      - Expect "toHaveCount" getByText('Invented split c5b36759', { exact: true }).locator('xpath=ancestor::li').locator('[data-split-badge]') with timeout 5000ms


  1 failed
    [webkit-iphone] › tests/e2e/split-s3-s4.spec.ts:345:49 › AC32 list already visited: save and client Back redraw badges, no document reload 
  1 passed (42.4s)
MUTATION_EXIT=1
```

## Independent baseline re-derivation

Extracted pre-#91 `eed35ce^` (`56aacb9`) sources to `/private/tmp/finhub-split-s2-verifier-old`, excluding all real-data paths. Ran the current invented 53-row baseline fixture against those sources, wrote its byte digest, then ran the current sources reading and comparing those exact bytes. Both test runs passed. Independent SHA-256 via `shasum`, not copied from /cto’s claim:

```text
RUN  v4.1.11 /private/tmp/finhub-split-s2-verifier-old


 Test Files  1 passed (1)
      Tests  1 passed (1)
   Start at  11:44:53
   Duration  130ms (transform 50ms, setup 0ms, import 69ms, tests 4ms, environment 0ms)
RUN  v4.1.11 /path/to/finhub


 Test Files  1 passed (1)
      Tests  1 passed (1)
   Start at  11:44:59
   Duration  129ms (transform 48ms, setup 0ms, import 69ms, tests 5ms, environment 0ms)
faf31c2d9db6d713a137675212c7042c611d8eab19dfa2598e13198684d3e505  /private/tmp/finhub-split-s2-verifier-old/digest.json
faf31c2d9db6d713a137675212c7042c611d8eab19dfa2598e13198684d3e505  /private/tmp/finhub-split-s2-verifier-old/current.json
```

Only plain-row `split: null` and `listedUnder` were omitted, as in the baseline fixture. The remaining bytes agree with pre-#91. This is not a pixel or every-possible-plain-input equivalence claim.

## Validation output

Commands ran sequentially against the local stack; Vitest and Playwright never shared a run. All commands that could archive used throwaway HOME plus archive overrides, so even the archive identity was invented. `FINHUB_REDACT_LIST` always pointed at an invented denylist.

Environment prefix used (the Docker socket and cached browser path are not credentials):

```sh
HOME=/private/tmp/finhub-split-verify-home \
DOCKER_HOST=unix:///Users/owner/.orbstack/run/docker.sock \
PLAYWRIGHT_BROWSERS_PATH=/Users/owner/Library/Caches/ms-playwright \
FINHUB_ARCHIVE_DIR=/private/tmp/finhub-split-verify-archive \
FINHUB_REDACT_LIST=/private/tmp/finhub-split-verify-home/redact.txt
```

### npm run db:reset — verbatim tail

```text
Applying migration 20261002110000_job2_cleared_on_transaction_update.sql...
Applying migration 20261002120000_job2_transaction_comments.sql...
Applying migration 20261002130000_job2_set_excluded.sql...
Applying migration 20261002140000_job2_set_excluded_noop.sql...
Applying migration 20261003100000_job3_banner_dismissals.sql...
Applying migration 20261003110000_job4_categories.sql...
Applying migration 20261003120000_job4_merchant_rpcs.sql...
Applying migration 20261003130000_job5_carries.sql...
Applying migration 20261003140000_job5_job2_carries.sql...
Applying migration 20261003150000_accounts_identification_hash.sql...
Applying migration 20261003160000_deactivate_category_explicit_forget.sql...
Applying migration 20261004100000_soft_month_close.sql...
Applying migration 20261004120000_manual_balances.sql...
Applying migration 20261004140000_sosna_uploads.sql...
Applying migration 20261004160000_own_transfer_pairs.sql...
Applying migration 20261004180000_counterparty_backfill.sql...
Applying migration 20261004200000_member_races.sql...
Applying migration 20261005100000_link_and_break_own_transfer_pairs.sql...
Applying migration 20261009100000_split_transactions.sql...
Applying migration 20261009110000_split_owner_write.sql...
Restarting containers...
Finished supabase db reset on branch main.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.120.0 (currently installed v2.118.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
RESET_FINAL_EXIT=0
```

### npm run check — verbatim tail

Typecheck passed; lint had no errors and one pre-existing warning (`tests/split-s2/figures.test.ts:156`, unused `_raw`). The current full suite fails the retained AC9 assertion:

```text
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.120.0 (currently installed v2.118.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/split-s3-s4/contracts.test.ts > AC9 literal maximum formula remains amount minus other parts minus one grosz even if another row is overfull
AssertionError: expected +0 to be -5151 // Object.is equality

- Expected
+ Received

- -5151
+ 0

 ❯ tests/split-s3-s4/contracts.test.ts:76:30


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 157 passed (158)
      Tests  1 failed | 2354 passed | 1 skipped (2356)
   Start at  12:04:39
   Duration  144.64s (transform 744ms, setup 0ms, import 2.82s, tests 132.14s, environment 6ms)

CHECK_FINAL_EXIT=1
```

### npm run test:e2e — verbatim tail

Exact command: `npm run test:e2e -- --config tests/e2e/split-s3-s4.playwright.config.ts`. This runs the **whole** suite, not only the new spec, using `next build && next start` and Polish WebKit locale.

```text
  1) [webkit-iphone] › tests/e2e/split-s3-s4.spec.ts:392:1 › AC9 other row already exceeds whole: edited row maximum still follows the stated formula 

    Error: expect(locator).toHaveText(expected) failed

    Locator:  getByRole('textbox', { name: 'Kwota części: Invented split ccf754bb B', exact: true }).locator('xpath=ancestor::li').locator('[data-podziel-max]')
    Expected: "Maksymalnie −51,51 zł"
    Received: "Maksymalnie 0,00 zł"
    Timeout:  5000ms

    Call log:
      - Expect "toHaveText" getByRole('textbox', { name: 'Kwota części: Invented split ccf754bb B', exact: true }).locator('xpath=ancestor::li').locator('[data-podziel-max]') with timeout 5000ms
      - waiting for getByRole('textbox', { name: 'Kwota części: Invented split ccf754bb B', exact: true }).locator('xpath=ancestor::li').locator('[data-podziel-max]')
        14 × locator resolved to <p role="alert" data-podziel-max="true" class="-mt-1 pr-11 pb-2.5 text-right text-[12px] font-semibold text-alarm">Maksymalnie 0,00 zł</p>
           - unexpected value "Maksymalnie 0,00 zł"


      395 |   await first.fill("61");
      396 |   // X = 248,50 - 300,00 - 0,01 = -51,51. The criterion does not clamp X to zero.
    > 397 |   await expect(first.locator("xpath=ancestor::li").locator("[data-podziel-max]")).toHaveText("Maksymalnie −51,51 zł");
          |                                                                                   ^
      398 |   await expect(save(page)).toBeDisabled();
      399 | });
      400 |
        at /path/to/finhub/tests/e2e/split-s3-s4.spec.ts:397:83

    Error Context: test-results/split-s3-s4-AC9-other-row--5211d--follows-the-stated-formula-webkit-iphone/error-context.md

    Error Context: test-results/split-s3-s4-AC9-other-row--5211d--follows-the-stated-formula-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/split-s3-s4-AC9-other-row--5211d--follows-the-stated-formula-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/split-s3-s4-AC9-other-row--5211d--follows-the-stated-formula-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2) [webkit-iphone] › tests/e2e/split-s3-s4.spec.ts:401:1 › AC6 eight eligible but unused categories still fill the eight Najczęstsze tiles 

    Error: expect(locator).toHaveCount(expected) failed

    Locator:  getByRole('dialog', { name: 'Kategoria części' }).getByRole('region', { name: 'Najczęstsze' }).getByRole('button')
    Expected: 8
    Received: 0
    Timeout:  5000ms

    Call log:
      - Expect "toHaveCount" getByRole('dialog', { name: 'Kategoria części' }).getByRole('region', { name: 'Najczęstsze' }).getByRole('button') with timeout 5000ms
      - waiting for getByRole('dialog', { name: 'Kategoria części' }).getByRole('region', { name: 'Najczęstsze' }).getByRole('button')
        14 × locator resolved to 0 elements
           - unexpected value "0"


      417 |     await logInWithCode(page); await open(page, f.id); await page.locator("[data-podziel-add]").click();
      418 |     const picker = page.getByRole("dialog", { name: "Kategoria części" });
    > 419 |     await expect(picker.getByRole("region", { name: "Najczęstsze" }).getByRole("button")).toHaveCount(8);
          |                                                                                           ^
      420 |   } finally {
      421 |     if (unrelated.length) {
      422 |       await sql`update categories set active=true where id in ${sql(unrelated)}`;
        at /path/to/finhub/tests/e2e/split-s3-s4.spec.ts:419:91

    Error Context: test-results/split-s3-s4-AC6-eight-elig-f3fb9-the-eight-Najczęstsze-tiles-webkit-iphone/error-context.md

    Error Context: test-results/split-s3-s4-AC6-eight-elig-f3fb9-the-eight-Najczęstsze-tiles-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/split-s3-s4-AC6-eight-elig-f3fb9-the-eight-Najczęstsze-tiles-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/split-s3-s4-AC6-eight-elig-f3fb9-the-eight-Najczęstsze-tiles-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2 failed
    [webkit-iphone] › tests/e2e/split-s3-s4.spec.ts:392:1 › AC9 other row already exceeds whole: edited row maximum still follows the stated formula 
    [webkit-iphone] › tests/e2e/split-s3-s4.spec.ts:401:1 › AC6 eight eligible but unused categories still fill the eight Najczęstsze tiles 
  2 skipped
  248 passed (6.4m)
E2E_FINAL_EXIT=1
```

### Re-derived totals / comparison with handed measurements

- Current full check: 158 files total; 157 passed, 1 failed. 2354 passing tests, 1 failing, 1 skipped. The only new Vitest file has exactly 23 tests: 22 pass and 1 fails. Therefore the pre-existing ground independently reproduces **157 passing files, 2332 passing tests, 1 skipped**.
- Current full e2e: 248 passed, 2 failed, 2 skipped, 252 total. Parsing the executed test lines by source path gives **214 original passed + 2 original skipped**, and **34 new passed + 2 new failed**. The handed original ground is reproduced; the new failures are not rounded up to a pass.
- No disagreement in the pre-#91 byte digest; no original-suite regression found.

The step’s own Vitest filter was also run, with machine-readable counts (verbatim output):

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run split-s3-s4 --reporter=json --outputFile=/private/tmp/finhub-split-unit-results.json

JSON report written to /private/tmp/finhub-split-unit-results.json
{'numTotalTests': 23, 'numPassedTests': 22, 'numFailedTests': 1}
TARGETED_EXIT=1
```

### Harness corrections, not weakened expectations

The first screen run had 24 passing tests and 7 harness failures: the manual-pair fixture lacked both pair members; “no header” accidentally matched the shared prefix of valid category names; error locators also selected Next’s route announcer. These were corrected by completing the fixture, checking exact transaction-title absence, and scoping error messages to main. The expected copy, amounts and behavioural assertions were unchanged. The zero-history fixture also learned to retire **only non-own-transfer** unrelated categories: own-transfer categories are already ineligible and the schema forbids retiring them. Final AC6/AC9 failures are the actual UI assertions, not fixture exceptions.

### Cleanup — explicit reset and counts

Every e2e run invoked the standard global teardown; the Vitest DB fixtures rolled back or explicitly deleted their invented rows. After the final full runs, `npm run db:reset` was run once more with the throwaway archive, successfully replaying all migrations. Counts-only query output:

```text
{"transactions":0,"split_parts":0,"accounts":0,"connections":0,"payloads":0,"balances":0,"activity":0,"uploads":0,"manual_balances":0,"auth_users":0}
```

Only the dependency-free/mocked targeted unit tests ran after this reset; they do not write database rows. Local financial tables and test users are empty. Seeded reference/configuration rows from migrations remain as designed. No secret was printed. No dependency was added; nothing was staged, committed, pushed or deployed. Implementation status remained clean.

Does this step meet its criteria? No.
