# Verification — #142 / #143, round 2

Verified `56cf537` on top of round 1, at HEAD `e10b757`. Implementation unchanged.
All deliberate source/report edits were confined to `tests/`; fixtures were invented and used the local Supabase stack.
No bank API, production data, credentials directory or real export was accessed.

## Acceptance source

Re-read both [#142](https://github.com/halbrytm/finhub/issues/142) and
[#143](https://github.com/halbrytm/finhub/issues/143), including their comments, with
`gh issue view <number> --repo halbrytm/finhub` and `--comments`.
Their **bodies still contain the old T3/T4/G4 wording**; the owner's later comments and
`.ai/review/small-142-143.round2.md` explicitly supersede it. This report uses those revisions:

- T1: active Transakcje re-tap reaches the top/current month, including when older months were loaded.
- T2: active Home/Miesiąc re-tap reaches the top; Miesiąc retains the selected month.
- T3/T4: tapping a tab from another tab or details is a fresh visit at the top/current month;
  only Back restores the remembered position.
- T5: search and filters remain; reloading the month range is permitted when current rows are absent.
- Event: `tab_retap`, with `screen` only.
- G1: cash names editable in place, following the comment pattern; bank names/descriptions not editable.
- G2: optional comment below description; same comment, author and timestamp as details. Ordinary
  comment failure is compensated. If compensation also fails, retain the row but return
  `savedWithoutComment`, not success, with the exact warning specified in the brief.
- G3: rename logged with actor/time.
- G4: blank in-place rename restores “Gotówka”, stored as null; form label “Komentarz (opcjonalnie)”.

## Per-criterion verdict

| Criterion | Verdict | Tests / evidence |
| --- | --- | --- |
| T1 | satisfied | `place-memory.spec.ts`: `T1/T5 #142: re-tap after paging older months reaches current month without losing search or filters`; parameterised `T1/T5 #142 reload: older <mode> reaches current month keeping filters, search and mode` for stream, one-month, amount sort and category sort. The stream reload case blocks newer-page fetching and proves current rows remain absent immediately before tapping. |
| T2 | satisfied | `T2 #142: Home re-tap reaches the top`; `T2 #142: Miesiąc re-tap reaches the top but keeps the chosen past month`. |
| T3 | **not satisfied** | The rewritten return-from-Więcej test passes. But `T3 #142 adversarial: entering Transakcje from a past Miesiąc is a fresh current-month visit` fails: expected `scrollY=0`, received `4170`; expected current month `2026-10`, received `2026-09`. Reproduced in both repetitions. |
| T4 | satisfied | `T3/T4 #142: tab tap from details is a fresh visit at the top and current month`. Existing `Transakcje: deep in the stream, details, then back link/browser Back — same rows held, same place` still pass, as does Home's Back-link test. |
| T5 | satisfied | Held-range test retains its row count and makes no document/row reload; the four reload cases retain search, direction filter and mode/sort, with the searchbox checked. A second re-tap after reload also passes. |
| tab_retap | satisfied | Existing browser payload cases plus added older-stream/one-month reload cases; independent Vitest catalogue/contract retained. |
| G1 | satisfied | `cash.spec.ts`: `G1/G2/G4 #143: create with optional comment, see its author/time in details, rename in place and cancel; bank details have no rename`. `rename-comment.test.ts`: forged bank id, second member's rename, outsider/aal1 refusal, Unicode length, same-name retry and missing id. |
| G2 | satisfied | `G2: the form comment is the details comment, attributed to its member with the save time`; optional/blank comment cases; ordinary refusal/compensation/retry; long-comment boundaries; `G2 failure adversarial: membership lost mid-save gives no false success and tells the member the comment was not saved`. Browser `G2 #143 partial-save outcome: the member sees the warning and cannot submit a duplicate` checks exact visible warning, retained text and disabled repeat submission. |
| G3 | satisfied | `G1/G3: either member can rename only the name; the log records the editing member and current time`: only the name changes, the actual second member is actor, old/new values and time bounds checked. Blank-rename tests additionally verify the clearing log. |
| G4 / label | satisfied | Three `G4: blank rename %j restores Gotówka as null and logs the member` cases: empty, whitespace, NBSP. Browser saves a blank name, sees Gotówka after reload, then renames again. Exact optional-comment label and field order checked. |

### T3 mechanism

`src/components/tab-bar.tsx` carries a selected `miesiac` in the target URL for both month screens.
`NavigationProvider.openTab` forgets the return position but pushes that target unchanged.
Thus a fresh tab tap from a past Miesiąc opens Transakcje at that past month, not the current one.
The stream's `alignOpening` and newer-row compensation retain that month's visual anchor, explaining
why the screen is also not at `scrollY=0`. This conflicts with the round-2 “top, current month” requirement.
No implementation repair was made. The failing test is retained.

## Justified test changes

1. **Authorised T3/T4 rewrite:** replace both old remembered-anchor/held-row expectations with fresh
   top/current-month expectations. Existing Back tests were not relaxed or deleted.
2. **Authorised G4 rewrite:** move the three blank-name cases out of the invalid-rename table into
   positive null/fallback/log tests. The 81-character refusal and its unchanged-row/log assertions remain.
3. **Authorised browser blank-save change:** expect enabled Zapisz, actually save blank text, verify
   Gotówka after reload and an empty editor, then continue the rename/cancel/persistence flow.
4. **Authorised label change:** exact textbox locator is now “Komentarz (opcjonalnie)”.
5. **Authorised G2 compensation-failure change:** replace “no row” only for the mid-request revocation
   case with no false success, `savedWithoutComment`, exact warning and matching retained-row id;
   verify exactly one retained cash row and no comment. Membership restored in `finally`.
   Ordinary comment failure still must delete the row, and retry still must create exactly one.
6. **Additional browser coverage in existing specs:** four deterministic current-month reload modes,
   past-Miesiąc fresh-entry boundary, partial-save warning/duplicate guard, two reload-event payload cases.
   No database-state or server-refusal assertions were moved into e2e.
7. **Mutation seam:** add the new `./outcome` runtime import to the existing external-source loader's
   allowed modules, so the changed comment implementation can be mutated without repository edits.
8. This separate round-2 report; round 1's report remains untouched.

Two initial test-setup errors were corrected without changing the criteria: a missing `miesiac` URL
parameter means the current month (not failure), and the warning locator must be scoped to `main`
to exclude Next's empty route-announcer alert. Their failed runs were not counted as product failures.

## Adversarial cases

- Older stream with newer-page fetch unavailable: current rows demonstrably absent at the instant
  of re-tap; reload must still reach current month with search/filter intact.
- Explicit one-month mode and both nonchronological sorts; repeated re-tap after their reload.
- Entering Transakcje from a past Miesiąc: **fails T3**, not dismissed as pre-existing behaviour.
- Forged bank id, nonmember aal2, member aal1, missing id: refused without modifying the bank name.
- Empty/whitespace/NBSP names: clear to null; 80 Unicode code points accepted, 81 refused;
  identical rename produces no duplicate log.
- Absent/empty/whitespace comment: valid entry without a comment; 500 Unicode points accepted,
  501 refused before insertion.
- Ordinary comment failure: row removed, retry creates one. Membership revoked after insert:
  actual comment RPC and compensating delete obey RLS; outcome truthfully reports the retained row.
- Partial-save browser outcome: warning is visible, original comment remains, save is disabled,
  Enter does not dispatch another action. Only this UI test injects an action outcome; the genuine
  server branch is exercised separately with real local sessions in Vitest.

## Mutations

Implementation copies were broken only under `/private/tmp/`, never in the repository.
Server copies are injected through the existing `FINHUB_RENAME_MUTANT` / `FINHUB_COMMENT_MUTANT`
seams. The external browser copy uses the same installed dependencies, a local-only publishable key,
and a production webpack build; normal browser verification uses the standard production build.

An initial disabled-reloader mutation survived the stream probe: normal newer-page loading had
already fetched current rows before the tap. The probe was strengthened to block only newer-page
fetches and assert current rows are absent immediately before tapping. No expectation was weakened.

| Mutation | Command / selected probe | Result |
| --- | --- | --- |
| Refuse nullable blank rename | `FINHUB_RENAME_MUTANT=/private/tmp/finhub-142-r2-mutants/rename-refuse-blank.ts npm test -- tests/cash/rename-comment.test.ts -t 'G4: blank rename'` | Exit 1; all three blank-rename cases caught it. |
| Remove manual-origin guard | `FINHUB_RENAME_MUTANT=/private/tmp/finhub-142-r2-mutants/rename-bank.ts npm test -- tests/cash/rename-comment.test.ts -t 'forged bank id'` | Exit 1; forged bank-id refusal caught it. |
| Restore pre-fix false-success comment implementation | `FINHUB_COMMENT_MUTANT=/private/tmp/finhub-142-r2-mutants/comment-false-success.ts npm test -- tests/cash/rename-comment.test.ts -t 'membership lost mid-save'` | Exit 1; both no-false-success and truthful-outcome assertions caught it. |
| Pretend comment write succeeded without saving it | `FINHUB_COMMENT_MUTANT=/private/tmp/finhub-142-r2-mutants/comment-skip.ts npm test -- tests/cash/rename-comment.test.ts -t 'the form comment is the details comment'` | Exit 1; stored-comment assertion caught it. |
| Pretend compensating deletion succeeded without deleting | `FINHUB_COMMENT_MUTANT=/private/tmp/finhub-142-r2-mutants/comment-no-compensation.ts npm test -- tests/cash/rename-comment.test.ts -t 'a refused comment after insertion'` | Exit 1; no-row assertion caught it. |
| Ignore registered tab-reloader (`tabRetapTaken` always false) | External browser build; selected four `T1/T5 #142 reload` probes | Three one-month/sort probes caught it initially; strengthened stream probe caught it on rerun. |
| Ignore the partial-save state update in CashForm | Same external browser build; `G2 #143 partial-save outcome` | Exit 1; expected disabled save, received enabled. |

All seven mutations were caught by their final selected probes. The browser mutations were in the
same external build, but affect disjoint flows; each failed its own corresponding probe.

## Unrequested work

No additional feature, dependency or migration was found in `56cf537` outside the requested re-tap,
nullable rename, label and truthful partial-save changes. The duplicate-submit guard is part of the
partial-save outcome, preventing a second insertion. The issue bodies still showing superseded
criteria are a documentation inconsistency, not authority to revert the owner's later decisions.

## Verbatim mutation evidence

### Blank rename — exit 1

```text
 FAIL  tests/cash/rename-comment.test.ts > G4: blank rename "" restores Gotówka as null and logs the member
 FAIL  tests/cash/rename-comment.test.ts > G4: blank rename " \t\r\n" restores Gotówka as null and logs the member
 FAIL  tests/cash/rename-comment.test.ts > G4: blank rename " " restores Gotówka as null and logs the member
AssertionError: expected Object{ ok: false, …(1) } to deeply equal { ok: true }

- Expected
+ Received

  {
-   "ok": true,
+   "error": "Opis: najwyżej 80 znaków",
+   "ok": false,
  }

 ❯ tests/cash/rename-comment.test.ts:98:45
     96|   const [before] = await sql`select * from public.transactions where i…
     97|   state.client = users[1]!.client;
     98|   expect(await performRename({ id, name })).toEqual({ ok: true });
       |                                             ^
     99|   expect(await sql`select * from public.transactions where id = ${id}`)
    100|     .toEqual([{ ...before, merchant_display: null }]);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯


 Test Files  1 failed (1)
      Tests  3 failed | 13 skipped (16)
   Start at  22:36:40
   Duration  1.76s (transform 102ms, setup 0ms, import 262ms, tests 1.44s, environment 0ms)
```

### Bank origin guard — exit 1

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
   Start at  22:36:42
   Duration  1.68s (transform 100ms, setup 0ms, import 260ms, tests 1.36s, environment 0ms)
```

### Truthful partial save — exit 1

```text
 FAIL  tests/cash/rename-comment.test.ts > G2 failure adversarial: membership lost mid-save gives no false success and tells the member the comment was not saved
AssertionError: a comment failure is not a successful form save: expected true to be false // Object.is equality

- Expected
+ Received

- false
+ true

 ❯ tests/cash/rename-comment.test.ts:195:79
    193|     const result = await performAdd(input(note, "Invented must not dis…
    194|     const rows = await sql`select id from public.transactions where me…
    195|     expect.soft(result.ok, "a comment failure is not a successful form…
       |                                                                               ^
    196|     expect(result).toMatchObject({
    197|       ok: false, savedWithoutComment: true, fields: {},

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/cash/rename-comment.test.ts > G2 failure adversarial: membership lost mid-save gives no false success and tells the member the comment was not saved
AssertionError: expected { ok: true, patch: { …(4) } } to match object { ok: false, …(3) }
(5 matching properties omitted from actual)

- Expected
+ Received

  {
-   "error": "Zapisano bez komentarza — dodaj go w szczegółach transakcji",
-   "fields": {},
-   "ok": false,
-   "savedWithoutComment": true,
+   "ok": true,
  }

 ❯ tests/cash/rename-comment.test.ts:196:20
    194|     const rows = await sql`select id from public.transactions where me…
    195|     expect.soft(result.ok, "a comment failure is not a successful form…
    196|     expect(result).toMatchObject({
       |                    ^
    197|       ok: false, savedWithoutComment: true, fields: {},
    198|       error: "Zapisano bez komentarza — dodaj go w szczegółach transak…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 15 skipped (16)
   Start at  22:36:44
   Duration  1.71s (transform 103ms, setup 0ms, import 265ms, tests 1.38s, environment 0ms)
```

### Shared comment — exit 1

```text
 FAIL  tests/cash/rename-comment.test.ts > G2: the form comment is the details comment, attributed to its member with the save time
AssertionError: expected [] to have a length of 1 but got +0

- Expected
+ Received

- 1
+ 0

 ❯ tests/cash/rename-comment.test.ts:132:20
    130|   const id = result.patch.transactionId;
    131|   const comments = await sql`select body, updated_by, updated_at from …
    132|   expect(comments).toHaveLength(1);
       |                    ^
    133|   expect(comments[0]).toMatchObject({ body: "Invented line one\nline t…
    134|   expect(comments[0]!.updated_at.getTime()).toBeGreaterThanOrEqual(sta…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 15 skipped (16)
   Start at  22:36:46
   Duration  1.74s (transform 104ms, setup 0ms, import 273ms, tests 1.40s, environment 0ms)
```

### Compensation — exit 1

```text
 FAIL  tests/cash/rename-comment.test.ts > G2 failure: a refused comment after insertion leaves no cash row or comment; retry creates exactly one
AssertionError: expected [ Array(1) ] to deeply equal []

- Expected
+ Received

- []
+ [
+   {
+     "id": "edd1727e-8052-4f1b-a9b0-868eef5b808e",
+   },
+ ]

 ❯ tests/cash/rename-comment.test.ts:160:92
    158|   try {
    159|     expect((await performAdd(input(note, "Invented comment"))).ok).toB…
    160|     expect(await sql`select id from public.transactions where merchant…
       |                                                                                            ^
    161|   } finally { spy.mockRestore(); }
    162|   const result = await performAdd(input(note, "Invented retry comment"…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 15 skipped (16)
   Start at  22:36:48
   Duration  1.75s (transform 102ms, setup 0ms, import 265ms, tests 1.42s, environment 0ms)
```

### External browser mutation: partial-save guard — verbatim failure

Command in the external copy: `npx playwright test tests/e2e/place-memory.spec.ts tests/e2e/cash.spec.ts --grep 'T1/T5 #142 reload|G2 #143 partial-save'`.

```text
  1) [webkit-iphone] › tests/e2e/cash.spec.ts:220:1 › G2 #143 partial-save outcome: the member sees the warning and cannot submit a duplicate 

    Error: expect(locator).toBeDisabled() failed

    Locator:  getByRole('button', { name: 'Zapisz', exact: true })
    Expected: disabled
    Received: enabled
    Timeout:  5000ms

    Call log:
      - Expect "toBeDisabled" getByRole('button', { name: 'Zapisz', exact: true }) with timeout 5000ms
      - waiting for getByRole('button', { name: 'Zapisz', exact: true })
        14 × locator resolved to <button type="submit" data-track="cash-save" class="press-accent flex min-h-12 w-full items-center justify-center gap-2 rounded-[13px] bg-accent text-[15px] font-bold text-white disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">…</button>
           - unexpected value "enabled"


      257 |   expect(replaced).toBe(1);
      258 |   await expect(page).toHaveURL(/\/wiecej\/gotowka$/);
    > 259 |   await expect(save).toBeDisabled();
          |                      ^
      260 |   await expect(page.getByRole("textbox", { name: "Komentarz (opcjonalnie)", exact: true })).toHaveValue("Invented retained comment");
      261 |   await page.getByRole("textbox", { name: "Kwota" }).press("Enter");
      262 |   await expect(save).toBeDisabled();
        at /private/tmp/finhub-142-r2-browser-mutant/tests/e2e/cash.spec.ts:259:22

    Error Context: test-results/cash-G2-143-partial-save-o-eed0e-d-cannot-submit-a-duplicate-webkit-iphone/error-context.md

    Error Context: test-results/cash-G2-143-partial-save-o-eed0e-d-cannot-submit-a-duplicate-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/cash-G2-143-partial-save-o-eed0e-d-cannot-submit-a-duplicate-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/cash-G2-143-partial-save-o-eed0e-d-cannot-submit-a-duplicate-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────
```

### External browser mutation: strengthened stream probe — exit 1

Command in the external copy: `npx playwright test tests/e2e/place-memory.spec.ts --grep 'reload: older stream'`.

```text
Running 1 test using 1 worker

(node:62024) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✘  1 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older stream reaches current month keeping filters, search and mode (5.7s)


  1) [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older stream reaches current month keeping filters, search and mode 

    Error: expect(locator).toBeVisible() failed

    Locator: getByText('Invented-place-96b33c-000', { exact: true }).locator('xpath=ancestor::li')
    Expected: visible
    Timeout: 5000ms
    Error: element(s) not found

    Call log:
      - Expect "toBeVisible" getByText('Invented-place-96b33c-000', { exact: true }).locator('xpath=ancestor::li') with timeout 5000ms
      - waiting for getByText('Invented-place-96b33c-000', { exact: true }).locator('xpath=ancestor::li')


      132 |     await tabBar(page).getByRole("link", { name: "Transakcje" }).click();
      133 |     await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    > 134 |     await expect(row(page, labels[0]!)).toBeVisible();
          |                                         ^
      135 |     await expect.poll(() => new URL(page.url()).searchParams.get("miesiac")).toBe(today.slice(0, 7));
      136 |     const after = new URL(page.url()).searchParams;
      137 |     for (const [key, value] of params) if (key !== "miesiac") expect(after.get(key)).toBe(value);
        at /private/tmp/finhub-142-r2-browser-mutant/tests/e2e/place-memory.spec.ts:134:41

    Error Context: test-results/place-memory-T1-T5-142-rel-6c160-iskra-filters-search-and-mode-webkit-iphone/error-context.md

    Error Context: test-results/place-memory-T1-T5-142-rel-6c160-iskra-filters-search-and-mode-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/place-memory-T1-T5-142-rel-6c160-iskra-filters-search-and-mode-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/place-memory-T1-T5-142-rel-6c160-iskra-filters-search-and-mode-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older stream reaches current month keeping filters, search and mode
```

## `npm run check` — exit 0

Typecheck passed. Lint reported only the existing unused `_raw` warning in
`tests/split-s2/figures.test.ts:156`. Vitest passed all 206 test files. The standard `pretest`
regenerated ignored throwaway stub credentials and restarted the local stack; no live credentials
were used. This generated environment and build output are not implementation edits.

Verbatim final 12 lines of `/tmp/142-r2-check.log`:

```text
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  206 passed (206)
      Tests  3092 passed | 1 skipped (3093)
   Start at  22:38:28
   Duration  176.49s (transform 1.40s, setup 0ms, import 4.88s, tests 158.42s, environment 8ms)

```

## Final normal-build browser verification — exit 1

Command: `npx playwright test tests/e2e/place-memory.spec.ts tests/e2e/cash.spec.ts --repeat-each=2`.
This final run includes the strengthened absent-current-month stream setup and the corrected,
main-scoped warning locator. Only the past-Miesiąc T3 boundary fails, in both repetitions.
All four reload modes, both cash flows, Back navigation and the other fresh-entry cases pass twice.

Verbatim test output (build warnings before the test listing omitted):

```text
Running 36 tests using 1 worker

(node:74330) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   1 [webkit-iphone] › tests/e2e/cash.spec.ts:32:1 › AC29/AC30/§4.3: an invalid entry names its fields and saves nothing; add, edit, a cancelled and a confirmed delete each update the cash row and the filtered totals (4.3s)
  ✓   2 [webkit-iphone] › tests/e2e/cash.spec.ts:93:1 › #82 §4.3/AC23/§4.6: no add in the list's header; at 390 pt the title and switcher share a row; the entry sits in RĘCZNIE above Aktualizacja salda; its fields in order, the amount focused (914ms)
  ✓   3 [webkit-iphone] › tests/e2e/cash.spec.ts:121:1 › #82/§4.4: an edited date keeps the source list; on the details a cash entry has no bank lines, its comment opens in place with author and time, and the menu's Edytuj and Usuń use their own returns (2.8s)
  ✓   4 [webkit-iphone] › tests/e2e/cash.spec.ts:169:1 › G1/G2/G4 #143: create with optional comment, see its author/time in details, rename in place and cancel; bank details have no rename (1.6s)
  ✓   5 [webkit-iphone] › tests/e2e/cash.spec.ts:220:1 › G2 #143 partial-save outcome: the member sees the warning and cannot submit a duplicate (694ms)
  ✓   6 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then back link — same rows held, same place (2.1s)
  ✓   7 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then browser Back — same rows held, same place (2.0s)
  ✓   8 [webkit-iphone] › tests/e2e/place-memory.spec.ts:79:1 › Home: scrolled down, details, then the back link — same place (1.7s)
  ✓   9 [webkit-iphone] › tests/e2e/place-memory.spec.ts:97:1 › T1/T5 #142: re-tap after paging older months reaches current month without losing search or filters (845ms)
  ✓  10 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older stream reaches current month keeping filters, search and mode (583ms)
  ✓  11 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older one-month reaches current month keeping filters, search and mode (564ms)
  ✓  12 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older amount sort reaches current month keeping filters, search and mode (579ms)
  ✓  13 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older category sort reaches current month keeping filters, search and mode (565ms)
  ✓  14 [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:1 › T2 #142: Home re-tap reaches the top (328ms)
  ✓  15 [webkit-iphone] › tests/e2e/place-memory.spec.ts:155:1 › T2 #142: Miesiąc re-tap reaches the top but keeps the chosen past month (319ms)
  ✓  16 [webkit-iphone] › tests/e2e/place-memory.spec.ts:166:3 › T3/T4 #142: tab tap from another tab is a fresh visit at the top and current month (1.3s)
  ✓  17 [webkit-iphone] › tests/e2e/place-memory.spec.ts:166:3 › T3/T4 #142: tab tap from details is a fresh visit at the top and current month (1.3s)
  ✘  18 [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc is a fresh current-month visit (10.2s)
(node:74403) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  19 [webkit-iphone] › tests/e2e/cash.spec.ts:32:1 › AC29/AC30/§4.3: an invalid entry names its fields and saves nothing; add, edit, a cancelled and a confirmed delete each update the cash row and the filtered totals (4.1s)
  ✓  20 [webkit-iphone] › tests/e2e/cash.spec.ts:93:1 › #82 §4.3/AC23/§4.6: no add in the list's header; at 390 pt the title and switcher share a row; the entry sits in RĘCZNIE above Aktualizacja salda; its fields in order, the amount focused (911ms)
  ✓  21 [webkit-iphone] › tests/e2e/cash.spec.ts:121:1 › #82/§4.4: an edited date keeps the source list; on the details a cash entry has no bank lines, its comment opens in place with author and time, and the menu's Edytuj and Usuń use their own returns (2.8s)
  ✓  22 [webkit-iphone] › tests/e2e/cash.spec.ts:169:1 › G1/G2/G4 #143: create with optional comment, see its author/time in details, rename in place and cancel; bank details have no rename (1.5s)
  ✓  23 [webkit-iphone] › tests/e2e/cash.spec.ts:220:1 › G2 #143 partial-save outcome: the member sees the warning and cannot submit a duplicate (724ms)
  ✓  24 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then back link — same rows held, same place (2.1s)
  ✓  25 [webkit-iphone] › tests/e2e/place-memory.spec.ts:57:3 › Transakcje: deep in the stream, details, then browser Back — same rows held, same place (2.1s)
  ✓  26 [webkit-iphone] › tests/e2e/place-memory.spec.ts:79:1 › Home: scrolled down, details, then the back link — same place (1.8s)
  ✓  27 [webkit-iphone] › tests/e2e/place-memory.spec.ts:97:1 › T1/T5 #142: re-tap after paging older months reaches current month without losing search or filters (707ms)
  ✓  28 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older stream reaches current month keeping filters, search and mode (610ms)
  ✓  29 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older one-month reaches current month keeping filters, search and mode (572ms)
  ✓  30 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older amount sort reaches current month keeping filters, search and mode (579ms)
  ✓  31 [webkit-iphone] › tests/e2e/place-memory.spec.ts:117:3 › T1/T5 #142 reload: older category sort reaches current month keeping filters, search and mode (530ms)
  ✓  32 [webkit-iphone] › tests/e2e/place-memory.spec.ts:146:1 › T2 #142: Home re-tap reaches the top (323ms)
  ✓  33 [webkit-iphone] › tests/e2e/place-memory.spec.ts:155:1 › T2 #142: Miesiąc re-tap reaches the top but keeps the chosen past month (308ms)
  ✓  34 [webkit-iphone] › tests/e2e/place-memory.spec.ts:166:3 › T3/T4 #142: tab tap from another tab is a fresh visit at the top and current month (1.3s)
  ✓  35 [webkit-iphone] › tests/e2e/place-memory.spec.ts:166:3 › T3/T4 #142: tab tap from details is a fresh visit at the top and current month (1.3s)
  ✘  36 [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc is a fresh current-month visit (10.3s)


  1) [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc is a fresh current-month visit 

    Error: expect(received).toBe(expected) // Object.is equality

    Expected: 0
    Received: 4170

    Call Log:
    - Timeout 5000ms exceeded while waiting on the predicate

      190 |   await tabBar(page).getByRole("link", { name: "Transakcje" }).click();
      191 |   await page.waitForURL(/\/transakcje(\?|$)/);
    > 192 |   await expect.soft.poll(() => page.evaluate(() => scrollY)).toBe(0);
          |                                                              ^
      193 |   await expect.soft(row(page, labels[0]!)).toBeVisible();
      194 |   await expect.soft.poll(() => new URL(page.url()).searchParams.get("miesiac") ?? today.slice(0, 7)).toBe(today.slice(0, 7));
      195 | });
        at /path/to/finhub-next164/tests/e2e/place-memory.spec.ts:192:62

    Error: expect(received).toBe(expected) // Object.is equality

    Expected: "2026-10"
    Received: "2026-09"

    Call Log:
    - Timeout 5000ms exceeded while waiting on the predicate

      192 |   await expect.soft.poll(() => page.evaluate(() => scrollY)).toBe(0);
      193 |   await expect.soft(row(page, labels[0]!)).toBeVisible();
    > 194 |   await expect.soft.poll(() => new URL(page.url()).searchParams.get("miesiac") ?? today.slice(0, 7)).toBe(today.slice(0, 7));
          |                                                                                                      ^
      195 | });
      196 |
        at /path/to/finhub-next164/tests/e2e/place-memory.spec.ts:194:102

    Error Context: test-results/place-memory-T3-142-advers-34a34-a-fresh-current-month-visit-webkit-iphone/error-context.md

    Error Context: test-results/place-memory-T3-142-advers-34a34-a-fresh-current-month-visit-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/place-memory-T3-142-advers-34a34-a-fresh-current-month-visit-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/place-memory-T3-142-advers-34a34-a-fresh-current-month-visit-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2) [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc is a fresh current-month visit 

    Error: expect(received).toBe(expected) // Object.is equality

    Expected: 0
    Received: 4170

    Call Log:
    - Timeout 5000ms exceeded while waiting on the predicate

      190 |   await tabBar(page).getByRole("link", { name: "Transakcje" }).click();
      191 |   await page.waitForURL(/\/transakcje(\?|$)/);
    > 192 |   await expect.soft.poll(() => page.evaluate(() => scrollY)).toBe(0);
          |                                                              ^
      193 |   await expect.soft(row(page, labels[0]!)).toBeVisible();
      194 |   await expect.soft.poll(() => new URL(page.url()).searchParams.get("miesiac") ?? today.slice(0, 7)).toBe(today.slice(0, 7));
      195 | });
        at /path/to/finhub-next164/tests/e2e/place-memory.spec.ts:192:62

    Error: expect(received).toBe(expected) // Object.is equality

    Expected: "2026-10"
    Received: "2026-09"

    Call Log:
    - Timeout 5000ms exceeded while waiting on the predicate

      192 |   await expect.soft.poll(() => page.evaluate(() => scrollY)).toBe(0);
      193 |   await expect.soft(row(page, labels[0]!)).toBeVisible();
    > 194 |   await expect.soft.poll(() => new URL(page.url()).searchParams.get("miesiac") ?? today.slice(0, 7)).toBe(today.slice(0, 7));
          |                                                                                                      ^
      195 | });
      196 |
        at /path/to/finhub-next164/tests/e2e/place-memory.spec.ts:194:102

    Error Context: test-results/place-memory-T3-142-advers-34a34-a-fresh-current-month-visit-webkit-iphone-repeat1/error-context.md

    Error Context: test-results/place-memory-T3-142-advers-34a34-a-fresh-current-month-visit-webkit-iphone-repeat1/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/place-memory-T3-142-advers-34a34-a-fresh-current-month-visit-webkit-iphone-repeat1/trace.zip
    Usage:

        npx playwright show-trace test-results/place-memory-T3-142-advers-34a34-a-fresh-current-month-visit-webkit-iphone-repeat1/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2 failed
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc is a fresh current-month visit 
    [webkit-iphone] › tests/e2e/place-memory.spec.ts:188:1 › T3 #142 adversarial: entering Transakcje from a past Miesiąc is a fresh current-month visit 
  34 passed (1.7m)
```

## Browser event payloads — exit 0

Command: `npx playwright test -c tests/e2e/usage.playwright.config.ts --grep tab_retap`.
Only the invented key `phc_test_invented` was used. Every analytics request was intercepted;
nothing was sent to PostHog. Stream reload again blocks newer-page fetches so current rows do
not silently arrive before the tap. All five actual event payloads contain exactly `screen`.

Verbatim output (build warnings before the test listing omitted):

```text
Running 5 tests using 1 worker

(node:74777) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  1 [webkit-iphone] › tests/e2e/usage-events.spec.ts:928:1 › T1 #142 tab_retap: older-month follow then re-tap reaches the top, sends only screen, not screen_viewed (13.2s)
  ✓  2 [webkit-iphone] › tests/e2e/usage-events.spec.ts:967:3 › #142 tab_retap payload on Home: exactly screen, no extra screen_viewed or action measures (12.7s)
  ✓  3 [webkit-iphone] › tests/e2e/usage-events.spec.ts:967:3 › #142 tab_retap payload on Miesiąc: exactly screen, no extra screen_viewed or action measures (12.7s)
  ✓  4 [webkit-iphone] › tests/e2e/usage-events.spec.ts:982:3 › #142 tab_retap reload payload in older stream: exactly screen, no action measures (12.7s)
  ✓  5 [webkit-iphone] › tests/e2e/usage-events.spec.ts:982:3 › #142 tab_retap reload payload in older one-month: exactly screen, no action measures (12.7s)

  5 passed (1.6m)
```

## Cleanup and final state

Cleanup is explicit, not a long-lived rolled-back transaction: the server test restores its complete
public-table snapshot and removes its invented auth users; the membership-revocation test restores
membership and removes its retained fixture in `finally`. Browser global teardown resets the local
database. After every final validation run, I additionally ran `npm run db:reset` (exit 0), then checked
all 28 public tables through `docker exec -i supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1`.
Only the migration seeds remain; no household/test rows or auth users remain.

Verbatim final database check:

```text
NOTICE:  Nonempty migration seed table: manual_items = 3
NOTICE:  Nonempty migration seed table: pairing_settings = 1
NOTICE:  Checked 28 public tables; every non-seed table is empty; auth.users is empty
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

Final changed paths: `tests/cash/rename-comment.test.ts`, `tests/e2e/cash.spec.ts`,
`tests/e2e/place-memory.spec.ts`, `tests/e2e/usage-events.spec.ts`, and this report.
`git diff --check` passes; no implementation, dependency, migration or configuration source change,
commit, push or deployment was made. Generated build output and the standard ignored local stub
environment are operational artefacts, not source changes.

Does this step meet its criteria? **No.**
