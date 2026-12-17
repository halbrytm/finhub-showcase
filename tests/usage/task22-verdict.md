# Task 22 verification — approved usage events for #142/#143

Target: `628ebd6937cef4e69d07907d2b24421341a14218`, on `work/22-verify-events-142-143`.
Verifier: fresh Codex session. Only files under `tests/` changed. No implementation repairs.

Read: `AGENTS.md`, `.ai/resume.md`, `.ai/handoff.md`, `.ai/design/usage-events.md` §0 and §2,
`.ai/cloud/events-142-143.md`, the target diff and the relevant existing #142/#143 tests.
The catalogue contains 19 events after removing `tab_retap`, counted independently from §2.

## Criteria and evidence

The initial usage browser run passed 28/29. Its one setup error (an assumed initial scroll of zero) was corrected by establishing that precondition, preserving the same failing assertion; both reload tests then passed. The unchanged cash/place-memory suite passed all 18 tests.

| Criterion | Verdict | Evidence |
|---|---|---|
| #142: `screen_viewed`, `via: tab_retap`, bucket from before scrolling/reloading | Satisfied | `events-142-143.test.ts`: `#142 pre-move scroll …` (0, 1, 200, 201, 600, 601; both screen-owned and direct movement); `#142 same-screen re-tap uses the route template …`. Browser `#142 re-tap scroll bucket …` plus rewritten follow/reload cases. |
| #142: separate `tab_retap` removed | Satisfied | `catalogue.test.ts`: exact 19-event list; `rejects unknown and prototype event names` now includes `tab_retap`; browser `expectRetap` rejects any old event. |
| #142: existing behaviour unchanged | Satisfied | Required unchanged `place-memory.spec.ts`, plus retained older-month follow/reload assertions in `usage-events.spec.ts`. |
| #143: `detail_action/action: cash_rename` on successful save | Satisfied | `#143 cash_rename …: waits for successful persistence, emits one action, never the name or row id`; refused, thrown, cancelled and invalid rename cases send none. |
| #143: `flow_ended` comment flag on `cash_new`/`cash_edit` | Not testable as written at the Unicode-blank boundary; other outcomes satisfied | `#143 cash_new saved: comment … gives with_comment=…`; `#143 cash_edit saved …`; `#143 partial save …`; refused/thrown save and pagehide/unmount cases. NBSP-only whitespace assertion fails (expected false, actual true). |
| §0: approved bucket labels and no financial content | Satisfied | Catalogue tests reject raw coordinates, non-boolean comment flags, private names/comments; actual intercepted bodies are audited in every usage browser test. |

## Whitespace finding

The test input `" \n\t\u00a0 "` is entirely Unicode whitespace. A successful add reports
`with_comment: true`, whereas the test's interpretation of “non-blank” expects false. The existing
comment path trims only ordinary spaces, tabs, CR and LF and stores NBSP as content; the telemetry
uses that existing comment-length rule. The task does not explicitly define Unicode blankness.
This is an ambiguity in the acceptance words, not evidence that the boolean disagrees with the
existing server comment path. The failing assertion is retained. An optional clarification was
requested; no expectation has been weakened to obtain a green run.

## Justified test changes

1. `tests/usage/contract.ts`: remove the retired event/navigation entry; add `via: tab_retap`, the four
   navigation scroll labels and `action: cash_rename` to the independent §0/§2 transcription.
2. `tests/usage/catalogue.test.ts`: 20 → 19 events; preserve action-property rejection for navigation
   except the now-approved navigation scroll property; explicitly reject the retired event; test
   all new accepted values and their invalid/private alternatives.
3. `tests/e2e/usage-events.spec.ts`: update the independent payload allowlist, the five existing
   re-tap expectations and the navigation audit while retaining their navigation/scroll assertions;
   strengthen the existing no-comment cash save assertion; add four phone scroll-bucket cases and
   one cash comment → rename → edit delivery happy path. The first older-stream run exposed a missing
   setup precondition: the stream aligns its first day below the pinned bar, so the revised test
   explicitly scrolls to zero and asserts that before tapping. The original zero-bucket assertion
   is unchanged; both reload tests passed afterwards. Its audit permits `scrolled_before` only
   on a navigation re-tap and requires the cash-flow boolean without allowing it on other flows.
4. `tests/usage/events-142-143.test.ts`: add client-callback tests with real validation and flow
   tracking, mocked server/network I/O and a minimal React hook runner. Covers success, pending,
   refusal, exception, cancellation, invalid input, partial save, abandonment and duplicate events.
   Direct callback assertions are Vitest; browser delivery, actual scroll and navigation stay e2e.
5. `tests/usage/mutate-events-142-143.ts`: reproducible mutation runner; copies allowlisted source
   and selected tests to a temporary directory and uses the existing dependencies. No bank,
   credentials, database or implementation files in the repository are touched.
6. This report.

## Adversarial cases

- Scroll boundaries 0/1/200/201/600/601, including a screen-owned re-tap that resets scroll before
  returning: correct pre-movement bucket in unit tests.
- In-flight navigation, a details screen, another tab and a modified click: no false re-tap event.
- Failed/thrown/cancelled/over-limit rename: no rename event; pending save sends none before success.
- Empty and ASCII-whitespace comments, a real invented comment, edit with an existing comment,
  abandoned typed comment, failed/thrown add, and partial save: flag follows the saved outcome.
- Partial save followed by another submit: no duplicate add or flow result. Repeated pagehide then
  unmount: only one abandonment.
- NBSP-only Unicode whitespace: failing assertion retained, as described above.
- Invalid flag types, raw scroll coordinates, unknown/retired events, private names/comments:
  dropped by sanitization.

## Mutations

Fourteen independent mutations were caught by baseline-passing tests on an external copy. The
pre-existing NBSP failure is subtracted when checking that a mutation caused a new failure; a
nonzero exit alone is never counted as a catch.

| Mutation | Catching tests |
|---|---|
| re-tap via changed to `tab` | pre-move scroll cases and same-screen route cases |
| scroll read after scroll/reload | nonzero pre-move scroll cases, both movement paths |
| scroll always zero | nonzero pre-move scroll cases |
| 200 boundary made exclusive | 200 boundary on both movement paths |
| catalogue drops re-tap scroll | approved enum/scroll acceptance tests |
| catalogue drops `cash_rename` | approved detail-action enum and rename sanitization tests |
| catalogue drops `with_comment` | cash flow flag sanitization test |
| comment flag always false | non-blank saved comment test |
| comment flag always true | empty/ASCII-blank and edit tests |
| partial save claims comment saved | partial-save/duplicate-save test |
| abandonment omits comment flag | failed/thrown saves and cash abandonment tests |
| saved flow drops extra properties | saved cash and partial-save tests |
| rename event sent after failed outcome | refused/thrown rename tests |
| rename event missing | successful rename test |

## Unrequested implementation work

None found in the six-file target diff: changes are confined to the event catalogue, emitters,
flow-property plumbing and catalogue documentation for the approved event shape.

## Commands, verbatim tails and cleanup

`npm run db:reset` ran before the suites and again after the final check. Each Playwright run also
uses the existing global teardown reset. The final local Postgres audit enumerated every public
table: only the migration seed rows remain (`manual_items`: 3; `pairing_settings`: 1). Auth users,
transactions, accounts, connections and activity log are empty. Cleanup was an explicit full reset,
not a rolled-back transaction. No production database or bank API was accessed.

The behaviour suite used `NEXT_PUBLIC_POSTHOG_KEY=` so its ordinary production build sent no
analytics. The usage build used only the invented key and intercepted `/ingest/**` traffic.

Typecheck passed. Lint passed with the existing unused `_raw` warning in
`tests/split-s2/figures.test.ts:156`. The final full check failed only the retained Unicode-blank
assertion: 3,126 passed, one failed, one skipped. No failing assertion was weakened or deleted.
The requested full usage browser command initially had one setup failure and 28 passes; after
establishing zero scroll explicitly, both affected reload cases passed in a focused recheck. The
other 27 browser cases were unchanged and had passed, including all four controlled scroll buckets
and the new comment/rename/edit happy path. The unchanged behaviour suite passed 18/18.


`npm run db:reset` — final reset, exit 0:

```text
Applying migration 20261014100000_list_search.sql...
Restarting containers...
Finished supabase db reset on branch work/22-verify-events-142-143.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

`npm run check` — final tree, exit 1:

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/usage/events-142-143.test.ts > #143 cash_new saved: comment " \n\t  " gives with_comment=false once, including after leaving
AssertionError: expected [ { flow: 'cash_new', …(3) } ] to deeply equal [ { flow: 'cash_new', …(3) } ]

- Expected
+ Received

  [
    {
      "duration_ms": 1,
      "flow": "cash_new",
      "outcome": "saved",
-     "with_comment": false,
+     "with_comment": true,
    },
  ]

 ❯ tests/usage/events-142-143.test.ts:137:26
    135|     await submit(view.tree);
    136|     await unmount();
    137|     expect(flowEvents()).toEqual([{ flow: "cash_new", outcome: "saved"…
       |                          ^
    138|     expect(h.add).toHaveBeenCalledOnce();
    139|     expect(JSON.stringify(h.track.mock.calls)).not.toContain("Invented…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 206 passed (207)
      Tests  1 failed | 3126 passed | 1 skipped (3128)
   Start at  00:44:40
   Duration  168.84s (transform 1.35s, setup 0ms, import 4.44s, tests 153.75s, environment 7ms)
```

`npx playwright test -c tests/e2e/usage.playwright.config.ts` — initial full run, exit 1 (test setup):

```text

  1) [webkit-iphone] › tests/e2e/usage-events.spec.ts:992:3 › #142 screen_viewed via tab_retap reload in older stream: top bucket, no action measures 

    Error: expect(received).toBe(expected) // Object.is equality

    Expected: "0"
    Received: "1-200"

      1011 |   expect(retaps).toHaveLength(1);
      1012 |   expect(own(retaps[0]!.properties)).toEqual({ screen, via: "tab_retap" });
    > 1013 |   expect(retaps[0]!.properties.scrolled_before).toBe(bucket);
           |                                                 ^
      1014 |   for (const key of ["ms_since_ready", "tap_zone"]) expect(retaps[0]!.properties).not.toHaveProperty(key);
      1015 | }
      1016 |
        at expectRetap (/Users/second/finhub/tests/e2e/usage-events.spec.ts:1013:49)
        at /Users/second/finhub/tests/e2e/usage-events.spec.ts:1002:5

    Error Context: test-results/usage-events--142-screen-v-60822-p-bucket-no-action-measures-webkit-iphone/error-context.md

    Error Context: test-results/usage-events--142-screen-v-60822-p-bucket-no-action-measures-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/usage-events--142-screen-v-60822-p-bucket-no-action-measures-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/usage-events--142-screen-v-60822-p-bucket-no-action-measures-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/usage-events.spec.ts:992:3 › #142 screen_viewed via tab_retap reload in older stream: top bucket, no action measures 
  28 passed (9.0m)
```

`npx playwright test -c tests/e2e/usage.playwright.config.ts --grep 'tab_retap reload in older'` — corrected zero-scroll setup, exit 0:

```text
  ✓  1 [webkit-iphone] › tests/e2e/usage-events.spec.ts:992:3 › #142 screen_viewed via tab_retap reload in older stream: top bucket, no action measures (13.0s)
  ✓  2 [webkit-iphone] › tests/e2e/usage-events.spec.ts:992:3 › #142 screen_viewed via tab_retap reload in older one-month: top bucket, no action measures (12.8s)

  2 passed (57.1s)
```

`NEXT_PUBLIC_POSTHOG_KEY= npx playwright test tests/e2e/place-memory.spec.ts tests/e2e/cash.spec.ts` — exit 0:

```text
  ✓  13 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older category sort reaches current month keeping filters, search and mode (483ms)
  ✓  14 [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:1 › T2 #142: Home re-tap reaches the top (299ms)
  ✓  15 [webkit-iphone] › tests/e2e/place-memory.spec.ts:155:1 › T2 #142: Miesiąc re-tap reaches the top but keeps the chosen past month (271ms)
  ✓  16 [webkit-iphone] › tests/e2e/place-memory.spec.ts:166:3 › T3/T4 #142: tab tap from another tab is a fresh visit at the top and current month (1.2s)
  ✓  17 [webkit-iphone] › tests/e2e/place-memory.spec.ts:166:3 › T3/T4 #142: tab tap from details is a fresh visit at the top and current month (1.2s)
  ✓  18 [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc starts that month without restoring its remembered place (769ms)

  18 passed (53.7s)
```

`node tests/usage/mutate-events-142-143.ts` — exit 0; verbatim summary lines:

```text
baseline: exit=1, passed=98, failed=1
retap-wrong-via: exit=1, passed=83, failed=16
retap-reads-after-move: exit=1, passed=88, failed=11
retap-always-zero: exit=1, passed=88, failed=11
scroll-boundary-200: exit=1, passed=96, failed=3
catalogue-drops-retap-scroll: exit=1, passed=96, failed=3
catalogue-drops-rename: exit=1, passed=96, failed=3
catalogue-drops-comment-flag: exit=1, passed=97, failed=2
comment-always-false: exit=1, passed=98, failed=1
comment-always-true: exit=1, passed=95, failed=4
partial-save-claims-comment: exit=1, passed=97, failed=2
abandon-omits-comment-flag: exit=1, passed=93, failed=6
saved-omits-properties: exit=1, passed=93, failed=6
rename-event-before-success: exit=1, passed=96, failed=3
rename-event-missing: exit=1, passed=96, failed=3
restored: exit=1, passed=98, failed=1
All 14 mutants caught. Artifacts: /var/folders/l_/s88cyjj926qdrzl000_hbqqr0000gp/T/finhub-task22-mutants-v7L223
```

Final local database audit (`docker exec -i … psql -v ON_ERROR_STOP=1`) — exit 0:

```text
NOTICE:  nonempty public.manual_items: 3 rows
NOTICE:  nonempty public.pairing_settings: 1 rows
DO
       table_name        | rows 
-------------------------+------
 auth.users              |    0
 public.transactions     |    0
 public.bank_connections |    0
 public.accounts         |    0
 public.activity_log     |    0
(5 rows)
```

The initial browser trace is preserved outside the repository at
`/tmp/finhub-task22-first-usage-failure/trace.zip`. Mutation artifacts are in the temporary directory
printed above. All tracked and untracked task changes are under `tests/`; implementation,
migrations, configuration and dependencies are unchanged.

The “non-blank” criterion remains **not testable as written** at the NBSP boundary: the strict
Unicode-whitespace assertion fails, while the established comment-trim interpretation agrees with
the implementation. This report does not silently choose a new whitespace policy or round that
ambiguity up to satisfied.

Does this step meet its criteria? **No.**
