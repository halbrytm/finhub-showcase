# Job 1 AC21a — merchant retro-categorisation verification

Date: 2026-10-27. Branch: `verify/merchant-retro`, HEAD `74824b1`. Implementation reviewed:
`git diff 0bc3623 fd825d1` (eight implementation files). Read AGENTS.md, the job 1 spec (including
§4.4, §6.7, AC21/AC21a and S3) and `.ai/cloud/merchant-retro.md` with D-1..D-5.

## Finding

**F1 — AC21a and D-5 are not satisfied.** A valid legacy bank row can have a nonempty merchant key,
`merchant_source = null`, `merchant_display = null`, and a nonempty bank description. The drawer
shows the description as its title. Remembering this merchant correctly categorises its other row
(source `merchant`), but the action returns `others: []`, so the running app omits the required
“Też 1 inne od …” notice.

`src/lib/transakcje/pick.ts:171–176` takes names only from `merchantDisplay?.trim()`;
`:206–210` drops the **whole count** for a missing name. The drawer/list's actual title mapping at
`src/lib/transakcje/view.ts:208–217` falls back to the description (and then the untitled label).
This is not an invalid fixture: the schema permits a null source and §6.7 explicitly treats it
as the card-payment path. The failing action test first asserts that the other row really was
categorised, then asserts the missing notice. The production-build WebKit test independently
observed the drawer title and a toast containing only “Zapamiętano: … → …Cofnij”.

No implementation was repaired. Both failing tests remain.

## Per-criterion verdicts

All test paths below are under `tests/`.

| Criterion | Verdict | Test evidence |
|---|---|---|
| AC21 | **satisfied** | `categorise/merchant-retro.test.ts`: **merchant-retro AC21: protects manual, import and merchant categorised rows even on the remembered category** compares whole protected rows before/after; revised `categorise/pick-rpc.test.ts` also protects an already categorised row. |
| AC21a | **not satisfied** | Database/category/source/date/undo portions pass **merchant-retro AC21a/D-4: any date, exact prior sources, picked-once count, one undo restores all**; >1000 rows and bulk pass the app tests. Its toast obligation fails **merchant-retro app D-5: missing merchant_display uses the same description fallback as the drawer**, and WebKit **merchant-retro AC21a/D-5: description fallback drawer names the merchant and other count; zero stays unchanged**. Expected one merchant/count, received `others: []`. |
| D-1 | **satisfied** | **merchant-retro D-1: title pair matches normalised digits/case/whitespace, not different or absent title or merchant**. Same-key title matches; other title, null/blank title and another merchant stay untouched. |
| D-2 | **satisfied** | **merchant-retro D-2: remember off writes only the selected transaction** and **merchant-retro app AC49/D-2: becoming mixed, remember=false; old seed pair categorises nothing**. |
| D-3 | **satisfied** | **merchant-retro D-3: only pending holds count, excluded and split rows do not**. Booked rows are positive controls in AC21a. Pending is included; expired/paired holds, ignored and split rows are excluded. |
| D-4 | **satisfied** | AC21a/D-4 test restores null/import/manual prior sources and all picked/retro rows in one undo; **merchant-retro D-4: stale recategorised retro row restores prior; a later split refuses whole undo with SP014** proves the existing unconditional stale-undo rule and whole-undo refusal. App bulk/1000-window tests exercise the same undo through real PostgREST. |
| D-5 | **not satisfied** | Pure toast tests prove n=0/negative omitted, n=1 and multiple merchant names exact. WebKit list/details positive-count and zero-count flows pass for a normal trimmed display name. F1 fails when the drawer uses its legitimate description fallback. |

No listed criterion was classified as untestable. S3's protection is covered by AC21. R24 is
satisfied by **merchant-retro app R24: retro row in closed month is returned by Miesiąc's changed-after-close reader**:
the row predates the close, is absent from changed IDs beforehand, and is present afterwards.
The existing Miesiąc reader is exercised directly in Vitest rather than duplicating database assertions in e2e.

## Changed superseded tests — each listed, with reason

1. `categorise/pick-rpc.test.ts`, original line 65: “saves only the picked row” was old AC21.
   It now asserts the uncategorised other row receives the category/source `merchant`, a categorised
   other row stays unchanged, and undo restores both picked and retro rows. Pair provenance and audit
   assertions were retained.
2. `split-s1/database.test.ts:187`, including its generated ordinary/own siblings: exact answer
   gains **only** `others: []`. All other expectations are unchanged.
3. `split-s1/http-app.test.ts:112`: exact no-write outcomes gain **only** `others: []`.
4. `split-s1/http-app.test.ts:128`: the race's exact no-write outcome gains **only** `others: []`.
5. Independently found `sosna-78/pairs-db.test.ts:492`: an implementation-sensitive plumbing assertion
   expected the old four-argument `applyPlan` call literally. It now expects the same call plus
   `merchantNames(transactions)`, the new argument. All pairing-order/failure-isolation assertions stay.
   It failed in the first full check and passed in the subsequent focused run.
6. Independently found `e2e/category-picker.spec.ts`, original first test: its “for that row only”
   title and database assertion encoded old AC21. Replaced that critical flow in the **existing screen
   spec** with list/details/fallback toast flows, plus zero-count and undo checks. Preserved the
   colour-group UI assertion. Database state/provenance assertions are covered directly by Vitest,
   not duplicated in the browser. New e2e dates derive from today. Successful paths wait for the UI's
   own undo completion before proceeding; finally removes seeded rows/pairs/categories on success
   or failure, with global reset as a final guard.

New Vitest files: `categorise/merchant-retro.test.ts`, `merchant-retro-app.test.ts`,
`merchant-retro-races.test.ts`, `merchant-retro-toast.test.ts`. `npm test -- merchant-retro`
selects all four. No dependencies, implementation, configuration or spec files were changed. No commit.

## Adversarial checks

- Whole-row protection for already manual/import/merchant-labelled rows, including a row already
  in the remembered category: passed.
- Null category with historical non-null source; different dates/months; picked IDs not counted
  as “others”; exact prior sources and one undo: passed.
- Title keys: same merchant but different/null/blank title, and another merchant: passed.
- Same eight inputs through SQL `derive_title_key` and TypeScript `deriveTitleKey`: null, empty,
  ASCII whitespace, digit runs, Polish case with non-ASCII numerals, Unicode whitespace, `Straße`,
  and a case-expanding ligature: passed locally. A real title-keyed retro pick using the
  case-expanding title also passed. This is a tested corpus, not a claim about all Unicode or
  production's collation. The migration's warning about `ß` did not reproduce on this local database.
- Pending vs expired/paired holds; ignored rows; unsplit guard: passed. The split test intentionally
  uses owner-only setup to clear the remainder category after a legitimate split, so the unsplit
  predicate is independently exercised instead of passing solely on non-null category.
- Cash entry with the same displayed name: a cash pick remembers nothing and changes no bank row: passed.
- Second real member (aal2) sees the retro change; aal1/outsider helper reads reveal no candidates,
  refused picks make no changes, and a valid-member positive control sees both candidates: passed.
- Four **actual overlapping separate-connection** races: other member categorises, splits, pairs or
  excludes the candidate while the pick waits. Each test observes a real database lock wait and
  compares the final candidate with the other writer's committed state: passed.
- Bulk picks remembering multiple merchants, duplicate selected IDs, and old-category AC49 seed
  with remembering both on and off: passed. Seed-only old keys categorise nothing.
- 1005 additional rows plus one existing other row: all 1007 touched rows receive patches and one
  complete undo, past PostgREST's 1000-row window: passed.
- Failure deliberately injected on a retro write: picked row, pair, retro row and audit changes all
  roll back: passed.
- Closed-month row already inserted before close: Miesiąc's changed-after-close reader detects the
  category change, not merely insertion: passed.
- Normal trimmed merchant names, count one, bulk names, count zero: passed. Missing display name
  with description fallback: **failed**, F1.

## Mutation checks — one per criterion

Mutated copies are under `/tmp/finhub-merchant-verifier/`, never repository implementation files.
SQL copies use `create or replace` definitions loaded via `FINHUB_RETRO_MUTATION` **inside each
rolled-back test transaction**. The pure toast copy is imported via `FINHUB_RETRO_TOAST_MUTATION`.
All selected tests pass on the unmutated implementation; the existing fallback failure is a
separate test, not the signal used to kill these mutants.

| Criterion | Deliberate mutant | Test that caught it | Result |
|---|---|---|---|
| AC21 | Remove the `category_id is null` candidate condition | `merchant-retro AC21: protects manual, import and merchant categorised rows even on the remembered category` | caught: 3 categorised rows wrongly counted instead of zero |
| AC21a | Write retro source `manual` instead of `merchant` | `merchant-retro AC21a/D-4: any date, exact prior sources, picked-once count, one undo restores all` | caught: category_source mismatch |
| D-1 | Remove the title-key match condition | `merchant-retro D-1: title pair matches normalised digits/case/whitespace, not different or absent title or merchant` | caught: count 4 instead of 1 |
| D-2 | Synthesize retro keys from picked rows even when no pair is remembered | `merchant-retro D-2: remember off writes only the selected transaction` | caught: count 1 instead of none |
| D-3 | Include every HOLD instead of only pending | `merchant-retro D-3: only pending holds count, excluded and split rows do not` | caught: count 3 instead of 1 |
| D-4 | Omit retro rows from returned prior state | AC21a/D-4 test above | caught: prior length 1 instead of 4 |
| D-5 | Include count zero in toast (`>= 0` instead of `>= 1`) | `merchant-retro D-5: no others leaves toast unchanged, zero and negatives never say Też` | caught: unwanted “Też 0 inne …” |

Commands were `FINHUB_RETRO_MUTATION=/tmp/finhub-merchant-verifier/<id>.sql npx vitest run
tests/categorise/merchant-retro.test.ts -t <test-prefix>` for the six SQL mutants, and
`FINHUB_RETRO_TOAST_MUTATION=/tmp/finhub-merchant-verifier/D5.ts npx vitest run
tests/categorise/merchant-retro-toast.test.ts` for D-5. Each command exited 1 on the intended assertion,
not on setup. Verbatim diagnostics follow later.

## Validation and other failures

- `npm run check` completed: typecheck passed; lint had two warnings in untouched tests;
  full Vitest **7 failed, 5383 passed, 1 skipped (5391)**. This was before the final three additional
  adversarial app cases and the plumbing-literal adjustment. Those final cases and adjustment were
  exercised by the subsequent focused run and final merchant run; final typecheck/lint also passed.
- Focused regression command below: **1 failed, 347 passed (348)**; only F1 remained. Includes
  categorise, merchants-db, member-races-61, split-s1, month-lock, soft-close-67, Sosna pairs-db.
- Final `npm test -- merchant-retro`: **1 failed, 30 passed (31)**; only F1.
- Production-build WebKit/iPhone run of the existing category-picker and details specs:
  **1 failed, 20 passed (21)**; only the matching description-fallback toast failure.
- Independent `npm run db:reset`: passed, including `20261027120000_merchant_retro.sql`.
- `git diff --check -- tests`: passed.

Five additional full-suite failures were outside this implementation diff and were **not repaired or
rounded up to passes**: three notification tests (`push-p4/function.test.ts:268,369,385`, missing backup
notification/counts), and two Home/filter tests (`speed-114/outputs.test.ts:95,221`, unexpected new/changed IDs).
Their causes and baseline status were not established in this verification. The seventh initial
full-suite failure was the superseded Sosna source-literal assertion described above.

## Unrequested work / limits

No extra feature work was found in the eight-file implementation diff. The missing-name omission is
an unapproved behavioural exception, reported as F1, not a bonus or an accepted limitation.
The spec retains stale historical text (notably §3's blanket exclusion of existing-row application
and §4.4's old toast discussion); the explicitly amended AC21/AC21a/S3 and this brief govern this check.
Concurrent changes appeared outside this verifier's scope: `.ai/review/budget-b7.md`,
`.ai/review/budget-e1.round2-impl.md` (untracked), and `.ai/specs/product-log.md` (modified). Their
contents were not read or changed by this verifier and they are not attributed to this implementation.
Only files under `tests/` were written by this verifier.

No production, real bank or prohibited data/credential path was opened. SQL fixtures/mutant definitions
roll back; committed app/race fixtures use explicit finally cleanup. Playwright resets the local
DB afterwards, and an additional independent reset replayed the migration chain. Final row counts
below show no users, connections, accounts, transactions, memory, audit, close, split or pair fixtures.
Migration-owned catalogue/config seed rows remain by design. No tests were run after that final reset.

## Verbatim command output

### npm run check — header, failure diagnostics, and final tail

The following are labelled, verbatim excerpts (the omitted middle contains passing-run progress
and the long received-source dump from the static Sosna assertion).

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

```text
 FAIL  tests/categorise/merchant-retro-app.test.ts > merchant-retro app D-5: missing merchant_display uses the same description fallback as the drawer
AssertionError: expected { ok: true, remembered: true, …(4) } to match object { ok: true, others: [ { …(2) } ] }
(7 matching properties omitted from actual)

- Expected
+ Received

  {
    "ok": true,
-   "others": [
-     {
-       "count": 1,
-       "merchant": "Wymyślony opis sprzedawcy",
-     },
-   ],
+   "others": [],
  }

 ❯ tests/categorise/merchant-retro-app.test.ts:70:18
     68|   await sql`update public.transactions set merchant_display = null, me…
     69|   const result = await performPick({ transactionId: f.transactionId, c…
     70|   expect(result).toMatchObject({ ok: true, others: [{ merchant: "Wymyś…
       |                  ^
     71|   expect(await row(f.credit)).toEqual({ category_id: f.next, category_…
     72| }));
 ❯ use tests/categorise/merchant-retro-app.test.ts:30:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/7]⎯

 FAIL  tests/push-p4/function.test.ts > switched on: (b), (c) once and only once, even from two concurrent checks > the pushes are valid, decryptable, titled FinHub, carry their kind, TTL 24 h
AssertionError: expected [ …(4) ] to include 'Kopia zapasowa: 10 dni bez kopii'
 ❯ tests/push-p4/function.test.ts:268:20
    266|     expect(bodies).toContain("Lazur: dane nieaktualne od 20 godz.");
    267|     expect(bodies).toContain("Synchronizacja nie działa od 20 godz.");
    268|     expect(bodies).toContain("Kopia zapasowa: 10 dni bez kopii");
       |                    ^
    269|     expect(bodies.some((x) => /^Zgoda Lazur wygasa za 10 dni \(\d\d\.\…
    270|     for (const r of received.filter((x) => x.path.startsWith("/ok/")))…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/7]⎯

 FAIL  tests/push-p4/function.test.ts > AC21 again, with a new occurrence waiting > switch off → a new backup occurrence is neither claimed nor sent; switched on → sent once
AssertionError: expected [] to have a length of 2 but got +0

- Expected
+ Received

- 2
+ 0

 ❯ tests/push-p4/function.test.ts:369:75
    367|     await switchTo(true);
    368|     await check(false);
    369|     expect((await sent()).filter((r) => r.occurrence_key === backup!.i…
       |                                                                           ^
    370|     await switchTo(false);
    371|   }, 30_000);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/7]⎯

 FAIL  tests/push-p4/function.test.ts > 200 after the gates whatever happens > a subscription whose keys cannot be used does not break the check or the other device
AssertionError: expected 4 to be 5 // Object.is equality

- Expected
+ Received

- 5
+ 4

 ❯ tests/push-p4/function.test.ts:385:64
    383|     const r = await call('{"evening":false}');
    384|     expect(r.status).toBe(200);
    385|     expect(received.filter((x) => x.path === "/ok/a1").length).toBe(be…
       |                                                                ^
    386|     await switchTo(false);
    387|   }, 30_000);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/7]⎯

 FAIL  tests/speed-114/outputs.test.ts > #114 AC4 — Home's open_app dependency and preserved new rule > uses the returned opening baseline: fresh rows appear once, then clear at the next later successful sync
AssertionError: expected [ Array(1) ] to deeply equal []

- Expected
+ Received

- []
+ [
+   "c843c5d8-9475-485f-b384-7c71a1e55d41",
+ ]

 ❯ tests/speed-114/outputs.test.ts:95:32
     93|     await sql`update public.bank_connections set last_successful_sync_…
     94|     const second = await loadHome();
     95|     expect(second.data.newIds).toEqual([]);
       |                                ^
     96|     expect(second.recent.map((row) => row.id).sort()).toEqual([old, fr…
     97|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/7]⎯

 FAIL  tests/speed-114/outputs.test.ts > #114 AC1 — manual histories and independent expected figures > changed/gap filters cannot leak new ids from broader cleared lookups or share clears across members
AssertionError: expected [ …(3) ] to deeply equal [ …(2) ]

- Expected
+ Received

  [
    "fdc655f5-377b-45e6-a9d2-22438d7fb8a1",
    "574a8859-77fa-4a88-a656-b4e115a3b1a9",
+   "09f4376e-00c4-4ee0-bc00-0a4eaff87b23",
  ]

 ❯ tests/speed-114/outputs.test.ts:221:48
    219|     await sql`insert into public.transaction_cleared (user_id, transac…
    220|     const filtered = await loadMonth(previous, { changedAfterClose: tr…
    221|     expect(filtered.rows.map((row) => row.id)).toEqual([cleared, kept]…
       |                                                ^
    222|     expect(filtered.newIds).toEqual([kept]);
    223|     expect(filtered.newIds).not.toContain(outside);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[6/7]⎯

 FAIL  tests/sosna-78/pairs-db.test.ts > AC26/27 plumbing: sync, upload and own-transfer pick invoke pairing after their write and isolate its failure
AssertionError: expected 'import { createClient } from "@/lib/s…' to contain 'return applyPlan(supabase, plan.write…'
```

```text
+ }
+

 ❯ tests/sosna-78/pairs-db.test.ts:492:16
    490|   expect(pick.slice(pick.indexOf("async function pairAfterOwnTransferP…
    491|     .toMatch(/is_own_transfer[^]*?await runOwnTransferPairing\(supabas…
    492|   expect(pick).toContain("return applyPlan(supabase, plan.writes, ids,…
       |                ^
    493| });
    494|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[7/7]⎯


 Test Files  4 failed | 305 passed (309)
      Tests  7 failed | 5383 passed | 1 skipped (5391)
   Start at  23:25:30
   Duration  474.98s (transform 2.01s, setup 0ms, import 7.85s, tests 447.46s, environment 12ms)
```

### Final focused regression run

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/categorise tests/merchants-db tests/member-races-61 tests/split-s1 tests/month-lock tests/soft-close-67 tests/sosna-78/pairs-db.test.ts


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/categorise/merchant-retro-app.test.ts (8 tests | 1 failed) 8901ms
   × merchant-retro app D-5: missing merchant_display uses the same description fallback as the drawer 969ms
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

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/categorise/merchant-retro-app.test.ts > merchant-retro app D-5: missing merchant_display uses the same description fallback as the drawer
AssertionError: expected { ok: true, remembered: true, …(4) } to match object { ok: true, others: [ { …(2) } ] }
(7 matching properties omitted from actual)

- Expected
+ Received

  {
    "ok": true,
-   "others": [
-     {
-       "count": 1,
-       "merchant": "Wymyślony opis sprzedawcy",
-     },
-   ],
+   "others": [],
  }

 ❯ tests/categorise/merchant-retro-app.test.ts:70:18
     68|   await sql`update public.transactions set merchant_display = null, me…
     69|   const result = await performPick({ transactionId: f.transactionId, c…
     70|   expect(result).toMatchObject({ ok: true, others: [{ merchant: "Wymyś…
       |                  ^
     71|   expect(await row(f.credit)).toEqual({ category_id: f.next, category_…
     72| }));
 ❯ use tests/categorise/merchant-retro-app.test.ts:30:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 37 passed (38)
      Tests  1 failed | 347 passed (348)
   Start at  23:34:02
   Duration  32.05s (transform 319ms, setup 0ms, import 830ms, tests 28.92s, environment 1ms)
```

### Final merchant-only run

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run merchant-retro


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/categorise/merchant-retro-app.test.ts (8 tests | 1 failed) 8618ms
   × merchant-retro app D-5: missing merchant_display uses the same description fallback as the drawer 1030ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/categorise/merchant-retro-app.test.ts > merchant-retro app D-5: missing merchant_display uses the same description fallback as the drawer
AssertionError: expected { ok: true, remembered: true, …(4) } to match object { ok: true, others: [ { …(2) } ] }
(7 matching properties omitted from actual)

- Expected
+ Received

  {
    "ok": true,
-   "others": [
-     {
-       "count": 1,
-       "merchant": "Wymyślony opis sprzedawcy",
-     },
-   ],
+   "others": [],
  }

 ❯ tests/categorise/merchant-retro-app.test.ts:71:18
     69|   const result = await performPick({ transactionId: f.transactionId, c…
     70|   expect(await row(f.credit)).toEqual({ category_id: f.next, category_…
     71|   expect(result).toMatchObject({ ok: true, others: [{ merchant: "Wymyś…
       |                  ^
     72| }));
     73|
 ❯ use tests/categorise/merchant-retro-app.test.ts:30:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 3 passed (4)
      Tests  1 failed | 30 passed (31)
   Start at  23:34:46
   Duration  9.49s (transform 68ms, setup 0ms, import 122ms, tests 9.11s, environment 0ms)
```

### Final typecheck and lint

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

### Relevant e2e tail — production build, WebKit iPhone

Command: `npx playwright test tests/e2e/category-picker.spec.ts tests/e2e/details.spec.ts`.

```text
Running 21 tests using 1 worker

(node:3417) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   1 [webkit-iphone] › tests/e2e/category-picker.spec.ts:42:3 › merchant-retro AC21a/D-5: list drawer names the merchant and other count; zero stays unchanged (1.7s)
  ✓   2 [webkit-iphone] › tests/e2e/category-picker.spec.ts:42:3 › merchant-retro AC21a/D-5: details drawer names the merchant and other count; zero stays unchanged (1.3s)
  ✘   3 [webkit-iphone] › tests/e2e/category-picker.spec.ts:42:3 › merchant-retro AC21a/D-5: description fallback drawer names the merchant and other count; zero stays unchanged (5.5s)
(node:3551) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓   4 [webkit-iphone] › tests/e2e/category-picker.spec.ts:95:1 › K-AC1/K-AC2: badges on Transakcje, Home and Miesiąc, plus details Zmień, open the same screen, and back writes nothing (1.6s)
  ✓   5 [webkit-iphone] › tests/e2e/category-picker.spec.ts:126:1 › K-AC3/K-AC4/K-AC5/K-AC9: eight tiles, inline groups, empty-focus continuity, diacritic search, no match and clear (533ms)
  ✓   6 [webkit-iphone] › tests/e2e/category-picker.spec.ts:180:1 › K-AC1/K-AC2/K-AC5: the category screen hides the shell, starts unfocused, and restores the list's scroll on back and on a pick; the account sheet pins the page (1.4s)
  ✓   7 [webkit-iphone] › tests/e2e/category-picker.spec.ts:208:1 › K-AC2/K-AC1: Escape closes an unfocused category screen without a backdrop (380ms)
  ✓   8 [webkit-iphone] › tests/e2e/category-picker.spec.ts:216:1 › B2-1/#82: closing the category picker returns to the cash screen, not a nested sheet (575ms)
  ✓   9 [webkit-iphone] › tests/e2e/details.spec.ts:23:1 › details AC21: Home, Transakcje and Miesiąc rows open details, a badge opens the drawer, and back keeps the origin and its month (1.5s)
  ✓  10 [webkit-iphone] › tests/e2e/details.spec.ts:53:1 › details 2026-10-27: the category badge opens the category drawer, categorised or not; the header card has no colour strip (619ms)
  ✓  11 [webkit-iphone] › tests/e2e/details.spec.ts:71:1 › details AC25/AC26: the Ignoruj switch takes the row out of the totals and back; a closed month's row keeps it enabled (soft close) (1.9s)
  ✓  12 [webkit-iphone] › tests/e2e/details.spec.ts:97:1 › details §9/holds AC13/AC12: malformed, absent, paired and expired ids are not found; a pending hold shows its line, fully on screen; booked rows have none; back stays local (2.9s)
  ✓  13 [webkit-iphone] › tests/e2e/details.spec.ts:161:1 › comment AC9–AC12: no „Edytuj”, an empty card reads „Dodaj komentarz”; a tap opens the field focused with counter and buttons; Zapisz saves and names author and time (682ms)
  ✓  14 [webkit-iphone] › tests/e2e/details.spec.ts:182:1 › comment AC14: over 500 characters the counter is red and Zapisz is off; nothing is saved (296ms)
  ✓  15 [webkit-iphone] › tests/e2e/details.spec.ts:199:1 › comment AC15: Anuluj, leaving by address and leaving by client Back all discard the draft and keep the stored comment (1.1s)
  ✓  16 [webkit-iphone] › tests/e2e/details.spec.ts:224:1 › comment C2 (§4.4): with the field open, „Zapisz” and „Anuluj” are inside the viewport and above the tab bar (284ms)
  ✓  17 [webkit-iphone] › tests/e2e/details.spec.ts:247:1 › comments AC17/S3/AC2: Home and Transakcje show the first line; the last editor is named to both members; a comment clears only its writer's highlight (1.6s)
  ✓  18 [webkit-iphone] › tests/e2e/details.spec.ts:296:1 › comments phone fit: with a short viewport the field and Zapisz stay visible and the page body is pinned (365ms)
  ✓  19 [webkit-iphone] › tests/e2e/details.spec.ts:325:1 › opening AC20/AC21: a row opened from Transakcje, Home or Miesiąc keeps its paint until details replace it, clears for the opener only, comes back by client Back without a reload, and stays cleared on every later list; the untouched row and the other member keep theirs (3.4s)
  ✓  20 [webkit-iphone] › tests/e2e/details.spec.ts:395:1 › opening S5: lists, hovered rows, Podziel/Połącz and their Back links, and a paired partner's link do not clear before an explicit open; the tap does (4.5s)
  ✓  21 [webkit-iphone] › tests/e2e/details.spec.ts:443:1 › C1/C2 (2026-10-15): Komentarz sits directly under Kategoria, before Opis z banku and Ustawienia (275ms)


  1) [webkit-iphone] › tests/e2e/category-picker.spec.ts:42:3 › merchant-retro AC21a/D-5: description fallback drawer names the merchant and other count; zero stays unchanged 

    Error: expect(locator).toContainText(expected) failed

    Locator: getByRole('status').filter({ hasText: 'Zapamiętano: Wymyślony sklep 657eddf3 → Invented home 657eddf3' })
    Expected substring: "Też 1 inne od Wymyślony sklep 657eddf3"
    Timeout: 5000ms
    Error: element(s) not found

    Call log:
      - Expect "toContainText" getByRole('status').filter({ hasText: 'Zapamiętano: Wymyślony sklep 657eddf3 → Invented home 657eddf3' }) with timeout 5000ms
      - waiting for getByRole('status').filter({ hasText: 'Zapamiętano: Wymyślony sklep 657eddf3 → Invented home 657eddf3' })
        10 × locator resolved to <div role="status" class="pointer-events-auto flex items-center gap-2.5 rounded-[14px] bg-toast px-[14px] py-3 text-white">…</div>
           - unexpected value "Zapamiętano: Wymyślony sklep 657eddf3 → Invented home 657eddf3Cofnij"


      64 |       await choose(categoryScreen(page), catName);
      65 |       const toast = page.getByRole("status").filter({ hasText: `Zapamiętano: ${label} → ${catName}` });
    > 66 |       await expect(toast).toContainText(`Też 1 inne od ${label}`);
         |                           ^
      67 |       const badge = entry === "details" ? page.locator("[data-category-badge]") : row(page, label).getByRole("button", { name: catName });
      68 |       await expect(badge).toBeVisible();
      69 |       expect(await badge.evaluate((el) => getComputedStyle(el).backgroundColor))
        at /path/to/finhub/tests/e2e/category-picker.spec.ts:66:27

    Error Context: test-results/category-picker-merchant-r-11f27--count-zero-stays-unchanged-webkit-iphone/error-context.md

    Error Context: test-results/category-picker-merchant-r-11f27--count-zero-stays-unchanged-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/category-picker-merchant-r-11f27--count-zero-stays-unchanged-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/category-picker-merchant-r-11f27--count-zero-stays-unchanged-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/category-picker.spec.ts:42:3 › merchant-retro AC21a/D-5: description fallback drawer names the merchant and other count; zero stays unchanged 
  20 passed (1.2m)
```

### Mutation diagnostics (each process exited 1)

#### AC21

```text
 FAIL  tests/categorise/merchant-retro.test.ts > merchant-retro AC21: protects manual, import and merchant categorised rows even on the remembered category
AssertionError: expected [ { count: 3, …(1) } ] to deeply equal []

- Expected
+ Received

- []
+ [
+   {
+     "count": 3,
+     "merchantKey": "INVENTED RETRO fc851737-7a65-4385-97ac-cb51d722f113",
+   },
+ ]

 ❯ tests/categorise/merchant-retro.test.ts:51:25
     49|   const before = await tx`select * from public.transactions where id i…
     50|   await become(tx, "authenticated", h.memberId); const result = await …
     51|   expect(result.others).toEqual([]);
       |                         ^
     52|   expect(await tx`select * from public.transactions where id in ${tx(i…
     53| }));
 ❯ tests/categorise/merchant-retro.test.ts:22:5
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ run tests/categorise/merchant-retro.test.ts:14:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 16 skipped (17)
   Start at  23:33:52
   Duration  163ms (transform 20ms, setup 0ms, import 30ms, tests 71ms, environment 0ms)
```

#### AC21a

```text
 FAIL  tests/categorise/merchant-retro.test.ts > merchant-retro AC21a/D-4: any date, exact prior sources, picked-once count, one undo restores all
AssertionError: expected { …(2) } to deeply equal { …(2) }

- Expected
+ Received

  {
    "category_id": "20644870-8321-4286-8e21-5e0cf22a7161",
-   "category_source": "merchant",
+   "category_source": "manual",
  }

 ❯ tests/categorise/merchant-retro.test.ts:68:53
     66|   expect(result.prior.transactions).toHaveLength(4);
     67|   expect(new Set(result.prior.transactions.map(r => r.transactionId)).…
     68|   for (const id of ids) expect(await state(tx, id)).toEqual({ category…
       |                                                     ^
     69|   expect(await state(tx, h.transactionId)).toEqual({ category_id: h.ca…
     70|   await tx`select public.undo_pick(${tx.json(JSON.parse(JSON.stringify…
 ❯ tests/categorise/merchant-retro.test.ts:22:5
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ run tests/categorise/merchant-retro.test.ts:14:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 16 skipped (17)
   Start at  23:33:52
   Duration  165ms (transform 20ms, setup 0ms, import 31ms, tests 69ms, environment 0ms)
```

#### D1

```text
 FAIL  tests/categorise/merchant-retro.test.ts > merchant-retro D-1: title pair matches normalised digits/case/whitespace, not different or absent title or merchant
AssertionError: expected [ { count: 4, …(1) } ] to deeply equal [ { …(2) } ]

- Expected
+ Received

  [
    {
-     "count": 1,
+     "count": 4,
      "merchantKey": "INVENTED RETRO ae267f69-eed3-47a0-a8ec-592e76747cb1",
    },
  ]

 ❯ tests/categorise/merchant-retro.test.ts:81:25
     79|   await become(tx, "authenticated", h.memberId);
     80|   const answer = await pick(tx, plan(h, key, true, "INVENTED RENT #"));
     81|   expect(answer.others).toEqual([{ merchantKey: key, count: 1 }]);
       |                         ^
     82|   expect(await state(tx, matching)).toEqual({ category_id: h.categoryI…
     83|   for (const id of excluded) expect((await state(tx, id)).category_id)…
 ❯ tests/categorise/merchant-retro.test.ts:22:5
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ run tests/categorise/merchant-retro.test.ts:14:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 16 skipped (17)
   Start at  23:33:53
   Duration  159ms (transform 19ms, setup 0ms, import 30ms, tests 69ms, environment 0ms)
```

#### D2

```text
 FAIL  tests/categorise/merchant-retro.test.ts > merchant-retro D-2: remember off writes only the selected transaction
AssertionError: expected [ { count: 1, …(1) } ] to deeply equal []

- Expected
+ Received

- []
+ [
+   {
+     "count": 1,
+     "merchantKey": "INVENTED RETRO 63474e95-b70c-4be5-97e4-fc597ea4a6e5",
+   },
+ ]

 ❯ tests/categorise/merchant-retro.test.ts:90:25
     88|   await become(tx, "authenticated", h.memberId);
     89|   const result = await pick(tx, plan(h, key, false));
     90|   expect(result.others).toEqual([]); expect(result.prior.transactions)…
       |                         ^
     91|   expect(await state(tx, other)).toEqual({ category_id: null, category…
     92|   expect((await state(tx, h.transactionId)).category_id).toBe(h.catego…
 ❯ tests/categorise/merchant-retro.test.ts:22:5
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ run tests/categorise/merchant-retro.test.ts:14:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 16 skipped (17)
   Start at  23:33:53
   Duration  135ms (transform 22ms, setup 0ms, import 34ms, tests 40ms, environment 0ms)
```

#### D3

```text
 FAIL  tests/categorise/merchant-retro.test.ts > merchant-retro D-3: only pending holds count, excluded and split rows do not
AssertionError: expected [ { count: 3, …(1) } ] to deeply equal [ { …(2) } ]

- Expected
+ Received

  [
    {
-     "count": 1,
+     "count": 3,
      "merchantKey": "INVENTED RETRO f8ea34c5-c866-436e-9b3e-ac18424dca9b",
    },
  ]

 ❯ tests/categorise/merchant-retro.test.ts:113:25
    111|   await become(tx, "authenticated", h.memberId);
    112|   const result = await pick(tx, plan(h, key));
    113|   expect(result.others).toEqual([{ merchantKey: key, count: 1 }]);
       |                         ^
    114|   expect(await state(tx, pending)).toEqual({ category_id: h.categoryId…
    115|   for (const id of [expired, pairedHold, ignored, split]) expect((awai…
 ❯ tests/categorise/merchant-retro.test.ts:22:5
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ run tests/categorise/merchant-retro.test.ts:14:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 16 skipped (17)
   Start at  23:33:54
   Duration  166ms (transform 19ms, setup 0ms, import 29ms, tests 74ms, environment 0ms)
```

#### D4

```text
 FAIL  tests/categorise/merchant-retro.test.ts > merchant-retro AC21a/D-4: any date, exact prior sources, picked-once count, one undo restores all
AssertionError: expected [ { categoryId: null, …(2) } ] to have a length of 4 but got 1

- Expected
+ Received

- 4
+ 1

 ❯ tests/categorise/merchant-retro.test.ts:66:37
     64|   const result = await pick(tx, plan(h, key));
     65|   expect(result.others).toEqual([{ merchantKey: key, count: 3 }]);
     66|   expect(result.prior.transactions).toHaveLength(4);
       |                                     ^
     67|   expect(new Set(result.prior.transactions.map(r => r.transactionId)).…
     68|   for (const id of ids) expect(await state(tx, id)).toEqual({ category…
 ❯ tests/categorise/merchant-retro.test.ts:22:5
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 16 skipped (17)
   Start at  23:33:54
   Duration  163ms (transform 20ms, setup 0ms, import 31ms, tests 65ms, environment 0ms)
```

#### D5

```text
 FAIL  tests/categorise/merchant-retro-toast.test.ts > merchant-retro D-5: no others leaves toast unchanged, zero and negatives never say Też
AssertionError: expected 'Zapamiętano: Wymyślony sklep → Dom · …' to be 'Zapamiętano: Wymyślony sklep → Dom' // Object.is equality

Expected: "Zapamiętano: Wymyślony sklep → Dom"
Received: "Zapamiętano: Wymyślony sklep → Dom · Też 0 inne od Wymyślony sklep"

 ❯ tests/categorise/merchant-retro-toast.test.ts:11:125
      9|   const base = "Zapamiętano: Wymyślony sklep → Dom";
     10|   expect(withMerchantOthers(base, [])).toBe(base);
     11|   expect(withMerchantOthers(base, [{ merchant: "Wymyślony sklep", coun…
       |                                                                                                                             ^
     12| });
     13| it("merchant-retro D-5: exact count and merchant display name, one rem…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 1 passed (2)
   Start at  23:33:54
   Duration  77ms (transform 10ms, setup 0ms, import 14ms, tests 3ms, environment 0ms)
```

### Independent migration replay — final 24 lines (exit 0)

```text
Applying migration 20261009110000_split_owner_write.sql...
Applying migration 20261009120000_split_pending_holds.sql...
Applying migration 20261014100000_list_search.sql...
Applying migration 20261023100000_budget_plans.sql...
Applying migration 20261024100000_budget_pins.sql...
Applying migration 20261024110000_budget_approval.sql...
Applying migration 20261024120000_budget_pin_carries.sql...
Applying migration 20261024130000_budget_create.sql...
Applying migration 20261024140000_budget_edits.sql...
Applying migration 20261025100000_pairs_pending_holds.sql...
Applying migration 20261025110000_push_notifications.sql...
Applying migration 20261025120000_transactions_imported_data_guard.sql...
Applying migration 20261025130000_categories_counts_in_totals.sql...
Applying migration 20261025140000_pairs_outside_totals.sql...
Applying migration 20261025150000_notification_settings_mine.sql...
Applying migration 20261025160000_notify_checks_schedule.sql...
Applying migration 20261025170000_notify_checks_checklist_reads.sql...
Applying migration 20261025180000_notify_large_spend_since.sql...
Applying migration 20261027120000_merchant_retro.sql...
Restarting containers...
Finished supabase db reset on branch verify/merchant-retro.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

### Final local cleanup verification

Actual `docker exec supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1 ...` counts:

```text
transactions|0
auth.users|0
bank_connections|0
accounts|0
raw_payloads|0
merchant_categories|0
merchant_settings|0
household_members|0
activity_log|0
closed_months|0
transaction_split_parts|0
transaction_pairs|0
```

Does this step meet its criteria? **No.**
