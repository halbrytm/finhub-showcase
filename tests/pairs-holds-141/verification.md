# #141 independent verifier report

**Outcome: all 23 in-scope ACs satisfied.** Full check: 4193 passed / 1 skipped; new acceptance suite: 52 passed; phone browser: 3 passed; all 12 mutations caught.

Implementation: `432606c`; verifier changes confined to `tests/`. Invented fixtures only. No production, bank API, live credential directory, real export or spreadsheet was accessed.

## Binding acceptance criteria (quoted)

> **AC21.** WHEN two candidates (§4.5) on two different household accounts have the same amount and currency, opposite directions and resolved dates within the pairing window, and at least one carries evidence (§4.5), AND no other candidate fits either side, the system shall link them as a pair.

> **AC22.** IF two candidates match only on amount, currency, direction and date, with no evidence, THEN the system shall not pair them.

> **AC23.** IF either side carries a counterparty number that is not the opposite side's own number, THEN that side's category shall not count as evidence for this pair; IF neither side carries a counterparty number, THEN category evidence requires an own-transfer category on both sides.

> **AC24.** WHEN k candidates on one side and k on the other fit each other (k > 1), the system shall pair them in resolved-date order; IF the counts differ, THEN it shall pair none of them.

> **AC25.** *(amended 2026-10-24, #141)* An expired or paired hold, a row resolved before 2026-01-01, or a row a member unpaired shall never be paired automatically.

> **AC26.** WHILE pairing is switched on, it shall run after every sync run's writes, after every upload, and when a row gains an own-transfer category, each time over all unpaired candidates.

> **AC27.** IF pairing fails, THEN the sync run or upload that triggered it shall still succeed, and the next run shall pair what the failed one missed.

> **AC28.** WHILE two transactions are paired, both shall be excluded from every total, whatever their categories, without changing their „Ignoruj w rozliczeniach” switch.

> **AC29.** WHEN a pair forms with exactly one side categorised, the system shall give the other side the same category, logged with source `pair`.

> **AC30.** WHEN a category is set on one side of a pair whose other side has none, the system shall set it on the other side, logged with source `pair`; IF the other side already has one, THEN it shall not change.

> **AC31.** A paired transaction shall show „↔ {other account name}” under its title in every list, and its details shall link to the other side.

> **AC32.** WHEN a member chooses „Rozłącz”, the system shall unlink both sides, remove any category whose source is `pair` from them, and log each side; their totals then follow R10 by their own categories.

> **AC33.** WHEN a member chooses „Połącz” on an unpaired row, the system shall offer exactly the candidates matching it on amount, currency, opposite direction, another household account and the window — including rows a member unpaired — and link the chosen one, logged.

> **AC34.** Automatic pairing shall ship switched off, and the owner shall be able to switch it on and off out of band, without a deploy (as hold carries, `private.carry_settings`); while off, no new pair forms automatically, existing pairs stay, and „Połącz”/„Rozłącz” still work.

> **AC41.** A transaction shall belong to at most one pair, enforced in the database, including under two overlapping pairing runs.

> **AC42.** WHILE a month is closed, a pair formed, broken or made by hand on one of its transactions shall count toward the soft-close spec's „Zmieniono po zamknięciu” (its AC7).

> **AC43.** A pending hold shall be a pairing candidate on the same terms as a booked row (amount, currency, opposite direction, another household account, the window, evidence; AC21–AC24).

> **AC44.** „Połącz” shall offer pending holds among the candidates and shall be available from a pending hold's details (frames T3–T6; a pending row keeps its hourglass).

> **AC45.** WHEN a paired pending hold pairs with its booked row, the system shall move the own-transfer pair to the booked row, with the category the pair carried (source `pair`), logged, whatever the hold carry switch says.

> **AC46.** IF the booked amount differs from the hold's, THEN the system shall remove the pair instead, logged, and both sides shall be candidates again.

> **AC47.** WHEN a paired hold has expired and can no longer pair with its booking (past the expired-hold window), the system shall remove the pair, logged, and the other side shall be a candidate again; until then the pair stays and AC45/AC46 apply when the booking arrives. *(Refined by /cto 2026-10-24 from „when it expires”: a hold may vanish one run before its booking — job 5 S10 — and removing the pair then would lose it.)*

> **AC48.** WHEN a member unpairs a pair with a pending side, the „unpaired by a member” mark shall move to the booked row on the hold carry, so that row never pairs automatically.

> **AC49.** A pair with a pending side shall count in no total (AC28).

§4.5 binds candidates, evidence, move/removal and member-break semantics; §4.6 explicitly keeps gaps booked-only. The implementation brief’s “Decided by /cto” was treated as binding, including the expired-hold window refinement, switch-independent movement, no window re-check after movement, amount/currency invalidation and owner-checked system removal.

## Per-criterion verdicts

Test abbreviations without a prefix are under `tests/pairs-holds-141/`. `…` abbreviates the uniquely prefixed test title; parameterized variants are named in the source.

| AC | Verdict | Evidence |
|---|---|---|
| AC21 | satisfied | `sosna-78/pairs-db`: `AC21/22/23/24/25: number and category evidence pair; pending HOLD pairs…`; `candidates`: `AC21/22/23/25/43…` |
| AC22 | satisfied | `candidates`: `AC21/22/23/25/43…`; `sosna-78`: `AC22: direct writes reject invalid shape and an evidence-free automatic-looking pair` |
| AC23 | satisfied | `candidates`: `AC21/22/23/25/43…`; `sosna-78`: `AC23: a direct automatic-looking category pair must reject a third-account number` |
| AC24 | satisfied | `candidates`: `AC24/43: mixed hold/booked equal counts in date order; unequal counts none`; `sosna-78`: `AC24: equal 2x2 groups pair by resolved-date order` |
| AC25 | satisfied | `candidates`: `AC21/22/23/25/43…`; `sosna-85`: `AC25: a broken pair cannot be automatically re-paired, although it can be linked manually`; `database`: `AC48 break mark follows booking…` |
| AC26 | satisfied | `sosna-78`: `AC26/27: a failed run preserves unpaired candidates; an unrelated later trigger catches them all` and `AC26/27 plumbing: sync, upload and own-transfer pick invoke pairing after their write and isolate its failure` |
| AC27 | satisfied | Same two AC26/27 tests; unchanged caller try/catch boundaries independently read. |
| AC28 | satisfied | `readers`: `AC28/49: Home, Miesiąc, Transakcje and budget month count neither side, leave ignore switches unchanged`; existing `sosna-79/pair-totals` |
| AC29 | satisfied | `database`: all eight `AC45/29/41/42 move…` cases, two `AC29/30 on move…` cases; `sosna-78`: `AC29/30: formation and later category carry once, log source pair, never overwrite or carry back` |
| AC30 | satisfied | `database`: `AC29/30 on move…`; unchanged `sosna-78` AC29/30 regression |
| AC31 | satisfied | `readers`: `AC44/31: pending picker in both directions, details offer/menu/partner, real manual writes; gaps booked-only`; `e2e/pairing`: `#141 AC31/44…` |
| AC32 | satisfied | `database`: `AC32 security: member spoofing finhub.pair_removal still records break and clears carried category`; `sosna-85` AC32/33/34 and direct-deletion tests |
| AC33 | satisfied | `candidates`: `AC33/44…`; `readers`: `AC44/31…`; `sosna-85`: `AC33: each stated refusal code leaves no pair or break mark` (all PR008–PR013 now reached) |
| AC34 | satisfied | `sosna-78`: both `AC34…` tests; `sosna-85`: `AC32/33/34/S13/S16/AC42…`; new member tests run with the switch configured by fixture; existing off-state manual tests retained |
| AC41 | satisfied | `races`: `AC41/45 race: run first…` and `carry first…`; existing overlapping-run and two-member-link tests; eight move tests assert both pair columns and member rows |
| AC42 | satisfied | `readers`: `AC42 carry is visible to soft-close reader from pair-only logs on B and R`; existing `sosna-85`: `AC42 / soft-close AC7…` |
| AC43 | satisfied | `candidates`: AC21/22/23/25/43 and AC24/43; amended `sosna-78` actual planner → SQL writer case |
| AC44 | satisfied | `readers`: real `loadPicker` in both directions, actual member RPC, late expiry → PR007/NO_LONGER_MATCH; `races`: member waits, expiry commits, re-read rejects; `e2e/pairing`: #141 pending happy path |
| AC45 | satisfied | `database`: eight switch × direction × partner-status moves, category-source checks, no overwrite, both holds subsequently book; `races`: both lock orders; four B3b pin/flag × switch regressions |
| AC46 | satisfied | `database`: six `AC46 system removal, not Rozłącz…` cases (amount, currency, direction, split, already paired, partner amount) |
| AC47 | satisfied | `database`: `AC47 expired window age 6/7/8…`; `races`: both boundary drop/carry orders and stale-drop/member-link refusal; `sync`: `AC47 actual sync drops old expired pair, retains boundary pair, expires vanished old pending pair`; return remains marks-only |
| AC48 | satisfied | `database`: four `AC48 break mark follows booking…` cases, preserving existing target mark; no automatic pair after carry |
| AC49 | satisfied | `readers`: AC28/49 real reads of all four screens, positive counting control after break; categories differ between sides so debit/credit cancellation cannot fake success |

## Legacy tests amended, not weakened

1. `tests/sosna-78/pairs-db.test.ts`: the evidence-bearing pending hold now forms the third pair (`formed: 3`, three stored pairs), and its exact debit/credit/evidence tuple is asserted. Every no-evidence, third-party-number, unequal-count, old-date and member-break case remains.
2. `tests/sosna-85/pairs-manual.test.ts`: PR007 uses an explicitly expired hold rather than a pending hold. All later PR008–PR013 cases remain and execute.
3. Additional superseded browser fixture found independently: `tests/e2e/pairing.spec.ts` previously expected a pending hold’s picker to be not-found. It now uses an expired hold for that same negative assertion; the new #141 test proves the valid pending flow. No failing implementation assertion was removed.

## Write paths × roles

| Path | anon | outsider / member aal1 | either member aal2 | service_role | postgres |
|---|---|---|---|---|---|
| `link_own_transfer_pair`, `break_own_transfer_pair` | refused | 42501 | allowed, all matching/refusal rules enforced | no RPC execution grant | fixture/admin only |
| Direct pair INSERT | refused | refused by RLS | guarded candidate/evidence checks; existing #78 direct-write tests | same shape guard | admin |
| Direct pair DELETE | refused | RLS zero rows | member break, even with forged removal marker | no DELETE grant | admin; owner + exact marker is internal system path |
| Direct member-row INSERT | refused | refused by RLS | allowed only for a side of its guarded pair | same guard | admin |
| Direct member-row UPDATE/DELETE; all break-mark writes | refused | refused | no grant | no grant | owner maintenance only |
| `pair_hold`, `budget_drop_stale_hold_marks` | refused | refused | refused | allowed | allowed |
| `record_transaction_pair_break`, `drop_pair_on_hold_amount_change` trigger functions | no direct execution | no direct execution | no direct execution | no direct execution | owner-run triggers |
| Hold amount/currency update | no access | no household access | existing bank-row edit grants unchanged | sync update triggers system removal | fixture setup |

New SQL-role matrix exercises both members (second member breaks/relinks), outsiders, aal1, anon and service. Existing #78/#85 and RLS suites cover table guards and direct-write grants. Real PostgREST readers/writes additionally use an actual TOTP-authenticated invented member. SQL marker spoofing is tested directly, not inferred from HTTP headers.

## Adversarial coverage

- Matching: pending/expired/paired/unknown hold state, no evidence, third-party number, one/both category evidence, 2×2 vs 2×1, wrong account/direction/amount/currency/window, pre-2026, existing membership and member break.
- Move: both directions, other side itself pending, both sides subsequently booking, carry switch on/off, dates outside original window, pair identity/provenance retained, exact pair/member rows, correct hold/pair log sources, existing member category never overwritten.
- Refused moves: different booked amount/currency/direction, split target, already-paired target, target equal to H but unequal to R. Pair removed without break marks or carried-category clearing; existing target pair survives.
- Stale: age 6/7/8 around strict seven-day purchase boundary, pair retained at boundary and moved on late booking, app/null-actor removal after boundary, no pair count added to mark return value. An actual local Edge Function sync with an empty in-process bank feed also removes old expired and newly expired pairs while retaining the boundary pair.
- Amount updates: unchanged repeat, changed amount, changed currency, expired hold, HOLD re-sent as BOOK with same/changed amount.
- Break carry: carry switch on/off, existing target break wins, no automatic re-pair after booking.
- Budget regression: pins and one-off flags follow the pair with either carry setting; existing B3b suite remains selected in full check.
- Races use real PostgreSQL sessions and `pg_blocking_pids`, not sleeps as evidence: pairing run vs carry in both orders; member link waits while expiry commits; cleanup vs boundary carry in both orders; member link after stale cleanup.
- Totals use real production readers and visibly different categories for H/R. Home day net is outside settlements; Miesiąc, Transakcje and budget month exclude both sides; ignore switches remain false; breaking restores independent income/expense counting.

## Independent code/scope review

`pair_hold` exactly equals B3b after removing only the #141 declaration block and #141 movement/break-mark block (independently extracted and compared). No old B3b line was lost. Function diffs: `own_transfer_pair_problem` +6/−1; `link_own_transfer_pair` +2/−2; stale cleanup +20/−1. Split refusal, PR015 and prior guards remain. Unchanged source confirms sync/upload/category-pick call pairing after writes in isolated catches; gaps retain BOOK-only reads.

No unrequested product feature was found. The extra invalidation on expired HOLD and HOLD→BOOK amount/currency changes is broader than the short AC wording but explicitly authorized by the binding brief; tests prove it. Accepted limits (not treated as hidden fixes): deadlock loser retries on the next run, and ambiguous unmatched hold/booked twins may temporarily both pair under the 2×2 rule. Picker candidates still have no hourglass; the normal list’s pending hourglass remains. Per the brief, the picker observation alone is not a failure.

## Mutations on outside copies

`mutations.py` makes a schema-only copy in disposable local `pairs_141_mutation`; broken function definitions/logs are under `/private/tmp/finhub-141-mutations`, never applied to ordinary `postgres` or tracked implementation. It also makes an outside source-only copy for the pure status mutation. Each SQL definition is restored in `finally`, then the clone is dropped. The harness requires unmodified-clone success before mutations.

| Mutation | Detecting test |
|---|---|
| Trust the session removal marker without checking owner | `AC32 security…` |
| Make pair movement obey the carry switch | switch-off AC45 move cases |
| Move pair columns but leave H’s member row | all eight AC45 move cases |
| Skip comparison with partner amount | AC46 partner-amount case |
| Skip split-target refusal | AC46 split case |
| Omit AC29 category carry | switch-off AC45 cases |
| Leave break mark on hidden hold | AC48 no-existing-target cases |
| Change stale `<` boundary to `<=` | AC47 age-7 boundary |
| Add pair removals to marks-only count | AC47 age-8 return assertion |
| Treat system removals as member breaks | all six AC46 cases |
| Disable hold amount-change trigger | changed-amount fetch case |
| Admit every HOLD regardless of state | pure AC21/22/23/25/43 and manual-candidate tests |

## Environment and test-harness corrections

Initial sandboxed Docker access was denied; approved escalation enabled local-only tests. Initial rollback-fixture formation checks were deferred across a simulated later sync: fixtures now flush the formation constraint before the later operation (the real flow uses distinct transactions). This changed fixture staging, not any acceptance expectation. A repeated-carry log read initially ran as service_role (which cannot read activity_log); it now resets to owner for inspection. Reader test field names were corrected against exported types. An accidentally overlapping exploratory run produced one harness deadlock; decisive runs are serial. Clone setup initially encountered the pre-existing public schema; setup now drops only that clone’s empty public schema before restoring. These initial harness failures are not implementation findings.

## Actual validation output

### Original committed suite on the implemented revision — `npm test` (failure tail)

```text
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/sosna-78/pairs-db.test.ts > #78 end-to-end planner -> database writer and carry > AC21/22/23/24/25: number and category evidence pair; no-evidence, ZUS, 2x1, HOLD, old and broken do not
AssertionError: expected { ran: true, formed: 3 } to deeply equal { ran: true, formed: 2 }

- Expected
+ Received

  {
-   "formed": 2,
+   "formed": 3,
    "ran": true,
  }

 ❯ tests/sosna-78/pairs-db.test.ts:250:55
    248|       await tx`insert into public.transaction_pair_breaks (transaction…
    249|       await become(tx, "service_role", null);
    250|       expect(await runOwnTransferPairing(client(tx))).toEqual({ ran: t…
       |                                                       ^
    251|       await becomeOwner(tx);
    252|       const pairs = await tx<{ debit_id: string; credit_id: string; ev…
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/sosna-78/pairs-db.test.ts:231:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/sosna-85/pairs-manual.test.ts > #85 member link and break > AC33: each stated refusal code leaves no pair or break mark
AssertionError: PR007 for 903b2acf-58e4-4319-83e4-13569eb84e39 0fafd97b-a9cd-48c7-8ab0-c97b0ceb5146: expected null to be 'PR007' // Object.is equality

- Expected:
"PR007"

+ Received:
null

 ❯ tests/sosna-85/pairs-manual.test.ts:319:54
    318|       await become(tx, "authenticated", f.member);
    319|       for (const [a, b, code] of cases) {
    320|         const result = await attempt(tx, sp => sp`select public.link_o…
       |            ^
    321|         expect(result.code, `${code} for ${a} ${b}`).toBe(code);
    322|         expect(await memberIds(tx, [debit, good])).toEqual([]);
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/sosna-85/pairs-manual.test.ts:297:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  2 failed | 241 passed (243)
      Tests  2 failed | 4139 passed | 1 skipped (4142)
   Start at  15:21:46
   Duration  233.32s (transform 1.33s, setup 0ms, import 5.22s, tests 213.11s, environment 9ms)
```

### Independent parent baseline

Used a source-only archive of `432606c^` outside the repository, replayed that revision’s local migration chain and restarted its local runtime. The full parent run had **4140 passed / 1 failed / 1 skipped**: the sole failure was the archive’s missing Git-index entry for the executable pre-commit hook, not code behavior. Restored that exact hook’s index metadata by path in the temporary copy and reran the whole redaction file: **28 passed** (including the previously failing test). Thus the independently reconciled baseline is **4141 passed / 1 skipped**; this is not presented as a single all-green full-suite invocation. Current containers/migrations were restored and reset before the decisive checks.

Parent full-run tail:

```text
""

 ❯ tests/redaction/redaction-guard.test.ts:430:20
    428|     const listed = git(IMPLEMENTATION_ROOT, ["ls-files", "-s", "--", r…
    429|
    430|     expect(listed).toMatch(/^100755 [0-9a-f]+ 0\tscripts\/git-hooks\/p…
       |                    ^
    431|   });
    432| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 242 passed (243)
      Tests  1 failed | 4140 passed | 1 skipped (4142)
   Start at  15:33:28
   Duration  220.64s (transform 1.62s, setup 0ms, import 5.48s, tests 200.24s, environment 9ms)
```

Parent redaction-file recheck:

```text

 RUN  v4.1.12 /private/tmp/finhub-141-baseline


 Test Files  1 passed (1)
      Tests  28 passed (28)
   Start at  15:37:47
   Duration  3.35s (transform 17ms, setup 0ms, import 23ms, tests 3.27s, environment 0ms)
```

### New acceptance suite — `npm test -- pairs-holds-141`

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run pairs-holds-141


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  5 passed (5)
      Tests  52 passed (52)
   Start at  15:39:13
   Duration  3.25s (transform 119ms, setup 0ms, import 216ms, tests 2.73s, environment 0ms)
```

### Outside-copy mutations — `python3 tests/pairs-holds-141/mutations.py`

```text
unmodified-clone: exit=0
 Test Files  1 passed (1)
      Tests  37 passed (37)
trust-session-marker-without-owner: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected [] to deeply equal ArrayContaining{…}
pair-obeys-carry-switch: exit=1
 Test Files  1 failed (1)
      Tests  4 failed | 4 passed | 29 skipped (37)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected [ …(2) ] to deeply equal [ …(2) ]
AssertionError: expected [ …(2) ] to deeply equal [ …(2) ]
AssertionError: expected [ …(2) ] to deeply equal [ …(2) ]
AssertionError: expected [ …(2) ] to deeply equal [ …(2) ]
pair-keeps-old-member: exit=1
 Test Files  1 failed (1)
      Tests  8 failed | 29 skipped (37)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 8 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected [ …(2) ] to deeply equal [ …(2) ]
AssertionError: expected [ …(2) ] to deeply equal [ …(2) ]
AssertionError: expected [ …(2) ] to deeply equal [ …(2) ]
AssertionError: expected [ …(2) ] to deeply equal [ …(2) ]
AssertionError: expected [ …(2) ] to deeply equal [ …(2) ]
AssertionError: expected [ …(2) ] to deeply equal [ …(2) ]
AssertionError: expected [ …(2) ] to deeply equal [ …(2) ]
AssertionError: expected [ …(2) ] to deeply equal [ …(2) ]
move-skips-partner-amount: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected [ Array(1) ] to deeply equal []
move-skips-split-refusal: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected [ Array(1) ] to deeply equal []
move-omits-category-carry: exit=1
 Test Files  1 failed (1)
      Tests  4 failed | 33 skipped (37)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected [ { category_id: null, …(2) } ] to match object [ { …(3) } ]
AssertionError: expected [ { category_id: null, …(2) } ] to match object [ { …(3) } ]
AssertionError: expected [ { category_id: null, …(2) } ] to match object [ { …(3) } ]
AssertionError: expected [ { category_id: null, …(2) } ] to match object [ { …(3) } ]
mark-left-on-hidden-hold: exit=1
 Test Files  1 failed (1)
      Tests  2 failed | 2 passed | 33 skipped (37)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected [] to deeply equal [ Array(1) ]
AssertionError: expected [] to deeply equal [ Array(1) ]
expiry-inclusive-boundary: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected [] to have a length of 1 but got +0
cleanup-counts-pairs: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected 1 to be +0 // Object.is equality
system-removal-is-member-break: exit=1
 Test Files  1 failed (1)
      Tests  6 failed | 31 skipped (37)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 6 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected [ …(2) ] to deeply equal []
AssertionError: expected [ …(2) ] to deeply equal []
AssertionError: expected [ …(2) ] to deeply equal []
AssertionError: expected [ …(2) ] to deeply equal []
AssertionError: expected [ …(2) ] to deeply equal []
AssertionError: expected [ …(2) ] to deeply equal []
amount-change-trigger-disabled: exit=1
 Test Files  1 failed (1)
      Tests  1 failed | 36 skipped (37)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected [ Array(1) ] to have a length of +0 but got 1
unmodified-pure-copy: exit=0
all-holds-are-candidates: exit=1
 Test Files  1 failed (1)
      Tests  2 failed | 2 passed (4)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: {"holdState":"expired"}: expected [ { debitId: 'h', …(2) } ] to deeply equal []
AssertionError: expected [ 'expired', 'paired', 'pending', 'r' ] to deeply equal [ 'pending', 'r' ]
```

### Production-build phone browser — `npx playwright test tests/e2e/pairing.spec.ts` (result tail)

```text

Running 3 tests using 1 worker

(node:22768) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  1 [webkit-iphone] › tests/e2e/pairing.spec.ts:29:1 › Sosna AC10/14/17/12/18/AC5: an upload, a repeat and an older file show the current balance and a masked account, never an alarm; a file over 1 MB is refused before it is sent (1.2s)
  ✓  2 [webkit-iphone] › tests/e2e/pairing.spec.ts:125:1 › pairing AC16/31/32/33, T3–T6, S15/16: an offer on both sides, the picker, both sides marked on the list, an immediate break, Cofnij, a broken row offered again; Połącz only in ⋯ for an ordinary row; cash, expired hold, pre-2026 and bad ids never reach the picker; an unsafe wroc is ignored (4.8s)
  ✓  3 [webkit-iphone] › tests/e2e/pairing.spec.ts:211:1 › #141 AC31/44: pending hold offered in picker, details link both ways, hourglass remains, break and Cofnij (1.6s)

  3 passed (45.2s)
```

### Final full check — `npm run check`

Exit code **0**. Existing lint warning only: `tests/split-s2/figures.test.ts:156`, unused `_raw`; no new warning or error.

Command/typecheck/lint header, verbatim:

```text

> finhub@0.1.0 check
> npm run typecheck && npm run lint && npm run test


> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)

```

Tail, verbatim:

```text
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
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  248 passed (248)
      Tests  4193 passed | 1 skipped (4194)
   Start at  15:40:55
   Duration  240.65s (transform 1.61s, setup 0ms, import 5.62s, tests 219.74s, environment 9ms)

```


## Database hygiene

All ordinary SQL acceptance fixtures roll back. Real PostgREST, sync and multi-session race fixtures use explicit snapshot restoration plus deletion of invented users/memberships. A final successful `npm run db:reset` replayed the current migration chain from zero; the follow-up query below independently confirmed no household rows, auth users or memberships and no mutation database. Seed/reference data remains as supplied by migrations. Only paths under `tests/` appear in `git status`; no implementation was edited and no dependency added.

Final reset tail, verbatim:

```text
Applying migration 20261025100000_pairs_pending_holds.sql...
Restarting containers...
Finished supabase db reset on branch budget-db.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

Empty-database query output, verbatim:

```text
          object          | count 
--------------------------+-------
 transactions             |     0
 accounts                 |     0
 bank_connections         |     0
 raw_payloads             |     0
 transaction_pairs        |     0
 transaction_pair_members |     0
 transaction_pair_breaks  |     0
 budget_plans             |     0
 budget_pins              |     0
 budget_one_offs          |     0
 activity_log             |     0
 auth.users               |     0
 household_members        |     0
(13 rows)

    version     
----------------
 20261025100000
(1 row)

 datname 
---------
(0 rows)
```

Does this step meet its criteria? **Yes.**
