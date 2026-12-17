# Independent verification: #116 / PR #273

Verified 2026-12-13 against `b93a9cc2` (`c8e2f7a6` plus the verification brief).
Read `AGENTS.md`, the implementation and verification briefs, product brief, current resume/handoff,
and the complete `git diff origin/main...HEAD`. The later owner's decision supersedes background-refresh
step 3 of the implementation brief. Only tests were changed. No stack, Docker, real bank, production,
credential directory, or real-data file was accessed. No dependency was added.

## Verdict

**Not ready for an independent Yes: browser evidence is missing.** No failing assertion against the
unmodified implementation was observed in the executable tests I could run. In particular, do not
interpret the potential C2 gaps below as reproduced browser failures. They need the added tests run.

| Criterion | Verdict | Evidence / exact remaining gap |
|---|---|---|
| C1 | **Not testable here** | Runtime-config test proves dynamic=300. Existing `client-cache.spec.ts` covers tab reuse; new `visited-screen-navigation.spec.ts` “a normal link reuses a visited screen…” covers link reuse without a background request. Neither browser suite could run here. |
| C2 | **Not testable here** | All 59 writing Server Actions execute the root-layout invalidation plus refresh in the success tests. Four other non-auth exports intentionally do not. Full app-tab behavior, especially the two render-time write paths below, needs browser execution. Added two cases in `details.spec.ts` and one in `home.spec.ts`; no result claimed. |
| C3 | **Satisfied** | `C2/C3 independent executable action inventory`: each of 63 non-auth exports executed with success, invalid/not-allowed domain outcomes, seven exceptional failure outcomes, and denied membership. Existing failure conditions match the base diff, including unconditional category-deactivation invalidation and partial saves. Local Sosna validation and partial item/pin failure tested separately. |
| C4 | **Not testable here** | Observer unit tests preserve reload/notification/back payloads and omit from_cache. New “Back and Forward reuse their entries…” checks browser traversal and reload network behavior, but was only collected. Existing notification UI tests remain to run in the analytics config. |
| C5 | **Not testable here** | Config is exactly 300 s, and observer expiry at 300000 ms is tested. Actual Next cache expiry is a browser concern: new link test advances the browser clock by 301000 ms and requires a fresh RSC request. Not executed. |
| C6 | **Satisfied** | Real observation callback executed at ready_ms 119/120/500 and age 299999/300000/300001, for tab and link. Fast first visits, different query addresses and busy observations checked. Back/reload/notification omit the property; old fields compared exactly. Actual sanitizer preserves both boolean values and rejects malformed types. Browser/relay wire confirmation remains part of the requested regression run. |
| C7 | **Satisfied** | Full source diff: only catalogue changed under supabase; no migrations, auth, RLS or money/domain implementation changed. Other source changes are the config, cache helper, action wrappers and navigation observer. Documentation and cache-related mock updates are within the brief's scope. |

“Tab” above means an app navigation tab in the current browser document. Invalidation does not broadcast
into another member's device/cache; that is the accepted 300 s exception, not C2 proof. The config comment
explicitly acknowledges the other-member/sync delay. HomeHeader still calls router.refresh on ↻,
visibilitychange to visible and persisted pageshow (`src/app/(app)/home/home-header.tsx:26,57`).
The existing Home refresh happy-path test also requires an externally seeded row to appear after ↻;
it has not been run here. No new generic/background refresh was added to the navigation observer.

## All write paths, not a sample

Searches run:

```sh
grep -rln '"use server"' src
git grep -nE '\.(insert|update|upsert|delete|rpc)\(|router.refresh\(|revalidatePath\(' -- src
find src/app -name route.ts -print0 | xargs -0 grep -nE 'export |import .*load|import .*read'
git grep -nE 'clearOnOpen|openApp\(' -- src
git grep -nE 'createBrowserClient|createClient|fetch\(' -- src/lib/supabase src/app src/components
git diff --name-only origin/main...HEAD -- supabase
```

Independent inventory: **68 exports / 15 Server Action files**, including 5 auth exports.
The executable test discovers all 63 non-auth exports / 14 files and tests each, not just call-text presence:

- Budget: createPlan, saveLineAmount, saveLineRefund, setLineRefundSettings, switchLineMode,
  setLineRefunded, moveDrobne, setCategorySide, saveItem, keepSuggestion, deleteItem, setItemRealised.
- Item compound write: saveItemAndPin (purge after successful item save, even if pin fails).
- Month: closeMonth, unlockMonth.
- Transactions: pickCategory, undoPick, pickCategoryBulk, markOwnTransfer, addCashEntry, editCashEntry,
  renameCashEntry, deleteCashEntry, saveComment, deleteComment, setExcluded, breakPair, linkPair, markSeen, undoSeen.
- Budget transaction writes: pinPiece, unpinPiece, flagPiece, unflagPiece, pinBulk, flagBulk.
- Split/comment: saveCzesci, savePartComment.
- Manual balances: addManualItem, saveManualBalance, editManualBalance, deleteManualBalance,
  restoreManualBalances, renameManualItem, archiveManualItem.
- Categories: addCategory, renameCategory, deactivateCategory, restoreCategory.
- Sosna: uploadSosnaFile.
- Merchant settings: setPairCategory, deletePair, setAlwaysAsk, setMixed, forgetMerchant.
- Notification setting: changeSetting.
- Planning: saveLineMonths, approvePlan.
- Banner: dismissBanner.
- Non-purging exports tested: readComment, hasSubscription, saveSubscription, deleteSubscription.
  Push state is device-derived in NotificationsScreen, not a server-rendered household/device list.
- Auth exports unchanged in diff: signIn, verifyCode, startEnrolment, verifyEnrolment, signOut.
  They remain excluded as the brief requires; authentication itself was not executed.

All extra failure invalidation rules are checked against **every** discovered non-auth action:
UNDO_AFTER_SPLIT (undoPick); savedWithoutComment (addCashEntry); CASH_GONE (three cash edits/deletes);
COMMENT_CHANGED (savePartComment); stale (manual edit/delete); changed (manual restore);
already-approved (approvePlan). Membership refusal never invalidates. deactivateCategory continues to
invalidate on all returned domain outcomes, but not a thrown membership refusal, exactly as before.

### Class requiring browser confirmation: render-time writes bypass action invalidation

Every hit from the render-write search:

1. `src/lib/seen/clear-on-open.ts:19–30`, called by `transakcje/[id]/page.tsx:53`:
   upserts transaction_cleared while rendering details. It has no invalidation. The existing
   `openedThisLoad` bridge (`category-drawer/provider.tsx:219–226,332,375,418–420`) hides the opened
   row on a remounted list, so **absence of a purge alone is not proof of stale highlighting**.
   New `details.spec.ts` “opening details from a warm list…” checks both warm tabs.
   However, the bridge does not change `HomeLists`' server-supplied earlierButton/earlier rows
   (`home/home-lists.tsx:82–110`): the added “clearing an earlier row…” test checks the cached
   earlier-count summary, not just the row paint. Potential C2 gap; not reproduced here.
2. `src/lib/seen/state.ts:28–31`, via `src/lib/home/data.ts:116`: open_app writes member_seen on
   Home render. The current function (`20261004200000_member_races.sql:17–65`) can advance baseline
   when a successful sync is later than the previous seen_at. No action purge accompanies that
   render. New `home.spec.ts` “Home's baseline write…” warms Transakcje first, renders Home, then
   returns by tab and requires the new-state to agree. Potential C2 gap; not reproduced here.

The first mechanism already has a guard elsewhere (openedThisLoad), so the new case attacks what that
guard does **not** cover: the cached summary. No other render-time database-write hit was found.
Seen swipe/undo use markSeen/undoSeen actions and are covered by the executable inventory.

Other routes/call sites checked:

- Seven transaction data handlers (bez-kategorii, kategorie, wszystkie, wiersze, gotowka/kategorie,
  zbiorcza, zbiorcza/budzet) call read loaders, including the two POST readers; no household write there.
- ingest is the unchanged analytics proxy, not a household write.
- brak-dostepu/wyloguj is unchanged non-member sign-out/cookie handling, excluded auth scope.
- Client router.refresh paths: Home foreground/↻; create-plan refusal plan-exists; budget-item screen.
  Their underlying successful writes go through the inventoried actions. No direct client household DB writer found.

## Existing test assessment

`actions-purge.test.ts` is useful inventory/config protection, but presence of call text proves neither
execution nor the correct condition. Its helper regex can even match the documentation comment after
the actual revalidatePath call is removed. The independent suite executes the helper and all wrappers,
so leaving the comment intact does not hide the refresh-only mutant.

`client-cache.spec.ts` covers tab reuse, absence of background RSC refresh, one action's cross-tab
invalidation, and Back. It does not cover ordinary-link expiry, Forward, or writes outside actions.
`usage-events.spec.ts` compares some payloads exactly but the requested **normal** Playwright command
skips it without a PostHog key. Use the existing dummy-key analytics config below, not production keys.

## Mutations and adversarial cases

`python3 tests/client-cache-116/mutate.py` makes temporary source copies outside the repository,
sets FINHUB_116_ROOT, runs real tests, requires assertion failure, and deletes each copy.
No implementation file in the repository was edited.

| Mutation | Caught by |
|---|---|
| Remove pickCategory's purge | pickCategory executable success assertion: received [] instead of root invalidation + refresh |
| Replace helper with refresh only, retaining the comment | partial item/pin test: received refresh only |
| Raise CACHED_BELOW_MS from 120 to 12000 | tab and link at ready_ms=500: true instead of false |
| Drop staleTimes | runtime-config assertion: missing dynamic=300 |

Adversarial executable cases all passed on original code: ordinary invalid/not-allowed outcomes;
membership rejection for every action; exceptional stale/concurrent/partial-save outcomes applied
across every action; failed pin after item save; empty/missing/oversized Sosna files; exact timing
and TTL boundaries; unseen address; same route with a different query; busy observation; exclusion
of reload/back/notification; malformed analytics boolean. Browser adversarial cases are collected,
not executed. Tests do not assert money totals or DB state through e2e.

## Commands /cto must run (sequentially, never alongside another DB test suite)

```sh
npm run check
# Normal keyless production build: includes all five new browser cases and the requested regressions.
env -u NEXT_PUBLIC_POSTHOG_KEY npx playwright test tests/e2e/client-cache.spec.ts tests/e2e/usage-events.spec.ts tests/e2e/home.spec.ts tests/e2e/transakcje.spec.ts tests/e2e/details.spec.ts tests/e2e/visited-screen-navigation.spec.ts
# Required: the preceding normal run skips analytics cases, so run the existing intercepted dummy-key config too.
npx playwright test -c tests/e2e/usage.playwright.config.ts
```

If the documented sync/deadline D5 flake appears, preserve its real failure and also run
`npm test -- tests/sync/deadline.test.ts` alone; an isolated green does not erase the first result.
Paste the complete outputs beside this verdict. Run `npm run db:stop` when all agent/test work has ended.
No DB command was run here. New e2e cases explicitly reset the local test snapshot in finally/afterEach;
normal global teardown also resets the suite DB. No real data is used. Unit tests use I/O doubles and
cannot modify a database. Browser setup/cleanup remains unexecuted here.

## Unrequested work and limitations

No unrelated implementation work found. Documentation additions and existing mock updates relate to
this feature. The implementation brief's obsolete background-refresh paragraph remains historical;
the verification brief and actual observer correctly override it. The helper's prose about refresh
is less precise than the installed Next 16.5 refresh.md (which distinguishes visited pages from
prefetched entries); both root invalidation and refresh are executed, so this is not a behavior finding.

I did not remeasure /cto's PostHog figures (52%, latency distributions): those underlying measurements
were not available in the brief, were not accessed, and are not used as verification evidence here.
The 68/63/59 counts above were independently derived from source and tests, not copied from /cto.
No Modern Web Guidance id applies: no UI implementation was written. No browser, build, database,
auth/session regression, network-level cache hit/expiry, or actual two-device behavior was executed.

## Verbatim command outputs

Direct Vitest invocation deliberately bypasses npm's pretest stack starter, as required by the sandbox brief.

### `./node_modules/.bin/vitest run tests/client-cache-116/independent.test.ts`

```text

 RUN  v5.1.2 /path/to/finhub-verify116


 Test Files  1 passed (1)
      Tests  81 passed (81)
   Start at  13:51:32
   Duration  1.68s (tests 77%, import 16%, transform 7%)

```

### `./node_modules/.bin/vitest run tests/client-cache-116 tests/usage/catalogue.test.ts`

```text

 RUN  v5.1.2 /path/to/finhub-verify116


 Test Files  3 passed (3)
      Tests  342 passed (342)
   Start at  13:55:47
   Duration  1.50s (tests 81%, import 16%, transform 3%)

```

### `./node_modules/.bin/vitest run tests/usage/client.test.ts tests/usage/scrub.test.ts tests/usage/relay.test.ts`

```text

 RUN  v5.1.2 /path/to/finhub-verify116


 Test Files  3 passed (3)
      Tests  23 passed (23)
   Start at  13:55:49
   Duration  357ms (import 42%, tests 40%, transform 15%, worker 2%)

```

### `npm run typecheck`

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

### `npm run lint`

```text

> finhub@0.1.0 lint
> eslint


/path/to/finhub-verify116/tests/push-p4/decide.test.ts
  314:21  warning  '_closed' is assigned a value but never used  @typescript-eslint/no-unused-vars

/path/to/finhub-verify116/tests/ship-check/pre-push.test.ts
  11:7  warning  'HOOK' is assigned a value but never used  @typescript-eslint/no-unused-vars

/path/to/finhub-verify116/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 3 problems (0 errors, 3 warnings)

```

### `./node_modules/.bin/playwright test tests/e2e/visited-screen-navigation.spec.ts tests/e2e/details.spec.ts tests/e2e/home.spec.ts --grep '#116|a normal link|Back and Forward' --list`

```text
Listing tests:
  [webkit-iphone] › details.spec.ts:1264:1 › #116: opening details from a warm list clears new on the other already-cached tab
  [webkit-iphone] › details.spec.ts:1288:1 › #116: clearing an earlier row via details also clears the cached Home earlier-count summary
  [webkit-iphone] › home.spec.ts:430:1 › #116: Home's baseline write cannot leave the already cached Transakcje tab with old new-state
  [webkit-iphone] › visited-screen-navigation.spec.ts:22:1 › a normal link reuses a visited screen without a background request, but fetches after five minutes
  [webkit-iphone] › visited-screen-navigation.spec.ts:43:1 › Back and Forward reuse their entries, while Reload still makes a document request
Total: 5 tests in 3 files
```

### `python3 tests/client-cache-116/mutate.py`

```text

=== remove-action-purge; exit 1 ===

 RUN  v5.1.2 /path/to/finhub-verify116

 ❯ tests/client-cache-116/independent.test.ts (81 tests | 1 failed | 79 skipped) 40ms
   ❯ C2/C3 independent executable action inventory (67)
     × app/(app)/transakcje/actions.ts#pickCategory: success, invalid/not-allowed, exceptional refusals 7ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/client-cache-116/independent.test.ts > C2/C3 independent executable action inventory > app/(app)/transakcje/actions.ts#pickCategory: success, invalid/not-allowed, exceptional refusals
AssertionError: pickCategory: {"ok":true,"itemId":"invented","kind":"added"}: expected [] to deeply equal [ …(2) ]

- Expected
+ Received

- [
-   [
-     "revalidatePath",
-     "/",
-     "layout",
-   ],
-   [
-     "refresh",
-   ],
- ]
+ []

 ❯ tests/client-cache-116/independent.test.ts:93:64
     91|         const exceptional = exceptions.some(([o, names]) => o === outc…
     92|         const purges = !noPurge.has(name) && (always.has(name) || outc…
     93|         expect(h.calls, `${name}: ${JSON.stringify(outcome)}`).toEqual…
       |                                                                ^
     94|       }
     95|       const denied = load(path, { ok: true }, true);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 1 passed | 79 skipped (81)
   Start at  13:53:18
   Duration  369ms (import 70%, tests 15%, transform 15%, worker 1%)



=== refresh-alone; exit 1 ===

 RUN  v5.1.2 /path/to/finhub-verify116

 ❯ tests/client-cache-116/independent.test.ts (81 tests | 1 failed | 80 skipped) 6ms
   ❯ C2/C3 independent executable action inventory (67)
     × partial item success purges even when pinning fails 5ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/client-cache-116/independent.test.ts > C2/C3 independent executable action inventory > partial item success purges even when pinning fails
AssertionError: expected [ [ 'refresh' ] ] to deeply equal [ …(2) ]

- Expected
+ Received

  [
    [
-     "revalidatePath",
-     "/",
-     "layout",
-   ],
-   [
      "refresh",
    ],
  ]

 ❯ tests/client-cache-116/independent.test.ts:103:21
    101|     const h = load('src/app/(app)/budzet/item-actions.ts', { ok: true,…
    102|     expect(await h.exports.saveItemAndPin!(input(''))).toEqual({ ok: t…
    103|     expect(h.calls).toEqual(PURGE);
       |                     ^
    104|   });
    105|   test('Sosna rejects empty, absent and oversized files without inval…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 80 skipped (81)
   Start at  13:53:19
   Duration  285ms (import 81%, transform 16%, tests 3%, worker 1%)



=== large-cache-threshold; exit 1 ===

 RUN  v5.1.2 /path/to/finhub-verify116

 ❯ tests/client-cache-116/independent.test.ts (81 tests | 2 failed | 79 skipped) 14ms
   ❯ C6 independent screen_viewed boundaries (14)
     × tab: address age 1000, ready 500 => false 10ms
     × link: address age 1000, ready 500 => false 4ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/client-cache-116/independent.test.ts > C6 independent screen_viewed boundaries > tab: address age 1000, ready 500 => false
AssertionError: expected Object{ screen: '/transakcje', …(5) } to deeply equal { screen: '/transakcje', …(5) }

- Expected
+ Received

@@ -1,7 +1,7 @@
  {
-   "from_cache": false,
+   "from_cache": true,
    "from_screen": "/wiecej",
    "glint_shown": false,
    "ready_ms": 500,
    "screen": "/transakcje",
    "via": "tab",

 ❯ tests/client-cache-116/independent.test.ts:167:19
    165|     h.time(1000 + age);
    166|     const props = h.navigate('/transakcje', 'miesiac=2026-01', via, re…
    167|     expect(props).toEqual({ screen: '/transakcje', from_screen: '/wiec…
       |                   ^
    168|     expect(sanitize('screen_viewed', props)).toEqual(props);
    169|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/client-cache-116/independent.test.ts > C6 independent screen_viewed boundaries > link: address age 1000, ready 500 => false
AssertionError: expected Object{ screen: '/transakcje', …(5) } to deeply equal { screen: '/transakcje', …(5) }

- Expected
+ Received

@@ -1,7 +1,7 @@
  {
-   "from_cache": false,
+   "from_cache": true,
    "from_screen": "/wiecej",
    "glint_shown": false,
    "ready_ms": 500,
    "screen": "/transakcje",
    "via": "link",

 ❯ tests/client-cache-116/independent.test.ts:167:19
    165|     h.time(1000 + age);
    166|     const props = h.navigate('/transakcje', 'miesiac=2026-01', via, re…
    167|     expect(props).toEqual({ screen: '/transakcje', from_screen: '/wiec…
       |                   ^
    168|     expect(sanitize('screen_viewed', props)).toEqual(props);
    169|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed (1)
      Tests  2 failed | 79 skipped (81)
   Start at  13:53:19
   Duration  300ms (import 78%, transform 16%, tests 6%, worker 1%)



=== drop-staleTimes; exit 1 ===

 RUN  v5.1.2 /path/to/finhub-verify116

 ❯ tests/client-cache-116/independent.test.ts (81 tests | 1 failed | 80 skipped) 5ms
   ❯ C2/C3 independent executable action inventory (67)
     × the runtime config retains the upload limit and sets exactly five minutes 4ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/client-cache-116/independent.test.ts > C2/C3 independent executable action inventory > the runtime config retains the upload limit and sets exactly five minutes
AssertionError: expected Object{ serverActions: Object{ …(1) } } to deeply equal { serverActions: { …(1) }, …(1) }

- Expected
+ Received

  {
    "serverActions": {
      "bodySizeLimit": "2mb",
    },
-   "staleTimes": {
-     "dynamic": 300,
-   },
  }

 ❯ tests/client-cache-116/independent.test.ts:117:43
    115|     const exports: { default?: { experimental: unknown } } = {};
    116|     runInNewContext(compile(read('next.config.ts')), { exports, proces…
    117|     expect(exports.default?.experimental).toEqual({ serverActions: { b…
       |                                           ^
    118|   });
    119| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 80 skipped (81)
   Start at  13:53:20
   Duration  287ms (import 81%, transform 16%, tests 2%, worker 1%)



All four requested mutations were caught. Original tree unchanged.
```

`git diff --check` was also run: exit 0, no output.

Does this step meet its criteria? **No.**
