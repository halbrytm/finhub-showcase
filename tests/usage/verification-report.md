# #120 part A — independent verification

Date: 2026-10-17. Implementation: `ad04dc3`. Checkout: `cc24e8d` (the only subsequent committed change is the verifier brief). No implementation changes were made. All repository additions are under `tests/usage/`; nothing was committed or deployed.

## Verdict per criterion

| Criterion | Verdict | Evidence |
|---|---|---|
| A1 — catalogue/sanitisation | **not satisfied** | `catalogue.test.ts`: seven failing assertions for `filters_closed.active_after` and `search_settled.filters_active`. Approved count buckets are discarded while raw counts such as `12345` pass. The other 17 event fixtures, all approved enums, unknown properties/events, invalid types and prototype-name attacks pass. |
| A2 — no private content/ids, including SDK enrichment | **not satisfied** | `scrub.test.ts` — “row ids anywhere in a URL, including its origin, never leave”: `$referrer` retains the invented row UUID in `https://<uuid>.example.invalid/transakcje/[id]`. `client.test.ts` private-string fuzzing of every declared string/list property passes, as do recursive path/query scrubbing and rejection of non-catalogue SDK events. |
| A3 — route templates | **satisfied** | Both A3 tests in `routes-buckets.test.ts`: independently enumerate the 17 real `page.tsx` routes; substitute ids, queries/fragments, trailing slashes; check static-route precedence and unknown paths → `other`. |
| A4 — buckets | **satisfied** | The five A4 tests in `routes-buckets.test.ts`: every stated boundary for counts, scroll, search length and hours, plus negative/nonfinite values and invalid integer inputs. |
| A5 — automatic capture disabled | **satisfied** | `client.test.ts` — “init independently disables every installed SDK automatic-capture surface”. Options independently checked against installed `posthog-js@1.438.9` / `@posthog/types@1.416.0`, listed below. The configured final gate rejects automatic events too. |
| A6 — no key/no import/no network | **satisfied** | `no-key.test.ts`: absent and empty key, 51 calls before start, no mock module import/init/fetch/capture, then enable the key and prove no disabled-period events were queued. Separate test file ensures a fresh mock-import observation. Deliberate import-without-key mutation fails this test. |
| A7 — own EU relay/session isolation | **satisfied** | All five `relay.test.ts` tests: actual exported GET/POST, byte-preserving body, mixed-case sensitive headers, request/response allowlists, EU ingestion/assets routing, no-store success/errors, no upstream redirect following, hostile paths, and Next's actual matcher evaluator. All fetches are mocked. |

### Findings

1. **Counts violate §0.** `supabase/functions/_shared/usage/catalogue.ts:84,98` declares both filter counters as `INT`, not count buckets. §0 says a count goes as a bucket. I apply that explicit universal rule to §2's counters; “0–n” describes their domain, not an explicit exception permitting raw counts. If raw counters are intended, the approved contract needs an explicit change; these tests were not relaxed to match the implementation.
2. **The last privacy gate retains arbitrary URL origins.** `supabase/functions/_shared/usage/scrub.ts:39` concatenates `url.origin` with the route template. A path UUID is removed, but an identical UUID in the hostname survives in the complete captured payload. This also contradicts its own comment that another site's URL becomes `other`. This is an adversarial final-gate failure, not a claim that a production leak was observed.
3. **Additional mechanism defect: an unnamed profile inherits the previous person's identity.** `src/lib/usage/client.ts:82` returns immediately for `name === null`, without resetting an existing identified person. `client.test.ts` — “switching to an unnamed member cannot attribute their events to the previous member” fails: the id remains `Invented Member One`. Missing names/read failures are a supported path in `usagePerson()` and `startUsage()`'s documented contract. Switching between two different **non-null** names does reset before identify and passes; no merge was observed in that requested case.

### Independently counted events

There are **19**, not 22, named event bullets in usage-events.md §2:

`app_opened`, `screen_viewed`, `navigation_slow`, `filters_closed`, `sort_chosen`, `search_settled`, `search_result_opened`, `month_jump`, `multi_select_ended`, `category_sheet_closed`, `category_changed`, `undo_used`, `detail_action`, `flow_ended`, `month_close`, `miesiac_link_opened`, `more_item_opened`, `repeated_tap`, `error_shown`.

`$identify` is the separately allowed SDK identity event, not a twentieth catalogue event. `repeated_tap.target` has no approved `data-track` values before part B; arbitrary text is rejected, but a valid target cannot yet be demonstrated. No invented target names or extra events were added. A8 and screen wiring remain out of scope.

## Independently derived SDK options

All locations below are in `node_modules/@posthog/types/dist/posthog-config.d.ts`, the installed primary type definitions. Disabled parent features cover their nested options (recording/JSON-LD/network bodies, autocapture/copied text, heatmap gestures, exception subtypes); these nested settings do not independently enable a disabled parent. Toolbar/site-app external loading is blocked, and remote configuration cannot switch features on.

| Option | Required init value | Type location |
|---|---|---|
| `autocapture` | `false` | `posthog-config.d.ts:1220` |
| `rageclick` | `false` | `posthog-config.d.ts:1231` |
| `capture_pageview` | `false` | `posthog-config.d.ts:1347` |
| `capture_pageleave` | `false` | `posthog-config.d.ts:1355` |
| `disable_scroll_properties` | `true` | `posthog-config.d.ts:2122` |
| `disable_session_recording` | `true` | `posthog-config.d.ts:1375` |
| `enable_recording_console_log` | `false` | `posthog-config.d.ts:1578` |
| `capture_heatmaps` | `false` | `posthog-config.d.ts:2087` |
| `capture_dead_clicks` | `false` | `posthog-config.d.ts:2098` |
| `capture_exceptions` | `false` | `posthog-config.d.ts:2115` |
| `capture_performance` | `false` | `posthog-config.d.ts:2035` |
| `capture_webmcp` | `false` | `posthog-config.d.ts:2108` |
| `disable_surveys` | `true` | `posthog-config.d.ts:1438` |
| `disable_surveys_automatic_display` | `true` | `posthog-config.d.ts:1444` |
| `disable_product_tours` | `true` | `posthog-config.d.ts:1450` |
| `disable_conversations` | `true` | `posthog-config.d.ts:1474` |
| `disable_web_experiments` | `true` | `posthog-config.d.ts:1516` |
| `opt_in_site_apps` | `false` | `posthog-config.d.ts:1630` |
| `save_referrer` | `false` | `posthog-config.d.ts:1300` |
| `save_campaign_params` | `false` | `posthog-config.d.ts:1308` |
| `disable_external_dependency_loading` | `true` | `posthog-config.d.ts:1523` |
| `advanced_disable_flags` | `true` | `posthog-config.d.ts:1807` |
| `logs.captureConsoleLogs` | `false` | `posthog-config.d.ts:991` |
| `metrics.network` | `false` | `posthog-config.d.ts:1113` |

`logs` / `metrics` container options are at lines 1462 / 1468. Init also asserts `api_host: "/ingest"`, `ui_host: "https://eu.posthog.com"`, `persistence: "localStorage"`, and the actual `before_send` callback (type at line 2000).

## Adversarial results

- Invented merchant, amount-looking text, UUID, raw detail path, account/category/member names, search and comment text were fed to every declared string/list property through both sanitisation and `track`: rejected. Unknown `$set`, `$ip`, `distinct_id`, amounts and other keys: dropped.
- All 19 events have exact independently transcribed valid-property fixtures. Empty/null input, malformed types, noninteger/nonfinite durations, inherited properties, prototype event names, empty filter-kind lists and post-sanitisation caller mutation of an array were tested. Only the two raw-counter exceptions fail these catalogue checks.
- `$current_url`, `$pathname`, `$referrer`, `$session_entry_url`, `$set`, `$set_once` initial URLs/referrers, nested objects and arrays: path/query/fragment ids and content removed, input object unchanged. Another origin with a UUID **path** is scrubbed. A UUID in the **origin** survives: failure above.
- Every non-catalogue event except `$identify` is dropped, including pageview/pageleave, autocapture, snapshots, exceptions, heatmaps, rage/dead clicks, web vitals and feature-flag events.
- Before-load queue: exactly 50 earliest events retained, the 51st rejected, one init under concurrent starts, identity set before flush, no second flush, and later events sent directly. Pass.
- Two named members on one phone: reset before each changed identity, same-name restart idempotent. Pass. Named → unnamed: failure above.
- Missing key: no dynamic import, fetch or queue, including `track` before `startUsage`. Pass. Version override and standalone override smuggling: rejected; browser, display-mode and iOS standalone detection pass. Build SHA truncation/dev fallback passes.
- Relay attacks `/ingest//evil.example/x`, `/ingest/%2e%2e/x`, `/ingest/https://evil.example`, `/ingest/../` and encoded slash/backslash variants: refused or remain on one of the two fixed EU origins, never an attacker host. Mixed-case Cookie and Authorization, forwarding/IP headers, Origin and Referer do not reach fetch; upstream Set-Cookie/Location/encoding/length do not reach the client. Pass.
- Profile helper: caller's profile only, trimming, no-key read avoidance and read-failure fallback. Mount: no rendering/app event; load + idle deferral, Safari timeout, cancellation on unmount. Pass.

### Trailing-slash flag

The installed Next config evaluator was run without any network, with the same `/ingest/e/` request and the flag false/true. It produces 308 versus no redirect, so the flag is necessary to preserve slash-ended SDK paths with this relay. Output:

```text
{"skipTrailingSlashRedirect":false,"status":308,"location":"https://finhub.example.invalid/ingest/e"}
{"skipTrailingSlashRedirect":true,"status":200,"location":null}
```

This diagnostic changes the flag in an in-memory config, not the repository. `skipTrailingSlashRedirect` does intentionally affect other paths too. The existing production-build e2e suite passed with it enabled: **145 passed, 8 skipped**, no detected regression. All five handoff flake-watch cases passed (`home:46`, `details:179`, `category-picker:162`, `transakcje:726,930`). One passing run does not establish that historic flakes are fixed, nor is this a before/after browser comparison with the flag disabled. Server output includes “The destination stream closed early” messages, without an associated failed assertion; attribution to this change was not established.

## Independent validation versus /cto's claims

| Command | Observed final result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0; exactly the pre-existing `tests/split-s2/figures.test.ts:156` warning |
| `npm run build` | exit 0; `/ingest/[...path]` dynamic |
| `npx vitest run tests/usage/` | exit 1; 80 passed, 9 failed |
| `npm test` | exit 1; 2939 passed, 9 failed, 1 skipped; all failures in the new usage tests |
| `npx playwright test` | exit 0; 145 passed, 8 skipped; PostHog key explicitly empty |

The stable full run therefore has **2859 passing pre-existing tests**, not /cto's 2857 passing + 2 failing. Neither earlier failure reproduced; the previously unidentified failure cannot be identified retrospectively from this run. No claim is made that those historical failures have been fixed.

Two earlier build invocations failed with Turbopack's `binding to a port: Operation not permitted`; raw logs are `build-sandbox-output.txt` and `build-before-e2e-output.txt`. Playwright's build and a subsequent exact `npm run build` succeeded without implementation changes; the cause of the differing invocation permissions was not independently established.

An initial full run overlapped verifier mutation-output creation and failed the existing import-categories AC26 repository-file snapshot check: its real diff names newly appearing mutation JSON files. This was verifier interference, not an implementation finding. It is preserved in `full-test-first-output.txt` (2937 passed, 10 failed, 1 skipped, before the last config test file was collected). The reported final full run had no concurrent source/artifact creation or build and the existing assertion passed. No failing test was deleted or relaxed.

## Mutation proof

`python3 tests/usage/mutate.py` created a narrow allowlisted copy outside the repository under `/private/tmp/`, symlinked installed dependencies, copied only usage/proxy/relay support and empty page filenames, and never copied environment files, bank exports or real records. Each mutation was restored before the next. It ran the real Vitest usage tests on that copy; SDK/fetch mocks stayed in force. No database or network was used by these tests.

**29/29 mutants caught. Every one of the 80 baseline-passing tests failed under at least one mutant.** The 9 already-failing tests were not repaired to manufacture a green control and are not counted as mutation kills. `mutations/summary.json` (kept outside the repo, not committed) maps all tests to every catching mutant; each corresponding raw Vitest JSON/stderr output is retained in `mutations/`.

### What changed, and what caught it

| Mutation | Deliberate change | Baseline-passing tests that failed |
|---|---|---|
| `build-sha-not-shortened` | `next.config.ts`: `.slice(0, 7)` → `.slice(0, 8)` | 1 |
| `catalogue-empty` | `supabase/functions/_shared/usage/catalogue.ts`: `app_opened: navigation({` → `not_approved: navigation({` | 6 |
| `sanitize-drop-valid` | `supabase/functions/_shared/usage/sanitize.ts`: `  const source =` → `  return null;   const source =` | 55 |
| `sanitize-accept-unknown` | `supabase/functions/_shared/usage/sanitize.ts`: `if (!isEventName(name)) return null;` → `if (!isEventName(name)) return {};` | 2 |
| `sanitize-pass-all` | `supabase/functions/_shared/usage/sanitize.ts`: `  const source =` → `  return (props ?? {}) as UsagePayload;   const source =` | 53 |
| `route-return-raw` | `supabase/functions/_shared/usage/routes.ts`: `  if (typeof path !==` → `  return path as RouteTemplate;   if (typeof path !==` | 3 |
| `route-omit-home` | `supabase/functions/_shared/usage/routes.ts`: `  "/", //` → `  "/not-a-page", //` | 2 |
| `count-off-by-one` | `supabase/functions/_shared/usage/buckets.ts`: `if (count <= 5)` → `if (count < 5)` | 1 |
| `scroll-off-by-one` | `supabase/functions/_shared/usage/buckets.ts`: `if (px <= 200)` → `if (px < 200)` | 1 |
| `search-off-by-one` | `supabase/functions/_shared/usage/buckets.ts`: `if (length <= 3)` → `if (length < 3)` | 1 |
| `hours-off-by-one` | `supabase/functions/_shared/usage/buckets.ts`: `if (hours < 1)` → `if (hours <= 1)` | 1 |
| `negative-hours-accepted` | `supabase/functions/_shared/usage/buckets.ts`: `|| hours < 0` → `|| hours < -100` | 1 |
| `version-pass-all` | `supabase/functions/_shared/usage/sanitize.ts`: `return typeof raw ===` → `return raw as string;   return typeof raw ===` | 1 |
| `scrub-disabled` | `supabase/functions/_shared/usage/scrub.ts`: `  if (value.includes` → `  return value;   if (value.includes` | 2 |
| `scrub-allow-all-events` | `supabase/functions/_shared/usage/scrub.ts`: `if (!isEventName(captured.event) && captured.event !== IDENTIFY_EVENT) return null;` → `if (false) return null;` | 2 |
| `autocapture-on` | `src/lib/usage/client.ts`: `autocapture: false` → `autocapture: true` | 1 |
| `queue-51` | `src/lib/usage/client.ts`: `QUEUE_LIMIT = 50` → `QUEUE_LIMIT = 51` | 1 |
| `identify-without-reset` | `src/lib/usage/client.ts`: `  posthog.reset();` → `  // deliberately omit reset` | 1 |
| `track-without-sanitize` | `src/lib/usage/client.ts`: `sanitize(name, props);` → `props as UsagePayload;` | 1 |
| `standalone-always-false` | `src/lib/usage/client.ts`: `  if (typeof window ===` → `  return false;   if (typeof window ===` | 1 |
| `person-wrong-member` | `src/lib/usage/person.ts`: `    return name || null;` → `    return "Wrong Person";` | 1 |
| `mount-starts-before-load` | `src/lib/usage/mount.tsx`: `    if (document.readyState === "complete") schedule();` → `    schedule();     if (document.readyState === "complete") schedule();` | 2 |
| `mount-timeout-synchronous` | `src/lib/usage/mount.tsx`: `else timer = setTimeout(begin, 0);` → `else begin();` | 1 |
| `relay-leak-headers` | `src/app/ingest/[...path]/route.ts`: `headers: pickHeaders(request.headers, FORWARDED_REQUEST_HEADERS)` → `headers: request.headers` | 1 |
| `relay-wrong-host` | `supabase/functions/_shared/usage/relay.ts`: `"https://eu-assets.i.posthog.com"` → `"https://eu.i.posthog.com"` | 1 |
| `relay-open-proxy` | `supabase/functions/_shared/usage/relay.ts`: `  const target =` → `  return rest.startsWith("//") ? `https:${rest}` : `https://evil.example.invalid${rest}`;   const target =` | 3 |
| `relay-failure-200` | `src/app/ingest/[...path]/route.ts`: `return failed(502)` → `return failed(200)` | 1 |
| `matcher-includes-ingest` | `src/proxy.ts`: `|ingest(?:/|$)` → `` | 1 |
| `no-key-imports` | `src/lib/usage/client.ts`: `if (key === null) return Promise.resolve();` → `if (key === null) { await import("posthog-js"); return; }` | 1 |

### Per-test mutation witness

| Passing test | A mutation that made it fail |
|---|---|
| A1/A2 catalogue from approved §0/§2 app_opened: accepts every approved enum and ergonomics value; rejects unknown values | `catalogue-empty` |
| A1/A2 catalogue from approved §0/§2 app_opened: preserves valid properties and drops unknown properties | `catalogue-empty` |
| A1/A2 catalogue from approved §0/§2 app_opened: rejects free text in every string/list property, invalid types and inherited properties | `catalogue-empty` |
| A1/A2 catalogue from approved §0/§2 category_changed: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 category_changed: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 category_changed: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 category_sheet_closed: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 category_sheet_closed: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 category_sheet_closed: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 contains precisely the 19 events independently counted in §2 | `catalogue-empty` |
| A1/A2 catalogue from approved §0/§2 detail_action: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 detail_action: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 detail_action: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 error_shown: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 error_shown: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 error_shown: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 flow_ended: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 flow_ended: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 flow_ended: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 miesiac_link_opened: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 miesiac_link_opened: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 miesiac_link_opened: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 month_close: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 month_close: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 month_close: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 month_jump: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 month_jump: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 month_jump: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 more_item_opened: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 more_item_opened: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 more_item_opened: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 multi_select_ended: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 multi_select_ended: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 multi_select_ended: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 navigation_slow: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 navigation_slow: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 navigation_slow: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 only accepts approved filter kinds and detaches arrays | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 rejects unknown and prototype event names | `sanitize-accept-unknown` |
| A1/A2 catalogue from approved §0/§2 repeated_tap: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 repeated_tap: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 repeated_tap: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 screen_viewed: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 screen_viewed: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 screen_viewed: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 search_result_opened: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 search_result_opened: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 search_result_opened: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 sort_chosen: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 sort_chosen: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 sort_chosen: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 undo_used: accepts every approved enum and ergonomics value; rejects unknown values | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 undo_used: preserves valid properties and drops unknown properties | `sanitize-drop-valid` |
| A1/A2 catalogue from approved §0/§2 undo_used: rejects free text in every string/list property, invalid types and inherited properties | `sanitize-drop-valid` |
| A2: SDK URLs and paths are scrubbed recursively, including initial-person properties | `route-return-raw` |
| A2: before_send drops every non-catalogue event except identify | `catalogue-empty` |
| A2: external-origin and malformed URLs cannot retain a uuid path | `route-return-raw` |
| A2: track rejects private strings in every declared string/list property and smuggled keys | `catalogue-empty` |
| A3: route list covers exactly the real signed-in screens | `route-omit-home` |
| A3: templates strip ids, queries and fragments, static routes beat dynamic routes | `route-return-raw` |
| A4: count boundaries | `count-off-by-one` |
| A4: hours boundaries | `hours-off-by-one` |
| A4: negative and nonfinite values never become buckets | `negative-hours-accepted` |
| A4: nonempty search-length boundaries | `search-off-by-one` |
| A4: scroll boundaries | `scroll-off-by-one` |
| A5: init independently disables every installed SDK automatic-capture surface | `scrub-allow-all-events` |
| A6: no key means no import, fetch or pre-start queue | `no-key-imports` |
| A7: GET and asset paths use the right fixed EU hosts, retaining query and slash | `relay-wrong-host` |
| A7: POST preserves bytes but only allowlisted headers cross, and response is no-store | `relay-leak-headers` |
| A7: bad paths and upstream failures are noncached errors, redirects are never followed | `relay-failure-200` |
| A7: real Next matcher excludes ingest but still protects adjacent app routes | `matcher-includes-ingest` |
| A7: traversal and apparent absolute URLs cannot escape the two EU origins | `relay-open-proxy` |
| adds build version and detects home-screen modes without accepting caller overrides | `sanitize-drop-valid` |
| build version uses seven commit characters or dev and keeps slash ingestion paths intact | `build-sha-not-shortened` |
| mount after completed load uses a deferred Safari timeout, never starts during render | `mount-starts-before-load` |
| mount waits for load and idle, renders nothing, and cancels a pending start on unmount | `mount-starts-before-load` |
| person uses only caller profile name, never uuid/email, and fails closed without a key or on read failure | `person-wrong-member` |
| queue at 50/51 is bounded and flushed exactly once, after identify | `sanitize-drop-valid` |
| two members on one phone reset identity before identifying, without merge | `identify-without-reset` |
| version accepts only short SHA or development fallback | `version-pass-all` |

Already failing without a mutation:

- A1/A2 catalogue from approved §0/§2 filters_closed: accepts every approved enum and ergonomics value; rejects unknown values
- A1/A2 catalogue from approved §0/§2 filters_closed: preserves valid properties and drops unknown properties
- A1/A2 catalogue from approved §0/§2 filters_closed: rejects free text in every string/list property, invalid types and inherited properties
- A1/A2 catalogue from approved §0/§2 search_settled: accepts every approved enum and ergonomics value; rejects unknown values
- A1/A2 catalogue from approved §0/§2 search_settled: preserves valid properties and drops unknown properties
- A1/A2 catalogue from approved §0/§2 search_settled: rejects free text in every string/list property, invalid types and inherited properties
- A1/A2 catalogue from approved §0/§2 §0 count properties never travel as raw integers
- A2: row ids anywhere in a URL, including its origin, never leave
- switching to an unnamed member cannot attribute their events to the previous member

## Unrequested work / scope audit

- `scrub.ts`, the SDK-enrichment privacy/event-name gate, was additional work beyond the implementer's brief. It was explicitly included in this verification's A2 scope, and its origin-retention defect is a finding, not a bonus.
- No screen-event wiring, `data-track` attributes, migrations, auth/schema changes or unrelated screen appearance changes were found in the implementation diff. The layout change is the requested mount. Package changes are the pinned PostHog dependency, its transitive lock entries, and npm's peer-dependency `devOptional` metadata changes.
- No new dependencies or e2e tests were added by the verifier. The report lives under `tests/usage/` rather than beside the brief to honour the tests-only write constraint. Nothing was committed.

## Data and safety

New usage tests use invented fixtures and mocks only, with no database and no analytics/network access. No live bank endpoint, production service, credential directory or prohibited real-data path was accessed. The required existing full/e2e suites used the local test stack and its bank stub; they were run sequentially, never Vitest and Playwright together.

The initial local counts were transactions 0, accounts 0, auth users 0, activity_log 433. Public test data was snapshotted before the suites and explicitly restored in a transaction afterwards. A first restore attempt was rolled back when Supabase's postgres role refused `DISABLE TRIGGER ALL` on a system trigger; the successful restore instead used `SET LOCAL session_replication_role = replica`, omitting those ALTER statements, always with `psql -v ON_ERROR_STOP=1`. A fresh public data/sequence dump matches the original after removing only pg_dump's random `\restrict`/`\unrestrict` tokens. Auth users are again empty. This is a public-data/sequence comparison plus the empty auth-user check, not a claim to have compared every internal Supabase schema.

```text
Public data dump matches pre-verification snapshot: True
transactions|0
accounts|0
users|0
activity_log|433
```

## Verbatim validation output

The following sections paste the actual combined stdout/stderr. “Command exit status” footers were added by the invoking shell. Earlier exploratory runs remain in the named raw files above.

### `npm run typecheck`

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully

Command exit status: 0
```

### `npm run lint`

```text

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)


Command exit status: 0
```

### `npm run build`

```text

> finhub@0.1.0 build
> next build

▲ Next.js 16.3.5 (Turbopack)
- Environments: .env.local
✓ Running next.config.ts took 11ms
- Experiments (use with caution):
  · serverActions

  Creating an optimized production build ...
✓ Compiled successfully in 686ms
  Running TypeScript ...
  Finished TypeScript in 1149ms ...
  Collecting page data using 9 workers ...
  Generating static pages using 9 workers (0/26) ...
  Generating static pages using 9 workers (6/26) 
  Generating static pages using 9 workers (12/26) 
  Generating static pages using 9 workers (19/26) 
✓ Generating static pages using 9 workers (26/26) in 142ms
  Finalizing page optimization ...

Route (app)
┌ ƒ /
├ ƒ /_not-found
├ ○ /apple-icon
├ ƒ /brak-dostepu
├ ƒ /brak-dostepu/wyloguj
├ ○ /icon
├ ƒ /ingest/[...path]
├ ƒ /login
├ ƒ /login/kod
├ ƒ /login/wlacz-kod
├ ƒ /miesiac
├ ƒ /transakcje
├ ƒ /transakcje/[id]
├ ƒ /transakcje/[id]/edytuj
├ ƒ /transakcje/[id]/podziel
├ ƒ /transakcje/[id]/polacz
├ ƒ /transakcje/bez-kategorii
├ ƒ /transakcje/filtry
├ ƒ /transakcje/filtry/kategorie
├ ƒ /transakcje/gotowka/kategorie
├ ƒ /transakcje/kategorie
├ ƒ /transakcje/wiersze
├ ƒ /transakcje/zbiorcza
├ ƒ /wiecej
├ ƒ /wiecej/aktualizacja-salda
├ ƒ /wiecej/aktualizacja-salda/[id]
├ ƒ /wiecej/aktualizacja-salda/nowa
├ ƒ /wiecej/gotowka
├ ƒ /wiecej/kategorie
├ ƒ /wiecej/polaczenia
└ ƒ /wiecej/sprzedawcy


ƒ Proxy (Middleware)

○  (Static)   prerendered as static content
ƒ  (Dynamic)  server-rendered on demand


Command exit status: 0
```

### `npx vitest run tests/usage/`

```text

 RUN  v4.1.11 /path/to/finhub

 ❯ tests/usage/client.test.ts (6 tests | 1 failed) 29ms
   × switching to an unnamed member cannot attribute their events to the previous member 2ms
 ❯ tests/usage/catalogue.test.ts (61 tests | 7 failed) 14ms
     × filters_closed: preserves valid properties and drops unknown properties 2ms
     × filters_closed: rejects free text in every string/list property, invalid types and inherited properties 1ms
     × filters_closed: accepts every approved enum and ergonomics value; rejects unknown values 0ms
     × search_settled: preserves valid properties and drops unknown properties 0ms
     × search_settled: rejects free text in every string/list property, invalid types and inherited properties 0ms
     × search_settled: accepts every approved enum and ergonomics value; rejects unknown values 0ms
     × §0 count properties never travel as raw integers 0ms
 ❯ tests/usage/scrub.test.ts (4 tests | 1 failed) 4ms
   × A2: row ids anywhere in a URL, including its origin, never leave 2ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 9 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > filters_closed: preserves valid properties and drops unknown properties
AssertionError: expected { outcome: 'applied', …(5) } to deeply equal { outcome: 'applied', …(6) }

- Expected
+ Received

@@ -1,7 +1,6 @@
  {
-   "active_after": "2-5",
    "duration_ms": 100,
    "kinds": [
      "konto",
      "kwota",
    ],

 ❯ tests/usage/catalogue.test.ts:13:134
     11|     it(`${name}: preserves valid properties and drops unknown properti…
     12|       const props = validProps(name);
     13|       expect(sanitize(name, { ...props, amount_minor: 12345, $set: { n…
       |                                                                                                                                      ^
     14|     });
     15|     it(`${name}: rejects free text in every string/list property, inva…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/9]⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > filters_closed: rejects free text in every string/list property, invalid types and inherited properties
AssertionError: filters_closed.active_after: 12345: expected { active_after: 12345 } to deeply equal {}

- Expected
+ Received

- {}
+ {
+   "active_after": 12345,
+ }

 ❯ tests/usage/catalogue.test.ts:18:92


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/9]⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > filters_closed: accepts every approved enum and ergonomics value; rejects unknown values
AssertionError: expected {} to deeply equal { active_after: '0' }

- Expected
+ Received

- {
-   "active_after": "0",
- }
+ {}

 ❯ tests/usage/catalogue.test.ts:28:78
     26|       const enums = { ...ENUMS[name], ...(NAVIGATION.includes(name) ? …
     27|       for (const [key, values] of Object.entries(enums)) {
     28|         for (const value of values) expect(sanitize(name, { [key]: val…
       |                                                                              ^
     29|         expect(sanitize(name, { [key]: 'NOT_APPROVED' })).toEqual({});
     30|       }

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/9]⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > search_settled: preserves valid properties and drops unknown properties
AssertionError: expected { length: '2-3', …(5) } to deeply equal { length: '2-3', …(6) }

- Expected
+ Received

@@ -1,7 +1,6 @@
  {
-   "filters_active": "1",
    "length": "2-3",
    "ms_since_ready": 42,
    "results": "0",
    "scrolled_before": "201-600",
    "starts_with_hash": true,

 ❯ tests/usage/catalogue.test.ts:13:134
     11|     it(`${name}: preserves valid properties and drops unknown properti…
     12|       const props = validProps(name);
     13|       expect(sanitize(name, { ...props, amount_minor: 12345, $set: { n…
       |                                                                                                                                      ^
     14|     });
     15|     it(`${name}: rejects free text in every string/list property, inva…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/9]⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > search_settled: rejects free text in every string/list property, invalid types and inherited properties
AssertionError: search_settled.filters_active: 12345: expected { filters_active: 12345 } to deeply equal {}

- Expected
+ Received

- {}
+ {
+   "filters_active": 12345,
+ }

 ❯ tests/usage/catalogue.test.ts:18:92


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/9]⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > search_settled: accepts every approved enum and ergonomics value; rejects unknown values
AssertionError: expected {} to deeply equal { filters_active: '0' }

- Expected
+ Received

- {
-   "filters_active": "0",
- }
+ {}

 ❯ tests/usage/catalogue.test.ts:28:78
     26|       const enums = { ...ENUMS[name], ...(NAVIGATION.includes(name) ? …
     27|       for (const [key, values] of Object.entries(enums)) {
     28|         for (const value of values) expect(sanitize(name, { [key]: val…
       |                                                                              ^
     29|         expect(sanitize(name, { [key]: 'NOT_APPROVED' })).toEqual({});
     30|       }

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[6/9]⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > §0 count properties never travel as raw integers
AssertionError: expected { active_after: 12345 } to deeply equal {}

- Expected
+ Received

- {}
+ {
+   "active_after": 12345,
+ }

 ❯ tests/usage/catalogue.test.ts:48:65
     46|   });
     47|   it('§0 count properties never travel as raw integers', () => {
     48|     expect(sanitize('filters_closed', { active_after: 12345 })).toEqua…
       |                                                                 ^
     49|     expect(sanitize('search_settled', { filters_active: 12345 })).toEq…
     50|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[7/9]⎯

 FAIL  tests/usage/client.test.ts > switching to an unnamed member cannot attribute their events to the previous member
AssertionError: expected 'Invented Member One' not to be 'Invented Member One' // Object.is equality
 ❯ tests/usage/client.test.ts:72:23
     70|   await client.startUsage(null);
     71|   client.track('screen_viewed', {});
     72|   expect(mock.id).not.toBe('Invented Member One');
       |                       ^
     73| });
     74| it('A2: track rejects private strings in every declared string/list pr…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[8/9]⎯

 FAIL  tests/usage/scrub.test.ts > A2: row ids anywhere in a URL, including its origin, never leave
AssertionError: expected '{"event":"screen_viewed","properties"…' not to contain '11111111-2222-4333-8444-555555555555'

Expected: "11111111-2222-4333-8444-555555555555"
Received: "{"event":"screen_viewed","properties":{"$referrer":"https://11111111-2222-4333-8444-555555555555.example.invalid/transakcje/[id]"}}"

 ❯ tests/usage/scrub.test.ts:27:107
     25|   // Referrers can originate anywhere; an id in a hostname is still an…
     26|   const value = `https://${UUID}.example.invalid/transakcje/${UUID}`;
     27|   expect(JSON.stringify(scrubCaptured({ event: 'screen_viewed', proper…
       |                                                                                                           ^
     28| });
     29| it('A2: before_send drops every non-catalogue event except identify', …

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[9/9]⎯


 Test Files  3 failed | 5 passed (8)
      Tests  9 failed | 80 passed (89)
   Start at  16:07:17
   Duration  678ms (transform 51ms, setup 0ms, import 135ms, tests 72ms, environment 0ms)


Command exit status: 1
```

### `npm test`

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run


 RUN  v4.1.11 /path/to/finhub

 ❯ tests/usage/client.test.ts (6 tests | 1 failed) 32ms
   × switching to an unnamed member cannot attribute their events to the previous member 2ms
 ❯ tests/usage/catalogue.test.ts (61 tests | 7 failed) 14ms
     × filters_closed: preserves valid properties and drops unknown properties 2ms
     × filters_closed: rejects free text in every string/list property, invalid types and inherited properties 1ms
     × filters_closed: accepts every approved enum and ergonomics value; rejects unknown values 0ms
     × search_settled: preserves valid properties and drops unknown properties 0ms
     × search_settled: rejects free text in every string/list property, invalid types and inherited properties 1ms
     × search_settled: accepts every approved enum and ergonomics value; rejects unknown values 0ms
     × §0 count properties never travel as raw integers 0ms
 ❯ tests/usage/scrub.test.ts (4 tests | 1 failed) 4ms
   × A2: row ids anywhere in a URL, including its origin, never leave 2ms
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Home: gate 2 calls; data 20 calls / 3 rounds
1: GET bank_connections | GET sync_runs | GET backups | POST rpc/open_app | GET banner_dismissals
2: GET user | GET categories | GET transactions | GET accounts | GET transactions | GET transactions | GET categories | GET member_profiles | GET manual_items
3: GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET transaction_cleared
Więcej: gate 2 calls; data 14 calls / 2 rounds
1: GET user | GET member_profiles | GET manual_items | GET bank_connections | GET sync_runs | GET backups | GET categories | GET merchant_categories | GET merchant_settings
2: GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances
Miesiąc open: gate 2 calls; data 17 calls / 2 rounds
1: GET closed_months | GET accounts | GET categories | GET member_seen | GET transactions | GET transactions | GET bank_connections | GET manual_items | GET pairing_settings | GET categories | GET transactions
2: GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET transaction_cleared
Miesiąc closed: gate 2 calls; data 21 calls / 2 rounds
1: GET closed_months | GET accounts | GET categories | GET member_seen | GET transactions | GET transactions | GET bank_connections | GET manual_items | GET pairing_settings | GET categories | GET transactions
2: GET user | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET member_profiles | GET transactions | GET activity_log | GET transaction_cleared
Transakcje chronologicznie: gate 2 calls; data 16 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | GET transactions | GET transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared | GET transactions | GET transaction_cleared
Transakcje chronologicznie search: gate 2 calls; data 14 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | POST rpc/search_transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared | GET transactions
Transakcje kategorie: gate 2 calls; data 12 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kategorie search: gate 2 calls; data 13 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | POST rpc/search_transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kwota-malejaco: gate 2 calls; data 12 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kwota-malejaco search: gate 2 calls; data 13 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | POST rpc/search_transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kwota-rosnaco: gate 2 calls; data 12 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kwota-rosnaco search: gate 2 calls; data 13 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | POST rpc/search_transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje one-month: gate 2 calls; data 15 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | GET transactions | GET transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared | GET transactions
details: gate 2 calls; data 10 calls / 2 rounds
1: GET categories | GET transactions | GET accounts | GET categories | GET transactions
2: GET user | GET activity_log | POST transaction_cleared | GET member_profiles | GET transaction_split_parts
Transakcje changed-after-close (dependency exception): gate 2 calls; data 16 calls / 3 rounds
1: GET accounts | GET categories | GET member_seen | GET closed_months | GET transactions | GET categories | GET transactions | GET closed_months
2: GET user | GET member_profiles | GET transactions | GET activity_log | GET transaction_cleared | GET transactions | GET transactions
3: GET transactions
Transakcje gaps (dependency exception): gate 2 calls; data 19 calls / 3 rounds
1: GET accounts | GET categories | GET member_seen | GET pairing_settings | GET transactions | GET categories | GET transactions | GET closed_months | GET transactions | GET transactions
2: GET user | GET member_profiles | GET transactions | GET transactions | GET transactions | GET transaction_pair_members | GET transaction_pair_breaks | GET transaction_cleared
3: GET transactions
Miesiąc pairing enabled: gate 2 calls; data 26 calls / 2 rounds
1: GET closed_months | GET accounts | GET categories | GET member_seen | GET transactions | GET transactions | GET bank_connections | GET manual_items | GET pairing_settings | GET categories | GET transactions
2: GET user | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET member_profiles | GET transactions | GET activity_log | GET transactions | GET transactions | GET transactions | GET transaction_pair_members | GET transaction_pair_breaks | GET transaction_cleared
Home 105 new: gate 2 calls; data 21 calls / 3 rounds
1: GET bank_connections | GET sync_runs | GET backups | POST rpc/open_app | GET banner_dismissals
2: GET user | GET categories | GET transactions | GET accounts | GET transactions | GET transactions | GET categories | GET member_profiles | GET manual_items
3: GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET transaction_cleared | GET transaction_cleared
Transakcje 105 new one-month: gate 2 calls; data 16 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | GET transactions | GET transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared | GET transaction_cleared | GET transactions
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.121.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 9 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > filters_closed: preserves valid properties and drops unknown properties
AssertionError: expected { outcome: 'applied', …(5) } to deeply equal { outcome: 'applied', …(6) }

- Expected
+ Received

@@ -1,7 +1,6 @@
  {
-   "active_after": "2-5",
    "duration_ms": 100,
    "kinds": [
      "konto",
      "kwota",
    ],

 ❯ tests/usage/catalogue.test.ts:13:134
     11|     it(`${name}: preserves valid properties and drops unknown properti…
     12|       const props = validProps(name);
     13|       expect(sanitize(name, { ...props, amount_minor: 12345, $set: { n…
       |                                                                                                                                      ^
     14|     });
     15|     it(`${name}: rejects free text in every string/list property, inva…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/9]⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > filters_closed: rejects free text in every string/list property, invalid types and inherited properties
AssertionError: filters_closed.active_after: 12345: expected { active_after: 12345 } to deeply equal {}

- Expected
+ Received

- {}
+ {
+   "active_after": 12345,
+ }

 ❯ tests/usage/catalogue.test.ts:18:92


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/9]⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > filters_closed: accepts every approved enum and ergonomics value; rejects unknown values
AssertionError: expected {} to deeply equal { active_after: '0' }

- Expected
+ Received

- {
-   "active_after": "0",
- }
+ {}

 ❯ tests/usage/catalogue.test.ts:28:78
     26|       const enums = { ...ENUMS[name], ...(NAVIGATION.includes(name) ? …
     27|       for (const [key, values] of Object.entries(enums)) {
     28|         for (const value of values) expect(sanitize(name, { [key]: val…
       |                                                                              ^
     29|         expect(sanitize(name, { [key]: 'NOT_APPROVED' })).toEqual({});
     30|       }

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/9]⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > search_settled: preserves valid properties and drops unknown properties
AssertionError: expected { length: '2-3', …(5) } to deeply equal { length: '2-3', …(6) }

- Expected
+ Received

@@ -1,7 +1,6 @@
  {
-   "filters_active": "1",
    "length": "2-3",
    "ms_since_ready": 42,
    "results": "0",
    "scrolled_before": "201-600",
    "starts_with_hash": true,

 ❯ tests/usage/catalogue.test.ts:13:134
     11|     it(`${name}: preserves valid properties and drops unknown properti…
     12|       const props = validProps(name);
     13|       expect(sanitize(name, { ...props, amount_minor: 12345, $set: { n…
       |                                                                                                                                      ^
     14|     });
     15|     it(`${name}: rejects free text in every string/list property, inva…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/9]⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > search_settled: rejects free text in every string/list property, invalid types and inherited properties
AssertionError: search_settled.filters_active: 12345: expected { filters_active: 12345 } to deeply equal {}

- Expected
+ Received

- {}
+ {
+   "filters_active": 12345,
+ }

 ❯ tests/usage/catalogue.test.ts:18:92


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/9]⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > search_settled: accepts every approved enum and ergonomics value; rejects unknown values
AssertionError: expected {} to deeply equal { filters_active: '0' }

- Expected
+ Received

- {
-   "filters_active": "0",
- }
+ {}

 ❯ tests/usage/catalogue.test.ts:28:78
     26|       const enums = { ...ENUMS[name], ...(NAVIGATION.includes(name) ? …
     27|       for (const [key, values] of Object.entries(enums)) {
     28|         for (const value of values) expect(sanitize(name, { [key]: val…
       |                                                                              ^
     29|         expect(sanitize(name, { [key]: 'NOT_APPROVED' })).toEqual({});
     30|       }

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[6/9]⎯

 FAIL  tests/usage/catalogue.test.ts > A1/A2 catalogue from approved §0/§2 > §0 count properties never travel as raw integers
AssertionError: expected { active_after: 12345 } to deeply equal {}

- Expected
+ Received

- {}
+ {
+   "active_after": 12345,
+ }

 ❯ tests/usage/catalogue.test.ts:48:65
     46|   });
     47|   it('§0 count properties never travel as raw integers', () => {
     48|     expect(sanitize('filters_closed', { active_after: 12345 })).toEqua…
       |                                                                 ^
     49|     expect(sanitize('search_settled', { filters_active: 12345 })).toEq…
     50|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[7/9]⎯

 FAIL  tests/usage/client.test.ts > switching to an unnamed member cannot attribute their events to the previous member
AssertionError: expected 'Invented Member One' not to be 'Invented Member One' // Object.is equality
 ❯ tests/usage/client.test.ts:72:23
     70|   await client.startUsage(null);
     71|   client.track('screen_viewed', {});
     72|   expect(mock.id).not.toBe('Invented Member One');
       |                       ^
     73| });
     74| it('A2: track rejects private strings in every declared string/list pr…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[8/9]⎯

 FAIL  tests/usage/scrub.test.ts > A2: row ids anywhere in a URL, including its origin, never leave
AssertionError: expected '{"event":"screen_viewed","properties"…' not to contain '11111111-2222-4333-8444-555555555555'

Expected: "11111111-2222-4333-8444-555555555555"
Received: "{"event":"screen_viewed","properties":{"$referrer":"https://11111111-2222-4333-8444-555555555555.example.invalid/transakcje/[id]"}}"

 ❯ tests/usage/scrub.test.ts:27:107
     25|   // Referrers can originate anywhere; an id in a hostname is still an…
     26|   const value = `https://${UUID}.example.invalid/transakcje/${UUID}`;
     27|   expect(JSON.stringify(scrubCaptured({ event: 'screen_viewed', proper…
       |                                                                                                           ^
     28| });
     29| it('A2: before_send drops every non-catalogue event except identify', …

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[9/9]⎯


 Test Files  3 failed | 201 passed (204)
      Tests  9 failed | 2939 passed | 1 skipped (2949)
   Start at  16:08:16
   Duration  179.15s (transform 1.13s, setup 0ms, import 4.07s, tests 162.33s, environment 8ms)


Command exit status: 1
```

### `NEXT_PUBLIC_POSTHOG_KEY= npx playwright test`

```text
[WebServer] (node:59423) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:59449) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:59449) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:59452) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:59459) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:59457) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:59463) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:59461) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:59465) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:59464) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:59458) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:59462) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:59460) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:59466) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:59491) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)

Running 153 tests using 1 worker

(node:59547) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓    1 [webkit-iphone] › tests/e2e/auth.spec.ts:19:1 › AC1: signed-out pages, nested and lookalike paths show only the login, never household data (906ms)
  ✓    2 [webkit-iphone] › tests/e2e/auth.spec.ts:29:1 › AC3: password reaches the code, not data; short, long and non-numeric codes never unlock; the code opens Home; /login at aal2 returns Home (1.2s)
  ✓    3 [webkit-iphone] › tests/e2e/auth.spec.ts:60:1 › AC3a: enrolment exposes URI, copyable secret and QR, but only its first code opens the app (1.4s)
  ✓    4 [webkit-iphone] › tests/e2e/auth.spec.ts:89:1 › AC4: a non-member sees the refusal, never data, and keeps no server-side session (682ms)
  ✓    5 [webkit-iphone] › tests/e2e/auth.spec.ts:98:1 › AC5: copied device cookies reopen without login, but logout invalidates them (1.4s)
  ✓    6 [webkit-iphone] › tests/e2e/auth.spec.ts:120:1 › adversarial: a member visiting the non-member sign-out URL stays signed in (855ms)
  ✓    7 [webkit-iphone] › tests/e2e/auth.spec.ts:128:1 › adversarial: deleting the GoTrue session before JWT expiry returns login, not data (729ms)
  ✓    8 [webkit-iphone] › tests/e2e/auth.spec.ts:237:1 › cookies: password, aal2 and sign-out writes carry the flags, the browser cannot read them, and no session-bearing or action response may be stored (920ms)
  ✓    9 [webkit-iphone] › tests/e2e/auth.spec.ts:274:1 › cookies: forwarded HTTPS makes password, aal2, refresh and sign-out writes Secure; a refresh after an expired token writes the same flags over HTTP (1.5s)
  ✓   10 [webkit-iphone] › tests/e2e/auth.spec.ts:357:1 › access: anon, a member at aal1 and an aal2 non-member get no page and no route handler; a member's malformed or unknown ids are refused (3.1s)
  ✓   11 [webkit-iphone] › tests/e2e/auth.spec.ts:390:1 › #114: all five screens return no household payload for anon, aal1, outsider or revoked cookies (1.0s)
  ✓   12 [webkit-iphone] › tests/e2e/cash.spec.ts:32:1 › AC29/AC30/§4.3: an invalid entry names its fields and saves nothing; add, edit, a cancelled and a confirmed delete each update the cash row and the filtered totals (3.7s)
  ✓   13 [webkit-iphone] › tests/e2e/cash.spec.ts:93:1 › #82 §4.3/AC23/§4.6: no add in the list's header; at 390 pt the title and switcher share a row; the entry sits in RĘCZNIE above Aktualizacja salda; its fields in order, the amount focused (600ms)
  ✓   14 [webkit-iphone] › tests/e2e/cash.spec.ts:121:1 › #82/§4.4: an edited date keeps the source list; on the details a cash entry has no bank lines, its comment opens in place with author and time, and the menu's Edytuj and Usuń use their own returns (2.4s)
  ✓   15 [webkit-iphone] › tests/e2e/category-picker.spec.ts:41:1 › AC18/AC19/AC21/AC26/AC44: a new merchant's pick remembers it for that row only, colours the badge by its group, and Cofnij restores the row and removes the pair (640ms)
  ✓   16 [webkit-iphone] › tests/e2e/category-picker.spec.ts:77:1 › K-AC1/K-AC2: badges on Transakcje, Home and Miesiąc, plus details Zmień, open the same screen, and back writes nothing (832ms)
  ✓   17 [webkit-iphone] › tests/e2e/category-picker.spec.ts:108:1 › K-AC3/K-AC4/K-AC5/K-AC9: eight tiles, inline groups, empty-focus continuity, diacritic search, no match and clear (399ms)
  ✓   18 [webkit-iphone] › tests/e2e/category-picker.spec.ts:162:1 › K-AC1/K-AC2/K-AC5: the category screen hides the shell, starts unfocused, and restores the list's scroll on back and on a pick; the account sheet pins the page (870ms)
  ✓   19 [webkit-iphone] › tests/e2e/category-picker.spec.ts:190:1 › K-AC2/K-AC1: Escape closes an unfocused category screen without a backdrop (388ms)
  ✓   20 [webkit-iphone] › tests/e2e/category-picker.spec.ts:198:1 › B2-1/#82: closing the category picker returns to the cash screen, not a nested sheet (563ms)
  ✓   21 [webkit-iphone] › tests/e2e/details.spec.ts:23:1 › details AC21: Home, Transakcje and Miesiąc rows open details, a badge opens the drawer, and back keeps the origin and its month (1.2s)
  ✓   22 [webkit-iphone] › tests/e2e/details.spec.ts:51:1 › details AC25/AC26: the Ignoruj switch takes the row out of the totals and back; a closed month's row keeps it enabled (soft close) (892ms)
  ✓   23 [webkit-iphone] › tests/e2e/details.spec.ts:77:1 › details §9/holds AC13/AC12: malformed, absent, paired and expired ids are not found; a pending hold shows its line, fully on screen; booked rows have none; back stays local (979ms)
  ✓   24 [webkit-iphone] › tests/e2e/details.spec.ts:141:1 › comment AC9–AC12: no „Edytuj”, an empty card reads „Dodaj komentarz”; a tap opens the field focused with counter and buttons; Zapisz saves and names author and time (512ms)
  ✓   25 [webkit-iphone] › tests/e2e/details.spec.ts:162:1 › comment AC14: over 500 characters the counter is red and Zapisz is off; nothing is saved (276ms)
  ✓   26 [webkit-iphone] › tests/e2e/details.spec.ts:179:1 › comment AC15: Anuluj, leaving by address and leaving by client Back all discard the draft and keep the stored comment (800ms)
  ✓   27 [webkit-iphone] › tests/e2e/details.spec.ts:204:1 › comment C2 (§4.4): with the field open, „Zapisz” and „Anuluj” are inside the viewport and above the tab bar (278ms)
  ✓   28 [webkit-iphone] › tests/e2e/details.spec.ts:227:1 › comments AC17/S3/AC2: Home and Transakcje show the first line; the last editor is named to both members; a comment clears only its writer's highlight (1.4s)
  ✓   29 [webkit-iphone] › tests/e2e/details.spec.ts:276:1 › comments phone fit: with a short viewport the field and Zapisz stay visible and the page body is pinned (328ms)
  ✓   30 [webkit-iphone] › tests/e2e/details.spec.ts:305:1 › opening AC20/AC21: a row opened from Transakcje, Home or Miesiąc keeps its paint until details replace it, clears for the opener only, comes back by client Back without a reload, and stays cleared on every later list; the untouched row and the other member keep theirs (2.1s)
  ✓   31 [webkit-iphone] › tests/e2e/details.spec.ts:375:1 › opening S5: lists, hovered rows, Podziel/Połącz and their Back links, and a paired partner's link do not clear before an explicit open; the tap does (4.4s)
  ✓   32 [webkit-iphone] › tests/e2e/details.spec.ts:423:1 › C1/C2 (2026-10-15): Komentarz sits directly under Kategoria, before Opis z banku and Ustawienia (246ms)
  ✓   33 [webkit-iphone] › tests/e2e/drawers-at-once.spec.ts:35:1 › single drawer: the list and the row's tick are on the first paint while the toggle is still on its way (3.6s)
  ✓   34 [webkit-iphone] › tests/e2e/drawers-at-once.spec.ts:47:1 › single drawer: a pick before the toggle lands is held (glint) and applied when it lands (3.4s)
  ✓   35 [webkit-iphone] › tests/e2e/drawers-at-once.spec.ts:61:1 › bulk drawer: the list is there at once; the warning arrives later in its reserved room (4.6s)
  ✓   36 [webkit-iphone] › tests/e2e/drawers-at-once.spec.ts:91:1 › bulk: rooms whose parts arrive hidden collapse when the screen is quiet (3.8s)
  ✓   37 [webkit-iphone] › tests/e2e/drawers-at-once.spec.ts:99:1 › bulk: a finger on the sheet when the counts land keeps the gap (3.8s)
  ✓   38 [webkit-iphone] › tests/e2e/home-cards-frame.spec.ts:11:1 › home cards #88: header icon, short bar, tight rows, as frame E5 (315ms)
  ✓   39 [webkit-iphone] › tests/e2e/home.spec.ts:28:1 › seen: a direct Transakcje visit does not open the app; Home, returning to the foreground and Odśwież do (577ms)
  ✓   40 [webkit-iphone] › tests/e2e/home.spec.ts:46:1 › highlight: a pick, a bulk pick and an own-transfer mark clear only the editor's new rows, at once, after Cofnij and after reload (4.0s)
  ✓   41 [webkit-iphone] › tests/e2e/home.spec.ts:104:1 › days: Dziś above the 852 pt fold, every day of the week in full, only earlier new rows behind the button, and Odśwież reads without a sync (496ms)
  ✓   42 [webkit-iphone] › tests/e2e/home.spec.ts:147:1 › banners: a red banner has no dismiss; a consent banner dismissed at its level stays away until a worse level, and a renewal does not bring it back (1.7s)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓   43 [webkit-iphone] › tests/e2e/home.spec.ts:193:1 › #52: Home's bulk pick sends the months of the rows it holds and writes only the selected new rows; select-all on a day with none uncategorised adds nothing; Transakcje sends the selected rows’ months (4.2s)
  ✓   44 [webkit-iphone] › tests/e2e/miesiac.spec.ts:72:1 › AC6: one switcher shares its month through both tabs; forward is disabled on the current month, whose link opens its uncategorised rows (678ms)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓   45 [webkit-iphone] › tests/e2e/miesiac.spec.ts:101:1 › AC33/AC7/AC38: a complete past month closes in one tap, records who and when, shows closed on both tabs, and the unlock sheet's Anuluj keeps it closed while Odblokuj opens it (950ms)
  ✓   46 [webkit-iphone] › tests/e2e/miesiac.spec.ts:145:1 › AC34: closing a month with gaps asks first and names exactly what is missing; Anuluj writes nothing; Zamknij mimo to closes (604ms)
  ✓   47 [webkit-iphone] › tests/e2e/miesiac.spec.ts:169:1 › soft close AC6–AC9/AC12: the closed line names who, the change count opens exactly the changed rows, the filter clears, re-closing recounts, and the unlock sheet says what it does (708ms)
  ✓   48 [webkit-iphone] › tests/e2e/miesiac.spec.ts:209:1 › past open month: a four-row preview, an overflow link to the filtered list, and a pick from the preview updates count and list (879ms)
  ✓   49 [webkit-iphone] › tests/e2e/miesiac.spec.ts:247:1 › #95 AC1: the title left and the switcher right on one row, the period beneath (261ms)
  ✓   50 [webkit-iphone] › tests/e2e/miesiac.spec.ts:258:1 › #95 AC2–AC7: Pozostałe expands in order without navigating, with chevrons and two ways to fold, figures and bar unchanged; a member line opens the month's filtered list (799ms)
  ✓   51 [webkit-iphone] › tests/e2e/miesiac.spec.ts:303:1 › #95 AC8: entry, reload, tab re-entry and both directions of month switching start collapsed (846ms)
  ✓   52 [webkit-iphone] › tests/e2e/miesiac.spec.ts:343:1 › pressed: Miesiąc's lines get an 8 px rounded #EFEBDF layer that moves nothing; tab bar, month arrows, filter button, a Więcej row, a transaction row and its badge press #EFEBDF; an accent button #185A4A, a disabled one nothing (1.9s)
  ✓   53 [webkit-iphone] › tests/e2e/pairing.spec.ts:29:1 › Sosna AC10/14/17/12/18/AC5: an upload, a repeat and an older file show the current balance and a masked account, never an alarm; a file over 1 MB is refused before it is sent (700ms)
  ✓   54 [webkit-iphone] › tests/e2e/pairing.spec.ts:125:1 › pairing AC16/31/32/33, T3–T6, S15/16: an offer on both sides, the picker, both sides marked on the list, an immediate break, Cofnij, a broken row offered again; Połącz only in ⋯ for an ordinary row; cash, hold, pre-2026 and bad ids never reach the picker; an unsafe wroc is ignored (2.2s)
  ✓   55 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then back link — same rows held, same place (2.1s)
  ✓   56 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then browser Back — same rows held, same place (2.0s)
  ✓   57 [webkit-iphone] › tests/e2e/place-memory.spec.ts:78:1 › Home: scrolled down, details, then the back link — same place (1.8s)
  -   58 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:86:1 › fidelity shots
  -   59 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:118:1 › fidelity shots K1-K3: the category screen
  -   60 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:168:1 › fidelity shots P1-P7: the split
  -   61 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:255:1 › fidelity shots package 4: M1, M2 (Miesiąc), C1, C2 (comment in place), Home's seven days
  -   62 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:335:1 › fidelity shots #99: the pressed state (§4.7)
  -   63 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:371:1 › fidelity shots package 3: L1, L2, L3, L4, L3b, L5 (the transaction list)
  -   64 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:454:1 › fidelity shots package 1: P1 (a tab tap: Miesiąc highlighted at once over the old screen, the loading glint)
  -   65 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:479:1 › fidelity shots package 1: 1e (#119) the category sheets at once and after the counts land
  ✓   66 [webkit-iphone] › tests/e2e/search-filters.spec.ts:37:3 › search first, then „Bez kategorii” applies (Pokaż wyniki) (1.1s)
  ✓   67 [webkit-iphone] › tests/e2e/search-filters.spec.ts:37:3 › search first, then „Bez kategorii” applies (Back) (1.1s)
  ✓   68 [webkit-iphone] › tests/e2e/search-filters.spec.ts:51:1 › filter on with a search, then switching it off brings the categorised match back (1.6s)
before filter: http://localhost:3100/transakcje?q=oldd6ac33&miesiac=2026-07 after: http://localhost:3100/transakcje?miesiac=2026-05&q=oldd6ac33&bez=1
  ✓   69 [webkit-iphone] › tests/e2e/search-filters.spec.ts:64:1 › search whose matches start months back (the switcher follows them), then „Bez kategorii” applies (4.6s)
urls: /transakcje/filtry?q=latd6ac33&miesiac=2026-09 -> /transakcje/filtry?q=latd6ac33&miesiac=2026-09 -> /transakcje/filtry?miesiac=2026-09&q=latd6ac33&bez=1 -> /transakcje/filtry?miesiac=2026-09&q=latd6ac33&bez=1 -> /transakcje?q=latd6ac33&miesiac=2026-09 -> /transakcje?q=latd6ac33&miesiac=2026-09 -> /transakcje?miesiac=2026-09&q=latd6ac33&bez=1 -> /transakcje?miesiac=2026-06&q=latd6ac33&bez=1 -> /transakcje?miesiac=2026-06&q=latd6ac33&bez=1 final: http://localhost:3100/transakcje?miesiac=2026-06&q=latd6ac33&bez=1
  ✓   70 [webkit-iphone] › tests/e2e/search-filters.spec.ts:99:1 › production-like latency on every request from the start: typed search, then „Bez kategorii” applies (9.1s)
list before: http://localhost:3100/transakcje?q=cld6ac33&miesiac=2026-09
list after: http://localhost:3100/transakcje?miesiac=2026-08&q=cld6ac33&bez=1
  ✓   71 [webkit-iphone] › tests/e2e/search-filters.spec.ts:129:1 › the search lands on a closed month: „Bez kategorii” still applies (4.4s)
  ✓   72 [webkit-iphone] › tests/e2e/search-filters.spec.ts:157:1 › Filtry tapped while the typed search is still loading: the filters screen and the list keep the search (6.7s)
  ✓   73 [webkit-iphone] › tests/e2e/search-filters.spec.ts:178:1 › the month follow does not overwrite the filtered address while it is still loading (4.6s)
  ✓   74 [webkit-iphone] › tests/e2e/shell.spec.ts:12:1 › PWA: Polish document, iOS standalone metadata, fetchable manifest and PNG install icons (370ms)
  ✓   75 [webkit-iphone] › tests/e2e/shell.spec.ts:32:1 › safe-area inset declarations protect content and the bottom bar (249ms)
  ✓   76 [webkit-iphone] › tests/e2e/shell.spec.ts:43:1 › the 390 pt column and fixed tab bar are both centred on a wide viewport (260ms)
  ✓   77 [webkit-iphone] › tests/e2e/shell.spec.ts:57:1 › Figtree with Polish coverage, tabular numerals, and exact design colours (252ms)
  ✓   78 [webkit-iphone] › tests/e2e/shell.spec.ts:98:1 › opens on Home; four tabs in order, pinned to the bottom, mark the active route and switch screens by tap (950ms)
  ✓   79 [webkit-iphone] › tests/e2e/shell.spec.ts:124:1 › a nested missing route keeps its parent tab active; an unrelated lookalike path never activates Transakcje (264ms)
  ✓   80 [webkit-iphone] › tests/e2e/shell.spec.ts:133:1 › runtime assets stay on this origin; utilities are emitted only from src (796ms)
  ✓   81 [webkit-iphone] › tests/e2e/shell.spec.ts:174:1 › #115 AC1/AC2: a tab tap highlights the tab at once, keeps the old screen, and shows the glint until the new screen is in (2.1s)
  ✓   82 [webkit-iphone] › tests/e2e/shell.spec.ts:197:1 › #115 AC1: a second tab tap during a load wins — its tab is highlighted and its screen arrives (3.1s)
  ✓   83 [webkit-iphone] › tests/e2e/shell.spec.ts:212:1 › #115 AC3: a navigation answered quickly never shows the glint (1.1s)
  ✓   84 [webkit-iphone] › tests/e2e/split.spec.ts:58:1 › AC4/AC5/AC7–AC10/AC12: initial state, focus, the remainder at each keystroke, red and Maksymalnie when over, empty/zero/odd input, remove, Back (836ms)
  ✓   85 [webkit-iphone] › tests/e2e/split.spec.ts:117:1 › AC6: the part picker offers eight eligible frequent tiles, no header or memory, and excludes the remainder, the other parts and own transfers on all three entry paths; its Back returns (627ms)
  ✓   86 [webkit-iphone] › tests/e2e/split.spec.ts:143:1 › AC11/AC15/AC3: one save shows the ordered parts and the source line; Edytuj reopens; no pairing or memory offered (734ms)
  ✓   87 [webkit-iphone] › tests/e2e/split.spec.ts:173:1 › AC11: a network failure keeps the entries and saves nothing; a retry saves (626ms)
  ✓   88 [webkit-iphone] › tests/e2e/split.spec.ts:190:1 › AC15/AC16: twenty parts — whole amount and two badges with +18 on the list, every part on the details (438ms)
  ✓   89 [webkit-iphone] › tests/e2e/split.spec.ts:216:1 › AC16/§4: at 390 pt a long category pair both fit and the longer name ellipsises (285ms)
  ✓   90 [webkit-iphone] › tests/e2e/split.spec.ts:241:1 › AC17/AC19: per-category rows show the part, the whole and the badges; long-pressing one appearance selects all three; a plain row is unchanged; Back returns to the view (2.0s)
  ✓   91 [webkit-iphone] › tests/e2e/split.spec.ts:281:1 › AC26: a bulk pick over a split row and a plain one writes the plain row, skips the split one, says so, and leaves the split unchanged (1.6s)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓   92 [webkit-iphone] › tests/e2e/split.spec.ts:299:1 › AC30: a split cash entry's sheet links the read-only category to Podziel; amount, date and note stay editable, keep the split, and a smaller amount drops it (1.2s)
  ✓   93 [webkit-iphone] › tests/e2e/split.spec.ts:325:1 › AC32: from Transakcje and from Home, a save and a client Back redraw the badges, and removing the parts redraws the plain badge, with no document reload (2.6s)
[WebServer] save_split failed SP002
  ✓   94 [webkit-iphone] › tests/e2e/split.spec.ts:355:1 › §8: a hold booked mid-edit gets the exact copy, its draft is discarded, „Otwórz zaksięgowaną” opens the booked row, and neither row is saved (704ms)
  ✓   95 [webkit-iphone] › tests/e2e/transakcje.spec.ts:67:1 › AC8–AC14: bounded month, resolved dates, search, filters, uncategorised count and nets (2.0s)
  ✓   96 [webkit-iphone] › tests/e2e/transakcje.spec.ts:119:1 › AC17: three keyset pages, ties at both boundaries, and an insert above the cursor (710ms)
  ✓   97 [webkit-iphone] › tests/e2e/transakcje.spec.ts:158:1 › AC9/AC13: both views list the same filtered rows and address-based sorting preserves the URL state (617ms)
  ✓   98 [webkit-iphone] › tests/e2e/transakcje.spec.ts:193:1 › gestures AC15/AC16: right opens that row's category, left that row's empty comment, on a bank, a pending hold and a cash row (697ms)
  ✓   99 [webkit-iphone] › tests/e2e/transakcje.spec.ts:214:1 › gestures AC15/AC16/edge: short and edge right swipes open nothing; in a closed month a right swipe opens the drawer (soft close) and a left the comment (637ms)
  ✓  100 [webkit-iphone] › tests/e2e/transakcje.spec.ts:234:1 › gestures regression: badge tap, long-press selection and vertical drag remain distinct from swipes (1.3s)
  ✓  101 [webkit-iphone] › tests/e2e/transakcje.spec.ts:263:1 › bulk AC27/AC21/AC26/AC28: long-press selection, overwrite warning, no memory by default, selected rows only, own-transfer mark, one Cofnij each (3.1s)
  ✓  102 [webkit-iphone] › tests/e2e/transakcje.spec.ts:342:1 › selection: all uncategorised reaches beyond page one under a filter, and a changed address ends the selection (3.8s)
  ✓  103 [webkit-iphone] › tests/e2e/transakcje.spec.ts:376:1 › #50: an own-transfer pick and back update a page-2 day net without losing pages or scroll; another member's edit follows on render (5.3s)
  ✓  104 [webkit-iphone] › tests/e2e/transakcje.spec.ts:414:1 › #51: Transakcje and Home show the other member's later category; an immediate Cofnij restores screen and database (4.7s)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓  105 [webkit-iphone] › tests/e2e/transakcje.spec.ts:460:1 › #51 round 2: a picked new row stays cleared across renders while an untouched new row stays new (1.2s)
  ✓  106 [webkit-iphone] › tests/e2e/transakcje.spec.ts:523:1 › holds AC11: a pending hold's amount is in secondary ink with an hourglass beneath and screen-reader text, otherwise drawn as its booked twin, in the list, the by-category view and Miesiąc's preview (459ms)
3b WebKit prepend delta px: 0.5 overflow-anchor support: true
  ✓  107 [webkit-iphone] › tests/e2e/transakcje.spec.ts:602:3 › 3b held stream › AC2: prepend preserves visible anchor within 1 px, reaches today in order and stops requesting (1.4s)
  ✓  108 [webkit-iphone] › tests/e2e/transakcje.spec.ts:634:3 › 3b held stream › empty opening automatically loads newer rows and never draws an empty state (627ms)
  ✓  109 [webkit-iphone] › tests/e2e/transakcje.spec.ts:642:3 › 3b held stream › AC1: scrolling down crosses both month boundaries without a tap (753ms)
  ✓  110 [webkit-iphone] › tests/e2e/transakcje.spec.ts:649:3 › 3b held stream › §4.1/AC34: older row pick never flashes back; other member wins after refresh; whole-day net changes (5.7s)
  ✓  111 [webkit-iphone] › tests/e2e/transakcje.spec.ts:698:3 › 3b held stream › §4.1: a comment changed by the other member replaces my standing comment after the next refresh (1.7s)
  ✓  112 [webkit-iphone] › tests/e2e/transakcje.spec.ts:726:3 › 3b held stream › failed re-read preserves rows and standing patch silently; the next render retries (1.1s)
AC31 second hold events: [
  {
    type: 'pointerdown',
    trusted: false,
    pointerType: 'touch',
    pointerId: 1,
    x: 196.5,
    y: 217.75,
    time: 2651,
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
    time: 3538,
    top: 182.5,
    scrollY: 0
  }
]
  ✓  113 [webkit-iphone] › tests/e2e/transakcje.spec.ts:746:3 › 3b held stream › AC31: select-all includes unseen months; manual selection spans months; address resets selection (5.3s)
  ✓  114 [webkit-iphone] › tests/e2e/transakcje.spec.ts:786:3 › 3b held stream › Miesiąc select-all is bounded despite uncategorised rows in other months (1.7s)
  ✓  115 [webkit-iphone] › tests/e2e/transakcje.spec.ts:801:3 › 3b held stream › cash added by another session enters held range on refresh without a jump or restart (2.0s)
  ✓  116 [webkit-iphone] › tests/e2e/transakcje.spec.ts:839:3 › 3b held stream › cash edit inside held range returns without restarting at the opening page (2.2s)
  ✓  117 [webkit-iphone] › tests/e2e/transakcje.spec.ts:906:3 › list 4 stream screen › AC3/AC36: follows only after header crosses top, back up, replaceState without navigation or history; reload opens newest available day (1.2s)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓  118 [webkit-iphone] › tests/e2e/transakcje.spec.ts:930:3 › list 4 stream screen › AC4: next and previous jump from the followed middle month, push history; boundaries disable arrows; empty target follows actual rows (1.2s)
  ✓  119 [webkit-iphone] › tests/e2e/transakcje.spec.ts:961:3 › list 4 stream screen › AC5/AC6/AC7: one name-only header per paged month; whole-day net across page split; no account strip and account remains (1.1s)
  ✓  120 [webkit-iphone] › tests/e2e/transakcje.spec.ts:982:3 › list 4 stream screen › AC5/AC30: one-month category sort has its month header and banner directly beneath it (558ms)
  ✓  121 [webkit-iphone] › tests/e2e/transakcje.spec.ts:990:3 › list 4 stream screen › AC27/AC29: Miesiąc category link is bounded; arrows keep category and switch only the month (897ms)
  ✓  122 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1014:3 › list 4 stream screen › AC30/AC35: two closed banners belong under their headers; unlock sheet and action name banner month even while switcher names another (1.4s)
  ✓  123 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1047:3 › list 4 stream screen › AC36 refresh: rewritten month keeps selection, picks, comment and every painted scroll position; genuine top stays top (2.8s)
  ✓  124 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1114:3 › list 5 header and search display › AC8/AC9: top header replaces chips totals toggle; opaque pinned bar returns to full header and follows at its bottom (1.0s)
  ✓  125 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1148:3 › list 5 header and search display › AC10: both counters count filters not search/sort/range; repeated accounts count as one (1.1s)
  ✓  126 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1164:3 › list 5 header and search display › AC24 display: all-history line covers unloaded matches; month sums, no day lines, row dates; clear removes q only (1.2s)
  ✓  127 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1192:3 › list 5 header and search display › §4.9 pressed: filter, clear and compact arrows paint without moving (824ms)
  ✓  128 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1215:3 › list 5 header and search display › AC24 display: one-month locative, currency dash, no-match zero; typing waits then replaces address (885ms)
  ✓  129 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1278:3 › list-6 filters flow › AC11 current address populates every section; static route and no tabs (588ms)
  ✓  130 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1293:37 › list-6 filters flow › AC12 several filters apply across months using Pokaż wyniki (694ms)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓  131 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1293:37 › list-6 filters flow › AC12 several filters apply across months using browser Back (718ms)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓  132 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1309:3 › list-6 filters flow › AC18 clear stays on screen, resets all filters but preserves sort and search (605ms)
  ✓  133 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1325:3 › list-6 filters flow › AC20/AC21 sort sheet chooses largest first in the selected month only (779ms)
  ✓  134 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1343:3 › list-6 filters flow › AC22/AC23 picker search, eight tiles, groups and two-category OR; no write requests (908ms)
  ✓  135 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1363:38 › list-6 filters flow › picker browser Back preserves new selection (722ms)
  ✓  136 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1363:38 › list-6 filters flow › picker browser Back preserves cleared selection (676ms)
  ✓  137 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1375:3 › list-6 filters flow › reload keeps pending amount; browser Back applies it; invalid and reversed ranges (1.0s)
  ✓  138 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1393:3 › list-6 filters flow › inactive category is first, selected, and can be removed (708ms)
  ✓  139 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1403:3 › list-6 filters flow › AC28 switches changed/gaps off and returns to the stream (726ms)
  ✓  140 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1417:3 › list-6 filters flow › direct filters URL with clean storage pushes the list (467ms)
  ✓  141 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1427:3 › list-6 filters flow › typed identical pending URL must not reuse a stale list origin (856ms)
  ✓  142 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1438:3 › list-6 filters flow › typed different URL discards abandoned filters (828ms)
  ✓  143 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1448:3 › list-6 filters flow › stale picker hand-back must not overwrite a different typed filters URL (309ms)
  ✓  144 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1460:3 › list-6 filters flow › §4.9 category search field has a pressed state (687ms)
  ✓  145 [webkit-iphone] › tests/e2e/wiecej.spec.ts:21:1 › AC13: Więcej shows healthy banks, today's backup, the signed-in member by name, the household when set, and the job-4 links; the other member sees their own name (511ms)
[WebServer] category add failed FH001
[WebServer] category add failed FH002
[WebServer] category add failed FH003
  ✓  146 [webkit-iphone] › tests/e2e/wiecej.spec.ts:70:1 › Kategorie AC1/AC2/AC18: add names three distinct failures, offers Inne, then the category appears in the list and the drawer in its group's colour (1.1s)
[WebServer] category rename failed FH001
  ✓  147 [webkit-iphone] › tests/e2e/wiecej.spec.ts:107:1 › Kategorie AC2/AC3/AC6/AC7: a rename shows on the row, the drawer and Miesiąc; retiring leaves the old transactions their badge but the picker without it; restoring brings it back (1.7s)
  ✓  148 [webkit-iphone] › tests/e2e/wiecej.spec.ts:153:1 › Kategorie AC7/§4.1: every menu in a scrolling iPhone list works; inactive rows dim their text and dot but not their menu (4.0s)
  ✓  149 [webkit-iphone] › tests/e2e/wiecej.spec.ts:216:1 › Sprzedawcy AC9/§4.2/§9/AC17: one row per pair and per settings-only merchant, counts that ignore paired and expired holds, name and kind from the latest visible row, texts, order, and chips that count what they show (918ms)
  ✓  150 [webkit-iphone] › tests/e2e/wiecej.spec.ts:321:1 › Sprzedawcy AC10/AC11/AC14: change a merchant's category and turn always-ask on and off through the sheet; forget a pair and a settings-only row (1.3s)
  ✓  151 [webkit-iphone] › tests/e2e/wiecej.spec.ts:375:1 › Połączenia AC10: a renewal box with the four steps verbatim and the command for the card's own bank, which Kopiuj copies (298ms)
  ✓  152 [webkit-iphone] › tests/e2e/wiecej.spec.ts:428:1 › manual balances › manual AC2/AC3/AC6/AC7/AC14/AC23: Więcej creates an item in each group, refuses bad names, and Home shows it in a row that is not a control (2.5s)
  ✓  153 [webkit-iphone] › tests/e2e/wiecej.spec.ts:468:1 › manual balances › manual AC4/AC5/AC12/AC13/AC25/AC26: the item screen focuses the amount, shows the change bar after it, keeps history, refuses bad renames, and archives only after confirmation (2.6s)

  8 skipped
  145 passed (4.4m)

Command exit status: 0
```

### `python3 tests/usage/mutate.py`

```text
build-sha-not-shortened: exit=1, caught by 1 baseline-passing tests
catalogue-empty: exit=1, caught by 6 baseline-passing tests
sanitize-drop-valid: exit=1, caught by 55 baseline-passing tests
sanitize-accept-unknown: exit=1, caught by 2 baseline-passing tests
sanitize-pass-all: exit=1, caught by 53 baseline-passing tests
route-return-raw: exit=1, caught by 3 baseline-passing tests
route-omit-home: exit=1, caught by 2 baseline-passing tests
count-off-by-one: exit=1, caught by 1 baseline-passing tests
scroll-off-by-one: exit=1, caught by 1 baseline-passing tests
search-off-by-one: exit=1, caught by 1 baseline-passing tests
hours-off-by-one: exit=1, caught by 1 baseline-passing tests
negative-hours-accepted: exit=1, caught by 1 baseline-passing tests
version-pass-all: exit=1, caught by 1 baseline-passing tests
scrub-disabled: exit=1, caught by 2 baseline-passing tests
scrub-allow-all-events: exit=1, caught by 2 baseline-passing tests
autocapture-on: exit=1, caught by 1 baseline-passing tests
queue-51: exit=1, caught by 1 baseline-passing tests
identify-without-reset: exit=1, caught by 1 baseline-passing tests
track-without-sanitize: exit=1, caught by 1 baseline-passing tests
standalone-always-false: exit=1, caught by 1 baseline-passing tests
person-wrong-member: exit=1, caught by 1 baseline-passing tests
mount-starts-before-load: exit=1, caught by 2 baseline-passing tests
mount-timeout-synchronous: exit=1, caught by 1 baseline-passing tests
relay-leak-headers: exit=1, caught by 1 baseline-passing tests
relay-wrong-host: exit=1, caught by 1 baseline-passing tests
relay-open-proxy: exit=1, caught by 3 baseline-passing tests
relay-failure-200: exit=1, caught by 1 baseline-passing tests
matcher-includes-ingest: exit=1, caught by 1 baseline-passing tests
no-key-imports: exit=1, caught by 1 baseline-passing tests
Passing tests killed at least once: 80/80
Not killed: []
```

Does this step meet its criteria? No.
