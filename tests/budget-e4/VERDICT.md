# E4 #135 — verifier verdict

Verified implementation `47b11e5` against base `de0e729`, on `verify/budget-e4`, 2026-10-28.
The actual checkout is `95e2b57`: after `47b11e5` only the verifier brief and W1d frame/note
were committed. Application/config/domain implementation is unchanged from `47b11e5`; the current
W1d note (including its explicit 2026-10-28 rulings) is part of this verification's stated frame input.
Read AGENTS.md, the named spec sections and product-log entry, W1/W1c/W1d and their HTML notes,
B1/B2 entry frames, the usage contract, and the implementation diff. Only `tests/` changed; no commit,
production command, real financial record, bank API, or private credential directory was used.

## Findings

1. **Reconnect is not exactly once.** Two `online` notifications before the next render enqueue the
   same waiting operation twice. The second send executes after the first resolves. Retained failing
   test: `interactions.test.ts` → `offline reconnect sends each queued edit once even if online fires
   again while the send is pending`: expected one action call, received two. This is a precisely
   bounded event-handler reproduction, not a claim that every ordinary reconnect duplicates a write.
   `plan-grid.tsx:260–290` marks status through React state but has no synchronous per-operation
   in-flight guard; both callbacks can use the same waiting-operation closure.
2. **Negative monthly net uses inflow green instead of ink.** W1d note `eSQOl` explicitly says
   “ujemne netto atramentem z minusem”; `plan-grid.tsx:785–788` uses `text-accent` unconditionally.
   `frame-regressions.test.ts` → `W1d eSQOl: a negative monthly net is drawn in ink, not inflow green`
   fails with `text-accent` instead of `text-ink`.
3. **Inflow item points outwards.** The same note requires ↙, as B1. `plan-grid.tsx:1138–1139`
   draws `arrow-up-right` for both kinds. `W1d eSQOl: an inflow item uses the incoming southwest arrow,
   as B1` fails: expected `arrow-down-left`, received `arrow-up-right`. Visible in the W1d screenshot.
4. **Singular outside-plan copy is plural.** The note specifies “1 kategoria · nie liczy się w budżecie”.
   The group label always says “nie liczą się”. `W1d eSQOl singular outside-plan label says nie liczy się`
   fails. This is a visible copy deviation, not a financial-computation defect.

The last three findings are **not** treating the implementer's proposed readings as criteria: they
contradict the actual current frame note. The other proposed readings (alphabetical outside names,
retired categories excluded, hidden empty blocks, near-zero total styling) were not failed merely
because they were proposed readings. E5's panels, approval controls and suggestion buttons remain
explicitly deferred; an inert mixed cell is accepted for E4 as the brief directs.

## Per-criterion verdicts

Paths below are under `tests/budget-e4/`, unless `e2e/` is stated. Test names are unique prefixes
where abbreviated; the full names remain in the files and the execution output.

| Criterion | Verdict | Evidence |
|---|---|---|
| AC57: 12 side-by-side months, calendar-year line total | **satisfied** | `figures.test.ts`: `AC57/58 twelve calendar months…`; `e2e/plan-grid.spec.ts`: `AC57/58 wide twelve-month grid…` |
| AC58: monthly/cumulative net, no cumulative year total | **satisfied** | Independent arithmetic in `figures.test.ts`; `interactions.test.ts`: `AC58 rendered cumulative year is dash…`; browser footer test |
| AC57a: absolute net order, Drobne, ties, selected cell retained | **satisfied** | `figures.test.ts`: `AC57a absolute net order…`; `interactions.test.ts`: `AC57a committed row reorders…`; browser typed-cell selection/undo/redo |
| AC57b: whole drag, hand flags, one undo | **satisfied** | `interactions.test.ts`: line/refund drag cases, leftward/no-move case, item-payment case; `writes.test.ts`: `AC57b drag and undo restore amounts AND…`; real browser pointer/toast/undo |
| AC57e: mixed item balance, not editable in place | **satisfied** | `figures.test.ts`: `AC57e payment plus refund…`; `interactions.test.ts`: `item payment drag and undo…` asserts balance, both hover amounts, and no in-place handler; item-panel click explicitly deferred |
| AC57c: both net rows stay at bottom while rows remain | **satisfied** | `e2e/plan-grid.spec.ts`: `AC57c both net rows remain pinned with shadow until grid end`; measures both rows and the bottom coordinate, then checks shadow disappearance |
| AC57d: previous-year item's refund in Y | **satisfied** | `figures.test.ts`: `AC57d prior-year item shows only this-year refunds…`; excludes old payments, old refunds, suggestions and inflow items |
| AC59: forbidden shell files unchanged | **satisfied** | `figures.test.ts`: `AC59 forbidden shell paths are unchanged from base`; compares both complete files to `git show de0e729:<path>` |
| AC2 UI: draft edit survives reload | **satisfied** | Browser `AC57/58 wide twelve-month grid…`; real write/loader roundtrip in `writes.test.ts` |
| AC5 UI: approved current plan changes | **satisfied** | Same browser flow after real approval; `writes.test.ts`: `AC5 approved current plan changes, baseline stays immutable` |
| AC8 shown: grey, inert suggestions, no sums | **satisfied** | `figures.test.ts`: `AC8 suggestions affect no sums…`; interaction test forbids editing suggestions; browser suggestion double-click produces no editor; screenshots |
| Usage: one bucketed event per non-empty drag | **satisfied** | `interactions.test.ts`: both drag types assert exactly one event and `months: '2-5'`; unmoved handle asserts none; `tests/usage/catalogue.test.ts` validates buckets and rejects raw/private values |
| Hover highlights row and column | **satisfied** | Browser `pinned month header and hover row/column`: computed overlay on hovered cell, another cell in its row, and another in its column |
| 5-second toast; typed/drag undo; Ctrl/Cmd+Z and redo | **satisfied** | `interactions.test.ts`: typed-cell and drag histories, toast expiration at 5001 ms; real browser Control+Z/Control+Shift+Z and toast undo. Unit handler accepts both control and meta modifiers; no claim of physically testing a Mac keyboard |
| Lines, refund rows and item payments; not totals/suggestions | **satisfied** | Parameterised line/refund interactions, item payment drag/undo and non-editable cells; actual line pointer flow in browser |
| Sticky months header and names column | **satisfied** | Desktop header coordinate and phone label coordinate after scrolling; deliberately removed sticky positioning in a copy and observed both fail |
| W1c device memory, all members, storage failure | **satisfied** | `interactions.test.ts`: `W1c remembers Drobne expansion…`; browser reload and a throwing `Storage.setItem`; screenshot shows all seven reference-only members |
| Phone sideways scroll and numeric tap editor | **satisfied** | Phone browser test measures scroll and pinned label, then taps and asserts `inputmode=decimal`; unit `phone tap starts decimal numeric editor immediately…` |
| E4-a: B1/B2 Plan roku entry | **satisfied** | `entry.test.ts`: both draft/approved header links use the selected year; browser `E4-a B1 existing year link opens grid and Back returns to month` |
| E4-b: creation opens grid from Więcej/November card | **satisfied** | `entry.test.ts`: both real component callbacks, one confirmation, correct year; `e2e/wiecej.spec.ts`: actual local create-and-open flow. November-card navigation is unit-tested; its future calendar visibility is not simulated by changing the server clock |
| W1d: income block/total and collapsed names-only outside group | **not satisfied** | Grouping, figures, default collapse and empty cells pass (`AC58 rendered…`, `AC8 suggestions…`); incoming icon and singular copy violate `eSQOl`, retained failures above |
| App UndoToast, success status and failed Ponów | **satisfied** | `interactions.test.ts`: success role/status, retry, old failed callers without retry, old success Cofnij; browser success toast |
| Offline/failed save §4.10, reconnect once | **not satisfied** | Failed save preserves value/red underline/Ponów; ordinary reconnect passes. Duplicate online notification test above makes the same queued edit send twice |
| Action and route access; UsageMount; route catalogue | **satisfied** | `writes.test.ts`: real member/aal1/outsider/anonymous gates and no writes; `route.test.ts`: both guards precede reads and UsageMount is present; actual browser guards. `/plan/2027` deliberately reports `other`, checked and reported, not failed |
| Atomic write/undo, validation and refund propagation | **satisfied** | `writes.test.ts`: injected month-5 DB refusal rolls back all amounts and activity log; duplicate/oversized/malformed payloads, no-refund line refusal, half-up p/n, preserved manual refunds, Y+1's own n, restored flags |
| Same-entity concurrent interactions | **satisfied** | `interactions.test.ts`: `real persisted concurrency…` uses real actions' performers and local DB: two drags plus typing while first drag is held pending persist months 1–4 as **[101, 101, 101, 1700] grosze**; month 4 is last typed 17 zł |

No criterion was rounded up from “not testable”. Layout/gestures are browser tests; money, access
refusal, database state and atomicity are Vitest tests. The event-handler driver substitutes React
hooks and action I/O, not expectations; the real-database concurrency test and browser happy paths
cover the corresponding integration boundaries.

## Independent arithmetic and adversarial cases

- Re-derived W1: lines 36,000 + 28,800 + 9,600 + 9,000 + 7,200 + (4,800 − 3,840) = **91,560 zł**;
  kept item 1,600 gives expenses **93,160 zł**. Inflows 108,000 + 14,400 + 960 = **123,360 zł**;
  net **30,200 zł**. W1d bonus 5,000 gives net **35,200 zł**. None of these totals was taken on trust.
- The smaller Vitest fixture independently enumerates all twelve net and cumulative values, including
  next-year refunds excluded from this year's totals. A mixed 3,200/1,000 item displays −2,200.
- Absolute-order ties, a negative total, a larger Drobne, huge suggestions after counted items, source
  input order preservation, zero amounts, empty/no-move drag, left drag, refund-only/several-payment
  cells, and previous-year suggestions/inflows were exercised.
- Duplicate months, thirteen entries, non-UUID line, month 0/13, fractional/oversized minor values,
  non-boolean flags, empty/null payloads, unrefunded refunds and invalid/missing routes were refused.
- Forced database check refusal in the middle of a drag left every month and activity log unchanged.
- Refund 1003 × 50% became 502 grosze; manual 777 stayed; Y+1's first three refunds became
  [501, 999, 1001], preserving the hand-edited middle value. Setting refundEdited back to false
  recomputed the automatic value and restored the flag.
- Real aal1, outsider and anonymous action calls were refused before revalidation. Direct performer
  calls could not change stored rows. This is not a claim to have audited every existing RLS policy.
- One slow first drag, another drag, then typed month 4: final actual stored value 1700 grosze;
  first three months remain 101. Earlier calls never overtake later ones.
- Save refusal retains typed 123 zł with red mark and Ponów; retry succeeds. Offline 456 zł waits;
  an ordinary reconnect sends once. A same-render duplicate reconnect sends twice (finding 1).

## Tests changed and why

- New `tests/budget-e4/{figures,interactions,writes,entry,route,frame-regressions}.test.ts` and invented
  `fixtures.ts`: independent criterion and adversarial assertions; four real defects remain failing.
- New `tests/e2e/plan-grid.spec.ts`: first planning-screen spec (none existed); browser-only layout,
  scrolling, gestures, keyboard, navigation and a happy edit/reload path, plus opt-in screenshots.
- New `tests/e2e/_support/plan.ts`: W1/W1c/W1d's invented amounts, years computed from Warsaw today.
- Existing `tests/e2e/wiecej.spec.ts`: added creation's happy path to its existing screen spec;
  it restores the shared snapshot in `finally` and waits for the grid itself, with no DB assertion.
- Existing `tests/usage/{catalogue.test.ts,contract.ts}`: transcribed the explicitly requested
  `budget_grid_filled` into the independent exact event list and privacy/bucket tests. Count 28 → 29
  is the approved new event, not a relaxed count or removed assertion. The first full run exposed
  this stale pre-E4 expectation; all 93 catalogue tests then passed in the targeted run.
- `mutate.mjs` / `browser-mutate.mjs`: reproducible negative controls, operating on disposable copies
  under `/private/tmp/`, never on implementation files in the checkout.
- Harness setup corrections before final runs: looked up and corrected the approval RPC name and
  argument (`budget_approve`, `p_expected_discarded`), completed the Storage stub for TypeScript,
  made missing-node probes assertion failures, and waited for **each** undo/redo action response
  before reloading (otherwise the undo response could satisfy the redo wait). No acceptance
  expectation was weakened or failing implementation assertion deleted.
- Two disposable browser-copy launch attempts failed before tests (wrong copied working directory,
  then two Playwright installations via original setup imports). Corrected the copy's configuration;
  only the subsequent passing-copy baselines count as mutation evidence.

## Mutation evidence

Every semantic Vitest mutation had a passing selected baseline before its source was broken. Final
run: `/private/tmp/finhub-e4-mutations-1uU1NN/`; individual baseline/mutant logs retained there.
All 26 final source-copy mutations were caught by assertions. An initial run classified two
missing-node failures as generic errors; after making those probes explicit assertions, the final
run caught both. No mutation survived the final run.

Browser copy: `/private/tmp/finhub-e4-browser-mutation-pZnsnn/`. Original copied production build:
3 passed, 3 project-inapplicable skips. Broken footer/hover build: footer exceeded viewport
(1145.25 > 900) and hover overlay was `none`. Separate broken-header/name build: header −83 instead
of 0; sideways name column −560 instead of ≥0. Its phone and desktop assertions both failed.

| Criterion / safeguard | Mutation | Test that caught it |
|---|---|---|
| AC57 | Set year total to zero | `figures` / `AC57/58` |
| AC58 | Draw cumulative year total | `interactions` / `AC58 rendered` |
| AC57a | Ascending absolute order | `figures` / `AC57a` |
| AC57b | Write source month instead of covered months | `interactions` / `no moved handle` |
| AC57e | Allow editing mixed cells | `interactions` / `item payment drag` |
| AC57c | Remove bottom sticky | Browser `AC57c both net rows…` |
| AC57d | Omit previous-plan items | `figures` / `AC57d` |
| AC59 | Alter forbidden shell copy | `figures` / `AC59` |
| AC2 | Discard amount writes | `writes` / `AC57b drag and undo` |
| AC5 | Write month 5 instead of month 6 | `writes` / `AC5 approved` |
| AC8 | Count suggestions | `figures` / `AC8` |
| Usage | Remove fill event | `interactions` / `toast 5s` |
| Undo/redo | Undo forwards instead of backwards | `interactions` / `committed row` |
| Hover | Disable hover styles | Browser `pinned month header and hover…` |
| Sticky header/names | Remove top/left sticky | Desktop header and phone sideways tests |
| W1c | Forget saved expansion | `interactions` / `W1c remembers` |
| Phone editor | Use text keyboard | `interactions` / `phone tap` |
| E4-a | Link wrong year | `entry` / `E4-a` |
| E4-b | Open previous year after create | `entry` / both `E4-b` origins |
| W1d | Omit income block | `interactions` / `W1d outside` |
| Toast | Success uses alert instead of status | `interactions` / `toast backward` |
| Failed-save retry | Discard failed status | `interactions` / `failed save retains` |
| Offline | Send before reconnect | `interactions` / `offline writes` |
| Concurrency | Remove entity chain | `interactions` / `serialize two` |
| Validation | Permit duplicate months | `writes` / `untrusted malformed input` |
| Refund propagation | Drop Y+1 update | `writes` / `AC17–19` |
| Atomicity | Commit first month separately before failing batch | `writes` / `atomicity` |
| Route mounting | Remove UsageMount | `route` / `plan layout mounts` |
| Action membership | Remove action guard | `writes` / `access:` |

The three already-red W1d note assertions and already-red duplicate-reconnect assertion were not
claimed to have passing originals. The mutation table covers the corresponding group/ordinary
reconnect requirements separately; it does not “prove” the implementation passes those red cases.

## Screenshots and scope

Production build, Desktop Safari 1440×900 CSS px (2× PNG density), `pl-PL`, `Europe/Warsaw`;
phone is the configured iPhone 15. Invented frame data only; approved state is produced by the real
approval function, so it has a valid baseline and discarded suggestions. Drobne remains expanded
in the approved shot because the device remembers W1c, as required. Final W1d shot is scrolled to
actually show the income and expanded outside groups. Images were visually inspected.

- `/tmp/budget-e4-shots/W1-s4IVF-draft.png`
- `/tmp/budget-e4-shots/W1-approved.png`
- `/tmp/budget-e4-shots/W1-drag-toast.png`
- `/tmp/budget-e4-shots/W1c-Ji1bV-expanded.png`
- `/tmp/budget-e4-shots/W1d-YnrwE-expanded.png`
- `/tmp/budget-e4-shots/B1-pxP5T-plan-roku.png`
- `/tmp/budget-e4-shots/W1-phone-sideways.png`

Observed frame deviations are the three explicit note contradictions above. The final fidelity
retake also uses W1's literal Podróże item label. This is an item-only retired category without a
line in the invented fixture, a valid state that keeps the frame's abbreviated line block literal. No unrelated implementation work was found in the
reviewed diff. The `/plan/[rok]` catalogue omission is expressly reported, not failed. No dependency
or implementation/migration/config file was changed by this verification.

## Execution output

Full original logs are retained under `/tmp/budget-e4-*.log`. The following are verbatim
head/tail extracts from commands actually run, not reconstructed output.

### `npm run check` — final run, exit 1

Typecheck/lint head:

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

Final test tail:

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
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-e4/frame-regressions.test.ts > W1d eSQOl: a negative monthly net is drawn in ink, not inflow green
AssertionError: expected 'whitespace-nowrap text-[13.5px] font-…' to contain 'text-ink'

Expected: "text-ink"
Received: "whitespace-nowrap text-[13.5px] font-bold text-accent"

 ❯ tests/budget-e4/frame-regressions.test.ts:16:426


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/4]⎯

 FAIL  tests/budget-e4/frame-regressions.test.ts > W1d eSQOl: an inflow item uses the incoming southwest arrow, as B1
AssertionError: expected 'arrow-up-right' to be 'arrow-down-left' // Object.is equality

Expected: "arrow-down-left"
Received: "arrow-up-right"

 ❯ tests/budget-e4/frame-regressions.test.ts:17:504


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/4]⎯

 FAIL  tests/budget-e4/frame-regressions.test.ts > W1d eSQOl singular outside-plan label says nie liczy się
AssertionError: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ tests/budget-e4/frame-regressions.test.ts:18:262


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/4]⎯

 FAIL  tests/budget-e4/interactions.test.ts > offline reconnect sends each queued edit once even if online fires again while the send is pending
AssertionError: expected "vi.fn()" to be called 1 times, but got 2 times
 ❯ tests/budget-e4/interactions.test.ts:91:335


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/4]⎯


 Test Files  2 failed | 326 passed (328)
      Tests  4 failed | 5556 passed | 1 skipped (5561)
   Start at  16:45:57
   Duration  496.41s (transform 1.76s, setup 0ms, import 7.35s, tests 468.81s, environment 12ms)


npm run check exit: 1
```

### Focused production-browser run with requested screenshots

Command:
```sh
FINHUB_SHOT_DIR=/tmp/budget-e4-shots npx playwright test tests/e2e/plan-grid.spec.ts tests/e2e/wiecej.spec.ts -g 'AC57|pinned month|phone sideways|W1c expansion|E4-a|route guard|frame shots|budget-e4 E4-b'
```

Verbatim tail (project-inapplicable skips are intentional):

```text
(node:81944) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  -   1 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:17:1 › AC57/58 wide twelve-month grid; AC2 typed edit reloads; AC57a selection, keyboard undo/redo; AC5 approved edit
  -   2 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:24:1 › AC57b real pointer drag, success toast and one-click undo; mixed item inert and suggestions grey
  -   3 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:28:1 › pinned month header and hover row/column
  -   4 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:33:1 › AC57c both net rows remain pinned with shadow until grid end
  ✓   5 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:40:1 › phone sideways scroll keeps names visible and tap opens numeric editor (509ms)
  ✓   6 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:44:1 › W1c expansion survives reload; blocked storage does not break toggle (708ms)
  ✓   7 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:48:1 › E4-a B1 existing year link opens grid and Back returns to month (509ms)
  ✓   8 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:51:1 › route guard refuses outsider and aal1 member before grid data (793ms)
  -   9 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:54:1 › frame shots W1 draft/approved/drag, W1c and W1d, B1
  ✓  10 [webkit-iphone] › tests/e2e/wiecej.spec.ts:718:1 › budget-e4 E4-b: Więcej asks once, creates next year, opens its grid (1.1s)
(node:81969) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  11 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:17:1 › AC57/58 wide twelve-month grid; AC2 typed edit reloads; AC57a selection, keyboard undo/redo; AC5 approved edit (1.2s)
  ✓  12 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:24:1 › AC57b real pointer drag, success toast and one-click undo; mixed item inert and suggestions grey (609ms)
  ✓  13 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:28:1 › pinned month header and hover row/column (515ms)
  ✓  14 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:33:1 › AC57c both net rows remain pinned with shadow until grid end (586ms)
  -  15 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:40:1 › phone sideways scroll keeps names visible and tap opens numeric editor
  ✓  16 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:44:1 › W1c expansion survives reload; blocked storage does not break toggle (619ms)
  ✓  17 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:48:1 › E4-a B1 existing year link opens grid and Back returns to month (483ms)
  ✓  18 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:51:1 › route guard refuses outsider and aal1 member before grid data (796ms)
  ✓  19 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:54:1 › frame shots W1 draft/approved/drag, W1c and W1d, B1 (2.0s)

  6 skipped
  13 passed (44.0s)
```

### Final source-copy mutation output

```text
Copy: /private/tmp/finhub-e4-mutations-1uU1NN
CAUGHT AC57: year totals zero -> figures / AC57/58
CAUGHT AC58: cumulative year total drawn -> interactions / AC58 rendered
CAUGHT AC57a: ascending magnitude -> figures / AC57a
CAUGHT AC57b: drag writes source months instead of covered -> interactions / no moved handle
CAUGHT AC57e: mixed cell becomes editable -> interactions / item payment drag
CAUGHT AC57d: omit previous-year items -> figures / AC57d
CAUGHT AC59: edit forbidden shell -> figures / AC59
CAUGHT AC2: drop amount writes -> writes / AC57b drag and undo
CAUGHT AC5: drop sixth month write -> writes / AC5 approved
CAUGHT AC8: include suggestions in figures -> figures / AC8
CAUGHT Usage: omit fill event -> interactions / toast 5s
CAUGHT Undo: redo instead of undo -> interactions / committed row
CAUGHT Concurrency: remove entity chain -> interactions / serialize two
CAUGHT Offline: send before reconnect -> interactions / offline writes
CAUGHT Retry: discard failed mark -> interactions / failed save retains
CAUGHT E4-a: wrong selected-year link -> entry / E4-a
CAUGHT E4-b: creation opens wrong year -> entry / E4-b
CAUGHT W1d: omit income block -> interactions / W1d outside
CAUGHT Phone: wrong text keyboard -> interactions / phone tap
CAUGHT W1c: forget Drobne expansion -> interactions / W1c remembers
CAUGHT Toast: success has alert role -> interactions / toast backward
CAUGHT Validation: allow duplicate months -> writes / untrusted malformed input
CAUGHT Refunds: do not propagate Y+1 -> writes / AC17–19
CAUGHT Atomicity: commit first month separately then main write refuses -> writes / atomicity
CAUGHT Route: omit UsageMount -> route / plan layout mounts
CAUGHT Access: omit server action guard -> writes / access:
Copy and individual logs retained for audit; repository implementation untouched.
```

### `npx playwright test` — full suite, exit 1

All active E4 browser cases passed. An **existing** test outside the E4 flow failed at
`place-memory.spec.ts:197`: the month header was −15.25 px, expected below −300 px.
This is reported as an unresolved full-suite failure, not automatically labelled a flake or
attributed to E4. The subsequent isolated run passed; that does not erase this red run or
establish its cause. No assertion in that file was changed.

Verbatim full-suite tail:

```text
  ✓  260 [webkit-iphone] › tests/e2e/wiecej.spec.ts:587:3 › Powiadomienia › AC5c/AC2: the home-screen app with permission denied shows how to allow it in iOS Settings, and no button (583ms)
  ✓  261 [webkit-iphone] › tests/e2e/wiecej.spec.ts:597:3 › Powiadomienia › N1b/AC5: a stored subscription shows „Powiadomienia włączone na tym telefonie”; „Wyłącz na tym telefonie” deletes the row and unsubscribes, asking nothing (403ms)
  ✓  262 [webkit-iphone] › tests/e2e/wiecej.spec.ts:613:3 › Powiadomienia › AC5b: a browser subscription with no stored row (the sender deleted it) is not „on” (248ms)
  -  263 [webkit-iphone] › tests/e2e/wiecej.spec.ts:619:3 › Powiadomienia › AC1/AC2/AC3: permission not asked yet — „Włącz powiadomienia”; nothing asks on load or on return; the tap asks once, subscribes and stores this member's row
  -  264 [webkit-iphone] › tests/e2e/wiecej.spec.ts:638:3 › Powiadomienia › AC5b: permission granted, not subscribed — the button again; its tap subscribes with no new prompt
  -  265 [webkit-iphone] › tests/e2e/wiecej.spec.ts:652:3 › Powiadomienia › AC2/AC5c: a prompt answered „deny” stores nothing and shows the iOS Settings hint
  ✓  266 [webkit-iphone] › tests/e2e/wiecej.spec.ts:664:3 › Powiadomienia › no VAPID key: the button shows disabled with a not-available caption, and asks nothing (541ms)
  ✓  267 [webkit-iphone] › tests/e2e/wiecej.spec.ts:677:3 › Powiadomienia › §4.1 the member's kinds: a switch, the mode sheet and the threshold sheet show the change and keep it after a reload (950ms)
  ✓  268 [webkit-iphone] › tests/e2e/wiecej.spec.ts:718:1 › budget-e4 E4-b: Więcej asks once, creates next year, opens its grid (1.3s)
(node:99961) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  269 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:17:1 › AC57/58 wide twelve-month grid; AC2 typed edit reloads; AC57a selection, keyboard undo/redo; AC5 approved edit (1.4s)
  ✓  270 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:24:1 › AC57b real pointer drag, success toast and one-click undo; mixed item inert and suggestions grey (676ms)
  ✓  271 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:28:1 › pinned month header and hover row/column (547ms)
  ✓  272 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:33:1 › AC57c both net rows remain pinned with shadow until grid end (657ms)
  -  273 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:40:1 › phone sideways scroll keeps names visible and tap opens numeric editor
  ✓  274 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:44:1 › W1c expansion survives reload; blocked storage does not break toggle (760ms)
  ✓  275 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:48:1 › E4-a B1 existing year link opens grid and Back returns to month (599ms)
  ✓  276 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:51:1 › route guard refuses outsider and aal1 member before grid data (864ms)
  -  277 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:54:1 › frame shots W1 draft/approved/drag, W1c and W1d, B1


  1) [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc starts that month without restoring its remembered place 

    Error: expect(received).toBeLessThan(expected)

    Expected: < -300
    Received:   -15.25

    Call Log:
    - Timeout 5000ms exceeded while waiting on the predicate

      195 |   await expect.poll(() => new URL(page.url()).searchParams.get("miesiac")).toBe(month);
      196 |   const heading = page.locator(`[data-month-header="${month}"]`);
    > 197 |   await expect.poll(async () => (await heading.boundingBox())!.y).toBeLessThan(-300);
          |                                                                   ^
      198 |   const before = await anchor(page);
      199 |   await openDetailsOf(page, before.label!);
      200 |   await tabBar(page).getByRole("link", { name: "Miesiąc" }).click();
        at /path/to/finhub/tests/e2e/place-memory.spec.ts:197:67

    Error Context: test-results/place-memory-T3-142-advers-8213e-toring-its-remembered-place-webkit-iphone/error-context.md

    Error Context: test-results/place-memory-T3-142-advers-8213e-toring-its-remembered-place-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/place-memory-T3-142-advers-8213e-toring-its-remembered-place-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/place-memory-T3-142-advers-8213e-toring-its-remembered-place-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc starts that month without restoring its remembered place 
  57 skipped
  219 passed (7.4m)

Full e2e exit: 1
```

### Separate reproduction plus final fidelity retake

Same focused command as above, additionally selecting `tests/e2e/place-memory.spec.ts` and
`T3 #142 adversarial`. This run also validates the final screen-fixture label correction;
no implementation changed between any of these runs. Verbatim tail:

```text
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)

Running 20 tests using 1 worker

(node:328) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   1 [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc starts that month without restoring its remembered place (1.1s)
  -   2 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:17:1 › AC57/58 wide twelve-month grid; AC2 typed edit reloads; AC57a selection, keyboard undo/redo; AC5 approved edit
  -   3 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:24:1 › AC57b real pointer drag, success toast and one-click undo; mixed item inert and suggestions grey
  -   4 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:28:1 › pinned month header and hover row/column
  -   5 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:33:1 › AC57c both net rows remain pinned with shadow until grid end
  ✓   6 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:40:1 › phone sideways scroll keeps names visible and tap opens numeric editor (473ms)
  ✓   7 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:44:1 › W1c expansion survives reload; blocked storage does not break toggle (692ms)
  ✓   8 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:48:1 › E4-a B1 existing year link opens grid and Back returns to month (551ms)
  ✓   9 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:51:1 › route guard refuses outsider and aal1 member before grid data (777ms)
  -  10 [webkit-iphone] › tests/e2e/plan-grid.spec.ts:54:1 › frame shots W1 draft/approved/drag, W1c and W1d, B1
  ✓  11 [webkit-iphone] › tests/e2e/wiecej.spec.ts:718:1 › budget-e4 E4-b: Więcej asks once, creates next year, opens its grid (1.1s)
(node:356) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  12 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:17:1 › AC57/58 wide twelve-month grid; AC2 typed edit reloads; AC57a selection, keyboard undo/redo; AC5 approved edit (1.2s)
  ✓  13 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:24:1 › AC57b real pointer drag, success toast and one-click undo; mixed item inert and suggestions grey (627ms)
  ✓  14 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:28:1 › pinned month header and hover row/column (425ms)
  ✓  15 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:33:1 › AC57c both net rows remain pinned with shadow until grid end (557ms)
  -  16 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:40:1 › phone sideways scroll keeps names visible and tap opens numeric editor
  ✓  17 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:44:1 › W1c expansion survives reload; blocked storage does not break toggle (648ms)
  ✓  18 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:48:1 › E4-a B1 existing year link opens grid and Back returns to month (1.2s)
  ✓  19 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:51:1 › route guard refuses outsider and aal1 member before grid data (812ms)
  ✓  20 [webkit-desktop-planning] › tests/e2e/plan-grid.spec.ts:54:1 › frame shots W1 draft/approved/drag, W1c and W1d, B1 (2.1s)

  6 skipped
  14 passed (46.5s)
```

## Final state and cleanup

- Full `npm run check`: **exit 1**, 4 retained E4 failures; 5556 passed, 1 skipped. Typecheck passed;
  lint had only the two existing warnings shown above. Static validation was repeated after the
  final screen-fixture label change and passed with the same warnings.
- Full browser suite: **exit 1**, 219 passed, 57 skipped, 1 scroll-memory failure outside E4.
  Separate reproduction/final screenshots: **14 passed, 6 intentional project skips**.
- Vitest committed fixtures were restored using `snapshotPublic` in `finally`/afterAll and invented
  users were explicitly deleted. The injected check constraint was dropped in `finally`.
  Browser teardown then successfully ran the local migration reset. A final owner-read query used
  `docker exec supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1`; its real output was:

```text
    table_name     | count 
-------------------+-------
 budget_plans      |     0
 transactions      |     0
 bank_connections  |     0
 accounts          |     0
 raw_payloads      |     0
 household_members |     0
 activity_log      |     0
 auth.users        |     0
(8 rows)
```

Only tests are modified, `git diff --check` passed, and nothing was committed. No implementation
repair, dependency addition or production operation was performed. The mutation copies/logs and
requested screenshots remain in `/private/tmp/` for audit; they contain invented test data only.

Does this step meet its criteria?
**No.**
