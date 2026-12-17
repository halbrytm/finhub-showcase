# #109 — list 4 verifier report

Verified commit `bc34817` in the main tree. Only `tests/` changed. No implementation repairs,
new dependencies, production access, bank access, live credential reads or real-data fixtures.

## Findings

1. **AC4 / opening alignment is not satisfied.** A jump from the followed August month to September,
   when September has no newer transactions above it, leaves September's header **304.25 CSS px**
   below the viewport top. The required offset is zero in this task. In
   `src/app/(app)/transakcje/transaction-list.tsx:196–200`, the alignment is conditional on
   `initial.previous !== null`; the jump's alternative scrolls the page to zero rather than aligning
   the opening header. The failing assertion remains at `tests/e2e/transakcje.spec.ts:923`.
2. **AC5 and AC30 are not satisfied in category sort.** `sort=kategorie` is one-month mode, but
   `src/app/(app)/transakcje/page.tsx:138–150` deliberately omits the month header. The July header
   count is **0, expected 1**. Consequently its banner cannot sit under its month header. This is
   the implementer's disclosed deviation, rejected against design item 5's “one header”, AC5's
   unqualified “each month”, and AC30's placement rule. Test retained at `transakcje.spec.ts:962`.

## Criterion verdicts

E = `tests/e2e/transakcje.spec.ts`, describe `list 4 stream screen`.
U = `tests/list-4-stream-ui/stream-ui.test.ts`.
D = `tests/list-4-stream-ui/unlock.test.ts`.
Test names below are exact prefixes; mutation evidence is detailed below.

| Criterion | Verdict | Proving test / failing assertion | Mutation caught |
|---|---|---|---|
| AC3 | satisfied | E `AC3/AC36: follows only after header crosses top, back up, replaceState without navigation or history; reload opens newest available day` | U's AC3 test catches a follower stuck on the first header |
| AC4 | **not satisfied** | E `AC4: next and previous jump from the followed middle month, push history; boundaries disable arrows; empty target follows actual rows`: expected header offset ≤1, got 304.25 | U's AC4 test catches a jump that does not restart identity; real code fails alignment |
| AC5 | **not satisfied** | E `AC5/AC30: one-month category sort has its month header and banner directly beneath it`: expected one July header, got zero. Stream headers, including paged months, pass E `AC5/AC6/AC7: one name-only header per paged month; whole-day net across page split; no account strip and account remains` | Same visual test catches extra header text; U catches splitting a month into duplicate groups |
| AC6 | satisfied | E `AC5/AC6/AC7: …`: 65-row day's displayed net before and after paging | Wrong day text caught by both net assertions |
| AC7 | satisfied | E `AC5/AC6/AC7: …`; updated `pairing.spec.ts` list-row checks. Account name remains and row face's computed left border is zero. Home imports the same TransactionRow (`home-lists.tsx:6,85`); details' separate account card was not changed | Restored coloured 3 px strip caught by class and computed-border assertions |
| AC27 | satisfied | E `AC27/AC29: Miesiąc category link is bounded; arrows keep category and switch only the month` | Ignoring `query.oneMonth` makes count 4 rather than 2 |
| AC29 | satisfied | E `AC27/AC29: …`, both arrows retain category | Dropping `kategoria` makes the address assertion receive null |
| AC30 | **not satisfied** overall | E `AC30/AC35: two closed banners belong under their headers; unlock sheet and action name banner month even while switcher names another` passes in the stream; E `AC5/AC30: …` fails for category sort | Suppressed padlock caught (expected 1, got 0); absent category month header is the real failure |
| AC35 | satisfied | E `AC30/AC35: …` checks July-named sheet and July in the browser's action request, July banner disappearance and September banner survival; D `unlocks exactly the requested older banner month, leaves newer closure untouched, duplicate request is harmless` checks actual DB state | Banner hard-coded to September fails the July sheet assertion; changing delete `.eq` to `.neq` fails D (July closure remains) |
| AC36 | satisfied | E `AC3/AC36: …` and `AC36 refresh: rewritten month keeps selection, picks, comment and every painted scroll position; genuine top stays top` | U catches month retained in stream identity; removing refresh scroll restoration makes browser scrollY 0 instead of >1000 |
| Empty states | satisfied | U `empty states: empty history, no matches with recovery hint, empty one-month mode`, and `empty states: every active filter narrows, while whitespace search and scope alone do not` | Wrong empty title caught |

AC31 was already implemented: the unchanged `3b held stream` test `AC31: select-all includes unseen
months; manual selection spans months; address resets selection` passes in the full run. No new
bulk implementation was attributed to this task.

## Adversarial checks

- September → August → September across the exact header threshold: correct names, no RSC/navigation
  request, history length unchanged. Address and switcher agree.
- Reload in August with no transactions after the twelfth: August's newest available day is on screen.
  The test does not assume insertion order among tied-date UUIDs.
- Jump to an empty current month: actual older rows determine the followed month. Previous/next
  bounds and pushed history pass; newest-month opening alignment fails separately.
- September and July both closed; July's banner activated while switcher says August: sheet names
  July, sends July, and removes only July's banner. The database contract is asserted in Vitest,
  not duplicated as a browser database-state check.
- Duplicate unlock and malformed/blank/whitespace month: duplicate is harmless; invalid requests
  fail and preserve the other month. All fixture changes are restored.
- Selection begun before the month is rewritten survives scrolling. Bulk pick, then comment on an
  older held row: 155 rows remain held and scrolling does not reset. Animation-frame samples after
  the modal is no longer open stay in the older-month position. Modal-open scrollY zero is intentionally
  excluded: it is the sheet's legitimate scroll lock, not a visible list flash.
- Genuine manual scroll to top, followed by another pick: remains at zero. The test uses the actual
  first row, not an arbitrary UUID-tied row that Playwright would scroll into view.
- Existing 3b tests also pass for picks on older months, the other member's category and comment,
  stale/in-flight re-reads, and cash added by another session after the address follows scrolling.
- Physical iPhone gestures/paint, arbitrary simultaneous user input within a React commit, and the
  package-1 cash-edit return position were not verified. WebKit emulation is not a physical phone.

## Disclosed/unrequested work

- `skok`: acceptable mechanism to distinguish a jump from replaceState/refresh. Pure tests prove
  jump identity changes and follow identity does not. It persists in the address; follow preserves it.
- Scroll-restoration microtask: justified by the browser mutation. Removing it produces the very
  top reset the acceptance test detects. Control run preserves older-month position and genuine top.
- Opening alignment: appropriate to §4.2, but incomplete at the newest end (finding 1).
- Filter bar reads live month and preserves `skok`: consistent with §4.1. Existing filter/search
  tests remain green. No new filters-screen functionality was claimed.
- Day-line restyle: requested frame values, not extra feature scope.
- Category-view banner above groups without a header: not accepted (finding 2).
- The disclosed `zmienione=1` live-address/reload trap was not repaired or newly accepted; it remains
  a known issue outside this round's requested filter-screen work.

## Legitimate existing-test changes

- `pairing.spec.ts`, list-row account-strip expectations: replaced by strip absence and retained
  account-name checks (AC7). All pairing, partner, account filter and details-card checks retained.
- `cash.spec.ts`, edited-date return: retain source search/filter, but month follows the August row
  on screen (AC36), rather than staying July.
- The same cash test's deletion return also had a July URL expectation. It now asserts April, where
  the remaining commented matching row is on screen, while keeping the source search. The deletion,
  details, comment, author/time and navigation checks remain.

Initial test-harness faults were diagnosed and corrected, not reported as app defects: arbitrary
insertion-order labels outside a 50-row tied-date page, querying category badge borders rather than
row face, sub-device-pixel positioning precision, attempting long-press while already in selection
mode, sampling modal-open scroll-lock zero, and auto-scrolling an arbitrary row during the top probe.
The real jump and category-header failures were neither removed nor relaxed. The jump assertion is
soft solely to continue verifying the other jump/bounds behaviours; it still fails the test.

## Independent measurements and limitations

- Final e2e: 100 passed, 2 failed, 6 skipped. Seven new browser tests account for the increase over
  the brief's 95 passed / 6 skipped baseline; no old-flow failure remains after the legitimate URL
  and strip expectation changes. Five opt-in shots and the package-1 fixme remain skipped.
- Task-selected Vitest: 2 files, 7 tests passed. Full clean-environment suite: 189 files, **2566 passed / 1 skipped**. Subtracting these seven new tests gives 2559 passing tests in the pre-existing current-tree suite, not the brief's historical 2551. That is an eight-test discrepancy; I did not rerun the historical `d9b38d8` tree and cannot attest to its recorded count.
- Browser measurement confirms the supplied month-header values: 15 px, 800, top/bottom padding
  14/6 px and rgb(25,23,16). The local `~/Documents/FinHub.pen` does **not** contain the cited ids
  `YY8qD`, `WVBcx`, `o76YCr`; the original pen.dev frame measurements could not be independently
  recovered. The browser comparison is against the brief's explicit values, not a claimed reread
  of the correct pen.dev frames.
- First full Vitest invocation inherited `FINHUB_CODEX_VERIFIER_EFFORT=medium` from this verifier
  session. The existing wrapper-default test expects high and failed. This is an environment-sensitive
  wrapper test, not a #109 implementation defect; its real output and the clean-environment rerun are
  both retained below. No test or wrapper was changed to conceal it.

## Mutations (throwaway copy only)

Copy: `/tmp/finhub-list4-mutations`, actual copied node_modules (not a Next-incompatible symlink),
tracked source/test/config files only, and an environment whose URLs were checked to be local.
No spike, real workbook/export, live credentials, git history or local archive was copied.

1. Five independent pure mutations, restoring the file before each: first-header-only follower,
   month retained in identity, jump counter not incremented, per-day duplicate month group, wrong empty
   title. Each produced **1 failed / 4 passed** in the original five-test pure suite.
2. Combined visual sabotage: extra month-header text, wrong displayed day net, restored 3 px coloured
   account strip. The visual test produced independent assertion failures for all three. Only the
   throwaway test's timeout was extended to let multiple soft failures report; expectations were unchanged.
3. Drop category on month navigation, suppress stream padlocks, hard-code every banner to September:
   two browser tests failed; `kategoria` became null, padlock count zero, and the July-named sheet was absent.
4. Ignore explicit one-month scope, remove the refresh restoration: two browser tests failed; 4 rows
   rather than 2, and scrollY zero rather than >1000 after the pick.
5. Unlock delete equality changed to inequality: Vitest failed because the requested July closure remained.

The first mutation build lacked a tracked script imported by copied tests and failed typechecking;
that was not counted as a successful mutation detection. The copy was completed, rebuilt and the actual
assertion failures above were then obtained. Every browser mutation run used the production build and
local stack, serially with Vitest, and teardown reset the local DB.

## Verbatim command tails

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

### npm test (inherited verifier environment; exit 1)

```text
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/verify-vendor-wrapper.test.ts > H4 — CTO vendor is required, the opposite vendor is the default, same-vendor needs an explicit override > defaults to the Codex verifier when the CTO vendor is Claude
AssertionError: expected [ 'exec', '--strict-config', …(11) ] to include 'model_reasoning_effort="high"'
 ❯ tests/verify-vendor-wrapper.test.ts:177:24
    175|     expect(call?.args[(call?.args ?? []).indexOf("-m") + 1]).toBe("gpt…
    176|     // Effort is pinned by the wrapper, not inherited from the owner's…
    177|     expect(call?.args).toContain('model_reasoning_effort="high"');
       |                        ^
    178|     expect(readFileSync(found.verdictPath, "utf8")).toBe(PASSING_VERDI…
    179|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 188 passed (189)
      Tests  1 failed | 2564 passed | 1 skipped (2566)
   Start at  17:40:02
   Duration  161.98s (transform 922ms, setup 0ms, import 3.76s, tests 146.29s, environment 7ms)

```

### env -u FINHUB_CODEX_VERIFIER_EFFORT npm test (exit 0)

```text

 Test Files  189 passed (189)
      Tests  2566 passed | 1 skipped (2567)
   Start at  17:55:59
   Duration  166.13s (transform 891ms, setup 0ms, import 3.65s, tests 150.52s, environment 7ms)

```

### npm test -- list-4-stream-ui (exit 0)

```text


 Test Files  2 passed (2)
      Tests  7 passed (7)
   Start at  17:51:31
   Duration  1.28s (transform 85ms, setup 0ms, import 140ms, tests 997ms, environment 0ms)

```

### npm run test:e2e (final full run; exit 1)

```text

  2 failed
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:913:3 › list 4 stream screen › AC4: next and previous jump from the followed middle month, push history; boundaries disable arrows; empty target follows actual rows 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:962:3 › list 4 stream screen › AC5/AC30: one-month category sort has its month header and banner directly beneath it 
  6 skipped
  100 passed (3.0m)
```

## Verbatim real failing assertions

```text
  1) [webkit-iphone] › tests/e2e/transakcje.spec.ts:913:3 › list 4 stream screen › AC4: next and previous jump from the followed middle month, push history; boundaries disable arrows; empty target follows actual rows 

    Error: expect(received).toBeLessThanOrEqual(expected)

    Expected: <= 1
    Received:    304.25

      921 |     // §4.2 and the brief's opening alignment: a jump puts its opening header at the viewport top,
      922 |     // including the newest month where there are no newer rows above it.
    > 923 |     expect.soft(Math.abs((await heading(page, newest).boundingBox())!.y)).toBeLessThanOrEqual(1);
          |                                                                           ^
      924 |     await expect(page.locator('main li').first()).toContainText(`${marker}-0`);
      925 |     await expect(page.getByRole('region', { name: new RegExp(`${Number(lastDay(newest).slice(8))} `) }).first()).toBeVisible();
      926 |     await gotoHydrated(page, `/transakcje?miesiac=${middle}`); await named(page, middle);
        at /path/to/finhub/tests/e2e/transakcje.spec.ts:923:75

  2) [webkit-iphone] › tests/e2e/transakcje.spec.ts:962:3 › list 4 stream screen › AC5/AC30: one-month category sort has its month header and banner directly beneath it 

    Error: expect(locator).toHaveCount(expected) failed

    Locator:  getByRole('heading', { name: 'LIPIEC 2026', exact: true })
    Expected: 1
    Received: 0
    Timeout:  5000ms

    Call log:
      - Expect "toHaveCount" getByRole('heading', { name: 'LIPIEC 2026', exact: true }) with timeout 5000ms
      - waiting for getByRole('heading', { name: 'LIPIEC 2026', exact: true })
        14 × locator resolved to 0 elements
           - unexpected value "0"


      963 |     await setClosed(sql, oldest, true);
      964 |     await gotoHydrated(page, `/transakcje?miesiac=${oldest}&sort=kategorie`);
    > 965 |     await expect(heading(page, oldest)).toHaveCount(1);
          |                                         ^
      966 |     await expect(heading(page, oldest).locator('xpath=following-sibling::*[1]')).toContainText('Miesiąc zamknięty');
      967 |     await expect(page.locator('main li')).toHaveCount(35);
      968 |   });
        at /path/to/finhub/tests/e2e/transakcje.spec.ts:965:41


```

## Verbatim mutation tails

### AC3

```text

 Test Files  1 failed (1)
      Tests  1 failed | 4 passed (5)
   Start at  17:40:39
   Duration  89ms (transform 21ms, setup 0ms, import 27ms, tests 4ms, environment 0ms)

```

### AC36

```text

 Test Files  1 failed (1)
      Tests  1 failed | 4 passed (5)
   Start at  17:40:39
   Duration  89ms (transform 21ms, setup 0ms, import 27ms, tests 4ms, environment 0ms)

```

### AC4

```text

 Test Files  1 failed (1)
      Tests  1 failed | 4 passed (5)
   Start at  17:40:39
   Duration  96ms (transform 21ms, setup 0ms, import 28ms, tests 3ms, environment 0ms)

```

### AC5

```text

 Test Files  1 failed (1)
      Tests  1 failed | 4 passed (5)
   Start at  17:40:39
   Duration  92ms (transform 22ms, setup 0ms, import 28ms, tests 5ms, environment 0ms)

```

### empty

```text

 Test Files  1 failed (1)
      Tests  1 failed | 4 passed (5)
   Start at  17:40:40
   Duration  90ms (transform 21ms, setup 0ms, import 27ms, tests 4ms, environment 0ms)

```

### visual

```text

    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:941:3 › list 4 stream screen › AC5/AC6/AC7: one name-only header per paged month; whole-day net across page split; no account strip and account remains 
```

### filters-unlock

```text
    ────────────────────────────────────────────────────────────────────────────────────────────────

  2 failed
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:970:3 › list 4 stream screen › AC27/AC29: Miesiąc category link is bounded; arrows keep category and switch only the month 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:994:3 › list 4 stream screen › AC30/AC35: two closed banners belong under their headers; unlock sheet and action name banner month even while switcher names another 
```

### scope-refresh

```text
    ────────────────────────────────────────────────────────────────────────────────────────────────

  2 failed
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:970:3 › list 4 stream screen › AC27/AC29: Miesiąc category link is bounded; arrows keep category and switch only the month 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:1027:3 › list 4 stream screen › AC36 refresh: rewritten month keeps selection, picks, comment and every painted scroll position; genuine top stays top 
```

### unlock-db

```text
⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed (1)
   Start at  17:55:48
   Duration  1.05s (transform 78ms, setup 0ms, import 117ms, tests 868ms, environment 0ms)

```

## Cleanup

Vitest's unlock fixtures use `snapshotPublic`/restore and explicit invented-user removal. Each new
browser test restores the shared snapshot; browser global teardown resets the local DB even on
failure. After the last full Vitest run I explicitly ran `npm run db:reset` again to remove any
activity rows left by existing suites and return to the migration-only local environment.

```text
Applying migration 20261009100000_split_transactions.sql...
Applying migration 20261009110000_split_owner_write.sql...
Applying migration 20261009120000_split_pending_holds.sql...
Applying migration 20261014100000_list_search.sql...
Restarting containers...
Finished supabase db reset on branch main.
{"target":"local","version":"","message":"Reset local database."}
 transactions | connections | activity | closures | members 
--------------+-------------+----------+----------+---------
            0 |           0 |        0 |        0 |       0
(1 row)
```

`git diff --check` passes. The only repository changes are the tests and this report. No commit or
push was made.

Does this step meet its criteria, yes or no. No.
