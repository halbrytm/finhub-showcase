# #131 Budżet B6 — round 2 verification

Reviewed commit `4e2b5be` and both implementation briefs against the budget spec (§4.1, §4.3–4.5, §7–§8, §10–§11),
AGENTS.md and the round-1 verdict. Only `tests/budget-b6/` was changed. No dependency added; no production connection,
bank request or forbidden data/credential path used. All fixtures are invented. No browser test is warranted here.

## Finding: the separator row bypasses the header's pipe mode

**Not satisfied:** round-2 §1 says the mode is decided once per table and every row strips its outer pipes; this
verification brief explicitly confirms that with outer pipes **every row needs both**. The Markdown separator is
recognised with the lenient `pipeCells` (`plan.ts:107–110`) and is never checked by `tableCells`, unlike the header and
data rows (`:114–117`). Consequently an outer-pipe header accepts a separator missing its leading pipe, trailing pipe,
or both. A no-outer-pipe header also accepts an outer-pipe separator. All four should refuse at the separator's
physical line, but return parsed data instead.

`pure.test.ts` → `requires separator row to obey the header's pipe mode too (0–3)` retains all four failing assertions:
`toThrow(/Wiersz 3: wiersz niezgodny z nagłówkiem tabeli/)`. Actual: **did not throw**. This is a separator-row defect,
not a claim that the original empty-last-cell regression or the new data-row validation remains broken.

## Per-point verdicts

All test names below are in `tests/budget-b6/`.

| Criterion | Verdict | Proof |
|---|---|---|
| The two round-1 parser regressions pass | **satisfied** | Pure `accepts TSV and Markdown prose/missing outer pipes with physical line numbers`; CLI `default dry run writes no budget table or activity_log` for `fixture.md`. Original assertions retained and passing. |
| Header/data-row pipe disagreement refused by physical line; outer mode requires both pipes | **satisfied for data rows; not satisfied for separator rows** | Four passing `refuses data row/header pipe disagreement by physical line` cases, four failing `requires separator row to obey the header's pipe mode too` cases above. |
| Minus syntax; malformed values refuse before connecting | **satisfied** | Pure `refuses malformed values without echoing data`; CLI `bad amount negative zero/repeated minus/negative decimal is refused before any database connection`, using the connection-denying hook. |
| Refund J flags the credit; refund Z is counted and unchanged | **satisfied** | CLI `refund J/P/Z: exact months and grosze, split part and remainder, first spelling and Jan-Oct base nets`; pure `refund Z is counted even unmatched and never receives a mark`. Exact flag identifiers checked, ordinary credit remains in the base. |
| Refund P pins to the folded-name item and stores exact grosze in the credit's month, including splits | **satisfied** | Same CLI test: four refunds in September, October (two distinct rows in one month), and December; exact amounts 12350, 12550, 23450 and 5050, not rounded złoty. Split part is pinned with its category key; a separate credit remainder is flagged with null part, neither uses the parent amount. |
| Refund P requires an **applied** DBIT P of that name | **satisfied** | Same CLI test reports orphan line 10 and leaves its credit counted; CLI `refund P with only duplicated DBIT rows is skipped, not an unpaid item`; pure `refund requires an applied DBIT P, not missing/ambiguous/duplicate/J/Z`. No item, refund or pin is created when no DBIT P survives. |
| An item refund is only on a wydatek | **satisfied** | CLI `item refunds are allowed only on wydatek, even for a category on the income side`: importer creates wydatek; changing it to wplyw with refunds is rejected (BU008); inserting a refund on an independently created wplyw is rejected (BU007), transaction rolled back. |
| Jan–Oct base nets exclude flagged and pinned credits exactly as debits | **satisfied** | Same main refund CLI test: expense months `[10000,0,0,0,0,0,0,0,100000,-17900]`, November/December 9000 each. January = 12345−2345; September = 190050−90050; October = −6789−11111 (ordinary and orphan only). Split category's marked credit also leaves Drobne unchanged. Independently calculated, not read from the planner. |
| A refund has no 500 zł floor | **satisfied** | Pure `partial refund … without a 500 zł floor`: 50, 149, 150, 23450, 49999 grosze; CLI includes 150 and 5050-grosze refunds. Separate 49-grosze case cannot match −1 (rounds to zero; −0 is invalid). |
| The first spelling is retained over the whole matched name group | **satisfied** | Pure `refund before debit keeps the whole group's first spelling` and `first spelling survives a skipped duplicate refund earlier in the group`; CLI puts `SeCrEt_ItEm` refund first and checks stored spelling despite later `SECRET_ITEM` debits. |
| Positive zl cannot match CRDT; negative cannot match DBIT | **satisfied** | Pure `positive zl never matches CRDT and negative zl never matches DBIT`, both wrong-direction singletons and simultaneous equal-magnitude credit/debit. |
| Refund ambiguity, duplicates and cross-category groups do not partially apply | **satisfied** | Pure and CLI `refund ambiguity and duplicate J/P rows …`; CLI `cross-category refund/debit group rejects both with no partial writes`. Ambiguous credits round to the same whole złoty despite differing grosze. Exact skipped line numbers, empty refund/flag tables and only the valid debit pin are checked. |
| Refund matching uses counted, booked PLN pieces only | **satisfied** | Pure `refund rejects outside counted domain`, `unbooked CRDT cannot match`, `refund … cannot be pinned or flagged`; CLI `refund matching refuses pending, excluded and own-transfer credits; BOOK wins over paired HOLD`. Also foreign currency, wrong year, null category, poza planem and paired pieces. |
| Output reports separate refund J/P counts, never amounts or names | **satisfied** | Main refund CLI test and `refund dry run reports all kinds but writes no table or log` check exact counters and reject invented name/amount sentinels. Late-error privacy also checked. Deliberate name-leak mutation caught. |
| Dry run writes nothing and projects credit marks correctly | **satisfied** | CLI refund dry run compares every budget-table and full activity-log count; pure `projects credit pins and flags before computing base nets without mutating the input` checks projection and independently calculated amounts. Mutation that turns dry run into apply caught. |
| All writes occur in one transaction | **satisfied** | `late failure rolls back refund rows and their pins along with every other import write`: an excessive base amount fails after marks/refunds, every budget-table and log count restored. Early-COMMIT mutation demonstrably leaves 4 refunds and 7 pins and is caught. Original debit rollback test also passes. |

## Changed expectations (explicit owner permission)

1. `pure.test.ts`, original line 50: replaced the obsolete refusal of `-601` with `-0`, and added `--200` and `-1.5`.
   Negative whole złoty now denote valid refunds. All other original assertions remain; an explicit no-throw assertion
   strengthens the existing Markdown acceptance test.
2. `import.test.ts`, original lines 177–185: replaced the `-601` malformed-amount case with three malformed cases
   (`-0`, `--200`, `-1.5`), retaining pre-connection refusal, privacy and unchanged-count assertions.

New tests assert valid negative rows rather than weakening the old safety checks. During test authoring, the new
kind-change check initially expected the insert error code BU007. The schema names the kind-change error BU008;
that assertion was corrected to BU008 and an additional, separate insert test asserts BU007. No implementation
failure was erased or relaxed.

## Mutations and adversarial evidence

`node tests/budget-b6/mutate.mjs` changes **copies outside the repository**, symlinking the installed dependencies.
Each selected test is run green against the repository before being run against its mutant. Known failing separator
tests are never used to claim a mutation caught. Scratch directories are removed in `finally`.

All **25** mutations were caught. Exact selected tests and actual failures are in `mutations-round2.log`; the summary
is reproduced below. Mutations cover the original parser regression, mandatory trailing pipe, refund floor, direction,
applied-debit prerequisite, refund flags, first spelling after skipped rows, dry-run projection, exact refund amount
and month, omitted refund writes, dry-run writes, early/autocommit, privacy, integer rounding, duplicate input, name
folding, cross-category groups, ten-month average, twelve-month Drobne threshold, exact payments and import log source.

The first mutation-runner attempt labelled the parser regression `SURVIVED/INVALID` because the test failed with an
unexpected parser exception, not `AssertionError` as the runner requires. Adding an explicit `not.toThrow()` to that
already-required successful parse made the regression an assertion failure; reruns catch it. This did not change
which inputs must be accepted. Initial sandbox-only local-DB connection refusals were rerun with the permitted local
access; they are not counted as implementation failures or successful coverage.

## Scope and cleanup

- Unrequested implementation work in `4e2b5be`: **none found**. Only the two allowed import scripts and their headers changed.
- No UI, schema, RLS, migration, dependency or implementation file was edited by this verifier.
- The integration tests wipe their invented fixtures after each test and restore the initial public snapshot,
  including the full activity log, after the file. The deliberately failing insert-on-wplyw probe rolls back its transaction.
- Final full-suite result and empty-stack evidence follow below. No production deploy or owner-file check was attempted.

## Actual command evidence

### B6 suite — exit 1

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/budget-b6


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/budget-b6/pure.test.ts (72 tests | 4 failed) 10ms
     × requires separator row to obey the header's pipe mode too (0) 2ms
     × requires separator row to obey the header's pipe mode too (1) 0ms
     × requires separator row to obey the header's pipe mode too (2) 0ms
     × requires separator row to obey the header's pipe mode too (3) 0ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b6/pure.test.ts > B6 round 2 header-controlled pipe mode > requires separator row to obey the header's pipe mode too (0)
 FAIL  tests/budget-b6/pure.test.ts > B6 round 2 header-controlled pipe mode > requires separator row to obey the header's pipe mode too (1)
 FAIL  tests/budget-b6/pure.test.ts > B6 round 2 header-controlled pipe mode > requires separator row to obey the header's pipe mode too (2)
 FAIL  tests/budget-b6/pure.test.ts > B6 round 2 header-controlled pipe mode > requires separator row to obey the header's pipe mode too (3)
AssertionError: expected [Function] to throw an error

- Expected:
null

+ Received:
undefined

 ❯ tests/budget-b6/pure.test.ts:157:8
    155|     const body = head.startsWith("|") ? `| ${data} |` : data;
    156|     expect(() => parseImport(`Prose\n${head}\n${separator}\n${body}`, …
    157|       .toThrow(/Wiersz 3: wiersz niezgodny z nagłówkiem tabeli/);
       |        ^
    158|   });
    159| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/4]⎯


 Test Files  1 failed | 1 passed (2)
      Tests  4 failed | 92 passed (96)
   Start at  14:20:27
   Duration  5.15s (transform 48ms, setup 0ms, import 88ms, tests 4.94s, environment 0ms)

```

### Mutation runner — exit 0, verbatim summary

```text
CAUGHT: Markdown empty last cell stripped again; test: accepts TSV and Markdown prose
CAUGHT: outer pipe row allowed without trailing pipe; test: refuses data row/header pipe disagreement
CAUGHT: refund wrongly given 500 zł floor; test: partial refund
CAUGHT: credit sign dropped from match key; test: positive zl never matches CRDT
CAUGHT: refund allowed without applied DBIT P; test: refund requires an applied DBIT P
CAUGHT: refund J never flagged; test: partial refund
CAUGHT: first skipped spelling discarded; test: first spelling survives a skipped
CAUGHT: dry projection omits refund pins; test: projects credit pins and flags
CAUGHT: refund stored with wrong grosze; test: refund J/P/Z: exact months
CAUGHT: refund stored in January; test: refund J/P/Z: exact months
CAUGHT: refund rows and pins omitted; test: refund J/P/Z: exact months
CAUGHT: refund dry run writes; test: refund dry run reports all kinds
CAUGHT: refund apply autocommits; test: late failure rolls back refund rows
CAUGHT: transaction committed after refund marks before lines; test: late failure rolls back refund rows
CAUGHT: refund report leaks an item name; test: refund dry run reports all kinds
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

### npm run check — exit 1, verbatim tail (last 30 lines)

Command: `env -u FINHUB_CTO_VENDOR -u FINHUB_VERIFIER_VENDOR -u FINHUB_ALLOW_SAME_MODEL_ROLES npm run check`.
Routing variables were removed only to avoid contaminating the wrapper tests. Typecheck passed; lint passed
with the existing `tests/split-s2/figures.test.ts` unused-variable warning. The full suite has **only** the four new
separator failures: **4133 passed, 4 failed, 1 skipped** across 243 files. The round-1 B1 failures did not recur.
Complete output: `check-round2.log`.

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-b6/pure.test.ts > B6 round 2 header-controlled pipe mode > requires separator row to obey the header's pipe mode too (0)
 FAIL  tests/budget-b6/pure.test.ts > B6 round 2 header-controlled pipe mode > requires separator row to obey the header's pipe mode too (1)
 FAIL  tests/budget-b6/pure.test.ts > B6 round 2 header-controlled pipe mode > requires separator row to obey the header's pipe mode too (2)
 FAIL  tests/budget-b6/pure.test.ts > B6 round 2 header-controlled pipe mode > requires separator row to obey the header's pipe mode too (3)
AssertionError: expected [Function] to throw an error

- Expected:
null

+ Received:
undefined

 ❯ tests/budget-b6/pure.test.ts:157:8
    155|     const body = head.startsWith("|") ? `| ${data} |` : data;
    156|     expect(() => parseImport(`Prose\n${head}\n${separator}\n${body}`, …
    157|       .toThrow(/Wiersz 3: wiersz niezgodny z nagłówkiem tabeli/);
       |        ^
    158|   });
    159| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/4]⎯


 Test Files  1 failed | 242 passed (243)
      Tests  4 failed | 4133 passed | 1 skipped (4138)
   Start at  14:20:40
   Duration  236.83s (transform 1.66s, setup 0ms, import 5.63s, tests 216.05s, environment 9ms)

```

### Final cleanup — local reset exit 0

`npm run db:reset` replayed the complete migration chain. All financial data, budget rows, activity logs
and auth users are empty. Only migration-seeded reference rows remain (`manual_items`: 3, `pairing_settings`: 1).
No further database test ran after this check. Reset tail and count-only evidence follow verbatim.

```text
Applying migration 20261014100000_list_search.sql...
Applying migration 20261023100000_budget_plans.sql...
Applying migration 20261024100000_budget_pins.sql...
Applying migration 20261024110000_budget_approval.sql...
Applying migration 20261024120000_budget_pin_carries.sql...
Applying migration 20261024130000_budget_create.sql...
Applying migration 20261024140000_budget_edits.sql...
Restarting containers...
Finished supabase db reset on branch budget-db.
{"target":"local","version":"","message":"Reset local database."}
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
```

```text
NOTICE:  account_uploads: 0
NOTICE:  accounts: 0
NOTICE:  activity_log: 0
NOTICE:  backups: 0
NOTICE:  balances: 0
NOTICE:  bank_connections: 0
NOTICE:  banner_dismissals: 0
NOTICE:  budget_approve_requests: 0
NOTICE:  budget_baseline: 0
NOTICE:  budget_category_sides: 0
NOTICE:  budget_drobne_members: 0
NOTICE:  budget_item_payments: 0
NOTICE:  budget_item_refunds: 0
NOTICE:  budget_items: 0
NOTICE:  budget_line_months: 0
NOTICE:  budget_lines: 0
NOTICE:  budget_one_offs: 0
NOTICE:  budget_pins: 0
NOTICE:  budget_plans: 0
NOTICE:  categories: 0
NOTICE:  closed_months: 0
NOTICE:  connection_accesses: 0
NOTICE:  household_members: 0
NOTICE:  manual_balances: 0
NOTICE:  manual_items: 3
NOTICE:  member_profiles: 0
NOTICE:  member_seen: 0
NOTICE:  merchant_categories: 0
NOTICE:  merchant_settings: 0
NOTICE:  pairing_settings: 1
NOTICE:  raw_payloads: 0
NOTICE:  split_save_requests: 0
NOTICE:  sync_runs: 0
NOTICE:  transaction_cleared: 0
NOTICE:  transaction_comments: 0
NOTICE:  transaction_pair_breaks: 0
NOTICE:  transaction_pair_members: 0
NOTICE:  transaction_pairs: 0
NOTICE:  transaction_split_parts: 0
NOTICE:  transactions: 0
DO
auth.users: 0
```

`git diff --check` exited 0. No implementation diff against `4e2b5be`; all verifier changes are under
`tests/budget-b6/`. The round-1 verdict is preserved unchanged.

Does this step meet its criteria? **No.**
