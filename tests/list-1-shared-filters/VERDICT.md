# Package 3, task 1 — independent verification

Implementation: `4e2cc16`; no implementation edits by this verifier.
Scope: transaction-list spec §7 step 1, pure `_shared` rules only. Read `AGENTS.md`, the brief,
transaction-list §4.5/4.7/4.8/8, job 1 §6.5, and the split spec §4.

## Per-criterion verdicts

Every test below is in `tests/list-1-shared-filters/acceptance.test.ts`.
Expected money figures are computed from invented fixture amounts and the spec, not from the implementation.

| Criterion | Verdict | Proving tests |
| --- | --- | --- |
| AC13 | satisfied | `AC13 direction uses DBIT/CRDT, including equal positive and zero amounts`; `AC13 + AC23 split parts inherit direction; every filter ANDs before part amounts` |
| AC14 | satisfied | `AC14 unions two accounts without including a third or cash; empty means all`; four `AC14 one-account set equals legacy single account` cases |
| AC15 | satisfied | `AC15 lower bound 10000 includes equality in either direction and currency`; `AC15 upper and lower ends are inclusive; one-sided bounds and zero work`; `AC15 split range reads whole 15000, not selected 3000` |
| AC16 | satisfied | `AC16 nonblank comments only: null, missing, empty and whitespace are not comments` |
| AC17 (row-selection rules) | satisfied | `AC17 keeps today's uncategorised and own rules, not paired-only rows` asserts explicit expected ids, as well as the existing predicates |
| AC23 | satisfied | `AC23 two categories list each transaction once with selected extra parts only`; `AC23 remainder counts only if selected, alone or with extras`; `AC23 repeated selections cannot double-count; inactive ids still match stored parts` |
| AC25 | satisfied | `AC25 literal #chrzciny searches comments, never hashtag-free merchant/description`; both `AC25 … folds case/diacritics in all three fields` cases |
| AC26 (function contract) | satisfied | `AC26 counts excluded rows but nets expenses, refunds and income only`; three excluded-foreign cases; `AC26 any counted non-PLN is mixed, even zero, cancellation or all-foreign`; `AC26 ignored split keeps one count and its transaction-wide exclusion flag` |
| AC34 (function contract) | satisfied | `AC34 whole day/month equals random page partitions over every matching row`; `AC34 mixed is absorbing across a page partition; counts still add` |
| §8 blank search | satisfied | `§8 blank query is no search, including rows with all searchable fields absent` |
| Legacy caller precondition | satisfied | Four `AC19 precondition: single category … has the previous partIn result` tests; four single-account comparisons; typecheck; existing pure regression suites |
| Pure, dependency-free, `.ts` imports; reuse net rule | satisfied | Source review: only local explicit `.ts` imports; `sums.ts` delegates to `computeTotals`; frozen-input test detects mutation. No new I/O, SQL, UI, route, migration or dependency. |

These verdicts cover this task's pure rules, not later tasks' screens, URL changes or whole-history fetching.
In particular, `toListRow` does not yet populate `comment`, as the brief explicitly defers to task 3.
No browser assertion is needed or added. AC17's screen counter is outside this task.
The `sumOfResult` currency argument is explicitly `PLN` in these acceptance tests; application wiring
of day/month sums and result coverage is task 3, not something claimed proven here.

## Independently re-derived money-risk checks

- Before the implementation commit, `applyFilters` ended with
  `kept.flatMap((row) => partIn(row, categoryId) ?? [])`. I read that version via
  `git show 4e2cc16^:supabase/functions/_shared/transactions/filter.ts`.
  The new single-category tests independently expect remainder 5000, health 3000,
  gifts 7000, or no row, then also compare against `partIn`.
- Split spec §4 forbids an own-transfer remainder and extra categories, and forbids an
  own-transfer-paired transaction from being split. The current save trigger in
  `20261009120000_split_pending_holds.sql:161–184` refuses the pair, own-transfer
  remainder and own-transfer extras separately (SP003/SP004/SP011).
  This is source inspection, not a new database-enforcement test.
- `expandSplit` copies the transaction into each part, changing only amount/category and split
  metadata. Therefore `excludedFromTotals`, `paired`, direction and currency are transaction-wide,
  and all parts of a valid split have the same exclusion flags. `seenBy` spreading the largest
  selected part cannot change net eligibility. The ignored EUR multi-part test proves preservation
  and a non-mixed zero net, with one listed count.
- `computeTotals` excludes `isOutsideTotals` rows before validating currency. A foreign excluded
  row must not disable the net. Own-transfer, ignored and paired reasons are each tested.
- Pending status is not a `NetRow` exclusion; `MonthData.pendingIds` carries presentation metadata
  separately, and `toListRow` does not suppress its money. The pending-hold split fixture nets
  -10000. This does not reverify hold ingestion or reconciliation, which are unchanged.

## Adversarial cases and results

All passed:
- Equal positive DBIT/CRDT amounts and zero amounts; split direction combined with every other filter.
- Two accounts versus an unrelated third and cash; cash alone; empty selection; unknown account.
- Exactly lower, exactly upper, equal bounds, from=0, upper=0, inverted bounds; EUR compares its
  own minor units without conversion; 15000 whole split versus 3000 selected part.
- Missing/null/empty/space-tab-newline-NBSP comments; literal hashtag and folded Polish letters;
  wholly blank query and wholly absent searchable fields; empty input.
- Remainder alone; remainder with extras; extras without remainder; all parts selected; no part
  selected; duplicate category selections; an unknown id; a stored inactive-category id.
- Zero remainder after parts throws, as required by the split spec's strictly positive remainder
  contract (not treated as a valid zero-valued part or a transaction-list defect).
- Excluded/paired rows still count; excluded foreign rows do not make a net mixed; counted zero
  foreign row and cancelling foreign rows do make it mixed; ignored foreign split; pending hold.
- Frozen nested inputs; reproducible random partitions into nine pages, including empty pages,
  checked for the full result, individual months and individual days; absorbing mixed result.

## Mutation checks

A standalone copy of `_shared`, the acceptance test, package metadata and Vitest config was made
under `/private/tmp/finhub-list-1-mutations-hb5yqmm6`. It used the installed dependencies through a
symlink, with no installation. Its baseline passed all 34 tests. Each mutation started from pristine
copied source; the repository implementation was never altered. All 10 mutations were killed by
assertion failures, not import/setup errors. Copied source was restored afterwards.

| Mutation | Failing tests | Principal catcher |
| --- | ---: | --- |
| Debit decided by amount sign | 2 | AC13 equal-positive/zero directions |
| Keep first selected account only | 1 | AC14 account union and cash |
| Lower amount bound exclusive | 3 | AC15 exact lower/zero/equal/split boundaries |
| Whitespace accepted as comment | 1 | AC16 whitespace comment |
| Comment removed from search fields | 5 | AC25 literal hashtag and folded comment |
| Multi-part amount reduced to largest part | 8 | AC23 selected parts = 10000, not 7000 |
| Emit all selected parts as separate rows | 8 | AC23 split once and aggregate amount |
| Excluded rows removed from listed count | 6 | AC26 counts every listed transaction |
| Clear paired flag before netting | 3 | AC26 paired exclusion and excluded foreign pair |
| Replace every currency with target currency | 2 | AC26 counted foreign/zero/cancellation mixed |

### Verbatim mutation-run output

```text
baseline-copy: exit=0, passed=34, failed=0
direction-from-sign: exit=1, passed=32, failed=2
  list-1-shared-filters AC13–AC17 AC13 direction uses DBIT/CRDT, including equal positive and zero amounts
  list-1-shared-filters AC23 split categories and compatibility AC13 + AC23 split parts inherit direction; every filter ANDs before part amounts
only-first-account: exit=1, passed=33, failed=1
  list-1-shared-filters AC13–AC17 AC14 unions two accounts without including a third or cash; empty means all
exclusive-lower-bound: exit=1, passed=31, failed=3
  list-1-shared-filters AC13–AC17 AC15 lower bound 10000 includes equality in either direction and currency
  list-1-shared-filters AC13–AC17 AC15 upper and lower ends are inclusive; one-sided bounds and zero work
  list-1-shared-filters AC13–AC17 AC15 split range reads whole 15000, not selected 3000
whitespace-is-comment: exit=1, passed=33, failed=1
  list-1-shared-filters AC13–AC17 AC16 nonblank comments only: null, missing, empty and whitespace are not comments
comment-not-searched: exit=1, passed=29, failed=5
  list-1-shared-filters AC23 split categories and compatibility AC13 + AC23 split parts inherit direction; every filter ANDs before part amounts
  list-1-shared-filters AC25 search AC25 literal #chrzciny searches comments, never hashtag-free merchant/description
  list-1-shared-filters AC25 search AC25 lodz folds case/diacritics in all three fields
  list-1-shared-filters AC25 search AC25 ŁÓDŹ folds case/diacritics in all three fields
  list-1-shared-filters AC26 and AC34 sums AC34 whole day/month equals random page partitions over every matching row
split-first-part-only: exit=1, passed=26, failed=8
  list-1-shared-filters AC23 split categories and compatibility AC23 two categories list each transaction once with selected extra parts only
  list-1-shared-filters AC23 split categories and compatibility AC23 remainder counts only if selected, alone or with extras
  list-1-shared-filters AC23 split categories and compatibility AC23 repeated selections cannot double-count; inactive ids still match stored parts
  list-1-shared-filters AC23 split categories and compatibility AC13 + AC23 split parts inherit direction; every filter ANDs before part amounts
  list-1-shared-filters AC23 split categories and compatibility pure: deeply frozen rows and selections remain untouched
  list-1-shared-filters AC26 and AC34 sums AC26 ignored split keeps one count and its transaction-wide exclusion flag
  list-1-shared-filters AC26 and AC34 sums pending hold has no separate net exclusion: the same money counts (split amendment §4)
  list-1-shared-filters AC26 and AC34 sums AC34 whole day/month equals random page partitions over every matching row
split-duplicates: exit=1, passed=26, failed=8
  list-1-shared-filters AC23 split categories and compatibility AC23 two categories list each transaction once with selected extra parts only
  list-1-shared-filters AC23 split categories and compatibility AC23 remainder counts only if selected, alone or with extras
  list-1-shared-filters AC23 split categories and compatibility AC23 repeated selections cannot double-count; inactive ids still match stored parts
  list-1-shared-filters AC23 split categories and compatibility AC13 + AC23 split parts inherit direction; every filter ANDs before part amounts
  list-1-shared-filters AC23 split categories and compatibility pure: deeply frozen rows and selections remain untouched
  list-1-shared-filters AC26 and AC34 sums AC26 ignored split keeps one count and its transaction-wide exclusion flag
  list-1-shared-filters AC26 and AC34 sums pending hold has no separate net exclusion: the same money counts (split amendment §4)
  list-1-shared-filters AC26 and AC34 sums AC34 whole day/month equals random page partitions over every matching row
excluded-rows-not-counted: exit=1, passed=28, failed=6
  list-1-shared-filters AC26 and AC34 sums AC26 counts excluded rows but nets expenses, refunds and income only
  list-1-shared-filters AC26 and AC34 sums AC26 excluded non-PLN own never makes a sum mixed
  list-1-shared-filters AC26 and AC34 sums AC26 excluded non-PLN ignored never makes a sum mixed
  list-1-shared-filters AC26 and AC34 sums AC26 excluded non-PLN paired never makes a sum mixed
  list-1-shared-filters AC26 and AC34 sums AC26 ignored split keeps one count and its transaction-wide exclusion flag
  list-1-shared-filters AC26 and AC34 sums AC34 whole day/month equals random page partitions over every matching row
paired-rows-netted: exit=1, passed=31, failed=3
  list-1-shared-filters AC26 and AC34 sums AC26 counts excluded rows but nets expenses, refunds and income only
  list-1-shared-filters AC26 and AC34 sums AC26 excluded non-PLN paired never makes a sum mixed
  list-1-shared-filters AC26 and AC34 sums AC34 mixed is absorbing across a page partition; counts still add
foreign-currency-hidden: exit=1, passed=32, failed=2
  list-1-shared-filters AC26 and AC34 sums AC26 any counted non-PLN is mixed, even zero, cancellation or all-foreign
  list-1-shared-filters AC26 and AC34 sums AC34 mixed is absorbing across a page partition; counts still add
Mutation copy: /private/tmp/finhub-list-1-mutations-hb5yqmm6
```

## Commands and verbatim output

The first `npm test` attempt was refused by the sandbox's Docker socket permissions, before tests
ran. Re-running with approved local-stack access succeeded. The pretest environment was already
ready: it emitted no bootstrap/restart message and did not rewrite credentials.

### Initial sandbox refusal (`npm test`, exit 1)

```text
> finhub@0.1.0 pretest
> node scripts/test-env/index.ts

permission denied while trying to connect to the docker API at unix:///Users/owner/.orbstack/run/docker.sock
test-env: Docker (OrbStack) does not appear to be running. Start it, then run `npm test` again.
```

### `npm test -- list-1-shared-filters` (exit 0)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run list-1-shared-filters


 RUN  v4.1.11 /path/to/finhub


 Test Files  1 passed (1)
      Tests  34 passed (34)
   Start at  21:42:10
   Duration  91ms (transform 22ms, setup 0ms, import 29ms, tests 6ms, environment 0ms)

```

### `npx vitest run tests/list-1-shared-filters/acceptance.test.ts --reporter=verbose` (exit 0)

```text

 RUN  v4.1.11 /path/to/finhub

 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC13–AC17 > AC13 direction uses DBIT/CRDT, including equal positive and zero amounts 1ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC13–AC17 > AC14 unions two accounts without including a third or cash; empty means all 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC13–AC17 > AC14 one-account set equals legacy single account account-a 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC13–AC17 > AC14 one-account set equals legacy single account account-b 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC13–AC17 > AC14 one-account set equals legacy single account gotowka 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC13–AC17 > AC14 one-account set equals legacy single account missing 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC13–AC17 > AC15 lower bound 10000 includes equality in either direction and currency 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC13–AC17 > AC15 upper and lower ends are inclusive; one-sided bounds and zero work 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC13–AC17 > AC15 split range reads whole 15000, not selected 3000 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC13–AC17 > AC16 nonblank comments only: null, missing, empty and whitespace are not comments 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC13–AC17 > AC17 keeps today's uncategorised and own rules, not paired-only rows 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC23 split categories and compatibility > AC23 two categories list each transaction once with selected extra parts only 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC23 split categories and compatibility > AC23 remainder counts only if selected, alone or with extras 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC23 split categories and compatibility > AC23 repeated selections cannot double-count; inactive ids still match stored parts 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC23 split categories and compatibility > AC19 precondition: single category food has the previous partIn result 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC23 split categories and compatibility > AC19 precondition: single category health has the previous partIn result 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC23 split categories and compatibility > AC19 precondition: single category gifts has the previous partIn result 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC23 split categories and compatibility > AC19 precondition: single category missing has the previous partIn result 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC23 split categories and compatibility > AC13 + AC23 split parts inherit direction; every filter ANDs before part amounts 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC23 split categories and compatibility > invalid zero remainder is refused, not silently totalled (split spec §4) 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC23 split categories and compatibility > pure: deeply frozen rows and selections remain untouched 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC25 search > AC25 literal #chrzciny searches comments, never hashtag-free merchant/description 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC25 search > AC25 lodz folds case/diacritics in all three fields 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC25 search > AC25 ŁÓDŹ folds case/diacritics in all three fields 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC25 search > §8 blank query is no search, including rows with all searchable fields absent 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC26 and AC34 sums > AC26 counts excluded rows but nets expenses, refunds and income only 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC26 and AC34 sums > AC26 excluded non-PLN own never makes a sum mixed 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC26 and AC34 sums > AC26 excluded non-PLN ignored never makes a sum mixed 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC26 and AC34 sums > AC26 excluded non-PLN paired never makes a sum mixed 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC26 and AC34 sums > AC26 any counted non-PLN is mixed, even zero, cancellation or all-foreign 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC26 and AC34 sums > AC26 ignored split keeps one count and its transaction-wide exclusion flag 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC26 and AC34 sums > pending hold has no separate net exclusion: the same money counts (split amendment §4) 0ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC26 and AC34 sums > AC34 whole day/month equals random page partitions over every matching row 1ms
 ✓ tests/list-1-shared-filters/acceptance.test.ts > list-1-shared-filters AC26 and AC34 sums > AC34 mixed is absorbing across a page partition; counts still add 0ms

 Test Files  1 passed (1)
      Tests  34 passed (34)
   Start at  21:41:07
   Duration  122ms (transform 25ms, setup 0ms, import 32ms, tests 6ms, environment 0ms)

```

### `npm test` (approved local-stack access, exit 0)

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

 Test Files  164 passed (164)
      Tests  2439 passed | 1 skipped (2440)
   Start at  21:39:36
   Duration  142.08s (transform 797ms, setup 0ms, import 3.01s, tests 128.89s, environment 6ms)

```

### `npm run typecheck` (exit 0)

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

### `npm run lint` (exit 0, one pre-existing warning)

```text

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)

```

### Existing pure regression suites (exit 0)

Command:
`npx vitest run tests/list-1-shared-filters tests/transakcje-rules.test.ts tests/transakcje-category-view.test.ts tests/transakcje-mixed-currency.test.ts tests/cash/filter.test.ts tests/split-s2/figures.test.ts tests/split-s2/plain-baseline.test.ts tests/month/net-regression.test.ts`

```text
 RUN  v4.1.11 /path/to/finhub

 Test Files  8 passed (8)
      Tests  81 passed (81)
   Start at  21:40:38
   Duration  906ms (transform 76ms, setup 0ms, import 148ms, tests 290ms, environment 0ms)
```

The first typecheck of my new tests caught four unchecked-array-index errors; those test typing
errors were fixed without changing assertions. A lint warning for an unused test parameter was
also removed. The passing typecheck/lint output above is the subsequent run. No failing acceptance
test was weakened or deleted.

## Unrequested work / limitations / cleanup

- Unrequested implementation work: none. `4e2cc16` changes only `filter.ts` and adds `sums.ts`.
- The existing lint warning is `tests/split-s2/figures.test.ts:156` (`_raw`), unrelated to this task.
- Full suite: one existing skipped test; all 34 added acceptance tests ran and passed.
- These new tests have no database or network I/O, so they create no database state to restore.
  The existing full suite was run against the local stack with its existing cleanup mechanisms;
  I did not separately snapshot the full database before/after it and do not claim such an audit.
- No production or real bank API was used; no forbidden real-data/credential/archive path was read.
  Fixtures are invented. No dependency was added. The repository implementation stayed unchanged.
- Files added by the verifier: `tests/list-1-shared-filters/acceptance.test.ts` and this report.

Does this step meet its criteria: yes.
