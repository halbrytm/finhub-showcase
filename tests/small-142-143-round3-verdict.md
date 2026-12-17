# Verification — #142 / #143, round 3

Branch `small-142-143`, HEAD `c69d99a233850c41d119179f8869801dd73b4660`.
Baseline: local `main`, `21a1890db93ac5ba221cab13478f430c0636a66d`.
Only one existing test was rewritten; no implementation was changed.

## Acceptance source and justified change

Read `AGENTS.md`, the three briefs and round-2 reports, then independently read issues
[#142](https://github.com/halbrytm/finhub/issues/142) and
[#143](https://github.com/halbrytm/finhub/issues/143), including comments, using `gh issue view`.
The latest #142 comment explicitly confirms the round-3 interpretation: a fresh tab visit
forgets scroll position, not the month selected on Miesiąc. Earlier issue-body wording is superseded.

**Authorised rewrite, not an implementation fix:**
`tests/e2e/place-memory.spec.ts:188`, now named
`T3 #142 adversarial: entering Transakcje from a past Miesiąc starts that month without restoring its remembered place`.
Replaced current-month/`scrollY=0` assertions with selected-month/start-of-month assertions.
A month can have newer rows loaded above it, so its start is measured in the viewport:
its heading immediately below the pinned bar, its newest fixture in view, and the previously
remembered row out of view. The URL must still name the selected month.

The setup now genuinely remembers a scrolled position in that month by opening details,
then navigates through the tab bar to Miesiąc and selects the past month with its visible
previous-month button. No document navigation clears memory along that route.
The initial setup attempt incorrectly assumed the details-to-Miesiąc link itself carried the
past month; it timed out at `/miesiac`. Selecting the past month through the UI corrected that
setup, without relaxing any final assertion. Other tests, especially Back restoration, are unchanged.
All dates for the rewritten test derive from today's Warsaw date.

## Per-criterion verdict

| Criterion | Verdict | Fresh evidence |
| --- | --- | --- |
| T1 | satisfied | `T1/T5 #142: re-tap after paging older months…`, plus four `T1/T5 #142 reload: older <mode>…` cases (stream, one-month, amount sort, category sort), all twice. |
| T2 | satisfied | Home reaches top; Miesiąc reaches top while keeping its selected past month; both twice. |
| T3 | satisfied | Rewritten past-Miesiąc case passes twice on this branch and twice on main. `T3/T4 #142: tab tap from another tab…` still reaches current month/top, twice. |
| T4 / Back | satisfied | `T3/T4 #142: tab tap from details…` passes twice; both Transakcje Back variants and Home's Back-link restoration pass twice, unchanged. |
| T5 | satisfied | Held rows/no reload, retained search/filter assertions and four reload modes all pass twice, including repeated re-tap. |
| `tab_retap` | satisfied | Five browser payload cases pass; catalogue/contract tests are included in `npm run check`. |
| G1 | satisfied | Unchanged `G1/G2/G4 #143: create with optional comment…` browser case twice; `tests/cash/rename-comment.test.ts` covers bank-id refusal, either member and access-control boundaries. |
| G2 | satisfied | Same server suite covers shared comment/author/time, optional/blank input, ordinary compensation/retry and truthful `savedWithoutComment`; browser partial-save warning/duplicate guard passes twice. |
| G3 | satisfied | `G1/G3: either member can rename only the name; the log records the editing member and current time`, plus blank-rename log cases, in the full Vitest run. |
| G4 / label | satisfied | Empty/whitespace/NBSP rename to null/fallback in Vitest; browser blank-save/reload and exact optional-comment label assertions pass twice. |

## Main comparison

Exported tracked application/test/config/migration files from `main` into
`/private/tmp/finhub-142-r3-main`, excluding the forbidden data paths. Copied in the rewritten
place-memory spec. Reused an existing dependency installation only after comparing its entire
lockfile with main's: identical. Thus baseline uses main's actual Next **16.3.8**, whereas this
branch uses **16.4.3**; it is not main source running with this branch's newer Next.
No dependency was added or installed. External `.env.local` contains only the local API URL and
local publishable key, never printed. The external configuration uses `next build --webpack`
(to allow the external dependency symlink), then `next start`; normal branch runs use the
unchanged standard production-build configuration. Both use phone WebKit, Polish locale and Warsaw time.

Main command, from the external directory:
`npx playwright test -c tests/e2e/round3.playwright.config.ts tests/e2e/place-memory.spec.ts --grep 'T3 #142 adversarial' --repeat-each=2`.

```text
Running 2 tests using 1 worker

(node:76465) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  1 [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc starts that month without restoring its remembered place (1.2s)
(node:76478) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  2 [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc starts that month without restoring its remembered place (985ms)

  2 passed (44.1s)
```

## Branch: rest of round-2 browser suite — exit 0

`npx playwright test tests/e2e/place-memory.spec.ts tests/e2e/cash.spec.ts --repeat-each=2`

Verbatim output from the test listing onward (build warnings omitted):

```text
Running 36 tests using 1 worker

(node:76730) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   1 [webkit-iphone] › tests/e2e/cash.spec.ts:32:1 › AC29/AC30/§4.3: an invalid entry names its fields and saves nothing; add, edit, a cancelled and a confirmed delete each update the cash row and the filtered totals (4.2s)
  ✓   2 [webkit-iphone] › tests/e2e/cash.spec.ts:93:1 › #82 §4.3/AC23/§4.6: no add in the list's header; at 390 pt the title and switcher share a row; the entry sits in RĘCZNIE above Aktualizacja salda; its fields in order, the amount focused (788ms)
  ✓   3 [webkit-iphone] › tests/e2e/cash.spec.ts:121:1 › #82/§4.4: an edited date keeps the source list; on the details a cash entry has no bank lines, its comment opens in place with author and time, and the menu's Edytuj and Usuń use their own returns (2.7s)
  ✓   4 [webkit-iphone] › tests/e2e/cash.spec.ts:169:1 › G1/G2/G4 #143: create with optional comment, see its author/time in details, rename in place and cancel; bank details have no rename (1.8s)
  ✓   5 [webkit-iphone] › tests/e2e/cash.spec.ts:220:1 › G2 #143 partial-save outcome: the member sees the warning and cannot submit a duplicate (708ms)
  ✓   6 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then back link — same rows held, same place (2.1s)
  ✓   7 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then browser Back — same rows held, same place (2.0s)
  ✓   8 [webkit-iphone] › tests/e2e/place-memory.spec.ts:79:1 › Home: scrolled down, details, then the back link — same place (1.7s)
  ✓   9 [webkit-iphone] › tests/e2e/place-memory.spec.ts:97:1 › T1/T5 #142: re-tap after paging older months reaches current month without losing search or filters (729ms)
  ✓  10 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older stream reaches current month keeping filters, search and mode (549ms)
  ✓  11 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older one-month reaches current month keeping filters, search and mode (514ms)
  ✓  12 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older amount sort reaches current month keeping filters, search and mode (513ms)
  ✓  13 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older category sort reaches current month keeping filters, search and mode (513ms)
  ✓  14 [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:1 › T2 #142: Home re-tap reaches the top (315ms)
  ✓  15 [webkit-iphone] › tests/e2e/place-memory.spec.ts:155:1 › T2 #142: Miesiąc re-tap reaches the top but keeps the chosen past month (300ms)
  ✓  16 [webkit-iphone] › tests/e2e/place-memory.spec.ts:166:3 › T3/T4 #142: tab tap from another tab is a fresh visit at the top and current month (1.2s)
  ✓  17 [webkit-iphone] › tests/e2e/place-memory.spec.ts:166:3 › T3/T4 #142: tab tap from details is a fresh visit at the top and current month (1.2s)
  ✓  18 [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc starts that month without restoring its remembered place (718ms)
(node:76767) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  19 [webkit-iphone] › tests/e2e/cash.spec.ts:32:1 › AC29/AC30/§4.3: an invalid entry names its fields and saves nothing; add, edit, a cancelled and a confirmed delete each update the cash row and the filtered totals (4.1s)
  ✓  20 [webkit-iphone] › tests/e2e/cash.spec.ts:93:1 › #82 §4.3/AC23/§4.6: no add in the list's header; at 390 pt the title and switcher share a row; the entry sits in RĘCZNIE above Aktualizacja salda; its fields in order, the amount focused (928ms)
  ✓  21 [webkit-iphone] › tests/e2e/cash.spec.ts:121:1 › #82/§4.4: an edited date keeps the source list; on the details a cash entry has no bank lines, its comment opens in place with author and time, and the menu's Edytuj and Usuń use their own returns (2.8s)
  ✓  22 [webkit-iphone] › tests/e2e/cash.spec.ts:169:1 › G1/G2/G4 #143: create with optional comment, see its author/time in details, rename in place and cancel; bank details have no rename (1.6s)
  ✓  23 [webkit-iphone] › tests/e2e/cash.spec.ts:220:1 › G2 #143 partial-save outcome: the member sees the warning and cannot submit a duplicate (549ms)
  ✓  24 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then back link — same rows held, same place (2.1s)
  ✓  25 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then browser Back — same rows held, same place (2.0s)
  ✓  26 [webkit-iphone] › tests/e2e/place-memory.spec.ts:79:1 › Home: scrolled down, details, then the back link — same place (1.8s)
  ✓  27 [webkit-iphone] › tests/e2e/place-memory.spec.ts:97:1 › T1/T5 #142: re-tap after paging older months reaches current month without losing search or filters (738ms)
  ✓  28 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older stream reaches current month keeping filters, search and mode (549ms)
  ✓  29 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older one-month reaches current month keeping filters, search and mode (506ms)
  ✓  30 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older amount sort reaches current month keeping filters, search and mode (514ms)
  ✓  31 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older category sort reaches current month keeping filters, search and mode (514ms)
  ✓  32 [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:1 › T2 #142: Home re-tap reaches the top (320ms)
  ✓  33 [webkit-iphone] › tests/e2e/place-memory.spec.ts:155:1 › T2 #142: Miesiąc re-tap reaches the top but keeps the chosen past month (288ms)
  ✓  34 [webkit-iphone] › tests/e2e/place-memory.spec.ts:166:3 › T3/T4 #142: tab tap from another tab is a fresh visit at the top and current month (1.2s)
  ✓  35 [webkit-iphone] › tests/e2e/place-memory.spec.ts:166:3 › T3/T4 #142: tab tap from details is a fresh visit at the top and current month (1.2s)
  ✓  36 [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc starts that month without restoring its remembered place (730ms)

  36 passed (1.3m)
```

## Event suite — exit 0

`npx playwright test -c tests/e2e/usage.playwright.config.ts --grep tab_retap`

Invented PostHog key; requests intercepted by the existing spec, not sent to PostHog.
Verbatim output from the test listing onward:

```text
Running 5 tests using 1 worker

(node:77032) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  1 [webkit-iphone] › tests/e2e/usage-events.spec.ts:928:1 › T1 #142 tab_retap: older-month follow then re-tap reaches the top, sends only screen, not screen_viewed (12.9s)
  ✓  2 [webkit-iphone] › tests/e2e/usage-events.spec.ts:967:3 › #142 tab_retap payload on Home: exactly screen, no extra screen_viewed or action measures (12.7s)
  ✓  3 [webkit-iphone] › tests/e2e/usage-events.spec.ts:967:3 › #142 tab_retap payload on Miesiąc: exactly screen, no extra screen_viewed or action measures (12.6s)
  ✓  4 [webkit-iphone] › tests/e2e/usage-events.spec.ts:982:3 › #142 tab_retap reload payload in older stream: exactly screen, no action measures (12.7s)
  ✓  5 [webkit-iphone] › tests/e2e/usage-events.spec.ts:982:3 › #142 tab_retap reload payload in older one-month: exactly screen, no action measures (12.7s)

  5 passed (1.6m)
```

## Adversarial cases and mutations

- A real remembered position within the selected past month must not replace its fresh opening anchor.
- Back restoration remains independently required; its unchanged tests pass.
- Absent current rows/newer fetch refused, one-month mode and both nonchronological sorts still pass.
- Existing server tests retain bank-id tampering, outsider/aal1 access, Unicode length, blank input,
  duplicate rename, compensation/retry and membership-revoked-mid-save coverage. No server-state
  assertion was moved to e2e.

Two independent mutations were applied only to the external main application copy, with the same
rewritten T3 test. Each was built and run separately. The original source was restored after each;
its final tab-bar/provider blob hashes match `main`. No repository implementation was edited.
The seven old round-2 mutations were not rerun or counted as fresh evidence.

| Mutation | Result |
| --- | --- |
| `NavigationProvider.openTab`: replace `forgetReturn()` with `noteReturn(href)`, incorrectly restoring a remembered position on tab entry | Caught, exit 1: month heading is 1094.25 px away from its required opening anchor. |
| TabBar: discard the month only for the Transakcje link | Caught, exit 1: expected selected `2026-09`, received absent month parameter (current-month default). |

Both commands, from the external directory:
`npx playwright test -c tests/e2e/round3.playwright.config.ts tests/e2e/place-memory.spec.ts --grep 'T3 #142 adversarial'`.

Verbatim failure excerpts:

```text
  1) [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc starts that month without restoring its remembered place 

    Error: expect(received).toBeLessThanOrEqual(expected)

    Expected: <= 2
    Received:    1094.25

    Call Log:
    - Timeout 5000ms exceeded while waiting on the predicate

      212 |     const bar = await page.locator("[data-pinned-bar]").boundingBox();
      213 |     return top === undefined || bar === null ? Infinity : Math.abs(top - (bar.y + bar.height));
    > 214 |   }).toBeLessThanOrEqual(2);
          |      ^
      215 |   await expect(row(page, labels[75]!)).toBeInViewport();
      216 |   await expect(row(page, before.label!)).not.toBeInViewport();
      217 | });
        at /private/tmp/finhub-142-r3-main/tests/e2e/place-memory.spec.ts:214:6
```

```text
  1) [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc starts that month without restoring its remembered place 

    Error: expect(received).toBe(expected) // Object.is equality

    Expected: "2026-09"
    Received: null

    Call Log:
    - Timeout 5000ms exceeded while waiting on the predicate

      204 |   await tabBar(page).getByRole("link", { name: "Transakcje" }).click();
      205 |   await page.waitForURL(/\/transakcje(\?|$)/);
    > 206 |   await expect.poll(() => new URL(page.url()).searchParams.get("miesiac")).toBe(month);
          |                                                                            ^
      207 |   // The start of M is a visual anchor, not scrollY=0: newer rows can be loaded above it.
      208 |   // M's heading must sit immediately below the pinned bar, followed by M's newest fixture
      209 |   // (day 27, generated above), rather than the row remembered partway through the month.
        at /private/tmp/finhub-142-r3-main/tests/e2e/place-memory.spec.ts:206:76
```

## First `npm run check` — exit 1, not discarded

Typecheck passed. Lint has the existing `_raw` unused-variable warning at
`tests/split-s2/figures.test.ts:156`, no errors. The only failing test was the unchanged
`tests/speed-114/outputs.test.ts:221`: its before-close fixture unexpectedly appeared in the
changed-after-close result. All #142/#143 tests passed in this run.

Verbatim failing assertion and summary:

```text
⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/speed-114/outputs.test.ts > #114 AC1 — manual histories and independent expected figures > changed/gap filters cannot leak new ids from broader cleared lookups or share clears across members
AssertionError: expected [ …(3) ] to deeply equal [ …(2) ]

- Expected
+ Received

  [
    "e84c7a9a-a286-4781-a6f1-444756b5df0b",
    "b25d91b8-a28c-485a-a620-f496aa68f266",
+   "4ca5f710-312a-48d0-8ffb-1dcc11713d26",
  ]

 ❯ tests/speed-114/outputs.test.ts:221:48
    219|     await sql`insert into public.transaction_cleared (user_id, transac…
    220|     const filtered = await loadMonth(previous, { changedAfterClose: tr…
    221|     expect(filtered.rows.map((row) => row.id)).toEqual([cleared, kept]…
       |                                                ^
    222|     expect(filtered.newIds).toEqual([kept]);
    223|     expect(filtered.newIds).not.toContain(outside);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 205 passed (206)
      Tests  1 failed | 3091 passed | 1 skipped (3093)
   Start at  22:56:18
   Duration  178.52s (transform 1.20s, setup 0ms, import 4.63s, tests 160.96s, environment 8ms)
```

### Independent investigation of that unrelated failure

No diff from main exists in `tests/speed-114/outputs.test.ts`,
`src/lib/transakcje/data.ts` or `src/lib/month-lock/changes.ts`.
The fixture helper explicitly writes `inserted_at = new Date()` (host clock), while
`closed_at` uses the database clock; the application correctly compares `inserted_at > closed_at`.
A direct 20-query clock probe found the database already behind the host's pre-request timestamp
in 19/20 samples (last five offsets: -0.601, -1.409, -1.240, -1.026, -0.640 ms).

The unchanged assertion passed in isolation on this branch and on main. Those green runs do not
refute the original red. A diagnostic-only external main copy recorded the ordinary fixture before
closure, then an explicit +10 ms fixture-clock lead reproduced the same three-rows-versus-two
failure on main. No implementation or repository test was changed for this investigation.
The original failure's exact timestamps were not captured, so attribution to clock skew is an
inference supported by that reproduction, not a recovered measurement of the first failure.

Verbatim external-main diagnostic without clock injection (exit 0):

```text
CLOCK_BOUNDARY_DIAGNOSTIC [{"outside_minus_close_ms":"-1.987000","outside_qualifies_as_inserted_after_close":false,"outside_in_filtered_rows":false}]
 Test Files  1 passed (1)
      Tests  1 passed | 8 skipped (9)
```

Verbatim clock-injection diagnostic and failure (exit 1):

```text
CLOCK_BOUNDARY_DIAGNOSTIC [{"outside_minus_close_ms":"7.698000","outside_qualifies_as_inserted_after_close":true,"outside_in_filtered_rows":true}]
```

```text
⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/speed-114/outputs.test.ts > #114 AC1 — manual histories and independent expected figures > changed/gap filters cannot leak new ids from broader cleared lookups or share clears across members
AssertionError: expected [ …(3) ] to deeply equal [ …(2) ]

- Expected
+ Received

  [
    "9e5d5a68-4405-4680-b0c3-963ac35174ee",
    "ad46f548-c55c-4e96-9099-c3e862a97303",
+   "c20bb549-e840-4b50-a352-d9b72c722876",
  ]

 ❯ tests/speed-114/outputs.test.ts:227:48
    225|       from public.transactions t cross join public.closed_months c
    226|       where t.id = ${outside} and c.month = ${`${previous}-01`}`) + "\…
    227|     expect(filtered.rows.map((row) => row.id)).toEqual([cleared, kept]…
       |                                                ^
    228|     expect(filtered.newIds).toEqual([kept]);
    229|     expect(filtered.newIds).not.toContain(outside);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 8 skipped (9)
   Start at  23:01:27
   Duration  1.47s (transform 135ms, setup 0ms, import 185ms, tests 1.22s, environment 0ms)
```

## Final `npm run check` — exit 0

After the independent boundary investigation, reset the local database and ran the entire
unchanged suite again: `npm run db:reset && npm run check`.
No test was weakened, skipped additionally, removed or repaired to obtain this result.
The inherited #114 clock-boundary risk remains a finding; the green run does not erase the
first failure or claim to fix it. Typecheck passes; lint has only the same existing warning.

Verbatim final 18 lines of `/private/tmp/142-r3-check-final.log`:

```text
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  206 passed (206)
      Tests  3092 passed | 1 skipped (3093)
   Start at  23:02:14
   Duration  185.07s (transform 1.50s, setup 0ms, import 5.04s, tests 166.85s, environment 8ms)

```

## Unrequested work / findings

- No new feature, dependency, schema, configuration or implementation change in this round.
- Existing branch differences from local main also include the separately briefed #139 Next
  upgrade/month-follow fix (`e69cc9e`, `.ai/work/09-next-16-4-follow.md`). Those are inherited,
  not additions for #142/#143 and not silently included as newly verified scope here.
- Existing #114 fixture mixes host and database clocks at a close boundary, as documented above.
  Its source is deliberately untouched; stabilising that fixture is outside this one-test brief.

## Cleanup and final state

Cleanup is explicit, not a rolled-back suite-wide transaction: browser teardown resets the local
database; server tests restore public snapshots and delete invented auth users. After the final
check, ran `npm run db:reset` once more (exit 0), then independently counted all public tables and
`auth.users` through `docker exec -i supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1 -U postgres -d postgres`.
Only the two migrations' seed sets remain. No household data, auth user or e2e snapshot remains.

Verbatim final database check:

```text
NOTICE:  Nonempty migration seed table: manual_items = 3
NOTICE:  Nonempty migration seed table: pairing_settings = 1
NOTICE:  Checked 28 public tables; every non-seed table is empty; auth.users is empty; no e2e_snapshot remains
DO
      table_name      | count 
----------------------+-------
 transactions         |     0
 transaction_comments |     0
 activity_log         |     0
 bank_connections     |     0
 household_members    |     0
 auth.users           |     0
(6 rows)

```

Final changed paths: `tests/e2e/place-memory.spec.ts` and this report only.
`git diff --check` passes. No forbidden data/credential directory, bank API or production database
was accessed. No commit, push or deployment was made. Generated build output, standard ignored
throwaway test environment and external comparison/mutation copies are operational artefacts,
not repository implementation edits.

Does this step meet its criteria? **Yes.**
