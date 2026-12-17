# #164 AC24a — independent verification

Verdict: **No**. The three requested production-shaped examples work, but the implementation extends AC24a from candidates with **several fits** to candidates with **one fit**. That extension both suppresses a required pair and creates forbidden pairs. Both failures reproduce through the real local sync and affect Miesiąc totals.

Scope reviewed: implementation commit `0ce23e0`; spec AC21–AC25, AC43, §4.5/§4.6; #145 W6 as quoted in the #145 implementation brief. No production data, production credentials, bank API, or forbidden directory was accessed. No implementation was changed.

## Findings

### F1 — a single-fit claimant suppresses the unique reciprocal named pair (high)

`supabase/functions/_shared/pairs/match.ts:240–250` creates claims for single-fit candidates and includes them in the claimant veto.

All four rows are on 2026-09-11, two accounts, the same PLN amount (17543 grosze):

| Row | Account/direction | Counterparty number |
|---|---|---|
| named | Lazur DBIT | Iskra's own number |
| unnamed-debit | Lazur DBIT | absent |
| named-credit | Iskra CRDT | Lazur's own number |
| unnamed-credit | Iskra CRDT | absent |

`named` fits both credits, exactly one of which names its account. `named-credit` fits both debits, exactly one of which names its account. AC24a therefore requires **named ↔ named-credit**. The other two rows have no evidence for pairing each other. Instead, the planner returns **[]**: the single-fit unnamed leaves also claim the named rows and invalidate both qualifying claims.

Failing tests:
- `planner.test.ts` / `the residual graph still pairs an evidence-backed lone fit under AC21` (first assertion: expected the named pair, received `[]`).
- `sync.test.ts` / `single-fit leaves must not suppress the mutually unique named pair required by AC24a`.

Real Lazur + Iskra sync result, with separate ordinary counting categories to avoid category-net cancellation: Miesiąc income **35086** and expenses **−35086**, expected **17543** and **−17543**. This is not a totals-loader defect: the pair never formed.

### F2 — single-fit leaves create pairs where AC24a never applies (high)

`match.ts:243` tests only `named.length === 1`, not whether the claimant has several fits. The implementation brief also omitted this precondition in its operational rule ("For a candidate X"); following that broader brief does not satisfy the published AC24a wording.

All four rows name the opposite account, amount 17543 grosze, window four days:

`DBIT 07.09 — CRDT 11.09 — DBIT 14.09 — CRDT 18.09`

Only adjacent rows fit. Both leaves have **one** fit; both internal rows have **two named** fits. No row satisfies AC24a's WHEN. The unchanged AC24 component rule refuses this incomplete 2×2 block. Instead the planner pairs the two endpoints with their neighbours, hiding all four rows.

Failing tests:
- `planner.test.ts` / `AC24a requires several fits: all-numbered four-row date chain must retain AC24's refusal` (expected `[]`, received two pairs).
- `sync.test.ts` / `all-numbered date chain has no AC24a several-fit winner; sync must not hide four rows from totals`.

Real sync Miesiąc income/expenses: **0 / 0**, expected **35086 / −35086**.

## Per-check verdicts

Paths below are relative to `tests/pairs-ac24a/` unless noted.

| Check / criterion | Verdict | Evidence |
|---|---|---|
| AC24a, 11.09: one named DBIT + one unnamed, same day | **Satisfied for this shape** | Planner `11.09: the named DBIT pairs, not the same-day unnamed DBIT, in all six orders`; real sync `$shape: only named pairs; unnamed expenses and zero gaps survive replay`, case `11.09 one named and one unnamed`. |
| AC24a, 09.10: one named + three unnamed in four-day window | **Satisfied for this shape** | Planner `09.10: only the named DBIT pairs; three unnamed rows remain and are not gaps even with complete coverage`; same real-sync parameterised test, case `09.10 one named and three unnamed within four days`. All 120 planner orders checked. |
| Two named DBITs → no pair | **Satisfied** | Planner `two named DBITs: nothing pairs, under every row order`; sync `two named: AC24 pairs nothing and all amounts remain in totals`. |
| Friday → Monday; inclusive window, no same-day restriction | **Satisfied** | Planner `Friday to Monday within the inclusive window pairs; beyond it does not`; sync Friday/Monday case. |
| AC24a applicability and priority as actually worded | **Not satisfied** | F1 and F2, planner and sync failures above. |
| AC21–AC24 residual fit/component rule unchanged | **Not satisfied overall** | F2 enters the unchanged component rule's refusal case but is pre-empted by unsupported single-fit claims. Existing legacy regression cases pass separately; that does not prove this new path correct. |
| AC23, no third-account number bypass | **Satisfied** | `never uses excluded named side %j` and `never uses excluded claimant %j`, third-number cases, plus unchanged Sosna and pending-hold regression suites. A number-restriction mutation is caught. |
| AC25, paired/broken/old/ineligible hold exclusions | **Satisfied** | Both exclusion parameterisations, plus unchanged `tests/sosna-77` January-boundary test and `tests/pairs-holds-141` suites. These rows cannot become AC24a evidence. |
| AC43, pending holds allowed on either side | **Satisfied** | `AC43: a pending %s participates on exactly the booked terms` for debit and credit; expired/paired/missing-state cases refused. |
| #145 W6, outside-totals rows neither pair side nor evidence | **Satisfied** | Both exclusion parameterisations with `categoryOutsideTotals: true`, existing `tests/outside-totals-145`, and outside-totals mutation caught on both sides. |
| Determinism under input order | **Satisfied on tested domain** | All permutations of the three principal shapes; `#164 determinism: all 24 row orders and reversed account order, including the failing adversarial graphs`. Wrong outputs are deterministic too. |
| AC24a pairs excluded from Miesiąc like ordinary pairs | **Satisfied for exclusion plumbing; pairing decisions fail** | Real-sync principal shapes assert membership, unchanged exclusion switches, loader flags, income/expense/remainder and section totals. F1/F2 show the financial consequence of wrong membership. |
| Remaining unnamed rows are not gaps just for being unmatched | **Satisfied** | 09.10 planner test gives full coverage and asserts no gaps, with a positive named-gap control; real sync asserts `gapCount === 0`. |
| Existing pairing regression suites unchanged and green | **Satisfied** | Full check had no failures in existing pairing suites; targeted rerun `sosna- pairs-holds-141 outside-totals-145 iskra-2 speed-114/outputs`: **25 files / 310 tests passed**. |
| No migration needed: SQL validates individual pairs, not graph ambiguity | **Satisfied** | Read `20261025140000_pairs_outside_totals.sql:40–135` and `20261004160000_own_transfer_pairs.sql:320–383`; searched all later definitions. Validator checks two selected rows and fit/eligibility/evidence. Writer validates each supplied pair under advisory lock; neither counts alternative fits. Real sync accepts the new 2×1/4×1 named pairs through the RPC. |
| Genuine competing/overlapping several-fit claims: reject all? | **Not testable as written** | AC24a defines no conflict policy between two otherwise-qualifying claims that share a row. The code's additional veto is a policy, not wording in the AC. One-pair-per-row remains required by AC41, but it does not select an AC24a conflict policy. Single-fit leaves are not such a spec ambiguity: they do not satisfy the WHEN at all (F1/F2). |

## Adversarial cases and mutations

Adversarial tests include empty input, all input permutations, reversed account order, reciprocal named evidence plus single-fit leaves, incomplete all-numbered date chains, opposite credit-side ambiguity, window boundaries, wrong amount/currency, third-account numbers, member-broken/already-paired/old rows, pending versus expired/paired/missing-state holds, outside-totals rows, and duplicate bank-page replay. Results are in the table and failure output.

`python3 tests/pairs-ac24a/mutations.py` mutates disposable copies under `/private/tmp`, never the repository implementation, and deletes each copy. Every selected baseline was green; all seven mutants failed an assertion:

| Mutation | Caught by |
|---|---|
| Remove AC24a block | 11.09, 09.10, Friday/Monday and symmetry tests |
| Require same-day match | Friday/Monday test |
| Accept multiple named fits | Two-named refusal test |
| Allow outside-totals rows | Both excluded-side tests |
| Allow member-broken rows | Both excluded-side tests |
| Allow expired/paired holds | Hold-state exclusion cases |
| Remove counterparty-number restriction | Excluded claimant with third-account number |

Verbatim mutation results are in `mutations.log`. The first planner run already failed two acceptance assertions; no failing assertion was weakened or removed. One initial sync fixture also exposed the verifier's own category-netting mistake: the two-named test expected gross direction totals despite all rows being uncategorised. I retained its assertions and strengthened the fixture with distinct ordinary counting categories, per job 1 §6.5. The final two sync failures now measure both income and expense independently. A TypeScript union-narrowing error in the verifier helper was also corrected before the final check.

## Unrequested work

The implementation diff changes only `supabase/functions/_shared/pairs/match.ts` (56 additions, 10 deletions). No schema, UI, dependency, or other implementation change appeared. Its semantics beyond AC24a are: single-fit claims; a blanket competing-claim veto including those single-fit claims; and an overlapping-valid-claim veto. The implementation brief explicitly requested a competing-claim veto and permitted the broad single-fit reading, so these are a spec/brief mismatch, not unrelated work secretly added by the implementer. The first two are not harmless generalisation (F1/F2); the exact overlapping-claim policy is unspecified in the AC. No unrelated scope appeared.

## Files changed by verification

Only new files under `tests/pairs-ac24a/`:
- `planner.test.ts`: AC-worded planner, guards, gaps and permutation tests.
- `sync.test.ts`: local stub-bank → real Edge Function → real RPC → member's Miesiąc loader and totals; committed invented fixtures use existing snapshot/restore and explicit auth-user cleanup.
- `mutations.py`: reproducible disposable-copy mutation runner.
- `planner.log`, `tests.log`, `mutations.log`, `check.log`, `regression.log`, `reset.log`, `database-before-reset.log`, `database-after.log`: actual command output/counts.
- `verification.md`: this report.

No existing test file was edited. No dependency was added. Local Supabase was restarted before sync testing so the Edge Function used current code. Initial local counts were transactions/accounts/connections/users all zero. Final cleanup evidence and complete validation summary follow below.

## Final validation and cleanup

- `npm run check`: typecheck passed; lint passed with two warnings in unchanged files (`tests/push-p4/decide.test.ts:311` and `tests/split-s2/figures.test.ts:156`). Test phase exited **1**: **3 files failed, 300 passed; 6 tests failed, 5335 passed, 1 skipped**.
- Four failures are the new acceptance assertions (F1 and F2, planner and sync). Two additional failures appeared in unchanged `tests/speed-114/outputs.test.ts`: `uses the returned opening baseline: fresh rows appear once, then clear at the next later successful sync` and `changed/gap filters cannot leak new ids from broader cleared lookups or share clears across members`.
- Both additional failures passed on the targeted rerun, alongside every existing pairing suite (**25 files, 310 tests**). I have not identified the differing condition or established their cause; the green rerun does **not** erase the red full check.
- New focused suite: **4 failed, 31 passed (35)**. Its two intended failing cases are each reproduced at planner and real-sync level.
- Mutation runner: exit **0**, seven mutation baselines green, seven mutants caught.
- `npm run db:reset`: exit **0**. Tests use snapshot/restore and explicit invented-user cleanup; the final local reset also removed activity-log residue left after running the existing suites (435 rows before reset). `database-after.log` proves every public table is empty except the three migration-seeded, balance-less manual-item placeholders (`20261004120000_manual_balances.sql:137–143`) and the singleton pairing setting. `auth.users` is empty. No financial rows remain.

### Verbatim focused suite output

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run pairs-ac24a


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
 ❯ tests/pairs-ac24a/sync.test.ts (6 tests | 2 failed) 2572ms
     × single-fit leaves must not suppress the mutually unique named pair required by AC24a 128ms
     × all-numbered date chain has no AC24a several-fit winner; sync must not hide four rows from totals 128ms
 ❯ tests/pairs-ac24a/planner.test.ts (29 tests | 2 failed) 11ms
     × the residual graph still pairs an evidence-backed lone fit under AC21 3ms
     × AC24a requires several fits: all-numbered four-row date chain must retain AC24's refusal 0ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/pairs-ac24a/planner.test.ts > #164 AC24a named-match priority > the residual graph still pairs an evidence-backed lone fit under AC21
AssertionError: expected [] to deeply equal [ { debitId: 'named', …(2) } ]

- Expected
+ Received

- [
-   {
-     "creditId": "named-credit",
-     "debitId": "named",
-     "evidence": "number",
-   },
- ]
+ []

 ❯ tests/pairs-ac24a/planner.test.ts:57:24
     55|       c("unnamed-credit", { counterpartyNumber: null })];
     56|     // Each side has exactly one number-bearing fit; after extracting …
     57|     expect(plan(rows)).toEqual([pair("named", "named-credit")]);
       |                        ^
     58|     expect(plan([...rows, d("other-debit", { amountMinor: 700 }), c("o…
     59|       .toEqual([pair("named", "named-credit"), pair("other-debit", "ot…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/4]⎯

 FAIL  tests/pairs-ac24a/planner.test.ts > #164 AC24a named-match priority > AC24a requires several fits: all-numbered four-row date chain must retain AC24's refusal
AssertionError: expected [ …(2) ] to deeply equal []

- Expected
+ Received

- []
+ [
+   {
+     "creditId": "early-credit",
+     "debitId": "early-debit",
+     "evidence": "number",
+   },
+   {
+     "creditId": "late-credit",
+     "debitId": "late-debit",
+     "evidence": "number",
+   },
+ ]

 ❯ tests/pairs-ac24a/planner.test.ts:67:65
     65|     const rows = [d("early-debit", { resolvedDate: "2026-09-07" }), c(…
     66|       d("late-debit", { resolvedDate: "2026-09-14" }), c("late-credit"…
     67|     for (const input of permutations(rows)) expect(plan(input)).toEqua…
       |                                                                 ^
     68|   });
     69|   it("empty input yields no pairs", () => { expect(plan([])).toEqual([…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/4]⎯

 FAIL  tests/pairs-ac24a/sync.test.ts > #164 AC24a real Lazur/Iskra sync -> database -> Miesiąc > single-fit leaves must not suppress the mutually unique named pair required by AC24a
AssertionError: expected { incomeMinor: 35086, …(2) } to match object { incomeMinor: 17543, …(2) }

- Expected
+ Received

  {
-   "expensesMinor": -17543,
-   "incomeMinor": 17543,
+   "expensesMinor": -35086,
+   "incomeMinor": 35086,
    "remainderMinor": 0,
  }

 ❯ monthTotals tests/pairs-ac24a/sync.test.ts:90:27
     88|   const summary = computeMonthSummary({ currency: "PLN", rows: data.mo…
     89|     previousRows: [], categoryName: () => undefined });
     90|   expect(summary.balance).toMatchObject({ incomeMinor: income, expense…
       |                           ^
     91|   expect(summary.income.totalMinor).toBe(income);
     92|   expect(summary.expenses.totalMinor).toBe(expenses);
 ❯ tests/pairs-ac24a/sync.test.ts:132:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/4]⎯

 FAIL  tests/pairs-ac24a/sync.test.ts > #164 AC24a real Lazur/Iskra sync -> database -> Miesiąc > all-numbered date chain has no AC24a several-fit winner; sync must not hide four rows from totals
AssertionError: expected { incomeMinor: +0, …(2) } to match object { incomeMinor: 35086, …(2) }

- Expected
+ Received

  {
-   "expensesMinor": -35086,
-   "incomeMinor": 35086,
+   "expensesMinor": 0,
+   "incomeMinor": 0,
    "remainderMinor": 0,
  }

 ❯ monthTotals tests/pairs-ac24a/sync.test.ts:90:27
     88|   const summary = computeMonthSummary({ currency: "PLN", rows: data.mo…
     89|     previousRows: [], categoryName: () => undefined });
     90|   expect(summary.balance).toMatchObject({ incomeMinor: income, expense…
       |                           ^
     91|   expect(summary.income.totalMinor).toBe(income);
     92|   expect(summary.expenses.totalMinor).toBe(expenses);
 ❯ tests/pairs-ac24a/sync.test.ts:139:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/4]⎯


 Test Files  2 failed (2)
      Tests  4 failed | 31 passed (35)
   Start at  21:24:35
   Duration  2.87s (transform 98ms, setup 0ms, import 162ms, tests 2.58s, environment 0ms)

```

### Verbatim `npm run check` tail (last 95 lines)

```text
+ Received

  {
-   "expensesMinor": -17543,
-   "incomeMinor": 17543,
+   "expensesMinor": -35086,
+   "incomeMinor": 35086,
    "remainderMinor": 0,
  }

 ❯ monthTotals tests/pairs-ac24a/sync.test.ts:91:27
     89|     previousRows: [], categoryName: () => undefined });
     90|   if ("kind" in summary) throw new Error("Invented PLN-only fixture un…
     91|   expect(summary.balance).toMatchObject({ incomeMinor: income, expense…
       |                           ^
     92|   expect(summary.income.totalMinor).toBe(income);
     93|   expect(summary.expenses.totalMinor).toBe(expenses);
 ❯ tests/pairs-ac24a/sync.test.ts:133:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/6]⎯

 FAIL  tests/pairs-ac24a/sync.test.ts > #164 AC24a real Lazur/Iskra sync -> database -> Miesiąc > all-numbered date chain has no AC24a several-fit winner; sync must not hide four rows from totals
AssertionError: expected { incomeMinor: +0, …(2) } to match object { incomeMinor: 35086, …(2) }

- Expected
+ Received

  {
-   "expensesMinor": -35086,
-   "incomeMinor": 35086,
+   "expensesMinor": 0,
+   "incomeMinor": 0,
    "remainderMinor": 0,
  }

 ❯ monthTotals tests/pairs-ac24a/sync.test.ts:91:27
     89|     previousRows: [], categoryName: () => undefined });
     90|   if ("kind" in summary) throw new Error("Invented PLN-only fixture un…
     91|   expect(summary.balance).toMatchObject({ incomeMinor: income, expense…
       |                           ^
     92|   expect(summary.income.totalMinor).toBe(income);
     93|   expect(summary.expenses.totalMinor).toBe(expenses);
 ❯ tests/pairs-ac24a/sync.test.ts:140:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/6]⎯

 FAIL  tests/speed-114/outputs.test.ts > #114 AC4 — Home's open_app dependency and preserved new rule > uses the returned opening baseline: fresh rows appear once, then clear at the next later successful sync
AssertionError: expected [ Array(1) ] to deeply equal []

- Expected
+ Received

- []
+ [
+   "125c18d0-e5eb-4130-87cd-deb9ecd6cee5",
+ ]

 ❯ tests/speed-114/outputs.test.ts:95:32
     93|     await sql`update public.bank_connections set last_successful_sync_…
     94|     const second = await loadHome();
     95|     expect(second.data.newIds).toEqual([]);
       |                                ^
     96|     expect(second.recent.map((row) => row.id).sort()).toEqual([old, fr…
     97|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/6]⎯

 FAIL  tests/speed-114/outputs.test.ts > #114 AC1 — manual histories and independent expected figures > changed/gap filters cannot leak new ids from broader cleared lookups or share clears across members
AssertionError: expected [ …(3) ] to deeply equal [ …(2) ]

- Expected
+ Received

  [
    "45424c82-d46d-4eb9-9a1a-1807611a3605",
    "84e3ffd7-92dc-4bc5-9804-30a4e927c8cf",
+   "eeab0ed3-a2cc-49c7-8321-ab324dea03ae",
  ]

 ❯ tests/speed-114/outputs.test.ts:221:48
    219|     await sql`insert into public.transaction_cleared (user_id, transac…
    220|     const filtered = await loadMonth(previous, { changedAfterClose: tr…
    221|     expect(filtered.rows.map((row) => row.id)).toEqual([cleared, kept]…
       |                                                ^
    222|     expect(filtered.newIds).toEqual([kept]);
    223|     expect(filtered.newIds).not.toContain(outside);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[6/6]⎯


 Test Files  3 failed | 300 passed (303)
      Tests  6 failed | 5335 passed | 1 skipped (5342)
   Start at  21:25:06
   Duration  477.74s (transform 2.27s, setup 0ms, import 7.83s, tests 450.74s, environment 11ms)

```

### Verbatim targeted regression tail

```text

 Test Files  25 passed (25)
      Tests  310 passed (310)
   Start at  21:33:20
   Duration  19.32s (transform 346ms, setup 0ms, import 998ms, tests 16.53s, environment 1ms)

```

Does this step meet its criteria? **No.**
