# #145 verification — Task 23

The step does not meet its criteria. The category flag works on ordinary, unsplit rows, but split
parts inherit the remainder's flag; the required list marker is absent; withdrawals can still form
pairs and become month-checklist gaps.

Reviewed implementation `149192b` (merge `89c31e7`, migration rename `2f18957`) at HEAD `edea364` on `work/23-verify-145`. Only `tests/outside-totals-145/` was changed. No implementation was repaired, no dependency was added,
and no commit or deployment was made. Fixtures use invented values and the local Supabase stack.

## Criterion verdicts

| Criterion | Verdict | Independent evidence |
| --- | --- | --- |
| W1 — no total in Miesiąc, Transakcje or Home | **Not satisfied** | `acceptance.test.ts`: `W1/W3: debit and credit withdrawals affect no total; actual manual cash spending still counts`, the foreign-currency/all-withdrawal-day test and Home test pass. Real-session `loaders.test.ts` covers month, stream, search and Home successfully. Both `W1 with split AC18: a withdrawal extra/remainder counts nowhere; the food part still counts` cases fail: an extra withdrawal part is included, and a food part with a withdrawal remainder disappears. |
| W2 — list marker „nie liczy się do sum” | **Not satisfied** | `acceptance.test.ts`: `W2: the rendered withdrawal row explicitly says nie liczy się do sum` renders the actual `TransactionRow` from its actual view model. The category badge is present; the required marker text is absent. |
| W3 — manual cash rows count as before | **Satisfied** | The W1/W3 tests exercise a separate manual food expense of 1,234 grosze. It remains in totals, day sums and Home alongside excluded bank withdrawals. `loaders.test.ts` inserts an actual `origin='manual'` row and checks the same figures through an aal2 member session. |
| W4 — past and closed months | **Satisfied** | `acceptance.test.ts`: both `W4: past month, closed=false/true, recomputes all displayed figures without withdrawals` cases. `loaders.test.ts`: `W4: the stored closed historical month recomputes when postgres changes the category flag` observes a real stored closure and the next read changing from −712.34 to −12.34 PLN. The changed-after-close count stays unchanged. |
| W5 — budget unchanged; withdrawal is outside plan | **Not satisfied** | `W5: the seeded outside-plan category changes no budget figure` and real budget-month/next-year-prefill loader tests pass for unsplit rows. `W5 with split AC18: a food part keeps its budget actual when its withdrawal remainder leaves totals` fails: the food part's 2,000 grosze disappears from actual expenses when the remainder is excluded. Planned figures remain unchanged. |
| W6 — never pairs or supplies pair evidence | **Not satisfied** | Pure matching accepts number evidence, manual candidate selection returns the withdrawal, and `looksLikeOwnTransfer` returns true. Real `runOwnTransferPairing` forms one pair instead of zero. Both the authenticated manual RPC and a complete direct number-evidence pair (including members and immediate deferred-constraint validation) are accepted by the database. See W6 tests in all three files. |
| W7 — never a month-checklist gap | **Not satisfied** | `acceptance.test.ts`: `W7: it never becomes a missing-side gap after the other account covers the window` returns the withdrawal ID instead of `[]`. `loaders.test.ts`: `W7: Miesiąc and the gap-only list omit a historical ATM withdrawal even after partner coverage passes its window` reports `gapCount=1` instead of zero. Both household account numbers and the partner's coverage are populated. |

W1/W5 split expectations combine this brief's category exclusion with the existing split spec
`.ai/specs/2026-10-08-split-transaction.md` AC18–AC19: each part has its own category and amount.
These are legal stored splits, saved through `split_save_requests` as a real authenticated member.

## Findings and exact paths

1. `supabase/functions/_shared/transactions/split.ts:107` spreads the parent row before changing only
   `categoryId` and `amountMinor`. Consequently `categoryOutsideTotals` still belongs to the
   remainder on every expanded part. A 100.00 PLN food remainder with a 20.00 PLN withdrawal extra
   counts 100.00 instead of 80.00; a withdrawal remainder with a 20.00 PLN food extra counts zero
   instead of 20.00. The actual tests include a separate 12.34 PLN manual expense, giving observed
   112.34 vs expected 92.34 and observed 12.34 vs expected 32.34.
2. `src/lib/transakcje/view.ts`'s `RowView`/`rowMapper` discards the exclusion status, and
   `src/app/(app)/transakcje/transaction-row.tsx` renders no exclusion marker. The only existing
   „nie liczy się do sum” copy in this flow is in the paired transaction's details section, not on
   an unpaired withdrawal row.
3. `supabase/functions/_shared/pairs/run.ts:133` does not load the category flag; neither its
   candidate type/mapping nor `pairs/match.ts`, `pairs/candidates.ts`, or the database's
   `own_transfer_pair_problem` excludes withdrawals. Leaving `is_own_transfer` false prevents
   category-based evidence only. Household counterparty-number evidence and manual linking remain.
4. `src/lib/pairs/gaps.ts:96` does not load the category flag, and `_shared/pairs/gaps.ts` considers
   the household number and covered window without excluding withdrawals. Miesiąc and the gap-only
   Transakcje filter therefore receive the withdrawal as a gap.

## Other requested checks

- **Postgres-only flag writes: satisfied.** `database.test.ts` checks INSERT false, UPDATE in both
  directions, UPSERT false, and fake JWT/session settings as both `authenticated` (a provisioned
  aal2 member) and `service_role`. All are refused with `42501`. Ordinary category insertion and
  a legitimate rename remain allowed. Postgres can insert false and update both directions.
  `loaders.test.ts` repeats INSERT/UPDATE refusals through real member and service-role PostgREST.
- **Migration/backfill: satisfied.** The migration is replayed inside a rolled-back transaction
  against an existing uppercase withdrawal category and an ordinary category. Only the former
  becomes false; neither becomes `is_own_transfer`. A complete local reset also replays it on an
  empty database. Leading/trailing spaces cannot be stored because the existing category-name
  constraint already refuses them.
- **Własne/Bez kategorii: satisfied.** `isExcludedFromSettlements` is unchanged. The own-transfer
  filter retains own transfers and manually excluded rows; the withdrawal is neither. The
  uncategorised count is unchanged for ordinary uncategorised and manually excluded rows.
- **Closed snapshots:** totals are computed, not stored in `closed_months`. Its stored closure
  metadata requires no refresh. The flag change does not rewrite transactions or create a
  changed-after-close entry, independently confirmed by the real-session closure test.
- **Loader audit:** `readCategories` → `choicesOf` → `categoryFlagsMap` → `toListRow` supplies the
  flag. Consumers are `transakcje/data.ts` (month), `transakcje/stream.ts` (keeper and page),
  `home/data.ts`, `transakcje/bulk-drawer.ts`, `transakcje/details.ts`, `budget/data.ts` (prefill),
  and `budget/month.ts` (item progress rows). `miesiac/data.ts` reuses `loadMonth`;
  `miesiac/view.ts` explicitly forwards the flag. The SQL loader in
  `scripts/budget-import-2026/index.ts` selects and maps it independently. The missed transformation
  is split expansion, not another ordinary row loader.
- **Every totals consumer:** `_shared/month/net.ts` filters in `countedRows`, called by `categoryFlows` and reused by totals,
  day nets, month summary and search sums. Group counts use `isOutsideTotals` too. Budget
  `pieces.ts` and `items.ts` also filter with it. The Home balance cards sum stored account balances,
  independently of transaction categories; this change does not alter those balances.
- **Push:** `isLargeSpendExcluded` accepts the flag from a real loaded row and excludes it, as the
  test proves. This branch has no caller of `decideLargeSpend` in the sync. Future sync-to-push
  wiring therefore cannot be verified here; the existing screen loaders are not evidence that
  a future sync caller supplies this input.

## Mutation testing

`python3 tests/outside-totals-145/mutations.py` copies only source, the pure acceptance tests and
configuration to an OS temporary directory outside the repository. The selected unchanged-copy
baseline passes four tests. Each mutation is restored before the next; the directory is removed.

| Mutation | Catching test | Result |
| --- | --- | --- |
| Remove the category clause from `isOutsideTotals` | `W1/W3: debit and credit withdrawals affect no total; actual manual cash spending still counts` | Caught by money assertions |
| Drop the flag in `categoryFlagsMap` | `W1 loader mapping: the category property survives as categoryOutsideTotals without becoming own-transfer evidence` | Caught: false instead of true |
| Drop flag forwarding in `buildMiesiac` | Both `W4: past month, closed=...` tests | Caught by displayed expenses/remainder |

All three mutations are caught. Full verbatim output is in `mutations.log`.

## Adversarial cases and limits

Cases exercised: DBIT and CRDT withdrawals; empty input; a foreign-currency withdrawal alongside a
PLN cash expense; all-withdrawal days; an uncategorised ordinary row versus manually excluded rows;
open/closed historical months; uppercase migration target; default category insertion; direct SQL
and HTTP member/service-role writes, UPSERT and spoofed session settings; both legal split
placements; number-evidence automatic pairing, manual linking, complete direct database pairing;
and a missing side after both account numbers and coverage are present. The failing cases remain
as failing tests; implementation files were not changed.

The GitHub issue and comments could not be retrieved: `gh` is unavailable, the public API returned
404, and no GitHub git credential was available. W1–W7 were taken from the supplied verification
brief and implementation brief. The exact private issue/comment wording was not independently read.

No unrequested implementation work was found in the #145 diff. Propagating the category property
through the budget/import readers was requested by the implementation brief.

Database SQL scenarios roll back in full, including the migration replay and pairing attempts.
HTTP-loader scenarios restore the public-table snapshot and remove their invented users. The
browser suite's existing teardown resets the local database. The final audit checks all 43 public
tables and auth users: no household data remains; only the three manual-item definitions and the
disabled pairing-settings row seeded by migrations remain. Their seed contents are checked too. The runtime was restarted locally before the final full check; the
restart log omits generated local CLI credential fields.

## Command evidence

Final focused run: **12 failed, 18 passed (30)**. The failures are the delivered evidence against
W1, W2, W5, W6 and W7; they were neither removed nor weakened. Mutation checks: **3/3 caught**.

Full `npm run check`: typecheck passed; lint passed with one pre-existing unused-variable warning
in `tests/split-s2/figures.test.ts:156`; Vitest finished with **14 failures, 4,577 passes, one skip**.
Twelve failures belong to this new verifier suite. Two additional failures are:

- `tests/soft-close-67/open-month-filter.test.ts:40`: the changed-after-close list is empty instead
  of containing the later inserted transaction.
- `tests/speed-114/outputs.test.ts:221`: the changed-after-close list is empty instead of containing
  the two expected transactions.

Both were observed in both full runs. They were not repaired or attributed to #145 without proof.
They do not serve as the evidence for any W1–W7 verdict.

One production-build WebKit/iPhone e2e run covered all three requested files: **64 passed, 1 failed**.
Home and Miesiąc passed. `tests/e2e/transakcje.spec.ts:909` failed at line 923: during month following,
`navigations` contained `"/transakcje"` when the test expected `[]`. No e2e was changed or retried.
The trace remains at the path in the output below. Cleanup completed and the final database audit
passed. The failing browser assertion is reported separately from #145's money/category failures.

Reproduction commands:

```sh
npm test -- outside-totals-145
python3 tests/outside-totals-145/mutations.py
npm run check
node tests/outside-totals-145/e2e.mjs
```

The e2e wrapper explicitly supplies the local Supabase URL and its local publishable key without
printing the key. [check.log](check.log), [tests.log](tests.log), [mutations.log](mutations.log),
[e2e.log](e2e.log), and [database-after.log](database-after.log) contain the corresponding outputs.

Focused test output, verbatim:

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run outside-totals-145


 RUN  v4.1.12 /Users/second/finhub

 ❯ tests/outside-totals-145/loaders.test.ts (9 tests | 4 failed) 2016ms
     × W1 with split AC18: a withdrawal extra counts nowhere; the food part still counts 106ms
     × W1 with split AC18: a withdrawal remainder counts nowhere; the food part still counts 120ms
     × W6: the automatic pairing loader never pairs an ATM withdrawal naming the other household account 118ms
     × W7: Miesiąc and the gap-only list omit a historical ATM withdrawal even after partner coverage passes its window 116ms
 ❯ tests/outside-totals-145/database.test.ts (6 tests | 2 failed) 61ms
     × W6: refuses a withdrawal pair even with number evidence 17ms
     × W6: refuses a withdrawal pair even with manual evidence 9ms
 ❯ tests/outside-totals-145/acceptance.test.ts (15 tests | 6 failed) 13ms
     × W2: the rendered withdrawal row explicitly says nie liczy się do sum 6ms
     × W5 with split AC18: a food part keeps its budget actual when its withdrawal remainder leaves totals 1ms
     × W6: cannot be automatically paired through number evidence 0ms
     × W6: cannot be manual pair candidate or pair evidence 0ms
     × W6: the household number cannot classify this category as an own transfer 0ms
     × W7: it never becomes a missing-side gap after the other account covers the window 0ms

⎯⎯⎯⎯⎯⎯ Failed Tests 12 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/outside-totals-145/acceptance.test.ts > #145 W1–W5 independent money and presentation checks > W2: the rendered withdrawal row explicitly says nie liczy się do sum
AssertionError: expected '<li data-track="transaction-open" dat…' to contain 'nie liczy się do sum'

Expected: "nie liczy się do sum"
Received: "<li data-track="transaction-open" data-row-id="withdrawal-row" class="relative overflow-hidden rounded-[10px] select-none [-webkit-touch-callout:none] [touch-action:pan-y_pinch-zoom] "><div class="press-row relative flex flex-col gap-[5px] bg-surface px-3 py-2.5"><div class="flex items-start gap-2.5"><div class="flex min-w-0 flex-1 flex-col gap-[5px]"><div class="flex items-center gap-2 text-[14px] font-semibold break-words text-ink"><span class="min-w-0">Invented ATM</span></div><div class="flex min-w-0 items-center gap-[7px]"><button type="button" aria-haspopup="dialog" data-track="row-category" class="press relative after:absolute after:-inset-x-1 after:-inset-y-2.5 after:content-[&#x27;&#x27;] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent flex max-w-[70%] shrink-0 items-center gap-1 rounded-[13px] px-[9px] py-1 text-[11px] font-semibold bg-grp-neutral-tint text-grp-neutral-ink"><span class="min-w-0 truncate">Wypłata gotówki</span><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" class="shrink-0" aria-hidden="true"><path d="m6 9 6 6 6-6"></path></svg></button><span class="text-[10.5px] text-ink-muted truncate">Nieznane konto</span></div></div><div class="shrink-0 whitespace-nowrap text-ink text-[15px] font-bold">−700,00 zł</div></div></div></li>"

 ❯ tests/outside-totals-145/acceptance.test.ts:84:18
     82|     const html = renderToStaticMarkup(createElement(TransactionRow, { …
     83|     expect(html).toContain("Wypłata gotówki");
     84|     expect(html).toContain("nie liczy się do sum");
       |                  ^
     85|   });
     86|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/12]⎯

 FAIL  tests/outside-totals-145/acceptance.test.ts > #145 W1–W5 independent money and presentation checks > W5 with split AC18: a food part keeps its budget actual when its withdrawal remainder leaves totals
AssertionError: expected { plannedExpensesMinor: 2000, …(7) } to deeply equal { plannedExpensesMinor: 2000, …(7) }

- Expected
+ Received

@@ -1,14 +1,14 @@
  {
-   "actualExpensesMinor": 3234,
+   "actualExpensesMinor": 1234,
    "actualInflowsMinor": 0,
    "expenseLines": [
      {
-       "actualMinor": 3234,
+       "actualMinor": 1234,
        "amountMinor": 2000,
        "categoryId": "food",
-       "differenceMinor": 1234,
+       "differenceMinor": -766,
        "key": "food",
        "kind": "category",
        "members": null,
        "plannedMinor": 2000,
        "refundMinor": 0,

 ❯ tests/outside-totals-145/acceptance.test.ts:115:73
    113|     const before = budgetMonthView({ ...args, rows: [{ ...split, categ…
    114|     expect(before).toMatchObject({ actualExpensesMinor: 3234, plannedE…
    115|     expect(budgetMonthView({ ...args, rows: [split, cash()] }).figures…
       |                                                                         ^
    116|   });
    117|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/12]⎯

 FAIL  tests/outside-totals-145/acceptance.test.ts > #145 W6/W7: a withdrawal carrying a household counterparty number > W6: cannot be automatically paired through number evidence
AssertionError: expected [ { debitId: 'withdrawal-row', …(2) } ] to deeply equal []

- Expected
+ Received

- []
+ [
+   {
+     "creditId": "credit",
+     "debitId": "withdrawal-row",
+     "evidence": "number",
+   },
+ ]

 ❯ tests/outside-totals-145/acceptance.test.ts:137:132
    135|     const other = candidate({ id: "credit", accountId: "account-b", di…
    136|     other.categoryOutsideTotals = false;
    137|     expect(planOwnTransferPairs({ candidates: [candidate(), other], ac…
       |                                                                                                                                    ^
    138|   });
    139|   it("W6: cannot be manual pair candidate or pair evidence", () => {

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/12]⎯

 FAIL  tests/outside-totals-145/acceptance.test.ts > #145 W6/W7: a withdrawal carrying a household counterparty number > W6: cannot be manual pair candidate or pair evidence
AssertionError: expected [ { id: 'credit', …(11) } ] to deeply equal []

- Expected
+ Received

- []
+ [
+   {
+     "accountId": "account-b",
+     "amountMinor": 70000,
+     "brokenByMember": false,
+     "categoryId": "withdrawal",
+     "categoryOutsideTotals": true,
+     "counterpartyNumber": null,
+     "currency": "PLN",
+     "direction": "CRDT",
+     "id": "credit",
+     "paired": false,
+     "resolvedDate": "2026-06-15",
+     "status": "BOOK",
+   },
+ ]

 ❯ tests/outside-totals-145/acceptance.test.ts:141:86
    139|   it("W6: cannot be manual pair candidate or pair evidence", () => {
    140|     const other = candidate({ id: "credit", accountId: "account-b", di…
    141|     expect(findLinkCandidates({ row: candidate(), others: [other], win…
       |                                                                                      ^
    142|   });
    143|   it("W6: the household number cannot classify this category as an own…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/12]⎯

 FAIL  tests/outside-totals-145/acceptance.test.ts > #145 W6/W7: a withdrawal carrying a household counterparty number > W6: the household number cannot classify this category as an own transfer
AssertionError: expected true to be false // Object.is equality

- Expected
+ Received

- false
+ true

 ❯ tests/outside-totals-145/acceptance.test.ts:144:101
    142|   });
    143|   it("W6: the household number cannot classify this category as an own…
    144|     expect(looksLikeOwnTransfer({ row: candidate(), accounts, ownTrans…
       |                                                                                                     ^
    145|   });
    146|   it("W7: it never becomes a missing-side gap after the other account …

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/12]⎯

 FAIL  tests/outside-totals-145/acceptance.test.ts > #145 W6/W7: a withdrawal carrying a household counterparty number > W7: it never becomes a missing-side gap after the other account covers the window
AssertionError: expected [ 'withdrawal-row' ] to deeply equal []

- Expected
+ Received

- []
+ [
+   "withdrawal-row",
+ ]

 ❯ tests/outside-totals-145/acceptance.test.ts:147:78
    145|   });
    146|   it("W7: it never becomes a missing-side gap after the other account …
    147|     expect(findGaps({ candidates: [candidate()], accounts, windowDays:…
       |                                                                              ^
    148|   });
    149| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[6/12]⎯

 FAIL  tests/outside-totals-145/database.test.ts > #145 W6: database pairing boundary > W6: refuses a withdrawal pair even with number evidence
AssertionError: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ tests/outside-totals-145/database.test.ts:86:33
     84|           return pairs;
     85|         });
     86|         expect(outcome.refused).toBe(true);
       |                                 ^
     87|       }
     88|     });
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/outside-totals-145/database.test.ts:61:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[7/12]⎯

 FAIL  tests/outside-totals-145/database.test.ts > #145 W6: database pairing boundary > W6: refuses a withdrawal pair even with manual evidence
AssertionError: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ tests/outside-totals-145/database.test.ts:76:33
     74|       if (evidence === "manual") {
     75|         const outcome = await attempt(tx, sp => sp`select public.link_…
     76|         expect(outcome.refused).toBe(true);
       |                                 ^
     77|       } else {
     78|         const outcome = await attempt(tx, async sp => {
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/outside-totals-145/database.test.ts:61:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[8/12]⎯

 FAIL  tests/outside-totals-145/loaders.test.ts > #145 loaders through a real local aal2 household session > W1 with split AC18: a withdrawal extra counts nowhere; the food part still counts
AssertionError: expected '−112,34 zł' to be '−92,34 zł' // Object.is equality

Expected: "−92,34 zł"
Received: "−112,34 zł"

 ❯ tests/outside-totals-145/loaders.test.ts:121:55
    119|     });
    120|     const loaded = await loadMonth(month);
    121|     expect(buildSummary(loaded, NO_FILTERS).expenses).toBe(placement =…
       |                                                       ^
    122|   });
    123|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[9/12]⎯

 FAIL  tests/outside-totals-145/loaders.test.ts > #145 loaders through a real local aal2 household session > W1 with split AC18: a withdrawal remainder counts nowhere; the food part still counts
AssertionError: expected '−12,34 zł' to be '−32,34 zł' // Object.is equality

Expected: "−32,34 zł"
Received: "−12,34 zł"

 ❯ tests/outside-totals-145/loaders.test.ts:121:55
    119|     });
    120|     const loaded = await loadMonth(month);
    121|     expect(buildSummary(loaded, NO_FILTERS).expenses).toBe(placement =…
       |                                                       ^
    122|   });
    123|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[10/12]⎯

 FAIL  tests/outside-totals-145/loaders.test.ts > #145 loaders through a real local aal2 household session > W6: the automatic pairing loader never pairs an ATM withdrawal naming the other household account
AssertionError: expected { ran: true, formed: 1 } to match object { ran: true, formed: +0 }

- Expected
+ Received

  {
-   "formed": 0,
+   "formed": 1,
    "ran": true,
  }

 ❯ tests/outside-totals-145/loaders.test.ts:131:56
    129|     await bankRow(sql, otherBank, "Invented matched credit", { date: t…
    130|     await sql`update public.pairing_settings set enabled=true,window_d…
    131|     expect(await runOwnTransferPairing(member.client)).toMatchObject({…
       |                                                        ^
    132|     expect(await sql`select * from public.transaction_pair_members whe…
    133|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[11/12]⎯

 FAIL  tests/outside-totals-145/loaders.test.ts > #145 loaders through a real local aal2 household session > W7: Miesiąc and the gap-only list omit a historical ATM withdrawal even after partner coverage passes its window
AssertionError: expected 1 to be +0 // Object.is equality

- Expected
+ Received

- 0
+ 1

 ❯ tests/outside-totals-145/loaders.test.ts:146:29
    144|     await sql`update public.pairing_settings set enabled=true,window_d…
    145|     const loaded = await loadMiesiac(historical);
    146|     expect(loaded.gapCount).toBe(0);
       |                             ^
    147|     expect((await loadMonth(historical, { gapsOnly: true })).rows).toE…
    148|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[12/12]⎯


 Test Files  3 failed (3)
      Tests  12 failed | 18 passed (30)
   Start at  01:03:30
   Duration  2.54s (transform 155ms, setup 0ms, import 276ms, tests 2.09s, environment 0ms)
```

`npm run check` tail, verbatim:

```text

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[14/14]⎯


 Test Files  5 failed | 256 passed (261)
      Tests  14 failed | 4577 passed | 1 skipped (4592)
   Start at  00:59:23
   Duration  243.65s (transform 1.73s, setup 0ms, import 5.85s, tests 224.15s, environment 9ms)
```

Mutation results, verbatim (complete mutation output: `mutations.log`):

```text
ignore-category-in-net: CAUGHT
drop-category-flag-in-loader: CAUGHT
drop-category-flag-in-month-view: CAUGHT
Mutations caught: 3/3
```

Browser failure and result, verbatim (complete output: `e2e.log`):

```text


  1) [webkit-iphone] › tests/e2e/transakcje.spec.ts:909:3 › list 4 stream screen › AC3/AC36: follows only after header crosses top, back up, replaceState without navigation or history; reload opens newest available day 

    Error: expect(received).toEqual(expected) // deep equality

    - Expected  - 1
    + Received  + 3

    - Array []
    + Array [
    +   "/transakcje",
    + ]

      921 |     await atHeader(page, middle, (await page.locator('[data-pinned-bar]').boundingBox())!.height + 30); await named(page, newest);
      922 |     await atHeader(page, middle, (await page.locator('[data-pinned-bar]').boundingBox())!.height - 2); await named(page, middle);
    > 923 |     expect(navigations).toEqual([]);
          |                         ^
      924 |     expect(await page.evaluate(() => window.history.length)).toBe(history);
      925 |     await reloadHydrated(page); await named(page, middle);
      926 |     // Tied-date UUID order is not insertion order; any of the first 50 of 55 rows is valid.
        at /Users/second/finhub/tests/e2e/transakcje.spec.ts:923:25

    Error Context: test-results/transakcje-list-4-stream-s-b1d8e--opens-newest-available-day-webkit-iphone/error-context.md

    Error Context: test-results/transakcje-list-4-stream-s-b1d8e--opens-newest-available-day-webkit-iphone/error-context.md

    attachment #3: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/transakcje-list-4-stream-s-b1d8e--opens-newest-available-day-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/transakcje-list-4-stream-s-b1d8e--opens-newest-available-day-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  1 failed
    [webkit-iphone] › tests/e2e/transakcje.spec.ts:909:3 › list 4 stream screen › AC3/AC36: follows only after header crosses top, back up, replaceState without navigation or history; reload opens newest available day 
  64 passed (2.3m)
```

Final empty-database audit, verbatim:

```text
{"table":"public.account_uploads","count":0,"expected":0}
{"table":"public.accounts","count":0,"expected":0}
{"table":"public.activity_log","count":0,"expected":0}
{"table":"public.backups","count":0,"expected":0}
{"table":"public.balances","count":0,"expected":0}
{"table":"public.bank_connections","count":0,"expected":0}
{"table":"public.banner_dismissals","count":0,"expected":0}
{"table":"public.budget_approve_requests","count":0,"expected":0}
{"table":"public.budget_baseline","count":0,"expected":0}
{"table":"public.budget_category_sides","count":0,"expected":0}
{"table":"public.budget_drobne_members","count":0,"expected":0}
{"table":"public.budget_item_payments","count":0,"expected":0}
{"table":"public.budget_item_refunds","count":0,"expected":0}
{"table":"public.budget_items","count":0,"expected":0}
{"table":"public.budget_line_months","count":0,"expected":0}
{"table":"public.budget_lines","count":0,"expected":0}
{"table":"public.budget_one_offs","count":0,"expected":0}
{"table":"public.budget_pins","count":0,"expected":0}
{"table":"public.budget_plans","count":0,"expected":0}
{"table":"public.categories","count":0,"expected":0}
{"table":"public.closed_months","count":0,"expected":0}
{"table":"public.connection_accesses","count":0,"expected":0}
{"table":"public.household_members","count":0,"expected":0}
{"table":"public.manual_balances","count":0,"expected":0}
{"table":"public.manual_items","count":3,"expected":3}
{"table":"public.member_profiles","count":0,"expected":0}
{"table":"public.member_seen","count":0,"expected":0}
{"table":"public.merchant_categories","count":0,"expected":0}
{"table":"public.merchant_settings","count":0,"expected":0}
{"table":"public.notification_sent","count":0,"expected":0}
{"table":"public.notification_settings","count":0,"expected":0}
{"table":"public.pairing_settings","count":1,"expected":1}
{"table":"public.push_subscriptions","count":0,"expected":0}
{"table":"public.raw_payloads","count":0,"expected":0}
{"table":"public.split_save_requests","count":0,"expected":0}
{"table":"public.sync_runs","count":0,"expected":0}
{"table":"public.transaction_cleared","count":0,"expected":0}
{"table":"public.transaction_comments","count":0,"expected":0}
{"table":"public.transaction_pair_breaks","count":0,"expected":0}
{"table":"public.transaction_pair_members","count":0,"expected":0}
{"table":"public.transaction_pairs","count":0,"expected":0}
{"table":"public.transaction_split_parts","count":0,"expected":0}
{"table":"public.transactions","count":0,"expected":0}
{"table":"auth.users","count":0,"expected":0}
{"pairingSettings":{"enabled":false,"window_days":null}}
{"manualItemsMatchMigrationSeed":true}
Local database empty (only migration seeds): PASS
```


Does this step meet its criteria? **No.**
