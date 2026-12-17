# Budżet E2 (#133) — independent verification

## Verdict

**No.** The core item/form criteria pass, but two specified behaviours are missing and an existing route-coverage guard fails:

1. **B7 return confirmation is missing.** `frames-e3.html`, note **GfYNk**, says a new-item save pins immediately and returns to B5 **„z dymkiem”**. The production-build phone test saves, sees the pinned item on details, then fails because there is no confirmation alert. The absence of prescribed toast copy does not remove the requirement to show one. `form-route.tsx:26` navigates without carrying confirmation state.
2. **Offline saves are not queued/sent on reconnect (§4.10).** The phone test edits an existing item, goes offline, saves, observes the failure toast and preserved input, reconnects, and remains in the edit form after eight seconds without a second tap. The save handler only offers manual retry. `public/sw.js` has no fetch handler either; blocking service workers in the standard browser config does not hide a queue there.

3. **The existing route-catalogue regression test fails:** the three new item routes are absent from `usage/routes.ts`. `tests/usage/routes-buckets.test.ts` derives real app pages independently and detects all three omissions. This was acknowledged by the implementer, not silently waived here; the brief's catalogue-only `_shared` boundary means /cto must resolve the scope before fixing it.

No implementation files were changed or committed. Source reviewed: `de0e729..d6417c1`. Actual HEAD is `f9b16f1`, whose sole additional file is this task's pre-existing verifier brief (`.ai/review/budget-e2.md`); application source is identical to `d6417c1`.

## Per-criterion findings

Names below are the literal test names or their unique prefixes. Tests are selected by `npm test -- tests/budget-e2`.

| Criterion | Verdict | Evidence |
|---|---|---|
| AC29 | **satisfied** | `form.test.ts`: `AC29 refuses zero payment rows with the exact member-facing message`; `components.test.ts`: `AC29 real form blocks save…`; `database.test.ts`: `AC29 server exact refusal stores no item and creates no pin`. Exact Polish copy, blocked call/event, no partial write. |
| AC30 | **satisfied** | `AC30 refuses payments/refunds amount …`; `AC30 form … zero amount blocks save and marks the row`; `AC30 payment month sheet offers only Y; refund sheet offers Y and Y+1; picking returns exact offset`; `AC30 server rejects malformed schedule … without a partial item`. Includes zero, negative, blank, non-number, excessive decimals, months 0/13, offsets −1/2. |
| AC30c | **satisfied** | `AC30c switching to income saves no refunds; switching back preserves the original typed values`; `B4d switch away and back retains typed refund; income save omits it and reports zero refunds`; **real DB** `AC30c income with explicitly supplied refunds stores none in the database`. |
| AC36 | **satisfied** | `screen.test.ts`: `AC36 completion at the exact grosz boundary survives a pinned refund` — one grosz short vs exactly complete, then credits of 1, 10001 and 20000 grosze. Gross debits stay complete. |
| AC37 | **satisfied** | `AC37 wydatek/wplyw is overdue only before this month, not when complete` — month boundary, both kinds, completed-item precedence. |
| AC38 | **satisfied** | `AC38 refund overdue is independent of completion and respects year and exact boundaries` — simultaneous completion/overdue refund, exact payment of due refund, current-month refund not overdue. |
| AC39 | **satisfied** | `AC39 every pinned piece includes credits and excluded pieces, newest first; excluded is marked`; real DB `E2-c can pin an extra split piece, not the remainder or another part`; phone B3 expands four pinned rows including a split part. |
| Usage `budget_item_saved` | **satisfied** | `Usage exact six properties, count buckets and next-year flag; income reports zero refunds`; `Usage success month/plan_grid/pin_picker emits once, exact properties, disables repeat saving`; `Usage refusal invalid/save-failed/retry/no-payment emits nothing…`; refused-pin test emits once for the successful item save. No names, amounts or ids in own event properties. `plan_grid` is a component-host probe, not a claim E4 is built. |
| E2-a | **satisfied** | `entry.test.ts`: `E2-a every current and overdue row is a B3 link carrying month and a chevron`; production WebKit `budget E2-a/b B1 item and overdue chevrons open B3; add opens B4; month survives Back`. Both POZYCJE and ZALEGŁE exercised. |
| E2-b | **satisfied** | `E2-b add exists with a plan and zero items, absent in B2 and mixed-currency B1c`; the same phone flow opens B4 and returns to the selected month. |
| E2-c (prefill + pin) | **satisfied** | Production phone `budget E2-c picker opens prefilled B4, saves new item and returns to pinned details with confirmation` reaches details and the link `Przypięta do „Obóz Zosi”`; only its final confirmation assertion fails. Real DB `E2-c save and pin persists exactly one item and the intended piece`, plus extra split-piece case. |
| B7 note GfYNk return toast | **not satisfied** | Same phone test: expected a visible non-route-announcer alert; none exists. This is implementer reading 6, which directly contradicts the frame note. |
| §4.10 offline reconnect | **not satisfied** | `budget E2 offline form retains edits and sends queued save on reconnect without a second tap`: received URL still ends in `/edytuj`, not B3, after reconnect. |
| Existing usage route coverage | **not satisfied** | Unchanged `tests/usage/routes-buckets.test.ts`: `A3: route list covers exactly the real signed-in screens`, independently discovers all three missing templates. |
| AC59 / scope boundaries | **satisfied** | `AC59 app layout and shell are byte-identical to the task base`; `boundaries no migrations or shared domain code changed except the usage catalogue`. Verified against git, not the implementer report. |

## Additional requested checks

- Existing-id `saveItemAndPin` is refused before either update or pin; name remains unchanged. Real non-member, aal1 and anonymous sessions are refused by the **real** `requireMember` on the action and all three routes, with the expected redirect. No stubbed membership predicate.
- A refused pin leaves exactly one item and zero pins. The form calls its host with the refusal and stays busy, so a second press does not save again. The current host navigates to the picker without surfacing that error: a further UX concern (the claim that the picker then says this refusal is not established).
- Suggestions and deleted items return no B3 data. An extra split piece is pinned/listed independently from its remainder.
- A next-year refund is persisted/read as `year_offset=1`; B3 labels it with that year and destination plan.
- Ordinary unchanged edits preserve all logical schedule columns: month, amount in exact grosze, refund year offset, duplicate-month multiplicity. UUID identities are not compared: the already-built replacement RPC recreates schedule rows. The app's existing amount parser/formatter are reused.
- **Verifier probe error, not an implementation defect:** two exploratory assertions assumed `Number.MAX_SAFE_INTEGER` was a supported *individual* amount. It is not: the existing database row limit and cash parser both cap a row at **999999999999999** grosze. The real RPC refused the larger amount; there is no saved-row round-trip failure. The assertions are retained, explicitly annotated, under the contract's never-delete/never-weaken rule, and are excluded from product findings. They cause two of the full check's four failures; do **not** use them to change the implementation or increase its limit. The supported maximum has passing pure and real-DB save/load/unchanged-save assertions. The first interim statement suggesting a real editing defect was disproved by this DB probe.

## Frames and screenshots

Production build (`next build` + `next start`, Playwright's configured server), WebKit iPhone 15, 393×852 CSS px, `pl-PL`, `Europe/Warsaw`. All fixture values invented; no bank/API/owner files used. Nine E2 captures are in `/tmp/budget-e2-shots/`:

- `B3-wHHcY-item.png`
- `B4-q1M15k-new.png`
- `B4-q1M15k-edit.png`
- `B4b-b0YLy-no-payment.png`
- `B4c-sCW2n-payment.png`
- `B4c-sCW2n-refund.png`
- `B4d-TV4o9-income.png`
- `B1-pxP5T-budget-items-add-chevrons.png`
- `B7-JaSvO-new-item-button.png`

B7 is seeded as its earlier snapshot: unpinned Ryanair 800 zł, only Booking.com’s 1040 zł pinned, matching-category items first, sport/service categories and the next-plan suggestion. B4b has no payment or refund rows. Other frame content: Wakacje Chorwacja, Podróże i wakacje, 6000 zł planned, 2040 zł debits, 300/500 zł refund, four pins (Booking.com, Ryanair, refund, Decathlon split); Obóz Zosi 3200 zł and 1000 zł refund; income Premia roczna 5000 zł. Dates are anchored to today's Warsaw month rather than frozen November: this run is October 2026. B1's illustrative summary is computed from its detailed invented rows, not forced to the frame's arithmetically inconsistent summary (as the existing seed documents). Full-page shots can place the fixed tab bar across below-fold content; these are capture artefacts, not claims of an app-shell change.

Frame observations (apart from the missing B7 toast above):
- Reading 8 omits actual **in-frame** `Podpowiedz` nodes **S3w9e6** (B4c) and **zeST9** (B4d), distinct from the external notes jv64a/N2Cs8. B4c loses its explanatory sentence; B4d substitutes the shorter positive-amount/payment-year hint. Flagged for /pm-cpo: treating these as outside-frame notes does not match the HTML hierarchy. The allowed year choices and refund retention themselves work.
- B3's expanded frame vs initially folded list and newest-first order do not contradict its note (expandable list; frame says „tu rozwinięta”). No failure assigned to those readings.
- 16px amount inputs, full-screen form, retained tab bar and opacity/transform collapse follow the implementation brief's explicit constraints. No W5 panel was added.

## Tests changed and why

New `tests/budget-e2/{form,screen,components,database,entry,boundaries}.test.ts` cover validation, rendered state handlers, usage emission, real save/read/pin/auth paths, links and immutable-file boundaries. `mutate.mjs` runs only against /tmp source copies, with a passing unmutated baseline before each mutation.

Existing e2e specs extended (searched for existing budget flows first): `miesiac.spec.ts` for item/add navigation and offline reconnect; `details.spec.ts` for the picker→new form→pinned details happy path plus B7 confirmation; `screens.shots.spec.ts` for the requested captures. Shared invented frame fixture: `tests/e2e/_support/budget-item.ts`. No DB-state assertions were added to e2e; state/refusals/totals are Vitest.

Harness corrections, not implementation repairs: explicit route imports replaced an unsupported multi-level variable Vite import; the chevron assertion checks its actual SVG geometry instead of a non-existent DOM icon name; the Decathlon fixture changes the parent before adding its split, respecting SP013; selectors distinguish the toast from Next's route announcer and match the full pinned-link text. Initial logs are retained. No genuine failing product assertion was weakened/deleted.

## Mutations

All source mutations are outside the repository, under temporary directories removed afterwards. One for every numbered/named criterion, plus AC59:

| Criterion | Deliberate break | Detecting test |
|---|---|---|
| AC29 | Remove no-payment refusal | `AC29 refuses zero payment rows…` |
| AC30 | Offer next year for a payment too | `AC30 payment month sheet offers only Y…` |
| AC30c | Include refunds for income | `AC30c switching to income saves no refunds…` |
| AC36 | Render complete as planned | `AC36 completion at the exact grosz boundary…` |
| AC37 | Render overdue as in progress | Both `AC37 … is overdue…` |
| AC38 | Suppress overdue refund chip | `AC38 refund overdue is independent…` |
| AC39 | Drop the pinned-piece list | `AC39 every pinned piece includes credits…` |
| Usage | Omit successful-save event | All three `Usage success …` |
| E2-a | Replace B3 href with `/wrong` | `E2-a every current and overdue row…` |
| E2-b | Remove add link | `E2-b add exists with a plan and zero items…` |
| E2-c | Report pin success without pinning | Real DB `E2-c save and pin persists exactly one item…` |
| AC59 | Alter shell copy | `AC59 app layout and shell are byte-identical…` |

Every mutation was caught by an assertion, not an import/syntax failure. Verbatim results follow below.

## Unrequested work / limits

No unrelated feature work found in the 17-file implementation diff. Catalogue changes are the brief's allowed exception. Missing route names in `usage/routes.ts` mean the new screens report `other`; the existing independently-derived route-coverage test also fails. This is distinct from the specified `budget_item_saved` event, whose payload/emission tests pass. A fourth full-suite failure is the existing catalogue test's stale 28-event fixture: the newly approved E2 event correctly makes 29; the new direct sanitizer test validates it. Neither existing failing test was changed or weakened. W5 is correctly deferred.

No production, real bank, live credentials or forbidden export paths were accessed. Tests used only the local stack. DB suites restore snapshots and drop invented users; browser global teardown replays migrations. Final count of **every public table** and `auth.users` is appended below: all household/user data is empty; only the migrations’ three `manual_items` and one `pairing_settings` seed row remain. No dependency added. Files changed by this verification are under `tests/` only.

## Validation summary

`npm run check` completed: **4 failed, 5602 passed, 1 skipped** (328 files). Failure classification: two explicitly identified invalid over-range verifier probes; one stale legacy catalogue fixture (28 vs the approved 29 events); one genuine route-catalogue omission. Typecheck passed, lint had zero errors and two pre-existing warnings. All E1 Vitest tests passed. The final supported-input scoped run has **123 passed, 2 explicitly excluded invalid probes**; the full check ran before the final additional sanitizer/maximum-row probes and fixture refinements, which were checked separately. Final supported-input scoped tests, final typecheck/lint and browser rerun are recorded below; the scoped run explicitly excludes only the two unsupported-range exploratory probes, not a product failure. Full logs are retained beside this verdict.

## Verbatim command evidence

### `npm run check` — opening (verbatim)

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


> finhub@0.1.0 test
> vitest run


 RUN  v4.1.12 /path/to/finhub

```

### `npm run check` — tail (verbatim; full log: `check.log`)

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
 ❯ tests/usage/catalogue.test.ts (90 tests | 1 failed) 18ms
     × contains precisely the 28 events independently counted in §2 and „Added 2026-10-24” (19 + savings_chart, savings_position_opened, savings_action + #146 notifications_enable, notification_setting_changed, plus two E1 and two E3 budget events) 3ms
 ❯ tests/usage/routes-buckets.test.ts (8 tests | 1 failed) 5ms
   × A3: route list covers exactly the real signed-in screens 4ms
 ❯ tests/budget-e2/form.test.ts (33 tests | 1 failed) 4ms
   × money unchanged edit round-trips exactly 9007199254740991 grosze 2ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-e2/database.test.ts > money a server-accepted safe-integer amount remains editable unchanged through the form
AssertionError: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ tests/budget-e2/database.test.ts:74:136
     73| // Invalid exploratory assumption retained with its failing assertion;…
     74| it('money exploratory assumption that MAX_SAFE_INTEGER is server-accep…
     75|  const amount=9007199254740991;const saved=await saveItem({...itemInpu…
       |                             ^
     76|  const edit=(await loadItemForEdit(member.client,saved.itemId,new Date…
     77|  const evaluated=evaluateItemForm({...edit,payments:edit.payments.map(…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/4]⎯

 FAIL  tests/budget-e2/form.test.ts > money unchanged edit round-trips exactly 9007199254740991 grosze
AssertionError: expected undefined to be 9007199254740991 // Object.is equality

- Expected:
9007199254740991

+ Received:
undefined

 ❯ tests/budget-e2/form.test.ts:18:126
     16| // It is retained unchanged (and failing) under the verifier's no-dele…
     17| it.each([1,99,100,101,320001,100002,99999999999999,9007199254740991])(…
     18|  const s=state();s.payments[0]!.text=formatAmountInput(amount);expect(…
       |                                                                                                                              ^
     19| });
     20| it('Usage exact six properties, count buckets and next-year flag; inco…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/4]⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > contains precisely the 28 events independently counted in §2 and „Added 2026-10-24” (19 + savings_chart, savings_position_opened, savings_action + #146 notifications_enable, notification_setting_changed, plus two E1 and two E3 budget events)
AssertionError: expected [ Array(29) ] to have a length of 28 but got 29

- Expected
+ Received

- 28
+ 29

 ❯ tests/usage/catalogue.test.ts:8:33


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/4]⎯

 FAIL  tests/usage/routes-buckets.test.ts > A3: route list covers exactly the real signed-in screens
AssertionError: expected [ '/', '/miesiac', …(20) ] to deeply equal [ '/', '/miesiac', …(23) ]

- Expected
+ Received

@@ -1,12 +1,9 @@
  [
    "/",
    "/miesiac",
    "/miesiac/budzet",
-   "/miesiac/budzet/pozycja/[id]",
-   "/miesiac/budzet/pozycja/[id]/edytuj",
-   "/miesiac/budzet/pozycja/nowa",
    "/oszczednosci",
    "/oszczednosci/[id]",
    "/transakcje",
    "/transakcje/[id]",
    "/transakcje/[id]/edytuj",

 ❯ tests/usage/routes-buckets.test.ts:14:39


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/4]⎯


 Test Files  4 failed | 324 passed (328)
      Tests  4 failed | 5602 passed | 1 skipped (5607)
   Start at  15:45:27
   Duration  488.42s (transform 2.30s, setup 0ms, import 7.88s, tests 460.29s, environment 12ms)
```

### `node tests/budget-e2/mutate.mjs` — assertion output

```text
AC59: CAUGHT
 FAIL  tests/budget-e2/boundaries.test.ts > AC59 app layout and shell are byte-identical to the task base
AssertionError: expected '/* mutation */ import type { ReactNod…' to be 'import type { ReactNode } from "react…' // Object.is equality
AC29: CAUGHT
 FAIL  tests/budget-e2/form.test.ts > AC29 refuses zero payment rows with the exact member-facing message
AssertionError: expected { name: 'Invented camp', …(4) } to be null
AC30: CAUGHT
 FAIL  tests/budget-e2/components.test.ts > AC30 payment month sheet offers only Y; refund sheet offers Y and Y+1; picking returns exact offset
AssertionError: expected [ { …(10) }, { …(10) }, …(22) ] to have a length of 12 but got 24
AC30c: CAUGHT
 FAIL  tests/budget-e2/form.test.ts > AC30c switching to income saves no refunds; switching back preserves the original typed values
AssertionError: expected [ { month: 1, …(2) } ] to deeply equal []
AC36: CAUGHT
 FAIL  tests/budget-e2/screen.test.ts > AC36 completion at the exact grosz boundary survives a pinned refund
AssertionError: expected [ 'planowana', 'zwrot zaległy' ] to include 'zrealizowana'
AC37: CAUGHT
 FAIL  tests/budget-e2/screen.test.ts > AC37 wydatek is overdue only before this month, not when complete
AssertionError: expected [ 'w trakcie', 'zwrot zaległy' ] to include 'zaległa'
 FAIL  tests/budget-e2/screen.test.ts > AC37 wplyw is overdue only before this month, not when complete
AssertionError: expected [ 'w trakcie' ] to include 'zaległa'
AC38: CAUGHT
 FAIL  tests/budget-e2/screen.test.ts > AC38 refund overdue is independent of completion and respects year and exact boundaries
AssertionError: expected [ 'zrealizowana' ] to deeply equal [ 'zrealizowana', 'zwrot zaległy' ]
AC39: CAUGHT
 FAIL  tests/budget-e2/screen.test.ts > AC39 every pinned piece includes credits and excluded pieces, newest first; excluded is marked
AssertionError: expected [] to deeply equal [ 'refund', 'paid' ]
Usage: CAUGHT
 FAIL  tests/budget-e2/components.test.ts > Usage success month emits once, exact properties, disables repeat saving
AssertionError: expected [] to deeply equal [ [ 'budget_item_saved', …(2) ] ]
 FAIL  tests/budget-e2/components.test.ts > Usage success plan_grid emits once, exact properties, disables repeat saving
AssertionError: expected [] to deeply equal [ [ 'budget_item_saved', …(2) ] ]
 FAIL  tests/budget-e2/components.test.ts > Usage success pin_picker emits once, exact properties, disables repeat saving
AssertionError: expected [] to deeply equal [ [ 'budget_item_saved', …(2) ] ]
E2-a: CAUGHT
 FAIL  tests/budget-e2/entry.test.ts > E2-a every current and overdue row is a B3 link carrying month and a chevron
AssertionError: expected '<main class="flex flex-col gap-[18px]…' to match /href="\/miesiac\/budzet\/pozy…/miesiac\
E2-b: CAUGHT
 FAIL  tests/budget-e2/entry.test.ts > E2-b add exists with a plan and zero items, absent in B2 and mixed-currency B1c
AssertionError: expected false to be true // Object.is equality
E2-c: CAUGHT
 FAIL  tests/budget-e2/database.test.ts > E2-c save and pin persists exactly one item and the intended piece
AssertionError: expected [] to deeply equal [ { …(3) } ]
Mutations caught: 12/12
```

### `npm test -- tests/budget-e2 tests/budget-e1 -t '^(?!.*(9007199254740991|MAX_SAFE_INTEGER)).*$'`

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/budget-e2 tests/budget-e1 -t ^(?!.*(9007199254740991|MAX_SAFE_INTEGER)).*$


 RUN  v4.1.12 /path/to/finhub


 Test Files  13 passed (13)
      Tests  123 passed | 2 skipped (125)
   Start at  15:54:21
   Duration  5.65s (transform 246ms, setup 0ms, import 382ms, tests 4.53s, environment 0ms)
```

### Final `npm run typecheck`

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

### Final `npm run lint`

```text

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/push-p4/decide.test.ts
  311:21  warning  '_closed' is assigned a value but never used  @typescript-eslint/no-unused-vars

/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 2 problems (0 errors, 2 warnings)
```

### `FINHUB_SHOT_DIR=/tmp/budget-e2-shots npx playwright test tests/e2e/miesiac.spec.ts tests/e2e/details.spec.ts tests/e2e/screens.shots.spec.ts --grep 'budget E2|budget-e1'` — tail

```text
[WebServer] (node:54143) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:54141) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:54139) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:54140) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:54149) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:54174) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)

Running 9 tests using 1 worker

(node:54233) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✘  1 [webkit-iphone] › tests/e2e/details.spec.ts:528:1 › budget E2-c picker opens prefilled B4, saves new item and returns to pinned details with confirmation (6.3s)
(node:54246) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  2 [webkit-iphone] › tests/e2e/miesiac.spec.ts:420:2 › budget-e1 phone navigation › R1 remembered cookie keeps a historical month in both directions; tab highlight, sheet focus and Drobne (1.3s)
  ✓  3 [webkit-iphone] › tests/e2e/miesiac.spec.ts:436:2 › budget-e1 phone navigation › R1 switch to Przepływ from a FUTURE budget month opens the current month (638ms)
  ✓  4 [webkit-iphone] › tests/e2e/miesiac.spec.ts:442:2 › budget-e1 phone navigation › §4.10 B2 create stays on the shown month, now draft (615ms)
{"scenario":"budget-e1-local-production-build","samples":[135,122,106,141,140,146,139,125,125,143],"medianMs":137,"method":"Playwright click start to summary visible plus two animation frames, WebKit, local DB"}
  ✓  5 [webkit-iphone] › tests/e2e/miesiac.spec.ts:453:1 › budget-e1 local diagnostic: ten switch opens to painted figures (not the production AC56 gate) (3.0s)
  ✓  6 [webkit-iphone] › tests/e2e/miesiac.spec.ts:463:1 › budget E2-a/b B1 item and overdue chevrons open B3; add opens B4; month survives Back (1.3s)
  ✘  7 [webkit-iphone] › tests/e2e/miesiac.spec.ts:474:1 › budget E2 offline form retains edits and sends queued save on reconnect without a second tap (8.5s)
(node:54278) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  8 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:614:1 › budget-e1 B1 approved/current, draft, B1b, B1c, B2, B9, over-plan and expanded Drobne (3.8s)
  ✓  9 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:664:1 › budget E2 fidelity B3 B4 B4b B4c B4d B1 B7 (2.8s)


  1) [webkit-iphone] › tests/e2e/details.spec.ts:528:1 › budget E2-c picker opens prefilled B4, saves new item and returns to pinned details with confirmation 

    Error: expect(locator).toBeVisible() failed

    Locator: locator('[role=alert]:not(#__next-route-announcer__)')
    Expected: visible
    Timeout: 5000ms
    Error: element(s) not found

    Call log:
      - Expect "toBeVisible" locator('[role=alert]:not(#__next-route-announcer__)') with timeout 5000ms
      - waiting for locator('[role=alert]:not(#__next-route-announcer__)')


      534 |  await page.getByRole('button',{name:'Zapisz',exact:true}).click();await expect(page).toHaveURL(new RegExp(`/transakcje/${f.pickerTx}(\\?|$)`));await expect(page.getByRole('link',{name:'Przypięta do „Obóz Zosi”',exact:true})).toBeVisible();
      535 |  // B7's note GfYNk explicitly requires the return to details "z dymkiem".
    > 536 |  await expect(page.locator('[role=alert]:not(#__next-route-announcer__)')).toBeVisible();
          |                                                                            ^
      537 | });
      538 |
        at /path/to/finhub/tests/e2e/details.spec.ts:536:76

    Error Context: test-results/details-budget-E2-c-picker-6fe6a-d-details-with-confirmation-webkit-iphone/error-context.md

    Error Context: test-results/details-budget-E2-c-picker-6fe6a-d-details-with-confirmation-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/details-budget-E2-c-picker-6fe6a-d-details-with-confirmation-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/details-budget-E2-c-picker-6fe6a-d-details-with-confirmation-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2) [webkit-iphone] › tests/e2e/miesiac.spec.ts:474:1 › budget E2 offline form retains edits and sends queued save on reconnect without a second tap 

    Error: expect(page).toHaveURL(expected) failed

    Expected pattern: /\/miesiac\/budzet\/pozycja\/e54a5194-29ff-4ef0-81de-67c62cc89c0a\?miesiac=2026-10/
    Received string:  "http://localhost:3100/miesiac/budzet/pozycja/e54a5194-29ff-4ef0-81de-67c62cc89c0a/edytuj?miesiac=2026-10"
    Timeout: 8000ms

    Call log:
      - Expect "toHaveURL" with timeout 8000ms
        20 × locator resolved to <html lang="pl" data-hydrated="1">…</html>
           - unexpected value "http://localhost:3100/miesiac/budzet/pozycja/e54a5194-29ff-4ef0-81de-67c62cc89c0a/edytuj?miesiac=2026-10"


      478 |   await context.setOffline(true);await page.getByRole('button',{name:'Zapisz',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'Nie zapisano — sprawdź połączenie'})).toBeVisible();await expect(page.getByLabel('NAZWA',{exact:true})).toHaveValue('Invented queued journey');
      479 |   await context.setOffline(false);
    > 480 |   await expect(page).toHaveURL(new RegExp(`/miesiac/budzet/pozycja/${f.id}\\?miesiac=${f.current}`),{timeout:8000});
          |                      ^
      481 |  }finally{await context.setOffline(false);}
      482 | });
      483 |
        at /path/to/finhub/tests/e2e/miesiac.spec.ts:480:22

    Error Context: test-results/miesiac-budget-E2-offline--f76e1-onnect-without-a-second-tap-webkit-iphone/error-context.md

    Error Context: test-results/miesiac-budget-E2-offline--f76e1-onnect-without-a-second-tap-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/miesiac-budget-E2-offline--f76e1-onnect-without-a-second-tap-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/miesiac-budget-E2-offline--f76e1-onnect-without-a-second-tap-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2 failed
    [webkit-iphone] › tests/e2e/details.spec.ts:528:1 › budget E2-c picker opens prefilled B4, saves new item and returns to pinned details with confirmation 
    [webkit-iphone] › tests/e2e/miesiac.spec.ts:474:1 › budget E2 offline form retains edits and sends queued save on reconnect without a second tap 
  7 passed (1.0m)
```

### Final frame-content refinement: `FINHUB_SHOT_DIR=/tmp/budget-e2-shots npx playwright test tests/e2e/screens.shots.spec.ts --grep 'budget E2 fidelity'` — tail

```text
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)

Running 1 test using 1 worker

(node:54699) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  1 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:664:1 › budget E2 fidelity B3 B4 B4b B4c B4d B1 B7 (3.1s)

  1 passed (35.2s)
```

### Cleanup method

Each real-DB Vitest file restores its public-schema snapshot and deletes its invented users. Each browser run’s global teardown calls `npm run db:reset` (migration replay), including the final screenshot-only rerun. The read-only confirmation below used `docker exec -i supabase_db_FinHubClaude psql -U postgres -d postgres -v ON_ERROR_STOP=1`; a PL/pgSQL loop counts every `pg_tables` entry under `public`, plus a separate `auth.users` count. The positive migration seed counts demonstrate that the empty-table probe actually enumerated tables.

### Final database counts (verbatim)

```text
 table_name | rows 
------------+------
 auth.users |    0
(1 row)

NOTICE:  account_uploads: 0 rows
NOTICE:  accounts: 0 rows
NOTICE:  activity_log: 0 rows
NOTICE:  backups: 0 rows
NOTICE:  balances: 0 rows
NOTICE:  bank_connections: 0 rows
NOTICE:  banner_dismissals: 0 rows
NOTICE:  budget_approve_requests: 0 rows
NOTICE:  budget_baseline: 0 rows
NOTICE:  budget_category_sides: 0 rows
NOTICE:  budget_drobne_members: 0 rows
NOTICE:  budget_item_payments: 0 rows
NOTICE:  budget_item_refunds: 0 rows
NOTICE:  budget_items: 0 rows
NOTICE:  budget_line_months: 0 rows
NOTICE:  budget_lines: 0 rows
NOTICE:  budget_one_offs: 0 rows
NOTICE:  budget_pins: 0 rows
NOTICE:  budget_plans: 0 rows
NOTICE:  categories: 0 rows
NOTICE:  closed_months: 0 rows
NOTICE:  connection_accesses: 0 rows
NOTICE:  household_members: 0 rows
NOTICE:  manual_balances: 0 rows
NOTICE:  manual_items: 3 rows
NOTICE:  member_profiles: 0 rows
NOTICE:  member_seen: 0 rows
NOTICE:  merchant_categories: 0 rows
NOTICE:  merchant_settings: 0 rows
NOTICE:  notification_sent: 0 rows
NOTICE:  notification_settings: 0 rows
NOTICE:  pairing_settings: 1 rows
NOTICE:  push_subscriptions: 0 rows
NOTICE:  raw_payloads: 0 rows
NOTICE:  split_save_requests: 0 rows
NOTICE:  sync_runs: 0 rows
NOTICE:  transaction_cleared: 0 rows
NOTICE:  transaction_comments: 0 rows
NOTICE:  transaction_pair_breaks: 0 rows
NOTICE:  transaction_pair_members: 0 rows
NOTICE:  transaction_pairs: 0 rows
NOTICE:  transaction_split_parts: 0 rows
NOTICE:  transactions: 0 rows
DO
```

Does this step meet its criteria?
**No.**
