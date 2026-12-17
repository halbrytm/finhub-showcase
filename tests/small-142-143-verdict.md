# Verification — #142 / #143, round 1

Verified commits `aab6078` and `a7494ba` on `small-142-143`. Implementation was not modified.
Only invented local fixtures were used. No production or real bank endpoint was called.

## Acceptance criteria (quoted from GitHub)

Read with `gh issue view 142 --repo halbrytm/finhub` and `gh issue view 143 --repo halbrytm/finhub`.

### [#142](https://github.com/halbrytm/finhub/issues/142)

- **T1.** “WHEN członek dotyka zakładki „Transakcje”, będąc już na liście Transakcji (nie w szczegółach), system przewija listę na górę, do bieżącego miesiąca — także gdy lista doczytała wcześniejsze miesiące.”
- **T2.** “To samo na Home i w Miesiącu: ponowne dotknięcie aktywnej zakładki = góra ekranu (Miesiąc zostaje na wybranym miesiącu).”
- **T3.** “WHEN członek wchodzi na zakładkę z innej zakładki, system przywraca zapamiętane miejsce jak dziś (#117 bez zmian).”
- **T4.** “Na ekranie podrzędnym zakładki (np. szczegóły transakcji) dotknięcie aktywnej zakładki wraca do jej ekranu głównego, w zapamiętane miejsce (jak dziś).”
- **T5.** “Filtry i wyszukiwanie zostają; zmienia się tylko pozycja przewinięcia.”

Issue also requires `tab_retap` with `screen`.

### [#143](https://github.com/halbrytm/finhub/issues/143)

- **G1.** “W szczegółach **transakcji gotówkowej (ręcznej)** nazwę można zmienić w miejscu — ten sam wzór co edycja komentarza (ramki C1/C2, sekcja 12). Transakcje z banku zachowują opis z banku: nie da się go zmienić (owner, 2026-10-12).”
- **G2.** “Formularz „Transakcja gotówkowa” (ramka E2, sekcja 8) dostaje pole **Komentarz** pod opisem — opcjonalne; zapisany komentarz jest tym samym komentarzem co w szczegółach (autor, data), nie osobnym polem.”
- **G3.** “Zmiana nazwy trafia do dziennika zmian (kto, kiedy), jak inne edycje.”
- **G4.** “Pusta nazwa nie jest zapisywana (jak dziś w formularzu).”

The verification brief additionally requires that a comment failure leave no cash row.

## Verdicts

| Criterion | Verdict | Evidence / test names |
| --- | --- | --- |
| T1 | satisfied in the tested held range | `place-memory.spec.ts`: `T1/T5 #142: re-tap after paging older months reaches current month without losing search or filters`; `T1 #142 adversarial: a list opened in an older month must re-tap to the current month too`. Current rows visible, `scrollY=0`, current month followed after member-scroll input. |
| T2 | satisfied | `T2 #142: Home re-tap reaches the top`; `T2 #142: Miesiąc re-tap reaches the top but keeps the chosen past month`. Both start measurably scrolled. |
| T3 | **not satisfied** | `T3/T4 #142: return from another tab keeps #117's deep list position, not the re-tap top`: the first visible row changes rather than returning to its remembered position. Also fails with the pre-#142 tab bar in an external copy: pre-existing, not a regression introduced here. |
| T4 | **not satisfied** | `T3/T4 #142: return from details keeps #117's deep list position, not the re-tap top`: likewise returns to another position. Also fails with the pre-#142 tab bar. The existing Back-link / browser-Back tests pass; those are different routes back. |
| T5 | satisfied | The T1/T5 test preserves `q` and `kierunek=wydatki`, retains loaded rows, and observes no document or row-page reload on re-tap. |
| tab_retap | satisfied | Browser interception tests assert exactly `screen`, no action measures, no additional `screen_viewed`; the independent Vitest contract now includes it. |
| G1 | satisfied | `cash.spec.ts`: `G1/G2/G4 #143: create with optional comment, see its author/time in details, rename in place and cancel; bank details have no rename`; `rename-comment.test.ts`: `G1: a forged bank id is refused and both bank name and description stay unchanged`. Focus, cancel and persistence on reload checked. |
| G2 | **not satisfied for the brief's failure guarantee** | Happy-path browser test and `G2: the form comment is the details comment, attributed to its member with the save time` prove shared storage, author and time. Ordinary comment refusal is compensated successfully. But `G2 failure adversarial: membership lost between insert and comment leaves no orphan cash row` returns success and leaves a commentless cash row when both comment and compensating deletion are denied. |
| G3 | satisfied | `G1/G3: either member can rename only the name; the log records the editing member and current time`: actual signed-in second member, actual log actor, old/new values, bounded timestamp, only the name changes. |
| G4 | satisfied for rename | Parameterised `G4: bypassing the UI with invalid rename %j changes neither row nor log`; browser save disabled for whitespace. The brief explicitly treats the existing edit form's optional blank Opis as a separate, non-blocking point. |

### Failure mechanisms

- **T3/T4:** `NavigationProvider.openTab` explicitly calls `forgetReturn()` and `router.push(href)` as a fresh visit. The new tab handler still calls this on a different tab or a details screen. No implementation change in this task repairs the mismatch between the stated ACs and that existing behaviour.
- **G2:** `performAddCashWithComment` inserts, then calls the comment write, then tries compensating deletion on failure. If deletion also fails it returns the successful insert outcome. The new test revokes only its invented author's membership inside the intercepted comment call, then lets the real comment RPC and real deletion run under that session. The test restores membership and removes any orphan in `finally`; the suite restores its complete public snapshot afterward.

## Justified test changes

1. `tests/usage/contract.ts`: add the approved `tab_retap: {screen}` event and classify it as navigation, not an action with ergonomics measures.
2. `tests/usage/catalogue.test.ts`: update the independently enumerated event count in the test title, 19 → 20; retain its exact-catalogue and sanitisation assertions.
3. `tests/e2e/usage-events.spec.ts`: add `tab_retap` to the independent browser payload audit; rewrite the obsolete same-tab/no-screen-change test to assert scrolling plus the new event; add Home/Miesiąc payload cases. Month follow is activated with existing `scrollAsMember`, as a real member's input does.
4. `tests/e2e/place-memory.spec.ts`: extend the existing navigation/scroll spec for T1–T5. Reuse invented moving-date fixtures and existing anchor assertions. Add member-scroll input to the existing deep-list Back test; do not relax its assertions.
5. `tests/e2e/cash.spec.ts`: one browser happy path for the new form comment and in-place rename, plus focus/cancel/blank-save and bank-control absence. No new database-state browser tests.
6. `tests/cash/rename-comment.test.ts`: server/database checks for G1–G4, access control, boundaries, shared comment storage, actual log actor/time, ordinary comment failure and concurrent loss of membership. Optional external mutation-source hooks do not change the application.
7. `tests/small-142-143-verdict.md`: this report, under `tests/` because the verifier may not edit the brief's directory.

The first browser run used scripted scrolling without member input; month-follow URL assertions consequently failed. Setup was corrected to use `scrollAsMember`, with all assertions retained. T3/T4 still fail. No failing assertion was removed, weakened or disabled.

## Adversarial coverage

- Rename a bank id: refused, name and bank description unchanged.
- Rename as a nonmember with aal2, or a household member with aal1: refused.
- Empty / whitespace / nonbreaking-space rename: no row or log change.
- 80 Unicode code points: accepted; 81 characters: refused; duplicate same-name save: no duplicate change log; missing id: refused.
- Optional comment absent / empty / whitespace: valid cash row, no comment.
- 500 Unicode code points: persisted; 501: refused before insertion.
- Comment refused after insertion: compensating delete succeeds; retry creates exactly one row.
- Membership revoked between insert and comment: **orphan row and false success**, caught.
- Older months paged in, search and direction filter active: re-tap preserves the held stream and its filters.
- Return via tab from another tab / details: **remembered position not restored**, caught on both current and pre-#142 tab bar.
- Existing details Back link and browser Back: still restore position.

## Known points and scope

The tested older-month case had current rows loaded above it. This is not proof that re-tap fetches the newest rows when they are outside the held range; the implementation makes no such fetch. The brief explicitly asks to report this limitation rather than reject on it alone. Likewise, blank in-place rename refusal does not change the existing cash edit form's nullable Opis. Neither is the reason for this verdict.

Unrequested behaviour found: the compensation-failure branch reports a commentless insertion as successful; no criterion authorises dropping the typed comment and returning success. This is the G2 finding above. No other unrequested implementation work, dependency or migration was found in these two commits. No blanket claim about every RLS policy is made: tests exercise the new write through actual member, outsider and aal1 sessions.

## Executed validation (verbatim output excerpts)

### `npm run check` — exit 1 (final test version)

Typecheck passed; lint had one existing warning in `tests/split-s2/figures.test.ts:156`. This final run includes the strengthened assertion that both members see the exact Polish/Warsaw timestamp derived independently from the stored comment time. The tail below is verbatim.

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/cash/rename-comment.test.ts > G2 failure adversarial: membership lost between insert and comment leaves no orphan cash row
AssertionError: a comment failure is not a successful form save: expected true to be false // Object.is equality

- Expected
+ Received

- false
+ true

 ❯ tests/cash/rename-comment.test.ts:183:79
    181|     const result = await performAdd(input(note, "Invented must not dis…
    182|     const rows = await sql`select id from public.transactions where me…
    183|     expect.soft(result.ok, "a comment failure is not a successful form…
       |                                                                               ^
    184|     expect(rows, "comment failure must leave no cash row").toEqual([]);
    185|   } finally {

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/cash/rename-comment.test.ts > G2 failure adversarial: membership lost between insert and comment leaves no orphan cash row
AssertionError: comment failure must leave no cash row: expected [ Array(1) ] to deeply equal []

- Expected
+ Received

- []
+ [
+   {
+     "id": "8d994055-8411-48ba-85f9-a8bc1d69de17",
+   },
+ ]

 ❯ tests/cash/rename-comment.test.ts:184:60
    182|     const rows = await sql`select id from public.transactions where me…
    183|     expect.soft(result.ok, "a comment failure is not a successful form…
    184|     expect(rows, "comment failure must leave no cash row").toEqual([]);
       |                                                            ^
    185|   } finally {
    186|     spy.mockRestore();

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed | 205 passed (206)
      Tests  1 failed | 3091 passed | 1 skipped (3093)
   Start at  21:24:11
   Duration  176.95s (transform 1.41s, setup 0ms, import 4.75s, tests 159.60s, environment 8ms)

```

### Current production build: navigation and cash — exit 1

Command: `npx playwright test tests/e2e/place-memory.spec.ts tests/e2e/cash.spec.ts --grep "#142|#143|same rows held|Home: scrolled"`

```text
Running 10 tests using 1 worker

(node:7251) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   1 [webkit-iphone] › tests/e2e/cash.spec.ts:169:1 › G1/G2/G4 #143: create with optional comment, see its author/time in details, rename in place and cancel; bank details have no rename (1.7s)
  ✓   2 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then back link — same rows held, same place (2.1s)
  ✓   3 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then browser Back — same rows held, same place (2.0s)
  ✓   4 [webkit-iphone] › tests/e2e/place-memory.spec.ts:79:1 › Home: scrolled down, details, then the back link — same place (1.8s)
  ✓   5 [webkit-iphone] › tests/e2e/place-memory.spec.ts:97:1 › T1/T5 #142: re-tap after paging older months reaches current month without losing search or filters (756ms)
  ✓   6 [webkit-iphone] › tests/e2e/place-memory.spec.ts:116:1 › T1 #142 adversarial: a list opened in an older month must re-tap to the current month too (520ms)
  ✓   7 [webkit-iphone] › tests/e2e/place-memory.spec.ts:126:1 › T2 #142: Home re-tap reaches the top (320ms)
  ✓   8 [webkit-iphone] › tests/e2e/place-memory.spec.ts:135:1 › T2 #142: Miesiąc re-tap reaches the top but keeps the chosen past month (301ms)
  ✘   9 [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from another tab keeps #117's deep list position, not the re-tap top (6.2s)
(node:7278) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✘  10 [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from details keeps #117's deep list position, not the re-tap top (6.4s)


  1) [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from another tab keeps #117's deep list position, not the re-tap top 

    Error: expect(received).toBe(expected) // Object.is equality

    Expected: "Invented-place-6e2000-096"
    Received: "Invented-place-6e2000-005"

    Call Log:
    - Timeout 5000ms exceeded while waiting on the predicate

      160 |     await tabBar(page).getByRole("link", { name: "Transakcje" }).click();
      161 |     await page.waitForURL(/\/transakcje(\?|$)/);
    > 162 |     await expect.poll(async () => (await anchor(page)).label).toBe(before.label);
          |                                                               ^
      163 |     expect(Math.abs((await anchor(page)).top! - before.top!)).toBeLessThanOrEqual(40);
      164 |     expect(await page.locator("main li").count()).toBeGreaterThanOrEqual(held);
      165 |   });
        at /path/to/finhub-next164/tests/e2e/place-memory.spec.ts:162:63

    Error Context: test-results/place-memory-T3-T4-142-ret-5b6cb-position-not-the-re-tap-top-webkit-iphone/error-context.md

    Error Context: test-results/place-memory-T3-T4-142-ret-5b6cb-position-not-the-re-tap-top-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/place-memory-T3-T4-142-ret-5b6cb-position-not-the-re-tap-top-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/place-memory-T3-T4-142-ret-5b6cb-position-not-the-re-tap-top-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2) [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from details keeps #117's deep list position, not the re-tap top 

    Error: expect(received).toBe(expected) // Object.is equality

    Expected: "Invented-place-ead23f-096"
    Received: "Invented-place-ead23f-027"

    Call Log:
    - Timeout 5000ms exceeded while waiting on the predicate

      160 |     await tabBar(page).getByRole("link", { name: "Transakcje" }).click();
      161 |     await page.waitForURL(/\/transakcje(\?|$)/);
    > 162 |     await expect.poll(async () => (await anchor(page)).label).toBe(before.label);
          |                                                               ^
      163 |     expect(Math.abs((await anchor(page)).top! - before.top!)).toBeLessThanOrEqual(40);
      164 |     expect(await page.locator("main li").count()).toBeGreaterThanOrEqual(held);
      165 |   });
        at /path/to/finhub-next164/tests/e2e/place-memory.spec.ts:162:63

    Error Context: test-results/place-memory-T3-T4-142-ret-39f70-position-not-the-re-tap-top-webkit-iphone/error-context.md

    Error Context: test-results/place-memory-T3-T4-142-ret-39f70-position-not-the-re-tap-top-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/place-memory-T3-T4-142-ret-39f70-position-not-the-re-tap-top-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/place-memory-T3-T4-142-ret-39f70-position-not-the-re-tap-top-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2 failed
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from another tab keeps #117's deep list position, not the re-tap top 
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from details keeps #117's deep list position, not the re-tap top 
  8 passed (55.5s)
```

## Mutation tests

All implementation mutations were made **outside the repository**. They were not committed or applied to the working implementation.

| Mutation | Execution | Caught by |
| --- | --- | --- |
| Replace `tab-bar.tsx` in an external throwaway build with its version from `aab6078^` (remove the entire new re-tap behaviour) | `npx playwright test tests/e2e/place-memory.spec.ts --grep '#142'` in the external copy; exit 1, 6 failed | T1/T5, older-month T1, Home T2, Miesiąc T2 detect the removed feature. T3/T4 also fail, establishing that those two failures predate #142. |
| Remove `.eq("origin", "manual")` from external `cash-rename.ts` | `FINHUB_RENAME_MUTANT=.../rename-bank.ts npm test -- tests/cash/rename-comment.test.ts -t 'forged bank id'` | G1 forged bank-id test: success when refusal was required. |
| Replace name parsing with unconditional trimmed-name acceptance in external `cash-rename.ts` | `FINHUB_RENAME_MUTANT=.../rename-blank.ts npm test -- tests/cash/rename-comment.test.ts -t 'bypassing the UI'` | All four G4 invalid-name cases. |
| Skip `performSaveComment`, pretend it succeeded, in external `cash-comment.ts` | `FINHUB_COMMENT_MUTANT=.../comment-skip.ts npm test -- tests/cash/rename-comment.test.ts -t 'the form comment is the details comment'` | G2 shared-comment test: expected one stored comment, received zero. |
| Skip compensating deletion, pretend it succeeded, in external `cash-comment.ts` | `FINHUB_COMMENT_MUTANT=.../comment-orphan.ts npm test -- tests/cash/rename-comment.test.ts -t 'a refused comment after insertion'` | Ordinary G2 comment-failure test: row remains. |

No mutation survived its selected probe. The external copies used only the local stack and invented fixtures; the mutation runs restored their public snapshots and removed their invented users.

### Mutation `bank` — verbatim failure output

```text
 FAIL  tests/cash/rename-comment.test.ts > G1: a forged bank id is refused and both bank name and description stay unchanged
AssertionError: expected true to be false // Object.is equality

- Expected
+ Received

- false
+ true

 ❯ tests/cash/rename-comment.test.ts:80:79
     78| it("G1: a forged bank id is refused and both bank name and description…
     79|   state.client = users[0]!.client;
     80|   expect((await performRename({ id: bankId, name: "Invented tampered" …
       |                                                                               ^
     81|   expect(await sql`select merchant_display, description_raw from publi…
     82|     .toEqual([{ merchant_display: "Invented bank original", descriptio…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 15 skipped (16)
   Start at  21:19:30
   Duration  2.00s (transform 124ms, setup 0ms, import 300ms, tests 1.63s, environment 0ms)

```

### Mutation `blank` — verbatim failure output

```text
 FAIL  tests/cash/rename-comment.test.ts > G4: bypassing the UI with invalid rename "" changes neither row nor log
 FAIL  tests/cash/rename-comment.test.ts > G4: bypassing the UI with invalid rename " \t\r\n" changes neither row nor log
 FAIL  tests/cash/rename-comment.test.ts > G4: bypassing the UI with invalid rename " " changes neither row nor log
 FAIL  tests/cash/rename-comment.test.ts > G4: bypassing the UI with invalid rename "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" changes neither row nor log
AssertionError: expected true to be false // Object.is equality

- Expected
+ Received

- false
+ true

 ❯ tests/cash/rename-comment.test.ts:89:50
     87|   const before = await sql`select * from public.transactions where id …
     88|   const logs = await sql`select * from public.activity_log where entit…
     89|   expect((await performRename({ id, name })).ok).toBe(false);
       |                                                  ^
     90|   expect(await sql`select * from public.transactions where id = ${id}`…
     91|   expect(await sql`select * from public.activity_log where entity_id =…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/4]⎯


 Test Files  1 failed (1)
      Tests  4 failed | 12 skipped (16)
   Start at  21:19:33
   Duration  1.79s (transform 96ms, setup 0ms, import 258ms, tests 1.47s, environment 0ms)

```

### Mutation `comment` — verbatim failure output

```text
 FAIL  tests/cash/rename-comment.test.ts > G2: the form comment is the details comment, attributed to its member with the save time
AssertionError: expected [] to have a length of 1 but got +0

- Expected
+ Received

- 1
+ 0

 ❯ tests/cash/rename-comment.test.ts:120:20
    118|   const id = result.patch.transactionId;
    119|   const comments = await sql`select body, updated_by, updated_at from …
    120|   expect(comments).toHaveLength(1);
       |                    ^
    121|   expect(comments[0]).toMatchObject({ body: "Invented line one\nline t…
    122|   expect(comments[0]!.updated_at.getTime()).toBeGreaterThanOrEqual(sta…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 15 skipped (16)
   Start at  21:19:35
   Duration  1.80s (transform 97ms, setup 0ms, import 260ms, tests 1.48s, environment 0ms)

```

### Mutation `cleanup` — verbatim failure output

```text
 FAIL  tests/cash/rename-comment.test.ts > G2 failure: a refused comment after insertion leaves no cash row or comment; retry creates exactly one
AssertionError: expected [ Array(1) ] to deeply equal []

- Expected
+ Received

- []
+ [
+   {
+     "id": "a7dd5f7a-0de5-40b5-a9b9-9df0de67197f",
+   },
+ ]

 ❯ tests/cash/rename-comment.test.ts:144:92
    142|   try {
    143|     expect((await performAdd(input(note, "Invented comment"))).ok).toB…
    144|     expect(await sql`select id from public.transactions where merchant…
       |                                                                                            ^
    145|   } finally { spy.mockRestore(); }
    146|   const result = await performAdd(input(note, "Invented retry comment"…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 15 skipped (16)
   Start at  21:19:37
   Duration  1.73s (transform 98ms, setup 0ms, import 259ms, tests 1.41s, environment 0ms)

```

### External pre-#142 build — verbatim summary

```text

  6 failed
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:97:1 › T1/T5 #142: re-tap after paging older months reaches current month without losing search or filters 
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:116:1 › T1 #142 adversarial: a list opened in an older month must re-tap to the current month too 
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:126:1 › T2 #142: Home re-tap reaches the top ──
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:135:1 › T2 #142: Miesiąc re-tap reaches the top but keeps the chosen past month 
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from another tab keeps #117's deep list position, not the re-tap top 
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from details keeps #117's deep list position, not the re-tap top 
```

### Browser event payloads — exit 0

Command: `npx playwright test -c tests/e2e/usage.playwright.config.ts --grep tab_retap`

Only the dummy key `phc_test_invented` was used; every analytics request was answered by the test.

```text
Running 3 tests using 1 worker

(node:19293) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  1 [webkit-iphone] › tests/e2e/usage-events.spec.ts:928:1 › T1 #142 tab_retap: older-month follow then re-tap reaches the top, sends only screen, not screen_viewed (13.3s)
  ✓  2 [webkit-iphone] › tests/e2e/usage-events.spec.ts:967:3 › #142 tab_retap payload on Home: exactly screen, no extra screen_viewed or action measures (12.7s)
  ✓  3 [webkit-iphone] › tests/e2e/usage-events.spec.ts:967:3 › #142 tab_retap payload on Miesiąc: exactly screen, no extra screen_viewed or action measures (12.6s)

  3 passed (1.2m)
```

### Repeatability: complete affected browser specs — exit 1

Command: `npx playwright test tests/e2e/place-memory.spec.ts tests/e2e/cash.spec.ts --repeat-each=2`

Together with the preceding current-build run, the new T1/T2/T5 and G1/G2/G4 browser cases passed three corrected-setup runs. T3/T4 failed on every run. Both additional full-spec repetitions passed all existing cash and Back-navigation cases.

Verbatim test listing and summary (failure details are equivalent to the preceding current-build excerpt):

```text
Running 26 tests using 1 worker

(node:19560) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   1 [webkit-iphone] › tests/e2e/cash.spec.ts:32:1 › AC29/AC30/§4.3: an invalid entry names its fields and saves nothing; add, edit, a cancelled and a confirmed delete each update the cash row and the filtered totals (4.3s)
  ✓   2 [webkit-iphone] › tests/e2e/cash.spec.ts:93:1 › #82 §4.3/AC23/§4.6: no add in the list's header; at 390 pt the title and switcher share a row; the entry sits in RĘCZNIE above Aktualizacja salda; its fields in order, the amount focused (864ms)
  ✓   3 [webkit-iphone] › tests/e2e/cash.spec.ts:121:1 › #82/§4.4: an edited date keeps the source list; on the details a cash entry has no bank lines, its comment opens in place with author and time, and the menu's Edytuj and Usuń use their own returns (2.8s)
  ✓   4 [webkit-iphone] › tests/e2e/cash.spec.ts:169:1 › G1/G2/G4 #143: create with optional comment, see its author/time in details, rename in place and cancel; bank details have no rename (1.5s)
  ✓   5 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then back link — same rows held, same place (2.1s)
  ✓   6 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then browser Back — same rows held, same place (2.0s)
  ✓   7 [webkit-iphone] › tests/e2e/place-memory.spec.ts:79:1 › Home: scrolled down, details, then the back link — same place (1.7s)
  ✓   8 [webkit-iphone] › tests/e2e/place-memory.spec.ts:97:1 › T1/T5 #142: re-tap after paging older months reaches current month without losing search or filters (670ms)
  ✓   9 [webkit-iphone] › tests/e2e/place-memory.spec.ts:116:1 › T1 #142 adversarial: a list opened in an older month must re-tap to the current month too (584ms)
  ✓  10 [webkit-iphone] › tests/e2e/place-memory.spec.ts:126:1 › T2 #142: Home re-tap reaches the top (305ms)
  ✓  11 [webkit-iphone] › tests/e2e/place-memory.spec.ts:135:1 › T2 #142: Miesiąc re-tap reaches the top but keeps the chosen past month (303ms)
  ✘  12 [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from another tab keeps #117's deep list position, not the re-tap top (6.3s)
(node:19594) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✘  13 [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from details keeps #117's deep list position, not the re-tap top (6.4s)
(node:19608) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  14 [webkit-iphone] › tests/e2e/cash.spec.ts:32:1 › AC29/AC30/§4.3: an invalid entry names its fields and saves nothing; add, edit, a cancelled and a confirmed delete each update the cash row and the filtered totals (4.0s)
  ✓  15 [webkit-iphone] › tests/e2e/cash.spec.ts:93:1 › #82 §4.3/AC23/§4.6: no add in the list's header; at 390 pt the title and switcher share a row; the entry sits in RĘCZNIE above Aktualizacja salda; its fields in order, the amount focused (851ms)
  ✓  16 [webkit-iphone] › tests/e2e/cash.spec.ts:121:1 › #82/§4.4: an edited date keeps the source list; on the details a cash entry has no bank lines, its comment opens in place with author and time, and the menu's Edytuj and Usuń use their own returns (2.7s)
  ✓  17 [webkit-iphone] › tests/e2e/cash.spec.ts:169:1 › G1/G2/G4 #143: create with optional comment, see its author/time in details, rename in place and cancel; bank details have no rename (1.5s)
  ✓  18 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then back link — same rows held, same place (2.1s)
  ✓  19 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then browser Back — same rows held, same place (2.0s)
  ✓  20 [webkit-iphone] › tests/e2e/place-memory.spec.ts:79:1 › Home: scrolled down, details, then the back link — same place (1.8s)
  ✓  21 [webkit-iphone] › tests/e2e/place-memory.spec.ts:97:1 › T1/T5 #142: re-tap after paging older months reaches current month without losing search or filters (679ms)
  ✓  22 [webkit-iphone] › tests/e2e/place-memory.spec.ts:116:1 › T1 #142 adversarial: a list opened in an older month must re-tap to the current month too (517ms)
  ✓  23 [webkit-iphone] › tests/e2e/place-memory.spec.ts:126:1 › T2 #142: Home re-tap reaches the top (312ms)
  ✓  24 [webkit-iphone] › tests/e2e/place-memory.spec.ts:135:1 › T2 #142: Miesiąc re-tap reaches the top but keeps the chosen past month (284ms)
  ✘  25 [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from another tab keeps #117's deep list position, not the re-tap top (6.2s)
(node:19638) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✘  26 [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from details keeps #117's deep list position, not the re-tap top (6.5s)


  4 failed
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from another tab keeps #117's deep list position, not the re-tap top 
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from details keeps #117's deep list position, not the re-tap top 
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from another tab keeps #117's deep list position, not the re-tap top 
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:3 › T3/T4 #142: return from details keeps #117's deep list position, not the re-tap top 
  22 passed (1.6m)
```

## Database cleanup and final state

The new Vitest file uses explicit cleanup: a complete public-table snapshot/restore, invented auth-user removal, and `finally` restoration of the deliberately revoked membership. Browser teardown replays the local migrations. After the final full check I ran `npm run db:reset` again (exit 0), then queried the local container with `psql -v ON_ERROR_STOP=1`. Every public table was enumerated; only the two migration seed tables were nonempty. No test rows, users, comments, connections or activity entries remain.

Verbatim local database check:

```text
      table_name      | count 
----------------------+-------
 transactions         |     0
 transaction_comments |     0
 activity_log         |     0
 bank_connections     |     0
 household_members    |     0
 auth.users           |     0
(6 rows)

NOTICE:  Nonempty public seed table: manual_items = 3
NOTICE:  Nonempty public seed table: pairing_settings = 1
DO
```

Final working-tree changes are confined to the seven `tests/` paths listed above. `git diff --check` passes. No commit, push or deploy was performed.

Does this step meet its criteria? **No.**
