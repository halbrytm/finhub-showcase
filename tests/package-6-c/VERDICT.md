# Package 6 C — independent verification

Target: `186a9a7`, compared with `origin/cloud/p6-base`; checkout HEAD `547ca5b` (brief only after implementation).
Only `tests/` changed. No implementation fixes, dependency changes, commits, bank calls or production changes.

## Finding that blocks acceptance

**The required anonymous HTTP status is wrong.** A normal signed-out GET to
`/transakcje/wszystkie?q=Invented`, with redirects disabled, returns **307**, not **401**.
`tests/e2e/auth.spec.ts` → `Package 6 C route guard: anonymous receives 401 without household data`
is deliberately left failing. `src/proxy.ts:54–56` redirects requests without `next-url` before the new
handler runs. The handler's own guard (`wszystkie/route.ts:15–16`) does return 401 in isolation.
This is an existing proxy behaviour newly applicable to the new endpoint, not a disclosure of household data.
An aal1 browser gets 401; an aal2 outsider gets 403; their minimal JSON bodies contain no household data.

## Per-criterion verdict

| Criterion / required check | Verdict | Proof |
|---|---|---|
| AC8 — `Przypisz · N`, same drawer, three modes | **Satisfied** | `presentation.test.ts`: `AC8: exact short bottom label; narrowed top label and legacy default remain distinct`; browser `AC8 AC9 AC10: narrowed select-all crosses months, opens the same three modes and places the complete note above Save` |
| AC9 — search/filter selects the exact complete matching set, across months | **Satisfied** | `selection.test.ts`: `AC9: search selects visible holds, split parents, excluded and both pair members across months, not expired holds or nonmatches`; 12 `AC9: … exact filter set, alone and with search; count agrees` cases; closed/changed, gaps and cash/repeated-account/category-union tests; browser cross-month test |
| AC9 — no filter/search keeps the old behaviour | **Satisfied** | `AC9: no narrowing preserves legacy uncategorised set (not excluded/paired/split/categorised)`; browser `AC9: filter alone uses all route; no filter/search preserves old button and old route`; legacy endpoint has **0 bytes of diff** against base |
| AC9 — exact downstream bulk writes and retained skips | **Satisfied** | Three `AC9: selected set feeds real bulk category/pin/flag; untouched rows stay untouched and skip reasons survive` tests; browser bulk category happy path; existing split/bulk/refusal flows also pass |
| AC9 — large sets and existing cap | **Satisfied** | `AC9: 1105 matches over 13 months pass the paging cap and open a complete drawer; 2001 retains existing drawer refusal`; complete exact ids and months, unique ids, HTTP 200, complete drawer, under 30 seconds |
| Required route guard — anonymous 401, aal1 401, outsider 403, no leak | **Not satisfied** | Real-session Vitest test passes all handler branches; browser tests pass aal1/outsider, but anonymous HTTP assertion fails: expected 401, received 307 |
| AC10 — verbatim explanation above the one-off button | **Satisfied** | `presentation.test.ts`: `AC10: exact explanation precedes flag button and is absent in pin mode`; browser checks the full text, placement above Save, within the phone viewport, and absence in Pozycja |
| Usage — `select_all_used`, matching approved catalogue, bucketed count only | **Satisfied** | `Usage: select_all_used accepts only approved count buckets and ergonomics, never search/ids/raw counts`; updated independent usage contract; browser `Package 6 C usage: select all sends one bucketed action and no event for legacy uncategorised` |

Filter-only mode does not have a search-count line in the existing screen. Its ids are checked against
independently enumerated fixture ids; the corresponding search+filter count is checked too. Under search,
the actual summary's total and per-month keys must agree with that exact expected set, not merely with the
new loader. No test derives expected membership by calling the implementation's filter function.

The selection itself is **not truncated** at 2,000: all 2,001 matches are returned. The existing bulk
category drawer refuses an oversize selection with 400 (`missing or malformed ids`), rather than silently
writing a subset. This remains the old selection's behaviour. At 1,105, all rows open in the drawer.

## Adversarial coverage

- Categorised matches, uncategorised matches, outside-totals rows, pending holds, split parents and both
  booked own-transfer pair members across different months; expired and paired/hidden holds excluded.
- Every regular filter kind, repeated accounts, account+cash OR, category OR with a split matching two
  categories only once, combined AND filters, inclusive unsigned amount endpoints, empty results.
- Explicit one-month mode, category and amount sorting, closed-month changes, own-transfer gaps.
- Real bulk category writes touch exactly the selected unsplit ids, retain the split parent's category,
  and do not touch a matching-bank but nonmatching-search control row.
- Real bulk pin/flag each write only the two eligible rows (including a pending hold), skip five, and
  preserve named split / uncategorised / outside-totals reasons. No row outside the selected set is written.
- Real GoTrue anonymous, aal1-member, aal2-outsider and aal2-member sessions; browser proxy included separately.
- Above-PostgREST-limit set (1,105), many months (13), repeated filter values and 2,001-id refusal.
- Usage: each approved count bucket, rejection of raw numeric counts/private text, dropping ids/search/amount;
  browser action emitted once, ergonomics present, no event for the legacy button, analytics intercepted locally.

## Changed tests and reasons

New Vitest files: `tests/package-6-c/{selection,auth,presentation}.test.ts`.
New browser checks are in existing flow specs, not task-named e2e files:
`transakcje.spec.ts` (two selection/drawer flows), `auth.spec.ts` (three exact-status checks),
`usage-events.spec.ts` (one analytics flow).

Every old `Przypisz kategorię` locator changed to the new `Przypisz ·` prefix (AC8), retaining the action
and assertions. Original HEAD line numbers are given to make the inventory stable:

| File | Original line(s) | Existing test |
|---|---|---|
| `tests/e2e/home.spec.ts` | 82 | `highlight: a pick, a bulk pick and an own-transfer mark clear only the editor's new rows, at once, after Cofnij and after reload` |
| `tests/e2e/home.spec.ts` | 219, 241 | `#52: Home's bulk pick sends the months of the rows it holds and writes only the selected new rows; select-all on a day with none uncategorised adds nothing; Transakcje sends the selected rows’ months` |
| `tests/e2e/drawers-at-once.spec.ts` | 67, 87 | `bulk drawer: the list is there at once; the warning arrives later in its reserved room` |
| `tests/e2e/split.spec.ts` | 290 | `AC26: a bulk pick over a split row and a plain one writes the plain row, skips the split one, says so, and leaves the split unchanged` |
| `tests/e2e/transakcje.spec.ts` | 288, 297 | `bulk AC27/AC21/AC26/AC28: long-press selection, overwrite warning, no memory by default, selected rows only, own-transfer mark, one Cofnij each` |
| `tests/e2e/transakcje.spec.ts` | 752, 777 | `AC31: select-all includes unseen months; manual selection spans months; address resets selection` |
| `tests/e2e/transakcje.spec.ts` | 1062 | `AC36 refresh: rewritten month keeps selection, picks, comment and every painted scroll position; genuine top stays top` |
| `tests/e2e/usage-events.spec.ts` | 555 | `B1 multi-select: Anuluj ends it cancelled; a bulk pick ends it categorised, with the bulk sheet, one category_changed for the one row that had a category, and bulk undo` |
| `tests/e2e/screens.shots.spec.ts` | 522 | `fidelity shots package 1: 1e (#119) the category sheets at once and after the counts land` |
| `tests/e2e/screens.shots.spec.ts` | 658 | `budget-e3 B5 unpinned, B5b pinned, B6 split, B7 picker, B8 bulk Pozycja, B8b toast` |

Also in `transakcje.spec.ts`, three narrowed-list old top-button locators (original 355, 750, 797) now
expect `Zaznacz wszystkie`; the bounded Miesiąc-flow request watcher expects `/wszystkie?`, not
`/bez-kategorii?`. Counts and writes are unchanged. The first test's title now says all matches/search.
Home's genuinely unfiltered legacy-button assertions are retained.

`tests/usage/contract.ts` and `catalogue.test.ts`: transcribe the approved additional event after
`multi_select_ended`, its five count buckets, and the exact event count of 29; retain strict catalogue
membership/order and privacy assertions. `usage-events.spec.ts`'s independent allowed-event table gains
this action and its sole `selected` property.

Test-development corrections, not implementation repairs: the first draft incorrectly omitted excluded
rows from `wlasne=1`; the published list spec §4.5 says this filter includes rows excluded from settlements,
so the exact expected set now explicitly includes the excluded fixture. The first full check caught my
new event fixture placed before rather than after `multi_select_ended`; its order was corrected to the
approved document without weakening equality. A new cash fixture initially omitted its required category;
its insert was corrected, retaining the exact selection assertions. All are disclosed; no implementation
failure or failing acceptance regression was deleted or relaxed.

## Mutations

All mutations ran on copied source under `/tmp/p6-c-mutations.y6zl0K`, never in the checkout.
They used the same local invented-fixture database sequentially, with snapshot restoration and user cleanup.

| Criterion | Mutation | Test that killed it | Result |
|---|---|---|---|
| AC8 | Restore `Przypisz kategorię · {count}` in SelectionBottomBar | `AC8: exact short bottom label…` | Exit 1, expected `Przypisz · 17` missing |
| AC9 | Return only `rows.slice(0,50)` from loadMatching | `AC9: 1105 matches over 13 months…` | Exit 1, 50 ids versus the independent 1,105-id set |
| AC10 | Replace `Plan na kolejny rok go pominie.` with `Plan na kolejny rok go uwzględni.` | `AC10: exact explanation precedes flag button…` | Exit 1, verbatim explanation missing |
| Usage | Change selected's catalogue type from bucket (`COUNT`) to raw integer (`INT`) | `Usage: select_all_used accepts only approved count buckets…` | Exit 1, `{}` versus `{ selected: '0' }` |

Commands: from the copied tree, `./node_modules/.bin/vitest run tests/package-6-c/presentation.test.ts -t 'AC8:'`,
`./node_modules/.bin/vitest run tests/package-6-c/selection.test.ts -t '1105 matches'`,
`./node_modules/.bin/vitest run tests/package-6-c/presentation.test.ts` (AC10-only file at that run), and
`./node_modules/.bin/vitest run tests/package-6-c/selection.test.ts -t 'Usage:'`.

## Unrequested scope and limits

The shared bottom-bar rename also changes Home's label, although item C names Transakcje. That side effect
is present and its existing flows were re-run; it is not counted as extra delivered scope. No unrelated
implementation changes found in the eight-file diff. No schema/migration changes.

Targeted WebKit/iPhone browser tests, not the entire browser suite. Opt-in screenshot flows were not run;
their two stale locators were updated only. Physical iPhone testing and production analytics live-view
confirmation were not performed. No bank, production database or forbidden real-data path was accessed.

## Validation output

The sections below contain verbatim command output/tails, not predicted output.

### Focused acceptance + catalogue (exit 0): `npm test -- package-6-c tests/usage/catalogue.test.ts`

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run package-6-c tests/usage/catalogue.test.ts


 RUN  v4.1.12 /path/to/finhub


 Test Files  4 passed (4)
      Tests  121 passed (121)
   Start at  18:17:24
   Duration  7.60s (transform 143ms, setup 0ms, import 294ms, tests 7.03s, environment 0ms)

```

### Browser flows (exit 1), `npx playwright test tests/e2e/transakcje.spec.ts tests/e2e/auth.spec.ts tests/e2e/home.spec.ts tests/e2e/drawers-at-once.spec.ts tests/e2e/split.spec.ts --grep 'Package 6 C|bulk|selection:|AC31: select-all|AC36 refresh|highlight:|#52:'` — `tail -n 75`

```text
(Use `node --trace-warnings ...` to show where the warning was created)
  ✘   1 [webkit-iphone] › tests/e2e/auth.spec.ts:444:3 › Package 6 C route guard: anonymous receives 401 without household data (206ms)
(node:61940) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   2 [webkit-iphone] › tests/e2e/auth.spec.ts:444:3 › Package 6 C route guard: aal1 receives 401 without household data (278ms)
  ✓   3 [webkit-iphone] › tests/e2e/auth.spec.ts:444:3 › Package 6 C route guard: outsider receives 403 without household data (260ms)
  ✓   4 [webkit-iphone] › tests/e2e/drawers-at-once.spec.ts:61:1 › bulk drawer: the list is there at once; the warning arrives later in its reserved room (4.8s)
  ✓   5 [webkit-iphone] › tests/e2e/drawers-at-once.spec.ts:91:1 › bulk: rooms whose parts arrive hidden collapse when the screen is quiet (3.9s)
  ✓   6 [webkit-iphone] › tests/e2e/drawers-at-once.spec.ts:99:1 › bulk: a finger on the sheet when the counts land keeps the gap (3.8s)
  ✓   7 [webkit-iphone] › tests/e2e/home.spec.ts:46:1 › highlight: a pick, a bulk pick and an own-transfer mark clear only the editor's new rows, at once, after Cofnij and after reload (4.5s)
  ✓   8 [webkit-iphone] › tests/e2e/home.spec.ts:193:1 › #52: Home's bulk pick sends the months of the rows it holds and writes only the selected new rows; select-all on a day with none uncategorised adds nothing; Transakcje sends the selected rows’ months (4.3s)
  ✓   9 [webkit-iphone] › tests/e2e/split.spec.ts:281:1 › AC26: a bulk pick over a split row and a plain one writes the plain row, skips the split one, says so, and leaves the split unchanged (1.4s)
  ✓  10 [webkit-iphone] › tests/e2e/transakcje.spec.ts:264:1 › bulk AC27/AC21/AC26/AC28: long-press selection, overwrite warning, no memory by default, selected rows only, own-transfer mark, one Cofnij each (3.0s)
  ✓  11 [webkit-iphone] › tests/e2e/transakcje.spec.ts:343:1 › selection: all matches reach beyond page one under a search, and a changed address ends the selection (4.2s)
AC31 second hold events: [
  {
    type: 'pointerdown',
    trusted: false,
    pointerType: 'touch',
    pointerId: 1,
    x: 196.5,
    y: 217.75,
    time: 2274,
    top: 182.5,
    scrollY: 0
  },
  {
    type: 'pointerup',
    trusted: false,
    pointerType: 'touch',
    pointerId: 1,
    x: 196.5,
    y: 217.75,
    time: 3164,
    top: 182.5,
    scrollY: 0
  }
]
  ✓  12 [webkit-iphone] › tests/e2e/transakcje.spec.ts:747:3 › 3b held stream › AC31: select-all includes unseen months; manual selection spans months; address resets selection (5.3s)
  ✓  13 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1050:3 › list 4 stream screen › AC36 refresh: rewritten month keeps selection, picks, comment and every painted scroll position; genuine top stays top (3.3s)
  ✓  14 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1522:3 › Package 6 C selection › AC8 AC9 AC10: narrowed select-all crosses months, opens the same three modes and places the complete note above Save (1.9s)
  ✓  15 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1554:3 › Package 6 C selection › AC9: filter alone uses all route; no filter/search preserves old button and old route (2.7s)


  1) [webkit-iphone] › tests/e2e/auth.spec.ts:444:3 › Package 6 C route guard: anonymous receives 401 without household data 

    Error: expect(received).toBe(expected) // Object.is equality

    Expected: 401
    Received: 307

      446 |     try {
      447 |       const response=await context.request.get(`${APP_URL}/transakcje/wszystkie?q=Invented`,{maxRedirects:0});
    > 448 |       expect.soft(response.status()).toBe(status);
          |                                      ^
      449 |       const body=await response.text();expect(body).not.toContain(fixtures().marker);expect(body).not.toContain('"ids"');expect(body).not.toContain('"months"');
      450 |       if(response.status()===status) expect(await response.json()).toEqual({error:who==='outsider'?'no access':'not signed in'});
      451 |     } finally {await context.close();}
        at /path/to/finhub/tests/e2e/auth.spec.ts:448:38

    Error Context: test-results/auth-Package-6-C-route-gua-da2e2--401-without-household-data-webkit-iphone/error-context.md

    Error Context: test-results/auth-Package-6-C-route-gua-da2e2--401-without-household-data-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/auth-Package-6-C-route-gua-da2e2--401-without-household-data-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/auth-Package-6-C-route-gua-da2e2--401-without-household-data-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/auth.spec.ts:444:3 › Package 6 C route guard: anonymous receives 401 without household data 
  14 passed (1.4m)
```

### Usage browser flows (exit 0), `npx playwright test -c tests/e2e/usage.playwright.config.ts --grep 'Package 6 C usage|B1 multi-select'` — `tail -n 11`

```text
[WebServer] (node:62158) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)

Running 2 tests using 1 worker

(node:62216) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  1 [webkit-iphone] › tests/e2e/usage-events.spec.ts:542:1 › B1 multi-select: Anuluj ends it cancelled; a bulk pick ends it categorised, with the bulk sheet, one category_changed for the one row that had a category, and bulk undo (18.0s)
  ✓  2 [webkit-iphone] › tests/e2e/usage-events.spec.ts:1365:1 › Package 6 C usage: select all sends one bucketed action and no event for legacy uncategorised (9.8s)

  2 passed (1.0m)
```

### AC8 mutation (exit 1) — first 10 lines

```text

 RUN  v4.1.12 /private/tmp/p6-c-mutations.y6zl0K

 ❯ tests/package-6-c/presentation.test.ts (2 tests | 1 failed | 1 skipped) 7ms
   × AC8: exact short bottom label; narrowed top label and legacy default remain distinct 6ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/package-6-c/presentation.test.ts > AC8: exact short bottom label; narrowed top label and legacy default remain distinct
AssertionError: expected '<div data-selection-actions="" role="…' to contain 'Przypisz · 17'
```

### AC8 mutation — last 7 lines

```text


 Test Files  1 failed (1)
      Tests  1 failed | 1 skipped (2)
   Start at  18:13:43
   Duration  186ms (transform 71ms, setup 0ms, import 109ms, tests 7ms, environment 0ms)

```

### AC9 mutation (exit 1) — first 10 lines

```text

 RUN  v4.1.12 /private/tmp/p6-c-mutations.y6zl0K

 ❯ tests/package-6-c/selection.test.ts (25 tests | 1 failed | 24 skipped) 1352ms
   × AC9: 1105 matches over 13 months pass the paging cap and open a complete drawer; 2001 retains existing drawer refusal 271ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/package-6-c/selection.test.ts > AC9: 1105 matches over 13 months pass the paging cap and open a complete drawer; 2001 retains existing drawer refusal
AssertionError: expected [ …(50) ] to deeply equal [ …(1105) ]
```

### AC9 mutation — last 7 lines

```text


 Test Files  1 failed (1)
      Tests  1 failed | 24 skipped (25)
   Start at  18:17:50
   Duration  1.59s (transform 121ms, setup 0ms, import 180ms, tests 1.35s, environment 0ms)

```

### AC10 mutation (exit 1) — first 10 lines

```text

 RUN  v4.1.12 /private/tmp/p6-c-mutations.y6zl0K

 ❯ tests/package-6-c/presentation.test.ts (1 test | 1 failed) 9ms
   × AC10: exact explanation precedes flag button and is absent in pin mode 8ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/package-6-c/presentation.test.ts > AC10: exact explanation precedes flag button and is absent in pin mode
AssertionError: expected '<div role="dialog" aria-modal="true" …' to contain 'Jednorazowy wydatek nie liczy się do …'
```

### AC10 mutation — last 7 lines

```text


 Test Files  1 failed (1)
      Tests  1 failed (1)
   Start at  18:09:08
   Duration  160ms (transform 61ms, setup 0ms, import 92ms, tests 9ms, environment 0ms)

```

### Usage mutation (exit 1) — first 10 lines

```text

 RUN  v4.1.12 /private/tmp/p6-c-mutations.y6zl0K

 ❯ tests/package-6-c/selection.test.ts (25 tests | 1 failed | 24 skipped) 1044ms
   × Usage: select_all_used accepts only approved count buckets and ergonomics, never search/ids/raw counts 120ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/package-6-c/selection.test.ts > Usage: select_all_used accepts only approved count buckets and ergonomics, never search/ids/raw counts
AssertionError: expected {} to deeply equal { selected: '0' }
```

### Usage mutation — last 7 lines

```text


 Test Files  1 failed (1)
      Tests  1 failed | 24 skipped (25)
   Start at  18:17:52
   Duration  1.27s (transform 113ms, setup 0ms, import 171ms, tests 1.04s, environment 0ms)

```

### First `npm run check` (exit 1; the new test-fixture event order was corrected as disclosed above) — `tail -n 37`

```text
 ❯ tests/usage/catalogue.test.ts (93 tests | 1 failed) 18ms
     × contains precisely the 29 events independently counted in §2 and „Added 2026-10-24” (19 + savings_chart, savings_position_opened, savings_action + #146 notifications_enable, notification_setting_changed, plus two E1 and two E3 budget events, plus package 6 select_all_used) 3ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > contains precisely the 29 events independently counted in §2 and „Added 2026-10-24” (19 + savings_chart, savings_position_opened, savings_action + #146 notifications_enable, notification_setting_changed, plus two E1 and two E3 budget events, plus package 6 select_all_used)
AssertionError: expected [ Array(29) ] to deeply equal [ Array(29) ]

- Expected
+ Received

@@ -5,12 +5,12 @@
    "filters_closed",
    "sort_chosen",
    "search_settled",
    "search_result_opened",
    "month_jump",
-   "select_all_used",
    "multi_select_ended",
+   "select_all_used",
    "category_sheet_closed",
    "category_changed",
    "undo_used",
    "detail_action",
    "flow_ended",

 ❯ tests/usage/catalogue.test.ts:9:33


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 322 passed (323)
      Tests  1 failed | 5531 passed | 1 skipped (5533)
   Start at  18:07:16
   Duration  496.35s (transform 1.80s, setup 0ms, import 7.54s, tests 468.62s, environment 12ms)

```

### Final `npm run check` (exit 0) — `head -n 27`

```text

> finhub@0.1.0 check
> npm run typecheck && npm run lint && npm run test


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


> finhub@0.1.0 pretest
> node scripts/test-env/index.ts

```

### Final `npm run check` — `tail -n 7`

```text
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  325 passed (325)
      Tests  5537 passed | 1 skipped (5538)
   Start at  18:22:18
   Duration  491.85s (transform 2.21s, setup 0ms, import 7.93s, tests 463.89s, environment 12ms)

```

## Database cleanup

New committed-fixture tests restore public snapshots and explicitly delete their invented auth users.
Playwright resets locally in global teardown. After the final full check, I additionally ran
`npm run db:reset` (local only, exit 0), replaying the complete migration chain.

Verbatim reset tail (`tail -n 10`):

```text
Applying migration 20261025160000_notify_checks_schedule.sql...
Applying migration 20261025170000_notify_checks_checklist_reads.sql...
Applying migration 20261025180000_notify_large_spend_since.sql...
Applying migration 20261027120000_merchant_retro.sql...
Applying migration 20261027130000_budget_refunds_next_year.sql...
Restarting containers...
Finished supabase db reset on branch verify/p6-c.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

Post-reset counts, from `docker exec supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1 -U postgres -d postgres -Atc`
with one `count(*)` per named table (exit 0), verbatim:

```text
transactions|0
categories|0
bank_connections|0
accounts|0
raw_payloads|0
budget_plans|0
budget_pins|0
budget_one_offs|0
household_members|0
activity_log|0
auth.users|0
```

`git diff --check` exited 0. No tracked changes outside `tests/`; nothing staged or committed.

Does this step meet its criteria? **No.**

## /cto re-check (2026-10-28)

The one „not satisfied” row came from /cto's brief, not from the code: the brief said an anonymous request gets 401.
`src/proxy.ts` sends every request with no session to `/login` (307) before any route handler runs, app-wide (only a
router fetch gets 401). Justified change: `Package 6 C route guard: anonymous …` now expects 307 to `/login` and no
household data. aal1 401 and outsider 403 are unchanged. All three pass. With that, every criterion is satisfied.
