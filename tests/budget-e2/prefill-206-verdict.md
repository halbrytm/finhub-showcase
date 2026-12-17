# #206 verification — no

Reviewed implementation commit `51b99d81b483647dad711a65961f14b60a35b311`, against P1–P8 in
`.ai/review/prefill-206-impl.md` and the owner's verification brief. Only verifier changes under `tests/`.

## Finding

**P1 is not satisfied literally at a word boundary.**
`src/app/(app)/miesiac/budzet/pozycja/nowa/page.tsx:94` truncates the already-trimmed list title and
then trims it again. For a 200-character description consisting of 79 `D`s, a space, and 120 `d`s,
the exact first 80 title characters end with a space. The form instead receives 79 characters.
This is a whitespace-only discrepancy, not a money or pin corruption finding. P1 explicitly asks for
the exact list title, cut to the name limit; it does not authorise another transformation after cutting.
The failing test is retained at `tests/budget-e2/prefill-206.test.ts:133`.

## Per-criterion verdict

`V` = `tests/budget-e2/prefill-206.test.ts`; `E` = `tests/e2e/miesiac.spec.ts`.

| Criterion | Verdict | Evidence |
| --- | --- | --- |
| P1 | **not satisfied** | V:133 exact-cut failure. V:69 checks seven literal title cases against `rowTitle`, list `buildRows`, the real route and form. E:909 confirms a trimmed merchant title in both list and form. The extraction itself preserves the old list rule; the new route's post-cut trim causes the discrepancy. |
| P2 | **satisfied** | V:81 tests DBIT/CRDT initial radio selection and persisted kind; E:909 and E:929 verify the actual phone radios. |
| P3 | **satisfied** | V:91 verifies each split piece's category; E:939 opens the picker for the remainder and both extras and checks their categories. |
| P4 | **satisfied** | V:81 saves 123456 grosze unchanged for both directions. V:91 checks and saves remainder 90000 and extras 23456/10000. E:909/E:939 check the visible formatted unsigned amount and month. |
| P5 | **satisfied** | V:81/V:91 assert the actual saved item/payment and exact pin identity; V:111 changes all five prefilled fields and asserts saved values. E:909 completes unchanged save → details; E:939 edits name/kind/category/month/amount, saves, checks the split pin label, then reopens the saved item to verify those fields. |
| P6 | **satisfied** | Diff: `ItemFormProps.start` grows the two requested properties (item-form.tsx:96–102); initial state consumes them (:150/:155). Existing section read returns title/direction/amount without another request. V:69/V:81 exercise route → real form initialisation; typecheck passes. |
| P7 | **satisfied** | V:102 and E:909 check empty name and amount through the month Add entry. |
| P8 | **satisfied** | V:105 and E:929 use a CRDT in an expense category (a refund), verify qualification/income selection, and absence of the refunds section. |

### P4 remainder interpretation

The code gives the **remainder**, not the entire parent amount, when `part` is null on a split row:
123456 − 23456 − 10000 = 90000 grosze. This matches “the piece's amount” in the owner's verification
brief. The implementation brief's blanket “whole transaction ... otherwise” is not literally true for
that remainder; the more specific verification brief explicitly asks for this distinction.

## Write paths × roles and scope

Read the complete implementation diff, not the implementer's claimed outcomes. There is no new route,
action, RPC, migration, grant, policy, dependency or layout change. The existing new-item route now passes
more initial values. `saveItemAndPin`, `budget_save_item` and `budget_pin` are unchanged, including the
existing member/aal2 gate. Thus write paths × roles are unchanged by #206. The final budget-e2 regression
run also exercises existing anonymous/aal1/non-member refusal tests in `database.test.ts`.

No unrequested implementation work found. Extracting `rowTitle` is required by P1's reuse instruction;
the old list expression trimmed both candidates before nullish fallback, equivalent to the new helper.
The new route's extra post-truncation trim is the P1 finding above. Unrelated pre-existing untracked
assets/briefs and a concurrently changed `.ai/specs/product-log.md` were left untouched.

## Adversarial cases

- Whitespace-only merchant + nonempty description: fallback, trimming, list title and prefill pass.
- Empty merchant/description and null bank fields: `Bez opisu` passes.
- Cash with no title and cash with a merchant: `Gotówka` / merchant pass using valid manual fixtures.
- 200-character unbroken description: list keeps 200 characters; form keeps the first 80, passes.
- 200-character description with a word boundary at character 80: **fails P1** as detailed above.
- Split picker opened for both extras and the remainder: their own amounts/categories, passes.
- CRDT refund in an expense category: permitted to pin; opens income without refunds, passes.
  §4.10 adds picker eligibility rules but no prohibition on CRDT; §4.5 explicitly counts pinned CRDT
  as expense refunds. The real local loader and save/pin action also accepted this fixture.
- `1 234,56` displayed / 123456 grosze saved unchanged: passes for DBIT and CRDT, checked by direct SQL
  in Vitest, not by browser database assertions.
- Editing every prefilled field, including category different from the piece: saved edited values and
  original piece identity pass. Changing item category does not recategorise the source piece.

## Test development and mutations

The first cash fixture incorrectly populated bank-only `description_raw` on a manual transaction and
was rejected by `transactions_origin_shape`. Corrected the fixture to the valid no-description cash shape;
no assertion was weakened. The first browser run incorrectly assumed a split pin's plain-text label was
an item link. Corrected navigation to the existing budget-month item link, retained the details-return
assertion and added an assertion on the precise split-piece pin label. No implementation was changed.

Mutations were performed on copies under `/tmp/finhub-prefill-206-mutations`, never in repository
implementation files. An unmodified external route copy first passed all then-existing 13 tests.
Each mutation ran the same 13-test suite (before the final word-boundary test was added):

| Mutation | Caught by | Result |
| --- | --- | --- |
| Force every direction to expense | CRDT kind and P8 refunds tests | 2 failed |
| Replace the piece amount with 123 grosze | Both unchanged round-trips and split amounts | 3 failed |
| Replace the piece category with null | Both direction initialisations and split category test | 3 failed |
| Prefill an empty title | All title cases and unchanged-prefill tests | 10 failed |
| Remove title truncation | 200-character title test | 1 failed |
| Form ignores both starting name and amount | Title and initial-amount assertions | 10 failed |

All six mutations exited 1 due to test assertions (not broken imports). The empty-title mutations also
made the split save test time out because the form correctly refused an empty name; earlier explicit
name/amount assertions already detected those mutations. The final unmodified code then failed the new
word-boundary assertion, reproduced in both focused and full budget-e2 runs.

## Real command output

### Final `npm test -- budget-e2` (verbatim)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run budget-e2


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/budget-e2/prefill-206.test.ts (14 tests | 1 failed) 2509ms
   × P1 exact truncation keeps the first 80 title characters even when character 80 is a space 90ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-e2/prefill-206.test.ts > P1 exact truncation keeps the first 80 title characters even when character 80 is a space
AssertionError: expected 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD…' to be 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD…' // Object.is equality

Expected: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD "
Received: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD"

 ❯ tests/budget-e2/prefill-206.test.ts:139:33
    137|   await sql`update public.transactions set merchant_display=null,descr…
    138|   const p = await open(id);
    139|   expect(name(render(p)).value).toBe('D'.repeat(79) + ' ');
       |                                 ^
    140| });
    141|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 6 passed (7)
      Tests  1 failed | 95 passed (96)
   Start at  23:55:29
   Duration  6.95s (transform 331ms, setup 0ms, import 551ms, tests 5.97s, environment 0ms)

```

### Mutation output excerpts (verbatim)

`wrong-direction`:
```text
 Test Files  1 failed (1)
      Tests  2 failed | 11 passed (13)
```

`wrong-amount`:
```text
 Test Files  1 failed (1)
      Tests  3 failed | 10 passed (13)
```

`wrong-category`:
```text
 Test Files  1 failed (1)
      Tests  3 failed | 10 passed (13)
```

`no-title`:
```text
 Test Files  1 failed (1)
      Tests  10 failed | 3 passed (13)
```

`no-limit`:
```text
 Test Files  1 failed (1)
      Tests  1 failed | 12 passed (13)
```

`ignore-start`:
```text
 Test Files  1 failed (1)
      Tests  10 failed | 3 passed (13)
```

### `npx playwright test tests/e2e/miesiac.spec.ts --project=webkit-iphone --grep '#206'`

Verbatim test-result lines; repetitive Node colour-environment warnings omitted:

```text
Running 3 tests using 1 worker
  ✓  1 [webkit-iphone] › tests/e2e/miesiac.spec.ts:909:2 › #206 prefill from a transaction › P1 P2 P4 P5 P7: list title, unchanged money, picker save returns pinned details; month Add stays blank (1.9s)
  ✓  2 [webkit-iphone] › tests/e2e/miesiac.spec.ts:929:2 › #206 prefill from a transaction › P2 P3 P4 P8: a CRDT refund qualifies and opens as income, never showing a refunds section (708ms)
  ✓  3 [webkit-iphone] › tests/e2e/miesiac.spec.ts:939:2 › #206 prefill from a transaction › P3 P4 P5: every split piece has its own amount/category, and all prefilled fields remain editable (2.5s)

  3 passed (38.6s)
```

The browser server runs `next build && next start`, WebKit iPhone 15, pl-PL, Europe/Warsaw.
This is the targeted flow run, not a claim that the entire repository's e2e suite passed.

### `npm run typecheck && npm run lint`

Exit 0; verbatim output:

```text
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
```

`git diff --check -- tests` also exited 0, no output.

## Cleanup and limits

Local test stack only, invented fixtures only. No real bank API, production, real export, credential
folder or denylist was accessed. Vitest restores `snapshotPublic` and explicitly deletes invented users;
browser tests restore their household snapshot after each test and global teardown resets the local
stack through migrations. Final local-only SQL query, with `psql -v ON_ERROR_STOP=1`, returned:

```text
 transactions | connections | budget_plans | budget_items | budget_pins | household_members | auth_users
--------------+-------------+--------------+--------------+-------------+-------------------+------------
            0 |           0 |            0 |            0 |           0 |                 0 |          0
(1 row)
```

I did not run the entire repository Vitest/e2e suites or inspect production. No commit or deployment.
The report is under `tests/` to respect the verifier's file-change boundary.

Does this step meet its criteria: no.
