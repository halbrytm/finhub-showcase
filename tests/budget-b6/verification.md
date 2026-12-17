# B6 verification — #131, round 1

Verdict: **No.** A valid supported Markdown input is refused. No implementation was changed.

Verified on `budget-db` at `5f2ac69`, including merge `a9edab9` of implementation `35b96b9`.
Read AGENTS.md, the binding implementation brief, spec §4.1/§4.3–4.5/§7/§8/§10/§11, known traps,
the implementation and its report. All fixtures are invented. No production connection, bank API,
credential directory, real export or archive was accessed. Changes are confined to `tests/budget-b6/`.

## Finding

**P2 — a Markdown row without outer pipes cannot have an empty last `nazwa` cell.**
The binding input contract explicitly permits missing outer pipes and an empty name. The fixture
`fixture.md`, line 9, has all nine fields, with `J` and an empty name. The parser unconditionally
strips the trailing pipe in `scripts/budget-import-2026/plan.ts:69`; this pipe separates the eighth
field from the empty ninth field. It then sees only eight fields and refuses the entire import:

```text
Wiersz 9: nieprawidłowa liczba kolumn (wymagane 9). Import nie rozpoczął się.
```

Line 10 has the same problem for a P row that should receive the generated name. The pure parser
test and the actual CLI dry run both fail. Adding both outer pipes to the same fixture succeeds,
including empty cells and exact payments. A supported format variant must not require that workaround.
The failing tests remain unchanged in their expectations.

## Criterion verdicts

Names below identify tests in `pure.test.ts` or `import.test.ts` (Vitest selects both with
`npm test -- tests/budget-b6`).

| Criterion | Verdict | Evidence |
|---|---|---|
| Both specified input formats, optional outer Markdown pipes, empty-name fallback | **not satisfied** | `accepts TSV and Markdown prose/missing outer pipes with physical line numbers` and Markdown case of `default dry run writes no budget table or activity_log` fail on the valid fixture above. `Markdown with both outer pipes and empty cells applies with the same exact payments` passes. |
| Default dry run writes nothing | **satisfied** for accepted input | TSV `default dry run writes no budget table or activity_log` compares every discovered `budget_%` table plus the entire `activity_log`, unchanged. Markdown missing-pipe input is refused before connecting; its format failure is recorded separately above. SQL uses a read-only transaction. |
| Apply creates one draft 2026 plan, seeds every category including retired ones, reports missing seeds | **satisfied** | `apply writes exact payments, split pins, a flag, seeded sides, independently computed months and import logs`: one year-2026 draft, 11 sides, retired side and retained line, expected expense/income/outside sides; fixed missing-seed reason observed. |
| J creates a flag; P groups folded names, one exact-grosze payment and pin per row, split parts supported | **satisfied** for accepted input | Same apply test: 2 items, 3 payments (60050, 70049, 90050 grosze), two payments in July on the grouped item, 3 pins including the split part, 1 August flag; first spelling retained. `groups folded names across dates…` independently checks folding. |
| Shared P names across categories reported, no partial item | **satisfied** | `cross-category folded item names are all reported, with no partial item or pins`: physical lines 2, 3, 5 reported; no items or pins, independent J still applied. Pure test also covers one category being outside the plan. |
| Jan–Oct exact base nets, J/P removed; Nov–Dec ten-month average to 10 zł, ties away from zero | **satisfied** | Apply test explicitly expects expense January 10000, July/August 0, split remainder September 100000 and November/December 11000; ignores actual November spend. Six `ten-month total…` cases cover both signs at and around the half boundary. |
| Drobne: expense categories only, twelve-month total strictly under 300 zł, exact sums; outside categories have no line | **satisfied** | `Drobne uses all twelve filled values and only Wydatki, with exact member sums` and apply test: ten-month totals 24999 → twelve-month 28999 (member), 25000 → 31000 (own line); negative-net member included; zero-income categories remain separate; outside/own-transfer categories have no line. |
| Second apply refused | **satisfied** | `refuses a second apply without changing any count`: one-off refusal, unchanged all budget-table/activity-log counts. |
| Bad header/tag/date/amount refused with physical line, before database work | **satisfied** | Four `bad … is refused before any database connection` tests run the actual CLI with a preload that throws on any socket connection; expected parser reason wins. Before/after counts unchanged. Extra pipe in a Markdown cell is refused at physical line 7. Impossible calendar date and negative/decimal/exponent amounts covered. |
| Ambiguous, unmatched, duplicate rows reported by line, never marked | **satisfied** | `reports ambiguous, unmatched and duplicate rows by physical line and writes none of their marks`: ambiguity line 2, duplicate lines 3/6, unmatched line 7; only independent split row pinned. Pure test checks both duplicates and Z's zero writes. |
| Output omits merchant, description, comment, amounts and input/database names | **satisfied** | Apply, cross-category, malformed input, mixed currency and late-failure output checked against invented sentinels/amounts. Parser discards sensitive text. Reported seed names are fixed spec constants, as the implementation brief requires. Driver errors are hidden. |
| One transaction; late failure leaves nothing | **satisfied** | `late line-amount failure rolls back the draft, sides, items, payments, pins, flags and logs`: two invented large January rows exceed the stored month limit only when lines are written after the marks. Every budget-table and full activity-log count equals its pre-import value. Autocommit mutation is caught. |
| Pending/paired holds and excluded/own-transfer pieces cannot match | **satisfied** | `cannot match a pending hold, a paired hold, excluded pieces or an own transfer`: only BOOK counterpart pinned, never HOLD/excluded/own transfer. Pure cases also check CRDT, EUR and wrong year. |
| B4b part 2 does not block postgres import; stored plan readable by month view and 2027 prefill | **satisfied** | The unmodified apply runs against the migrated local DB with all triggers enabled. Same apply test maps database rows into public input contracts, calls `budgetMonthView` for all 12 months and `prefillPlan` for 2027, checks copied memberships/items. No pair-hold or trigger bypass marker is set by the import. |
| Existing roundToStep body unchanged | **satisfied** | Independently read `git diff a9edab9^1 a9edab9 -- supabase/functions/_shared/budget/prefill.ts`: the sole change is `function` → `export function`. |

The strict threshold's exact 30000-grosze equality is not reachable for a single imported expense
category under the mandated ten-month average formula: totals jump from 28999 at S=24999 to 31000
at S=25000. Tests exercise both sides of that jump; inspection confirms the strict `<` comparison.

## Adversarial coverage and mutations

The cases above include pending/paired holds, excluded/own-transfer pieces, split part and remainder,
CRDT, foreign currency, wrong year, duplicate physical rows, same-name cross-category collisions,
80-character Unicode names and generated fallback truncation, BOM/CRLF, Markdown prose, optional
outer pipes, an extra pipe in a cell, impossible dates, negative-looking and fractional amounts,
integer rounding above float-safe multiplication ranges, zero/negative base nets, and late failure.

`node tests/budget-b6/mutate.mjs` copies only the implementation and shared code to a throwaway
directory under `/tmp`, symlinks installed dependencies, and changes that copy. Each selected test
first passes against the repository implementation, then fails with an assertion against the mutant.
The two known failing Markdown tests are not used to declare a mutation caught. All ten mutations
were caught; no implementation file in this repository was edited. The scratch copy is removed.
Full verbatim mutation output is in `mutations.log`.

## Scope and limitations

- Unrequested implementation work: **none found**. Two import files, the required export, and the implementation report.
- No browser test was added: these criteria are parser, domain and database behavior.
- Full-suite B1 failures identified in the brief are reported separately from this step's failure.
- Test setup was corrected before judging implementation: category names must already be trimmed,
  owner fixtures insert split parts directly, and removing a TSV newline must preserve its empty last field.
  No failing implementation expectation was weakened or deleted.
- Database suites explicitly clean fixtures and restore the initial public snapshot, including activity logs.
  A final local reset and zero-row check follow the full suite so other suites' logs do not remain.

## Command evidence

The following sections contain actual captured command output. `tests.log`, `mutations.log`, and
`check.log` retain complete output for these runs; `npm run check` tail is included below.

### B6 suite (exit 1)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/budget-b6


 RUN  v4.1.12 /Users/second/finhub

stdout | tests/budget-b6/import.test.ts
Second apply: Plan 2026 już istnieje. Import jest jednorazowy; nie łączy danych z istniejącym planem.
header: Wiersz 1: nieprawidłowy nagłówek; wymagane kolumny: nr data kategoria kto opis komentarz zl tag nazwa. Import nie rozpoczął się.
tag: Wiersz 2: nieprawidłowy tag (wymagane P, J lub Z). Import nie rozpoczął się.
date: Wiersz 2: nieprawidłowa data (wymagane YYYY-MM-DD). Import nie rozpoczął się.
amount: Wiersz 2: nieprawidłowa kwota (wymagane całe, nieujemne złote). Import nie rozpoczął się.
Ambiguity/duplicates: Plan: 2026; import jednorazowy, wersja robocza.
Tryb: zapisano w jednej transakcji.
Strony kategorii: 11
Brak kategorii z listy §4.3: Oszczędności i inw. - inne
Brak kategorii z listy §4.3: Spłata karty kredytowej
Brak kategorii z listy §4.3: Nieistotne - inne
Dopasowane J: 1
Dopasowane P: 1
Z (bez zmian): 0
Pominięte: 4
Wiersz 2: więcej niż jeden pasujący kawałek.
Wiersz 3: kilka wierszy wskazuje ten sam kawałek.
Wiersz 6: kilka wierszy wskazuje ten sam kawałek.
Wiersz 7: brak pasującego kawałka.
Zapisane linie: 7
Członkowie Drobnych: 3
Pozycje: 1
Late failure: Import przerwany. Transakcja nie została zatwierdzona; szczegóły błędu ukryto, aby chronić dane.
Currency: Brak kwot planu: miesiąc styczeń–październik zawiera liczoną walutę inną niż PLN.

 ❯ tests/budget-b6/import.test.ts (14 tests | 1 failed) 2474ms
     × default dry run writes no budget table or activity_log: /Users/second/finhub/tests/budget-b6/fixture.md 151ms
 ❯ tests/budget-b6/pure.test.ts (36 tests | 1 failed) 8ms
     × accepts TSV and Markdown prose/missing outer pipes with physical line numbers 4ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b6/import.test.ts > B6 CLI and local Postgres acceptance > default dry run writes no budget table or activity_log: /Users/second/finhub/tests/budget-b6/fixture.md
AssertionError: Wiersz 9: nieprawidłowa liczba kolumn (wymagane 9). Import nie rozpoczął się.
: expected 1 to be +0 // Object.is equality

- Expected
+ Received

- 0
+ 1

 ❯ tests/budget-b6/import.test.ts:93:42
     91|     const before = await counts();
     92|     const result = run(file);
     93|     expect(result.status, result.output).toBe(0);
       |                                          ^
     94|     expect(result.output).toContain("nic nie zapisano");
     95|     expect(result.output).toContain("Dopasowane P: 3");

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/budget-b6/pure.test.ts > B6 parser from the input contract > accepts TSV and Markdown prose/missing outer pipes with physical line numbers
Error: Wiersz 9: nieprawidłowa liczba kolumn (wymagane 9). Import nie rozpoczął się.
 ❯ refuseLine scripts/budget-import-2026/plan.ts:36:9
     34|
     35| function refuseLine(line: number, reason: string): never {
     36|   throw new ImportRefusal(`Wiersz ${line}: ${reason}. Import nie rozpo…
       |         ^
     37| }
     38|
 ❯ parseRow scripts/budget-import-2026/plan.ts:52:40
 ❯ parseImport scripts/budget-import-2026/plan.ts:93:15
 ❯ tests/budget-b6/pure.test.ts:29:16

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  2 failed (2)
      Tests  2 failed | 48 passed (50)
   Start at  12:28:20
   Duration  2.69s (transform 41ms, setup 0ms, import 80ms, tests 2.48s, environment 0ms)

```

### Mutation runner (exit 0)

```text
CAUGHT: whole-zloty tie rounded down; test: rounds 60050
CAUGHT: pending HOLD accepted as BOOK; test: never matches an unbooked
CAUGHT: duplicate input rows both accepted; test: reports both duplicates
CAUGHT: case-sensitive item grouping; test: groups folded names
CAUGHT: cross-category item group accepted; test: rejects all rows sharing
CAUGHT: Nov-Dec average divided by twelve; test: ten-month total 5000
CAUGHT: Drobne tests ten months instead of twelve; test: Drobne uses all twelve
CAUGHT: payment uses rounded złoty; test: apply writes exact payments
CAUGHT: activity source is manual; test: apply writes exact payments
CAUGHT: apply uses autocommit instead of transaction; test: late line-amount failure
```

### npm run check (exit 1), verbatim tail

Typecheck passed. Lint passed with the existing `tests/split-s2/figures.test.ts` unused-variable warning.
The full suite has exactly the three B1 failures named in the brief and the two B6 Markdown failures.

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 5 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b1/budget-b1-http-concurrency.test.ts > B1 AC9 — PostgREST matrix, all eight tables × five callers × four verbs > budget_category_sides member: SELECT UPDATE DELETE INSERT
AssertionError: {"code":"BU062","details":null,"hint":null,"message":"BU062: every counted category needs a line or a Drobne membership"}: expected 400 to be 201 // Object.is equality

- Expected
+ Received

- 201
+ 400

 ❯ tests/budget-b1/budget-b1-http-concurrency.test.ts:66:63
     64|       // so its deferred mandatory-payment refusal is expected rather …
     65|       if(table === "budget_items") expect(create.data.code).toBe("BU00…
     66|       else {expect(create.status,JSON.stringify(create.data)).toBe(201…
       |                                                               ^
     67|     } else {
     68|       expect(create.data.code,JSON.stringify(create.data)).toBe("42501…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/5]⎯

 FAIL  tests/budget-b1/budget-b1-http-concurrency.test.ts > B1 AC9 — PostgREST matrix, all eight tables × five callers × four verbs > budget_drobne_members member: SELECT UPDATE DELETE INSERT
AssertionError: {"code":"BU062","details":null,"hint":null,"message":"BU062: a Drobne member needs the plan's Drobne line"}: expected 400 to be 201 // Object.is equality

- Expected
+ Received

- 201
+ 400

 ❯ tests/budget-b1/budget-b1-http-concurrency.test.ts:66:63
     64|       // so its deferred mandatory-payment refusal is expected rather …
     65|       if(table === "budget_items") expect(create.data.code).toBe("BU00…
     66|       else {expect(create.status,JSON.stringify(create.data)).toBe(201…
       |                                                               ^
     67|     } else {
     68|       expect(create.data.code,JSON.stringify(create.data)).toBe("42501…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/5]⎯

 FAIL  tests/budget-b1/budget-b1-races.test.ts > B1 concurrent writes — actual two-session lock contention > exactly one of category line and Drobne survives (Drobne first)
AssertionError: expected [ 'BU062', 'committed' ] to deeply equal [ 'committed', 'BU003' ]

- Expected
+ Received

  [
+   "BU062",
    "committed",
-   "BU003",
  ]

 ❯ tests/budget-b1/budget-b1-races.test.ts:53:27


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/5]⎯

 FAIL  tests/budget-b6/import.test.ts > B6 CLI and local Postgres acceptance > default dry run writes no budget table or activity_log: /Users/second/finhub/tests/budget-b6/fixture.md
AssertionError: Wiersz 9: nieprawidłowa liczba kolumn (wymagane 9). Import nie rozpoczął się.
: expected 1 to be +0 // Object.is equality

- Expected
+ Received

- 0
+ 1

 ❯ tests/budget-b6/import.test.ts:93:42
     91|     const before = await counts();
     92|     const result = run(file);
     93|     expect(result.status, result.output).toBe(0);
       |                                          ^
     94|     expect(result.output).toContain("nic nie zapisano");
     95|     expect(result.output).toContain("Dopasowane P: 3");

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/5]⎯

 FAIL  tests/budget-b6/pure.test.ts > B6 parser from the input contract > accepts TSV and Markdown prose/missing outer pipes with physical line numbers
Error: Wiersz 9: nieprawidłowa liczba kolumn (wymagane 9). Import nie rozpoczął się.
 ❯ refuseLine scripts/budget-import-2026/plan.ts:36:9
     34|
     35| function refuseLine(line: number, reason: string): never {
     36|   throw new ImportRefusal(`Wiersz ${line}: ${reason}. Import nie rozpo…
       |         ^
     37| }
     38|
 ❯ parseRow scripts/budget-import-2026/plan.ts:52:40
 ❯ parseImport scripts/budget-import-2026/plan.ts:93:15
 ❯ tests/budget-b6/pure.test.ts:29:16

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/5]⎯


 Test Files  4 failed | 233 passed (237)
      Tests  5 failed | 3971 passed | 1 skipped (3977)
   Start at  12:28:25
   Duration  208.41s (transform 1.54s, setup 0ms, import 5.16s, tests 190.88s, environment 8ms)

```

### Final cleanup

`npm run db:reset` exited 0 and replayed the complete migration chain. All financial/import rows,
all budget tables and the activity log are empty. The reset leaves only migration-seeded reference
rows: three `manual_items` and one `pairing_settings` row; no test fixture remains.

```text
Applying migration 20261024120000_budget_pin_carries.sql...
Applying migration 20261024130000_budget_create.sql...
Applying migration 20261024140000_budget_edits.sql...
Restarting containers...
Finished supabase db reset on branch work/17-verify-b6.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

Independent exact counts of every public table after reset:

```text
account_uploads: 0
accounts: 0
activity_log: 0
backups: 0
balances: 0
bank_connections: 0
banner_dismissals: 0
budget_approve_requests: 0
budget_baseline: 0
budget_category_sides: 0
budget_drobne_members: 0
budget_item_payments: 0
budget_item_refunds: 0
budget_items: 0
budget_line_months: 0
budget_lines: 0
budget_one_offs: 0
budget_pins: 0
budget_plans: 0
categories: 0
closed_months: 0
connection_accesses: 0
household_members: 0
manual_balances: 0
manual_items: 3
member_profiles: 0
member_seen: 0
merchant_categories: 0
merchant_settings: 0
pairing_settings: 1
raw_payloads: 0
split_save_requests: 0
sync_runs: 0
transaction_cleared: 0
transaction_comments: 0
transaction_pair_breaks: 0
transaction_pair_members: 0
transaction_pairs: 0
transaction_split_parts: 0
transactions: 0
```

`git diff --check` exited 0. `git status --short` shows only `?? tests/budget-b6/`.

Does this step meet its criteria? **No.**
