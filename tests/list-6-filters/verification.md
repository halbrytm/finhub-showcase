# #111 / list-6 — independent verifier verdict

Implementation reviewed: `73fe5b4`. Only files under `tests/` changed. No implementation, config,
schema, dependency, production command, or existing acceptance expectation was changed.

## Findings

1. **Picker browser Back discards selections and clearing.** Both failing browser cases receive
   `KategoriaVerifier category 0`, instead of the new two-category selection or `Wszystkie kategorie`.
   `category-picker-screen.tsx:77–84` calls `handBack` only from its own buttons, not browser Back;
   `filters-flow.ts:60–75` then treats the parent restored at its older URL as a fresh direct screen.
2. **Stale records are not tied to a history entry.** A typed URL equal to abandoned `pending` is
   considered a continuation (`filters-flow.ts:69–70`); applying goes to `/wiecej` instead of the list.
   A stale `returning` record also overrides a *different* typed URL (`filters-flow.ts:61–66`): the
   selected income direction becomes unchecked and old categories are adopted.
3. **Amount sorting is not implemented by the list path.** The sheet writes `sort=kwota-malejaco`,
   closes, and correctly confines results to the month, but the first result is `VF-6` (700 zł), not
   `VF-LARGE` (1000.50 zł). The earlier focused run gave `VF-3` (400 zł). Independently traced:
   `transakcje/page.tsx:71` calls `buildMonthPage` without sort; `view.ts:336–337` orders by date/id;
   `stream.ts:322–325` does the same for later pages. This lies in pre-existing list code, but fails
   this brief's explicit AC21 wiring requirement. The full regression run happened to put the largest
   UUID first and passed a first-row-only assertion; the final test additionally asserts the **whole**
   amount order, not a fortunate first row. Its final run failed the retained first-row assertion.
4. **Unchanged filter-free screens retain one-month mode.** `filters-flow.ts:137–138` bypasses
   `applyFromScreen` if `pending === from`. Spec §4.3 says applying with no active filter drops
   `zakres`; no exception for an unchanged screen is stated. The brief asks to judge this deliberate
   deviation: it fails the spec as written. Keep the failing test unless the owner changes the spec.
5. **Picker search lacks pressed feedback.** §4.9/browser probe expected the standard pressed fill
   `rgb(239, 235, 223)` while held; it remained white. Its label has no pressed utility/layer
   (`category-picker-screen.tsx:120`). Other new controls have the shared pressed classes/layers by
   source inspection; this is the missing field.

## Per-criterion verdict

| Criterion | Verdict | Evidence |
|---|---|---|
| AC11 | satisfied | `transakcje.spec.ts`, `AC11 current address populates every section; static route and no tabs`: all sections, two checked accounts, direction, category, amounts and four switches; 16 px amount input. |
| AC12 | not satisfied | Both normal button/Back tests pass across months and one additional Back leaves Transakcje. Direct/stale-address application fails (`typed identical pending URL…`); picker changes are also lost on browser Back (§4.7). |
| AC18 | satisfied | `AC18 clear stays on screen…`: all filters reset, search/sort preserved, zakres removed. Existing model assertions also pass. |
| AC20 | satisfied | `AC20/AC21 sort sheet…` executes all AC20 assertions successfully: four options, current checked, closes and updates field. The later list-order assertion fails AC21, not the sheet. Model suite checks all option texts/order. |
| AC21 wiring | not satisfied | Correct applied sort/month, wrong first result and missing amount-order implementation (finding 3). |
| AC22 | satisfied | `AC22/AC23 picker…`: eight tiles, search, toggling, no merchant-memory control or write request. `pages.test.ts`: membership first, route wrappers use only readers, actual choice reader permits only SELECT chains/categories and transactions, never merchant-memory tables. Groups are rendered from the verified model (source audit). No separate database-state e2e added. |
| AC23 wiring | satisfied | `AC22/AC23 picker…`: two picks, `Gotowe · 2`, category label handed back, either category kept and third excluded. Split calculation belongs to previously verified model/domain work, not re-derived here. |
| AC28 screen | satisfied | Closed previous month, changed/gaps switches checked; both switched off, applying removes zakres and displays an older month's row. Cleanup in finally. |
| AC37 | not testable as written in this environment | Physical owner-iPhone edge swipe not available. WebKit browser Back on L3 is tested and passes, but is not proof of the physical iOS gesture. |
| §4.7 picker Back | not satisfied | Both new selection and clearing are lost on browser Back; Done path passes. |
| §4.3 applying no filters | not satisfied | `flow.test.ts`, `applying an unchanged screen…`: expected `miesiac=2026-10`, received null (no replacement). |
| §4.9 pressed states | not satisfied | `category search field has a pressed state`: white instead of pressed fill while held. |

## Adversarial coverage

- `1 000,5` survives reload as `1000,5`, writes `od=1000.5`, and Back leaves only the 100050-grosz row: pass.
- `abc` removes the amount bound; od=200/do=100 yields `Nic nie pasuje`: pass.
- Ordinary L3 browser Back and footer application, followed by another Back: pass, no extra list entry.
- Picker browser Back after adding/clearing picks: fail. Explicit Done, including inactive-category removal: pass.
- Retired category is first, checked, removable: pass.
- Clean directly typed screen pushes the matching list: pass. Different abandoned pending URL: pass.
- Identical abandoned pending URL and stale picker hand-back into a different direct URL: fail.
- Malformed storage (`{`, `null`, `{}`, non-string pending), denied storage, wrong-origin list,
  not-yet-entered screen, live picker: pure tests pass (denied storage is checked for no crash, **not**
  for successful application; implementation documents that it loses the hand-over).
- Closed previous month instead of current/future month, dates computed from Warsaw today: pass.

## Mutations (outside repository)

Copy: `/tmp/finhub-list6-mutations-h93a_uc9`, only source, shared pure modules, configuration and
these tests, with existing node_modules linked. No real data/credentials copied. Original repository
implementation never edited. The copy's baseline, before adding the unchanged-scope failing test,
passed all 15 new tests.

| Mutation | Result |
|---|---|
| `listApplies` always returns null | caught by repeated-filter application and dropping last filter: 2 failures |
| remove picker `requireMember()` | caught by refusal before reads and required guard call: 2 failures |
| add picker `merchant_settings.delete()` | caught by unexpected client operation in reader-only route: 1 failure |

## Frame/deviation and unrequested-work audit

- Always-16 px amount fields: accepted implementation choice; brief explicitly requires >=16 px on
  focus for iOS, so this is not a defect. Browser computed style confirms 16 px.
- Checkbox/switch/radio roles, link category field and button sort field: consistent with the declared
  interaction, and exercised through role-based locators. This does not claim keyboard arrow-radio
  behaviour was checked.
- `Nieznana kategoria` fallback: additional product copy, not specified; disclose to /pm-cpo.
- Unchanged-screen no-op: deliberate additional exception; rejected against §4.3 above.
- Native-dialog Escape/backdrop closing and refused-storage no-crash handling are additional defensive
  behaviours; no database/server write or schema change appeared in the commit.
- Source audit matches supplied frame sizing/colours in the main controls, except the missing search
  pressed state. This is not a final rendered-frame judgement: step 7's seeded screenshots and
  /pm-cpo review, and owner's physical iOS swipe, remain unperformed.

## Commands, reproducibility and cleanup

- `npm run typecheck`: exit 0. `npm run lint`: exit 0, one existing `_raw` warning in split-s2.
- First plain `npm test`: 2583 passed / 1 failed / 1 skipped. Failure was the existing verifier-wrapper
  default-effort test because this verifier session inherits `FINHUB_CODEX_VERIFIER_EFFORT=medium`.
  Checked the actual override and script's handling; no test changed. Final full run removed **only**
  that override (`env -u FINHUB_CODEX_VERIFIER_EFFORT npm test`) and failed only the new §4.3 test:
  **2584 passed / 1 failed / 1 skipped**. Independently, subtracting our 15 passing + 1 failing tests
  re-derives **2569 existing passes**, not merely the implementer's claim.
- Full `npm run test:e2e`: **118 passed / 4 failed / 6 skipped**, before strengthening amount order and
  adding the pressed-field probe. Counting the actual pass lines excluding this new describe yields
  **107 existing passes**. No unexplained existing regression in that run.
- Final task-focused browser command: **10 passed / 6 failed** (all findings retained). Full regression
  was not rerun after those two test-only strengthenings; final subset was.
- Final `npm test -- list-6`: **21 passed / 1 failed** (includes 6 previously existing model tests).
- Initial test-harness mistakes were corrected, not acceptance expectations: waiting for the tab's
  navigation before replacing/reloading its history entry; using a previous month which is legal to
  close; invented UUIDs instead of intentionally-invalid IDs; allowing Promise's `then` lookup on
  the mock client. No failing implementation assertion was deleted or weakened.
- E2e uses snapshot restoration and global teardown's local migration replay; AC28 additionally
  clears its closure in finally. Vitest's established cleanup leaves invented rows removed. Final
  local SQL counts below confirm zero transactions, accounts, users, members, merchant settings,
  merchant mappings and closures. Original local transaction count before tests was also zero.
- No existing test expectation changed: only appended the flow describe, new Vitest suites, and this
  report. No production deploy/push performed.

## Verbatim command output

The following blocks are actual captured output, not proposed commands. Full final Vitest,
full browser regression, final browser subset and mutation outputs are pasted without rewriting.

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

### env -u FINHUB_CODEX_VERIFIER_EFFORT npm test

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run


 RUN  v4.1.11 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
 ❯ tests/list-6-filters/flow.test.ts (11 tests | 1 failed) 5ms
     × §4.3 applying an unchanged screen with no filters still leaves one-month mode 2ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/list-6-filters/flow.test.ts > list-6 pending URL contract (§4.5) > §4.3 applying an unchanged screen with no filters still leaves one-month mode
AssertionError: expected null to be 'miesiac=2026-10' // Object.is equality

- Expected:
"miesiac=2026-10"

+ Received:
null

 ❯ tests/list-6-filters/flow.test.ts:35:59
     33|     const origin = 'miesiac=2026-10&zakres=miesiac';
     34|     const record = enterFilters(openFilters(origin, origin), origin).r…
     35|     expect(listApplies(record, origin, now, () => false)).toBe('miesia…
       |                                                           ^
     36|   });
     37|   it('does not apply on the wrong list or before entering/while a pick…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 191 passed (192)
      Tests  1 failed | 2584 passed | 1 skipped (2586)
   Start at  19:54:48
   Duration  164.13s (transform 895ms, setup 0ms, import 3.70s, tests 148.31s, environment 8ms)
```

### npm test -- list-6

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run list-6


 RUN  v4.1.11 /path/to/finhub

 ❯ tests/list-6-filters/flow.test.ts (11 tests | 1 failed) 5ms
     × §4.3 applying an unchanged screen with no filters still leaves one-month mode 2ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/list-6-filters/flow.test.ts > list-6 pending URL contract (§4.5) > §4.3 applying an unchanged screen with no filters still leaves one-month mode
AssertionError: expected null to be 'miesiac=2026-10' // Object.is equality

- Expected:
"miesiac=2026-10"

+ Received:
null

 ❯ tests/list-6-filters/flow.test.ts:35:59
     33|     const origin = 'miesiac=2026-10&zakres=miesiac';
     34|     const record = enterFilters(openFilters(origin, origin), origin).r…
     35|     expect(listApplies(record, origin, now, () => false)).toBe('miesia…
       |                                                           ^
     36|   });
     37|   it('does not apply on the wrong list or before entering/while a pick…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 2 passed (3)
      Tests  1 failed | 21 passed (22)
   Start at  19:57:53
   Duration  322ms (transform 80ms, setup 0ms, import 145ms, tests 13ms, environment 0ms)
```

### npm run test:e2e (full regression, prior to final two test strengthenings)

```text

> finhub@0.1.0 pretest:e2e
> playwright install webkit


> finhub@0.1.0 test:e2e
> playwright test

[WebServer] (node:52272) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52296) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52296) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52339) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52338) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52337) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52344) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52340) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52343) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52345) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52342) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52341) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52346) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52370) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)

Running 128 tests using 1 worker

(node:52425) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓    1 [webkit-iphone] › tests/e2e/auth.spec.ts:19:1 › AC1: signed-out pages, nested and lookalike paths show only the login, never household data (904ms)
  ✓    2 [webkit-iphone] › tests/e2e/auth.spec.ts:29:1 › AC3: password reaches the code, not data; short, long and non-numeric codes never unlock; the code opens Home; /login at aal2 returns Home (1.2s)
  ✓    3 [webkit-iphone] › tests/e2e/auth.spec.ts:60:1 › AC3a: enrolment exposes URI, copyable secret and QR, but only its first code opens the app (1.3s)
  ✓    4 [webkit-iphone] › tests/e2e/auth.spec.ts:89:1 › AC4: a non-member sees the refusal, never data, and keeps no server-side session (709ms)
  ✓    5 [webkit-iphone] › tests/e2e/auth.spec.ts:98:1 › AC5: copied device cookies reopen without login, but logout invalidates them (1.4s)
  ✓    6 [webkit-iphone] › tests/e2e/auth.spec.ts:120:1 › adversarial: a member visiting the non-member sign-out URL stays signed in (829ms)
  ✓    7 [webkit-iphone] › tests/e2e/auth.spec.ts:128:1 › adversarial: deleting the GoTrue session before JWT expiry returns login, not data (733ms)
  ✓    8 [webkit-iphone] › tests/e2e/auth.spec.ts:237:1 › cookies: password, aal2 and sign-out writes carry the flags, the browser cannot read them, and no session-bearing or action response may be stored (954ms)
  ✓    9 [webkit-iphone] › tests/e2e/auth.spec.ts:274:1 › cookies: forwarded HTTPS makes password, aal2, refresh and sign-out writes Secure; a refresh after an expired token writes the same flags over HTTP (1.5s)
  ✓   10 [webkit-iphone] › tests/e2e/auth.spec.ts:357:1 › access: anon, a member at aal1 and an aal2 non-member get no page and no route handler; a member's malformed or unknown ids are refused (3.1s)
  ✓   11 [webkit-iphone] › tests/e2e/cash.spec.ts:32:1 › AC29/AC30/§4.3: an invalid entry names its fields and saves nothing; add, edit, a cancelled and a confirmed delete each update the cash row and the filtered totals (3.8s)
  ✓   12 [webkit-iphone] › tests/e2e/cash.spec.ts:93:1 › #82 §4.3/AC23/§4.6: no add in the list's header; at 390 pt the title and switcher share a row; the entry sits in RĘCZNIE above Aktualizacja salda; its fields in order, the amount focused (612ms)
  ✓   13 [webkit-iphone] › tests/e2e/cash.spec.ts:121:1 › #82/§4.4: an edited date keeps the source list; on the details a cash entry has no bank lines, its comment opens in place with author and time, and the menu's Edytuj and Usuń use their own returns (2.6s)
  ✓   14 [webkit-iphone] › tests/e2e/category-picker.spec.ts:41:1 › AC18/AC19/AC21/AC26/AC44: a new merchant's pick remembers it for that row only, colours the badge by its group, and Cofnij restores the row and removes the pair (672ms)
  ✓   15 [webkit-iphone] › tests/e2e/category-picker.spec.ts:77:1 › K-AC1/K-AC2: badges on Transakcje, Home and Miesiąc, plus details Zmień, open the same screen, and back writes nothing (901ms)
  ✓   16 [webkit-iphone] › tests/e2e/category-picker.spec.ts:108:1 › K-AC3/K-AC4/K-AC5/K-AC9: eight tiles, inline groups, empty-focus continuity, diacritic search, no match and clear (513ms)
  ✓   17 [webkit-iphone] › tests/e2e/category-picker.spec.ts:162:1 › K-AC1/K-AC2/K-AC5: the category screen hides the shell, starts unfocused, and restores the list's scroll on back and on a pick; the account sheet pins the page (1.0s)
  ✓   18 [webkit-iphone] › tests/e2e/category-picker.spec.ts:190:1 › K-AC2/K-AC1: Escape closes an unfocused category screen without a backdrop (466ms)
  ✓   19 [webkit-iphone] › tests/e2e/category-picker.spec.ts:198:1 › B2-1/#82: closing the category picker returns to the cash screen, not a nested sheet (522ms)
  ✓   20 [webkit-iphone] › tests/e2e/details.spec.ts:23:1 › details AC21: Home, Transakcje and Miesiąc rows open details, a badge opens the drawer, and back keeps the origin and its month (1.1s)
  ✓   21 [webkit-iphone] › tests/e2e/details.spec.ts:51:1 › details AC25/AC26: the Ignoruj switch takes the row out of the totals and back; a closed month's row keeps it enabled (soft close) (894ms)
  ✓   22 [webkit-iphone] › tests/e2e/details.spec.ts:77:1 › details §9/holds AC13/AC12: malformed, absent, paired and expired ids are not found; a pending hold shows its line, fully on screen; booked rows have none; back stays local (962ms)
  ✓   23 [webkit-iphone] › tests/e2e/details.spec.ts:141:1 › comment AC9–AC12: no „Edytuj”, an empty card reads „Dodaj komentarz”; a tap opens the field focused with counter and buttons; Zapisz saves and names author and time (500ms)
  ✓   24 [webkit-iphone] › tests/e2e/details.spec.ts:162:1 › comment AC14: over 500 characters the counter is red and Zapisz is off; nothing is saved (279ms)
  ✓   25 [webkit-iphone] › tests/e2e/details.spec.ts:179:1 › comment AC15: Anuluj, leaving by address and leaving by client Back all discard the draft and keep the stored comment (805ms)
  ✓   26 [webkit-iphone] › tests/e2e/details.spec.ts:204:1 › comment C2 (§4.4): with the field open, „Zapisz” and „Anuluj” are inside the viewport and above the tab bar (287ms)
  ✓   27 [webkit-iphone] › tests/e2e/details.spec.ts:227:1 › comments AC17/S3/AC2: Home and Transakcje show the first line; the last editor is named to both members; a comment clears only its writer's highlight (1.5s)
  ✓   28 [webkit-iphone] › tests/e2e/details.spec.ts:276:1 › comments phone fit: with a short viewport the field and Zapisz stay visible and the page body is pinned (350ms)
  ✓   29 [webkit-iphone] › tests/e2e/details.spec.ts:305:1 › opening AC20/AC21: a row opened from Transakcje, Home or Miesiąc keeps its paint until details replace it, clears for the opener only, comes back by client Back without a reload, and stays cleared on every later list; the untouched row and the other member keep theirs (2.0s)
  ✓   30 [webkit-iphone] › tests/e2e/details.spec.ts:375:1 › opening S5: lists, hovered rows, Podziel/Połącz and their Back links, and a paired partner's link do not clear before an explicit open; the tap does (4.5s)
  ✓   31 [webkit-iphone] › tests/e2e/home-cards-frame.spec.ts:11:1 › home cards #88: header icon, short bar, tight rows, as frame E5 (311ms)
  ✓   32 [webkit-iphone] › tests/e2e/home.spec.ts:28:1 › seen: a direct Transakcje visit does not open the app; Home, returning to the foreground and Odśwież do (589ms)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓   33 [webkit-iphone] › tests/e2e/home.spec.ts:46:1 › highlight: a pick, a bulk pick and an own-transfer mark clear only the editor's new rows, at once, after Cofnij and after reload (4.2s)
  ✓   34 [webkit-iphone] › tests/e2e/home.spec.ts:104:1 › days: Dziś above the 852 pt fold, every day of the week in full, only earlier new rows behind the button, and Odśwież reads without a sync (488ms)
  ✓   35 [webkit-iphone] › tests/e2e/home.spec.ts:147:1 › banners: a red banner has no dismiss; a consent banner dismissed at its level stays away until a worse level, and a renewal does not bring it back (1.4s)
  ✓   36 [webkit-iphone] › tests/e2e/home.spec.ts:193:1 › #52: Home's bulk pick sends the months of the rows it holds and writes only the selected new rows; select-all on a day with none uncategorised adds nothing; Transakcje sends the selected rows’ months (4.0s)
  ✓   37 [webkit-iphone] › tests/e2e/miesiac.spec.ts:72:1 › AC6: one switcher shares its month through both tabs; forward is disabled on the current month, whose link opens its uncategorised rows (673ms)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓   38 [webkit-iphone] › tests/e2e/miesiac.spec.ts:101:1 › AC33/AC7/AC38: a complete past month closes in one tap, records who and when, shows closed on both tabs, and the unlock sheet's Anuluj keeps it closed while Odblokuj opens it (1.0s)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓   39 [webkit-iphone] › tests/e2e/miesiac.spec.ts:145:1 › AC34: closing a month with gaps asks first and names exactly what is missing; Anuluj writes nothing; Zamknij mimo to closes (619ms)
  ✓   40 [webkit-iphone] › tests/e2e/miesiac.spec.ts:169:1 › soft close AC6–AC9/AC12: the closed line names who, the change count opens exactly the changed rows, the filter clears, re-closing recounts, and the unlock sheet says what it does (735ms)
  ✓   41 [webkit-iphone] › tests/e2e/miesiac.spec.ts:209:1 › past open month: a four-row preview, an overflow link to the filtered list, and a pick from the preview updates count and list (724ms)
  ✓   42 [webkit-iphone] › tests/e2e/miesiac.spec.ts:247:1 › #95 AC1: the title left and the switcher right on one row, the period beneath (256ms)
  ✓   43 [webkit-iphone] › tests/e2e/miesiac.spec.ts:258:1 › #95 AC2–AC7: Pozostałe expands in order without navigating, with chevrons and two ways to fold, figures and bar unchanged; a member line opens the month's filtered list (775ms)
  ✓   44 [webkit-iphone] › tests/e2e/miesiac.spec.ts:303:1 › #95 AC8: entry, reload, tab re-entry and both directions of month switching start collapsed (837ms)
  ✓   45 [webkit-iphone] › tests/e2e/miesiac.spec.ts:343:1 › pressed: Miesiąc's lines get an 8 px rounded #EFEBDF layer that moves nothing; tab bar, month arrows, filter button, a Więcej row, a transaction row and its badge press #EFEBDF; an accent button #185A4A, a disabled one nothing (2.0s)
  ✓   46 [webkit-iphone] › tests/e2e/pairing.spec.ts:29:1 › Sosna AC10/14/17/12/18/AC5: an upload, a repeat and an older file show the current balance and a masked account, never an alarm; a file over 1 MB is refused before it is sent (717ms)
  ✓   47 [webkit-iphone] › tests/e2e/pairing.spec.ts:125:1 › pairing AC16/31/32/33, T3–T6, S15/16: an offer on both sides, the picker, both sides marked on the list, an immediate break, Cofnij, a broken row offered again; Połącz only in ⋯ for an ordinary row; cash, hold, pre-2026 and bad ids never reach the picker; an unsafe wroc is ignored (2.3s)
  -   48 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:86:1 › fidelity shots
  -   49 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:118:1 › fidelity shots K1-K3: the category screen
  -   50 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:168:1 › fidelity shots P1-P7: the split
  -   51 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:255:1 › fidelity shots package 4: M1, M2 (Miesiąc), C1, C2 (comment in place), Home's seven days
  -   52 [webkit-iphone] › tests/e2e/screens.shots.spec.ts:335:1 › fidelity shots #99: the pressed state (§4.7)
  ✓   53 [webkit-iphone] › tests/e2e/shell.spec.ts:12:1 › PWA: Polish document, iOS standalone metadata, fetchable manifest and PNG install icons (344ms)
  ✓   54 [webkit-iphone] › tests/e2e/shell.spec.ts:32:1 › safe-area inset declarations protect content and the bottom bar (242ms)
  ✓   55 [webkit-iphone] › tests/e2e/shell.spec.ts:43:1 › the 390 pt column and fixed tab bar are both centred on a wide viewport (244ms)
  ✓   56 [webkit-iphone] › tests/e2e/shell.spec.ts:57:1 › Figtree with Polish coverage, tabular numerals, and exact design colours (234ms)
  ✓   57 [webkit-iphone] › tests/e2e/shell.spec.ts:98:1 › opens on Home; four tabs in order, pinned to the bottom, mark the active route and switch screens by tap (958ms)
  ✓   58 [webkit-iphone] › tests/e2e/shell.spec.ts:124:1 › a nested missing route keeps its parent tab active; an unrelated lookalike path never activates Transakcje (261ms)
  ✓   59 [webkit-iphone] › tests/e2e/shell.spec.ts:133:1 › runtime assets stay on this origin; utilities are emitted only from src (800ms)
  ✓   60 [webkit-iphone] › tests/e2e/split.spec.ts:58:1 › AC4/AC5/AC7–AC10/AC12: initial state, focus, the remainder at each keystroke, red and Maksymalnie when over, empty/zero/odd input, remove, Back (828ms)
  ✓   61 [webkit-iphone] › tests/e2e/split.spec.ts:117:1 › AC6: the part picker offers eight eligible frequent tiles, no header or memory, and excludes the remainder, the other parts and own transfers on all three entry paths; its Back returns (643ms)
  ✓   62 [webkit-iphone] › tests/e2e/split.spec.ts:143:1 › AC11/AC15/AC3: one save shows the ordered parts and the source line; Edytuj reopens; no pairing or memory offered (798ms)
  ✓   63 [webkit-iphone] › tests/e2e/split.spec.ts:173:1 › AC11: a network failure keeps the entries and saves nothing; a retry saves (636ms)
  ✓   64 [webkit-iphone] › tests/e2e/split.spec.ts:190:1 › AC15/AC16: twenty parts — whole amount and two badges with +18 on the list, every part on the details (434ms)
  ✓   65 [webkit-iphone] › tests/e2e/split.spec.ts:216:1 › AC16/§4: at 390 pt a long category pair both fit and the longer name ellipsises (276ms)
  ✓   66 [webkit-iphone] › tests/e2e/split.spec.ts:241:1 › AC17/AC19: per-category rows show the part, the whole and the badges; long-pressing one appearance selects all three; a plain row is unchanged; Back returns to the view (2.1s)
  ✓   67 [webkit-iphone] › tests/e2e/split.spec.ts:281:1 › AC26: a bulk pick over a split row and a plain one writes the plain row, skips the split one, says so, and leaves the split unchanged (1.5s)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓   68 [webkit-iphone] › tests/e2e/split.spec.ts:299:1 › AC30: a split cash entry's sheet links the read-only category to Podziel; amount, date and note stay editable, keep the split, and a smaller amount drops it (1.2s)
  ✓   69 [webkit-iphone] › tests/e2e/split.spec.ts:325:1 › AC32: from Transakcje and from Home, a save and a client Back redraw the badges, and removing the parts redraws the plain badge, with no document reload (2.5s)
[WebServer] save_split failed SP002
  ✓   70 [webkit-iphone] › tests/e2e/split.spec.ts:355:1 › §8: a hold booked mid-edit gets the exact copy, its draft is discarded, „Otwórz zaksięgowaną” opens the booked row, and neither row is saved (696ms)
  ✓   71 [webkit-iphone] › tests/e2e/transakcje.spec.ts:67:1 › AC8–AC14: bounded month, resolved dates, search, filters, uncategorised count and nets (2.0s)
  ✓   72 [webkit-iphone] › tests/e2e/transakcje.spec.ts:119:1 › AC17: three keyset pages, ties at both boundaries, and an insert above the cursor (706ms)
  ✓   73 [webkit-iphone] › tests/e2e/transakcje.spec.ts:158:1 › AC9/AC13: both views list the same filtered rows and address-based sorting preserves the URL state (640ms)
  ✓   74 [webkit-iphone] › tests/e2e/transakcje.spec.ts:193:1 › gestures AC15/AC16: right opens that row's category, left that row's empty comment, on a bank, a pending hold and a cash row (637ms)
  ✓   75 [webkit-iphone] › tests/e2e/transakcje.spec.ts:214:1 › gestures AC15/AC16/edge: short and edge right swipes open nothing; in a closed month a right swipe opens the drawer (soft close) and a left the comment (602ms)
  ✓   76 [webkit-iphone] › tests/e2e/transakcje.spec.ts:234:1 › gestures regression: badge tap, long-press selection and vertical drag remain distinct from swipes (1.3s)
  ✓   77 [webkit-iphone] › tests/e2e/transakcje.spec.ts:263:1 › bulk AC27/AC21/AC26/AC28: long-press selection, overwrite warning, no memory by default, selected rows only, own-transfer mark, one Cofnij each (3.1s)
  ✓   78 [webkit-iphone] › tests/e2e/transakcje.spec.ts:342:1 › selection: all uncategorised reaches beyond page one under a filter, and a changed address ends the selection (3.8s)
  ✓   79 [webkit-iphone] › tests/e2e/transakcje.spec.ts:376:1 › #50: an own-transfer pick and back update a page-2 day net without losing pages or scroll; another member's edit follows on render (5.5s)
  ✓   80 [webkit-iphone] › tests/e2e/transakcje.spec.ts:414:1 › #51: Transakcje and Home show the other member's later category; an immediate Cofnij restores screen and database (3.0s)
  ✓   81 [webkit-iphone] › tests/e2e/transakcje.spec.ts:460:1 › #51 round 2: a picked new row stays cleared across renders while an untouched new row stays new (708ms)
  ✓   82 [webkit-iphone] › tests/e2e/transakcje.spec.ts:523:1 › holds AC11: a pending hold's amount is in secondary ink with an hourglass beneath and screen-reader text, otherwise drawn as its booked twin, in the list, the by-category view and Miesiąc's preview (420ms)
3b WebKit prepend delta px: 0.5 overflow-anchor support: true
  ✓   83 [webkit-iphone] › tests/e2e/transakcje.spec.ts:602:3 › 3b held stream › AC2: prepend preserves visible anchor within 1 px, reaches today in order and stops requesting (1.4s)
  ✓   84 [webkit-iphone] › tests/e2e/transakcje.spec.ts:634:3 › 3b held stream › empty opening automatically loads newer rows and never draws an empty state (650ms)
  ✓   85 [webkit-iphone] › tests/e2e/transakcje.spec.ts:642:3 › 3b held stream › AC1: scrolling down crosses both month boundaries without a tap (792ms)
  ✓   86 [webkit-iphone] › tests/e2e/transakcje.spec.ts:649:3 › 3b held stream › §4.1/AC34: older row pick never flashes back; other member wins after refresh; whole-day net changes (5.9s)
  ✓   87 [webkit-iphone] › tests/e2e/transakcje.spec.ts:698:3 › 3b held stream › §4.1: a comment changed by the other member replaces my standing comment after the next refresh (1.7s)
  ✓   88 [webkit-iphone] › tests/e2e/transakcje.spec.ts:726:3 › 3b held stream › failed re-read preserves rows and standing patch silently; the next render retries (1.5s)
AC31 second hold events: [
  {
    type: 'pointerdown',
    trusted: false,
    pointerType: 'touch',
    pointerId: 1,
    x: 196.5,
    y: 217.75,
    time: 2466,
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
    time: 3382,
    top: 182.5,
    scrollY: 0
  }
]
  ✓   89 [webkit-iphone] › tests/e2e/transakcje.spec.ts:746:3 › 3b held stream › AC31: select-all includes unseen months; manual selection spans months; address resets selection (5.3s)
  ✓   90 [webkit-iphone] › tests/e2e/transakcje.spec.ts:786:3 › 3b held stream › Miesiąc select-all is bounded despite uncategorised rows in other months (1.7s)
  ✓   91 [webkit-iphone] › tests/e2e/transakcje.spec.ts:801:3 › 3b held stream › cash added by another session enters held range on refresh without a jump or restart (1.8s)
  -   92 [webkit-iphone] › tests/e2e/transakcje.spec.ts:839:8 › 3b held stream › cash edit inside held range returns without restarting at the opening page
  ✓   93 [webkit-iphone] › tests/e2e/transakcje.spec.ts:905:3 › list 4 stream screen › AC3/AC36: follows only after header crosses top, back up, replaceState without navigation or history; reload opens newest available day (1.1s)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓   94 [webkit-iphone] › tests/e2e/transakcje.spec.ts:929:3 › list 4 stream screen › AC4: next and previous jump from the followed middle month, push history; boundaries disable arrows; empty target follows actual rows (1.2s)
  ✓   95 [webkit-iphone] › tests/e2e/transakcje.spec.ts:960:3 › list 4 stream screen › AC5/AC6/AC7: one name-only header per paged month; whole-day net across page split; no account strip and account remains (1.1s)
  ✓   96 [webkit-iphone] › tests/e2e/transakcje.spec.ts:981:3 › list 4 stream screen › AC5/AC30: one-month category sort has its month header and banner directly beneath it (609ms)
  ✓   97 [webkit-iphone] › tests/e2e/transakcje.spec.ts:989:3 › list 4 stream screen › AC27/AC29: Miesiąc category link is bounded; arrows keep category and switch only the month (933ms)
  ✓   98 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1013:3 › list 4 stream screen › AC30/AC35: two closed banners belong under their headers; unlock sheet and action name banner month even while switcher names another (1.4s)
  ✓   99 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1046:3 › list 4 stream screen › AC36 refresh: rewritten month keeps selection, picks, comment and every painted scroll position; genuine top stays top (2.9s)
  ✓  100 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1113:3 › list 5 header and search display › AC8/AC9: top header replaces chips totals toggle; opaque pinned bar returns to full header and follows at its bottom (975ms)
  ✓  101 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1147:3 › list 5 header and search display › AC10: both counters count filters not search/sort/range; repeated accounts count as one (1.0s)
  ✓  102 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1163:3 › list 5 header and search display › AC24 display: all-history line covers unloaded matches; month sums, no day lines, row dates; clear removes q only (1.2s)
  ✓  103 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1191:3 › list 5 header and search display › §4.9 pressed: filter, clear and compact arrows paint without moving (851ms)
  ✓  104 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1214:3 › list 5 header and search display › AC24 display: one-month locative, currency dash, no-match zero; typing waits then replaces address (876ms)
  ✓  105 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1277:3 › list-6 filters flow › AC11 current address populates every section; static route and no tabs (597ms)
  ✓  106 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1292:37 › list-6 filters flow › AC12 several filters apply across months using Pokaż wyniki (771ms)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓  107 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1292:37 › list-6 filters flow › AC12 several filters apply across months using browser Back (688ms)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓  108 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1308:3 › list-6 filters flow › AC18 clear stays on screen, resets all filters but preserves sort and search (593ms)
  ✓  109 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1324:3 › list-6 filters flow › AC20/AC21 sort sheet chooses largest first in the selected month only (768ms)
  ✓  110 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1340:3 › list-6 filters flow › AC22/AC23 picker search, eight tiles, groups and two-category OR; no write requests (912ms)
  ✘  111 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1360:38 › list-6 filters flow › picker browser Back preserves new selection (5.8s)
(node:52605) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✘  112 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1360:38 › list-6 filters flow › picker browser Back preserves cleared selection (6.1s)
(node:52627) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  113 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1372:3 › list-6 filters flow › reload keeps pending amount; browser Back applies it; invalid and reversed ranges (1.2s)
  ✓  114 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1390:3 › list-6 filters flow › inactive category is first, selected, and can be removed (813ms)
  ✓  115 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1400:3 › list-6 filters flow › AC28 switches changed/gaps off and returns to the stream (766ms)
  ✓  116 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1414:3 › list-6 filters flow › direct filters URL with clean storage pushes the list (455ms)
  ✘  117 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1424:3 › list-6 filters flow › typed identical pending URL must not reuse a stale list origin (5.8s)
(node:52651) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  118 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1435:3 › list-6 filters flow › typed different URL discards abandoned filters (1.1s)
  ✘  119 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1445:3 › list-6 filters flow › stale picker hand-back must not overwrite a different typed filters URL (5.4s)
(node:52666) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  120 [webkit-iphone] › tests/e2e/wiecej.spec.ts:21:1 › AC13: Więcej shows healthy banks, today's backup, the signed-in member by name, the household when set, and the job-4 links; the other member sees their own name (712ms)
[WebServer] category add failed FH001
[WebServer] category add failed FH002
[WebServer] category add failed FH003
  ✓  121 [webkit-iphone] › tests/e2e/wiecej.spec.ts:70:1 › Kategorie AC1/AC2/AC18: add names three distinct failures, offers Inne, then the category appears in the list and the drawer in its group's colour (1.3s)
[WebServer] category rename failed FH001
  ✓  122 [webkit-iphone] › tests/e2e/wiecej.spec.ts:107:1 › Kategorie AC2/AC3/AC6/AC7: a rename shows on the row, the drawer and Miesiąc; retiring leaves the old transactions their badge but the picker without it; restoring brings it back (1.9s)
  ✓  123 [webkit-iphone] › tests/e2e/wiecej.spec.ts:153:1 › Kategorie AC7/§4.1: every menu in a scrolling iPhone list works; inactive rows dim their text and dot but not their menu (3.9s)
  ✓  124 [webkit-iphone] › tests/e2e/wiecej.spec.ts:216:1 › Sprzedawcy AC9/§4.2/§9/AC17: one row per pair and per settings-only merchant, counts that ignore paired and expired holds, name and kind from the latest visible row, texts, order, and chips that count what they show (938ms)
  ✓  125 [webkit-iphone] › tests/e2e/wiecej.spec.ts:321:1 › Sprzedawcy AC10/AC11/AC14: change a merchant's category and turn always-ask on and off through the sheet; forget a pair and a settings-only row (1.1s)
  ✓  126 [webkit-iphone] › tests/e2e/wiecej.spec.ts:375:1 › Połączenia AC10: a renewal box with the four steps verbatim and the command for the card's own bank, which Kopiuj copies (296ms)
  ✓  127 [webkit-iphone] › tests/e2e/wiecej.spec.ts:428:1 › manual balances › manual AC2/AC3/AC6/AC7/AC14/AC23: Więcej creates an item in each group, refuses bad names, and Home shows it in a row that is not a control (2.6s)
  ✓  128 [webkit-iphone] › tests/e2e/wiecej.spec.ts:468:1 › manual balances › manual AC4/AC5/AC12/AC13/AC25/AC26: the item screen focuses the amount, shows the change bar after it, keeps history, refuses bad renames, and archives only after confirmation (2.6s)


  1) [webkit-iphone] › tests/e2e/transakcje.spec.ts:1360:38 › list-6 filters flow › picker browser Back preserves new selection 

    Error: expect(locator).toContainText(expected) failed

    Locator: getByRole('region', { name: 'Kategoria', exact: true })
    Expected substring: "Verifier category 0, Verifier category 1"
    Received string:    "KategoriaVerifier category 0"
    Timeout: 5000ms

    Call log:
      - Expect "toContainText" getByRole('region', { name: 'Kategoria', exact: true }) with timeout 5000ms
      - waiting for getByRole('region', { name: 'Kategoria', exact: true })
        14 × locator resolved to <section aria-label="Kategoria" class="flex flex-col gap-[10px]">…</section>
           - unexpected value "KategoriaVerifier category 0"


      1367 |     }
      1368 |     await page.goBack();
    > 1369 |     await expect(page.getByRole('region', { name: 'Kategoria', exact: true })).toContainText(clear ? 'Wszystkie kategorie' : 'Verifier category 0, Verifier category 1');
           |                                                                                ^
      1370 |   });
      1371 |
      1372 |   test('reload keeps pending amount; browser Back applies it; invalid and reversed ranges', async ({ page }) => {
        at /path/to/finhub/tests/e2e/transakcje.spec.ts:1369:80

    Error Context: test-results/transakcje-list-6-filters--2d4a7-ack-preserves-new-selection-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--2d4a7-ack-preserves-new-selection-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--2d4a7-ack-preserves-new-selection-webkit-iphone/error-context.md

    attachment #4: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/transakcje-list-6-filters--2d4a7-ack-preserves-new-selection-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/transakcje-list-6-filters--2d4a7-ack-preserves-new-selection-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2) [webkit-iphone] › tests/e2e/transakcje.spec.ts:1360:38 › list-6 filters flow › picker browser Back preserves cleared selection 

    Error: expect(locator).toContainText(expected) failed

    Locator: getByRole('region', { name: 'Kategoria', exact: true })
    Expected substring: "Wszystkie kategorie"
    Received string:    "KategoriaVerifier category 0"
    Timeout: 5000ms

    Call log:
      - Expect "toContainText" getByRole('region', { name: 'Kategoria', exact: true }) with timeout 5000ms
      - waiting for getByRole('region', { name: 'Kategoria', exact: true })
        14 × locator resolved to <section aria-label="Kategoria" class="flex flex-col gap-[10px]">…</section>
           - unexpected value "KategoriaVerifier category 0"


      1367 |     }
      1368 |     await page.goBack();
    > 1369 |     await expect(page.getByRole('region', { name: 'Kategoria', exact: true })).toContainText(clear ? 'Wszystkie kategorie' : 'Verifier category 0, Verifier category 1');
           |                                                                                ^
      1370 |   });
      1371 |
      1372 |   test('reload keeps pending amount; browser Back applies it; invalid and reversed ranges', async ({ page }) => {
        at /path/to/finhub/tests/e2e/transakcje.spec.ts:1369:80

    Error Context: test-results/transakcje-list-6-filters--64ffb-preserves-cleared-selection-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--64ffb-preserves-cleared-selection-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--64ffb-preserves-cleared-selection-webkit-iphone/error-context.md

    attachment #4: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/transakcje-list-6-filters--64ffb-preserves-cleared-selection-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/transakcje-list-6-filters--64ffb-preserves-cleared-selection-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  3) [webkit-iphone] › tests/e2e/transakcje.spec.ts:1424:3 › list-6 filters flow › typed identical pending URL must not reuse a stale list origin 

    Error: expect(page).toHaveURL(expected) failed

    Expected pattern: /\/transakcje\?/
    Received string:  "http://localhost:3100/wiecej"
    Timeout: 5000ms

    Call log:
      - Expect "toHaveURL" with timeout 5000ms
        - waiting for navigation to finish...
        - navigated to "http://localhost:3100/wiecej"
        - locator resolved to <html lang="pl">…</html>
        13 × unexpected value "http://localhost:3100/wiecej"
           - locator resolved to <html lang="pl" data-hydrated="1">…</html>
        - unexpected value "http://localhost:3100/wiecej"


      1430 |     await gotoHydrated(page, pending);
      1431 |     await page.getByRole('button', { name: 'Pokaż wyniki' }).click();
    > 1432 |     await expect(page).toHaveURL(/\/transakcje\?/);
           |                        ^
      1433 |     await expect(page.getByText('VF-INCOME', { exact: true })).toBeVisible();
      1434 |   });
      1435 |   test('typed different URL discards abandoned filters', async ({ page }) => {
        at /path/to/finhub/tests/e2e/transakcje.spec.ts:1432:24

    Error Context: test-results/transakcje-list-6-filters--791a8-t-reuse-a-stale-list-origin-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--791a8-t-reuse-a-stale-list-origin-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--791a8-t-reuse-a-stale-list-origin-webkit-iphone/error-context.md

    attachment #4: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/transakcje-list-6-filters--791a8-t-reuse-a-stale-list-origin-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/transakcje-list-6-filters--791a8-t-reuse-a-stale-list-origin-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  4) [webkit-iphone] › tests/e2e/transakcje.spec.ts:1445:3 › list-6 filters flow › stale picker hand-back must not overwrite a different typed filters URL 

    Error: expect(locator).toBeChecked() failed

    Locator:  getByRole('radio', { name: 'Wpływy' })
    Expected: checked
    Received: unchecked
    Timeout:  5000ms

    Call log:
      - Expect "toBeChecked" getByRole('radio', { name: 'Wpływy' }) with timeout 5000ms
      - waiting for getByRole('radio', { name: 'Wpływy' })
        14 × locator resolved to <button role="radio" type="button" aria-checked="false" class="press flex-1 rounded-[9px] py-2 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent bg-transparent text-ink">Wpływy</button>
           - unexpected value "unchecked"


      1451 |     })), { month, cat: cats[0] });
      1452 |     await gotoHydrated(page, `/transakcje/filtry?miesiac=${month}&q=VF-&kierunek=wplywy`);
    > 1453 |     await expect(page.getByRole('radio', { name: 'Wpływy' })).toBeChecked();
           |                                                               ^
      1454 |     await expect(page.getByRole('region', { name: 'Kategoria', exact: true })).toContainText('Wszystkie kategorie');
      1455 |   });
      1456 |
        at /path/to/finhub/tests/e2e/transakcje.spec.ts:1453:63

    Error Context: test-results/transakcje-list-6-filters--b3d52-different-typed-filters-URL-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--b3d52-different-typed-filters-URL-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--b3d52-different-typed-filters-URL-webkit-iphone/error-context.md

    attachment #4: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/transakcje-list-6-filters--b3d52-different-typed-filters-URL-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/transakcje-list-6-filters--b3d52-different-typed-filters-URL-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  4 failed
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:1360:38 › list-6 filters flow › picker browser Back preserves new selection 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:1360:38 › list-6 filters flow › picker browser Back preserves cleared selection 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:1424:3 › list-6 filters flow › typed identical pending URL must not reuse a stale list origin 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:1445:3 › list-6 filters flow › stale picker hand-back must not overwrite a different typed filters URL 
  6 skipped
  118 passed (3.6m)
```

### npm run test:e2e -- tests/e2e/transakcje.spec.ts --grep 'list-6 filters flow' (final)

```text

> finhub@0.1.0 pretest:e2e
> playwright install webkit


> finhub@0.1.0 test:e2e
> playwright test tests/e2e/transakcje.spec.ts --grep list-6 filters flow

[WebServer] (node:52830) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52854) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52854) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52867) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52865) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52861) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52866) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52863) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52868) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52860) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52864) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52862) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52869) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:52893) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)

Running 16 tests using 1 worker

(node:52946) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   1 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1277:3 › list-6 filters flow › AC11 current address populates every section; static route and no tabs (948ms)
  ✓   2 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1292:37 › list-6 filters flow › AC12 several filters apply across months using Pokaż wyniki (802ms)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓   3 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1292:37 › list-6 filters flow › AC12 several filters apply across months using browser Back (727ms)
[WebServer] ⨯ Error: The destination stream closed early.
[WebServer]     at ignore-listed frames {
[WebServer]   digest: '752962105'
[WebServer] }
  ✓   4 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1308:3 › list-6 filters flow › AC18 clear stays on screen, resets all filters but preserves sort and search (586ms)
  ✘   5 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1324:3 › list-6 filters flow › AC20/AC21 sort sheet chooses largest first in the selected month only (5.8s)
(node:52971) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   6 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1342:3 › list-6 filters flow › AC22/AC23 picker search, eight tiles, groups and two-category OR; no write requests (1.0s)
  ✘   7 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1362:38 › list-6 filters flow › picker browser Back preserves new selection (5.9s)
(node:52988) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✘   8 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1362:38 › list-6 filters flow › picker browser Back preserves cleared selection (5.9s)
(node:53002) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   9 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1374:3 › list-6 filters flow › reload keeps pending amount; browser Back applies it; invalid and reversed ranges (1.2s)
  ✓  10 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1392:3 › list-6 filters flow › inactive category is first, selected, and can be removed (785ms)
  ✓  11 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1402:3 › list-6 filters flow › AC28 switches changed/gaps off and returns to the stream (767ms)
  ✓  12 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1416:3 › list-6 filters flow › direct filters URL with clean storage pushes the list (457ms)
  ✘  13 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1426:3 › list-6 filters flow › typed identical pending URL must not reuse a stale list origin (5.8s)
(node:53026) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  14 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1437:3 › list-6 filters flow › typed different URL discards abandoned filters (1.0s)
  ✘  15 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1447:3 › list-6 filters flow › stale picker hand-back must not overwrite a different typed filters URL (5.4s)
(node:53041) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✘  16 [webkit-iphone] › tests/e2e/transakcje.spec.ts:1459:3 › list-6 filters flow › §4.9 category search field has a pressed state (5.9s)


  1) [webkit-iphone] › tests/e2e/transakcje.spec.ts:1324:3 › list-6 filters flow › AC20/AC21 sort sheet chooses largest first in the selected month only 

    Error: expect(locator).toContainText(expected) failed

    Locator: locator('main li').first()
    Expected substring: "VF-LARGE"
    Received string:    "VF-6Verifier category 614 paź · INVENTED_HOUSEHOLD_MARKER_1129972a−700,00 zł"
    Timeout: 5000ms

    Call log:
      - Expect "toContainText" locator('main li').first() with timeout 5000ms
      - waiting for locator('main li').first()
        14 × locator resolved to <li class="relative overflow-hidden rounded-[10px] select-none [-webkit-touch-callout:none] [touch-action:pan-y_pinch-zoom] ">…</li>
           - unexpected value "VF-6Verifier category 614 paź · INVENTED_HOUSEHOLD_MARKER_1129972a−700,00 zł"


      1335 |     await expect(page.getByText('VF-LARGE', { exact: true })).toBeVisible();
      1336 |     await expect(page.getByText('VF-OLDER', { exact: true })).toHaveCount(0);
    > 1337 |     await expect(page.locator('main li').first()).toContainText('VF-LARGE');
           |                                                   ^
      1338 |     const labels = (await page.locator('main li').allTextContents()).map(text => text.match(/^VF-(?:LARGE|INCOME|[0-7])/)?.[0]);
      1339 |     expect(labels).toEqual(['VF-LARGE', 'VF-7', 'VF-6', 'VF-5', 'VF-4', 'VF-3', 'VF-2', 'VF-1', 'VF-INCOME', 'VF-0']);
      1340 |   });
        at /path/to/finhub/tests/e2e/transakcje.spec.ts:1337:51

    Error Context: test-results/transakcje-list-6-filters--5dd96--in-the-selected-month-only-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--5dd96--in-the-selected-month-only-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--5dd96--in-the-selected-month-only-webkit-iphone/error-context.md

    attachment #4: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/transakcje-list-6-filters--5dd96--in-the-selected-month-only-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/transakcje-list-6-filters--5dd96--in-the-selected-month-only-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2) [webkit-iphone] › tests/e2e/transakcje.spec.ts:1362:38 › list-6 filters flow › picker browser Back preserves new selection 

    Error: expect(locator).toContainText(expected) failed

    Locator: getByRole('region', { name: 'Kategoria', exact: true })
    Expected substring: "Verifier category 0, Verifier category 1"
    Received string:    "KategoriaVerifier category 0"
    Timeout: 5000ms

    Call log:
      - Expect "toContainText" getByRole('region', { name: 'Kategoria', exact: true }) with timeout 5000ms
      - waiting for getByRole('region', { name: 'Kategoria', exact: true })
        14 × locator resolved to <section aria-label="Kategoria" class="flex flex-col gap-[10px]">…</section>
           - unexpected value "KategoriaVerifier category 0"


      1369 |     }
      1370 |     await page.goBack();
    > 1371 |     await expect(page.getByRole('region', { name: 'Kategoria', exact: true })).toContainText(clear ? 'Wszystkie kategorie' : 'Verifier category 0, Verifier category 1');
           |                                                                                ^
      1372 |   });
      1373 |
      1374 |   test('reload keeps pending amount; browser Back applies it; invalid and reversed ranges', async ({ page }) => {
        at /path/to/finhub/tests/e2e/transakcje.spec.ts:1371:80

    Error Context: test-results/transakcje-list-6-filters--2d4a7-ack-preserves-new-selection-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--2d4a7-ack-preserves-new-selection-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--2d4a7-ack-preserves-new-selection-webkit-iphone/error-context.md

    attachment #4: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/transakcje-list-6-filters--2d4a7-ack-preserves-new-selection-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/transakcje-list-6-filters--2d4a7-ack-preserves-new-selection-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  3) [webkit-iphone] › tests/e2e/transakcje.spec.ts:1362:38 › list-6 filters flow › picker browser Back preserves cleared selection 

    Error: expect(locator).toContainText(expected) failed

    Locator: getByRole('region', { name: 'Kategoria', exact: true })
    Expected substring: "Wszystkie kategorie"
    Received string:    "KategoriaVerifier category 0"
    Timeout: 5000ms

    Call log:
      - Expect "toContainText" getByRole('region', { name: 'Kategoria', exact: true }) with timeout 5000ms
      - waiting for getByRole('region', { name: 'Kategoria', exact: true })
        14 × locator resolved to <section aria-label="Kategoria" class="flex flex-col gap-[10px]">…</section>
           - unexpected value "KategoriaVerifier category 0"


      1369 |     }
      1370 |     await page.goBack();
    > 1371 |     await expect(page.getByRole('region', { name: 'Kategoria', exact: true })).toContainText(clear ? 'Wszystkie kategorie' : 'Verifier category 0, Verifier category 1');
           |                                                                                ^
      1372 |   });
      1373 |
      1374 |   test('reload keeps pending amount; browser Back applies it; invalid and reversed ranges', async ({ page }) => {
        at /path/to/finhub/tests/e2e/transakcje.spec.ts:1371:80

    Error Context: test-results/transakcje-list-6-filters--64ffb-preserves-cleared-selection-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--64ffb-preserves-cleared-selection-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--64ffb-preserves-cleared-selection-webkit-iphone/error-context.md

    attachment #4: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/transakcje-list-6-filters--64ffb-preserves-cleared-selection-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/transakcje-list-6-filters--64ffb-preserves-cleared-selection-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  4) [webkit-iphone] › tests/e2e/transakcje.spec.ts:1426:3 › list-6 filters flow › typed identical pending URL must not reuse a stale list origin 

    Error: expect(page).toHaveURL(expected) failed

    Expected pattern: /\/transakcje\?/
    Received string:  "http://localhost:3100/wiecej"
    Timeout: 5000ms

    Call log:
      - Expect "toHaveURL" with timeout 5000ms
        - waiting for navigation to finish...
        - navigated to "http://localhost:3100/wiecej"
        14 × locator resolved to <html lang="pl" data-hydrated="1">…</html>
           - unexpected value "http://localhost:3100/wiecej"


      1432 |     await gotoHydrated(page, pending);
      1433 |     await page.getByRole('button', { name: 'Pokaż wyniki' }).click();
    > 1434 |     await expect(page).toHaveURL(/\/transakcje\?/);
           |                        ^
      1435 |     await expect(page.getByText('VF-INCOME', { exact: true })).toBeVisible();
      1436 |   });
      1437 |   test('typed different URL discards abandoned filters', async ({ page }) => {
        at /path/to/finhub/tests/e2e/transakcje.spec.ts:1434:24

    Error Context: test-results/transakcje-list-6-filters--791a8-t-reuse-a-stale-list-origin-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--791a8-t-reuse-a-stale-list-origin-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--791a8-t-reuse-a-stale-list-origin-webkit-iphone/error-context.md

    attachment #4: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/transakcje-list-6-filters--791a8-t-reuse-a-stale-list-origin-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/transakcje-list-6-filters--791a8-t-reuse-a-stale-list-origin-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  5) [webkit-iphone] › tests/e2e/transakcje.spec.ts:1447:3 › list-6 filters flow › stale picker hand-back must not overwrite a different typed filters URL 

    Error: expect(locator).toBeChecked() failed

    Locator:  getByRole('radio', { name: 'Wpływy' })
    Expected: checked
    Received: unchecked
    Timeout:  5000ms

    Call log:
      - Expect "toBeChecked" getByRole('radio', { name: 'Wpływy' }) with timeout 5000ms
      - waiting for getByRole('radio', { name: 'Wpływy' })
        14 × locator resolved to <button role="radio" type="button" aria-checked="false" class="press flex-1 rounded-[9px] py-2 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent bg-transparent text-ink">Wpływy</button>
           - unexpected value "unchecked"


      1453 |     })), { month, cat: cats[0] });
      1454 |     await gotoHydrated(page, `/transakcje/filtry?miesiac=${month}&q=VF-&kierunek=wplywy`);
    > 1455 |     await expect(page.getByRole('radio', { name: 'Wpływy' })).toBeChecked();
           |                                                               ^
      1456 |     await expect(page.getByRole('region', { name: 'Kategoria', exact: true })).toContainText('Wszystkie kategorie');
      1457 |   });
      1458 |
        at /path/to/finhub/tests/e2e/transakcje.spec.ts:1455:63

    Error Context: test-results/transakcje-list-6-filters--b3d52-different-typed-filters-URL-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--b3d52-different-typed-filters-URL-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--b3d52-different-typed-filters-URL-webkit-iphone/error-context.md

    attachment #4: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/transakcje-list-6-filters--b3d52-different-typed-filters-URL-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/transakcje-list-6-filters--b3d52-different-typed-filters-URL-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  6) [webkit-iphone] › tests/e2e/transakcje.spec.ts:1459:3 › list-6 filters flow › §4.9 category search field has a pressed state 

    Error: expect(locator).toHaveCSS(expected) failed

    Locator:  getByRole('searchbox').locator('..')
    Expected: "rgb(239, 235, 223)"
    Received: "rgb(255, 255, 255)"
    Timeout:  5000ms

    Call log:
      - Expect "toHaveCSS" getByRole('searchbox').locator('..') with timeout 5000ms
      - waiting for getByRole('searchbox').locator('..')
        14 × locator resolved to <label class="flex shrink-0 items-center gap-2 rounded-[12px] border border-line bg-surface px-3 py-[11px] focus-within:border-accent">…</label>
           - unexpected value "rgb(255, 255, 255)"


      1468 |       await page.mouse.down();
      1469 |       try {
    > 1470 |         await expect(field).toHaveCSS('background-color', 'rgb(239, 235, 223)');
           |                             ^
      1471 |         expect(await field.boundingBox()).toEqual(box);
      1472 |       } finally { await page.mouse.up(); }
      1473 |     } finally { await context.close(); }
        at /path/to/finhub/tests/e2e/transakcje.spec.ts:1470:29

    Error Context: test-results/transakcje-list-6-filters--2906b-h-field-has-a-pressed-state-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--2906b-h-field-has-a-pressed-state-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-6-filters--2906b-h-field-has-a-pressed-state-webkit-iphone/error-context.md

    attachment #4: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/transakcje-list-6-filters--2906b-h-field-has-a-pressed-state-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/transakcje-list-6-filters--2906b-h-field-has-a-pressed-state-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  6 failed
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:1324:3 › list-6 filters flow › AC20/AC21 sort sheet chooses largest first in the selected month only 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:1362:38 › list-6 filters flow › picker browser Back preserves new selection 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:1362:38 › list-6 filters flow › picker browser Back preserves cleared selection 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:1426:3 › list-6 filters flow › typed identical pending URL must not reuse a stale list origin 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:1447:3 › list-6 filters flow › stale picker hand-back must not overwrite a different typed filters URL 
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:1459:3 › list-6 filters flow › §4.9 category search field has a pressed state 
  10 passed (1.4m)
```

### Mutation baseline

```text

 RUN  v4.1.11 /private/tmp/finhub-list6-mutations-h93a_uc9


 Test Files  2 passed (2)
      Tests  15 passed (15)
   Start at  19:48:09
   Duration  281ms (transform 94ms, setup 0ms, import 152ms, tests 10ms, environment 0ms)
```

### Mutation: no application

```text

 RUN  v4.1.11 /private/tmp/finhub-list6-mutations-h93a_uc9

 ❯ tests/list-6-filters/flow.test.ts (10 tests | 2 failed) 4ms
     × applies several filters and repeated accounts/categories without losing search or month 2ms
     × clearing the last filter drops one-month mode while keeping sort/search 0ms

 Test Files  1 failed | 1 passed (2)
      Tests  2 failed | 13 passed (15)
   Start at  19:48:10
   Duration  287ms (transform 88ms, setup 0ms, import 144ms, tests 11ms, environment 0ms)


⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/list-6-filters/flow.test.ts > list-6 pending URL contract (§4.5) > applies several filters and repeated accounts/categories without losing search or month
AssertionError: expected null to be '2026-10' // Object.is equality

- Expected:
"2026-10"

+ Received:
null

 ❯ tests/list-6-filters/flow.test.ts:16:36
     14|     const pending = `${from}&kierunek=wydatki&konto=${a}&konto=${b}&ka…
     15|     const applied = new URLSearchParams(listApplies(withPending(entere…
     16|     expect(applied.get('miesiac')).toBe('2026-10');
       |                                    ^
     17|     expect(applied.get('q')).toBe('Invented');
     18|     expect(applied.get('kierunek')).toBe('wydatki');

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/list-6-filters/flow.test.ts > list-6 pending URL contract (§4.5) > clearing the last filter drops one-month mode while keeping sort/search
AssertionError: expected null to be 'kwota-malejaco' // Object.is equality

- Expected:
"kwota-malejaco"

+ Received:
null

 ❯ tests/list-6-filters/flow.test.ts:29:32
     27|     const result = new URLSearchParams(listApplies(withPending(record,…
     28|     expect(result.has('zakres')).toBe(false);
     29|     expect(result.get('sort')).toBe('kwota-malejaco');
       |                                ^
     30|     expect(result.get('q')).toBe('Invented');
     31|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯
```

### Mutation: no membership

```text

 RUN  v4.1.11 /private/tmp/finhub-list6-mutations-h93a_uc9

 ❯ tests/list-6-filters/pages.test.ts (5 tests | 2 failed) 11ms
     × picker requires membership before any data access 3ms
     × picker uses only readers and passes repeated category ids to the screen 0ms

 Test Files  1 failed | 1 passed (2)
      Tests  2 failed | 13 passed (15)
   Start at  19:48:10
   Duration  302ms (transform 99ms, setup 0ms, import 159ms, tests 15ms, environment 0ms)


⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/list-6-filters/pages.test.ts > AC22 route read-only and membership boundary > picker requires membership before any data access
AssertionError: promise resolved "{ …(10) }" instead of rejecting

- Expected
+ Received

- Error {
-   "message": "rejected promise",
+ <CategoryPickerScreen
+   choices={
+     {
+       "categories": [],
+       "frequent": [],
+       "names": [],
+     }
+   }
+   initial={
+     {
+       "changed": false,
+       "filters": {
+         "accountId": null,
+         "accounts": [],
+         "categories": [],
+         "categoryId": null,
+         "direction": "all",
+         "fromMinor": null,
+         "ownOnly": false,
+         "query": "",
+         "toMinor": null,
+         "uncategorised": false,
+         "withComment": false,
+       },
+       "gaps": false,
+       "month": "2026-10",
+       "oneMonth": false,
+       "sort": "chronologicznie",
      }
+   }
+   jump={null}
+ />

 ❯ tests/list-6-filters/pages.test.ts:26:64
     24|     it(`${name} requires membership before any data access`, async () …
     25|       mocks.member.mockRejectedValue(Error('Brak dostępu'));
     26|       await expect(Page({ searchParams: Promise.resolve({}) })).reject…
       |                                                                ^
     27|       expect(mocks.client).not.toHaveBeenCalled();
     28|       expect(mocks.choices).not.toHaveBeenCalled();

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/list-6-filters/pages.test.ts > AC22 route read-only and membership boundary > picker uses only readers and passes repeated category ids to the screen
AssertionError: expected "vi.fn()" to be called once, but got 0 times
 ❯ tests/list-6-filters/pages.test.ts:33:28
     31|     it(`${name} uses only readers and passes repeated category ids to …
     32|       const result = await Page({ searchParams: Promise.resolve({ mies…
     33|       expect(mocks.member).toHaveBeenCalledOnce();
       |                            ^
     34|       expect(mocks.choices).toHaveBeenCalledOnce();
     35|       expect(result.props.initial.filters.categories).toEqual(['111111…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯
```

### Mutation: picker write

```text

 RUN  v4.1.11 /private/tmp/finhub-list6-mutations-h93a_uc9

 ❯ tests/list-6-filters/pages.test.ts (5 tests | 1 failed) 9ms
     × picker uses only readers and passes repeated category ids to the screen 1ms

 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 14 passed (15)
   Start at  19:48:11
   Duration  279ms (transform 91ms, setup 0ms, import 146ms, tests 12ms, environment 0ms)


⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/list-6-filters/pages.test.ts > AC22 route read-only and membership boundary > picker uses only readers and passes repeated category ids to the screen
Error: Unexpected client operation: from
 ❯ Object.get tests/list-6-filters/pages.test.ts:18:125
     16|     vi.resetAllMocks();
     17|     mocks.member.mockResolvedValue({});
     18|     mocks.client.mockResolvedValue(new Proxy({}, { get: (_, property) …
       |                                                                                                                             ^
     19|     mocks.choices.mockResolvedValue({ categories: [], frequent: [], na…
     20|     mocks.accounts.mockResolvedValue({ accounts: [] });
 ❯ Page src/app/(app)/transakcje/filtry/kategorie/page.tsx:21:32
 ❯ tests/list-6-filters/pages.test.ts:32:22

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯
```

### Local cleanup SQL counts

```text
transactions|0
accounts|0
auth.users|0
household_members|0
merchant_settings|0
merchant_categories|0
closed_months|0
```

Does this step meet its criteria, yes or no. **No.**
