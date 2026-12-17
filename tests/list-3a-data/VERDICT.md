# #106 — Package 3, task 3a: verification

Implementation reviewed: `8c2fae2`. Only files under `tests/` were changed. No implementation repair,
new dependency, production access, bank access or forbidden data/credential path. No other agent ran.

Final validation: **2542 passed, 2 failed, 1 pre-existing skipped** in the full Vitest suite;
focused suite **31 passed, 2 failed**. Typecheck and lint exit 0 (one existing lint warning).
The corrected existing e2e passes; all eleven deliberate mutants are caught. Final local reset succeeds.

## Findings

1. **Wrong search totals after the category-map read reaches PostgREST's 1000-row cap.**
   `src/lib/transakcje/data.ts:133` reads categories once, without windows or a count guard;
   `:197` consequently treats an absent own-transfer category as an ordinary category.
   The new test creates 1001 invented own-transfer categories and one 100-grosz transaction per
   category. N correctly equals 1001, but the total and August net are **−100 instead of 0**.
   This is the existing `loadChoices` read reused by the new summary, not a mutation. It violates
   AC26 and the sums in AC24/AC34, and the brief's explicit requirement to retain the categories map.
   The criterion specifies no category-count limit.
2. **Folding is not ctype-independent as promised.**
   `supabase/migrations/20261014100000_list_search.sql:55` uses collation-sensitive `lower`.
   Unaccenting first does not make ASCII `I` immune: under Turkish ICU, `BIEDRONKA ŻÓŁW` folds to
   `bıedronka zolw`, while JavaScript folds to `biedronka zolw`.
   This is a portability failure of the design's guarantee; **not** a claim that production uses
   Turkish locale. The entire Polish/NFD/whitespace corpus agrees in the current local en-US locale.
   Production's locale remains unconfirmed. The failing test changes only the call's collation,
   not database configuration or stored tables.
3. **Production/preview 1.0 s threshold remains unverified here.** The brief assigns the navigation
   measurement to /cto, and prohibits this verifier from touching production. Local SQL timings are
   not navigation timings and cannot prove that threshold. The 230–300 ms auth, 350–650 ms monthly
   request and ten-month production measurements were not independently reproducible under this
   local-only contract; they are not accepted as verifier evidence.

Both independently failing tests are retained unchanged. Neither failure was repaired or waived.

## Verdict table

All paths below are under `tests/list-3a-data/` unless stated otherwise. Test names are exact.
A failing sum component makes the whole criterion **not satisfied**, despite its passing normal cases.

| Criterion | Verdict | Test file and name | Mutation proving sensitivity |
|---|---|---|---|
| AC1 (data) | satisfied | `stream.test.ts` — `AC1: opening and po walk every visible row once across months; August opens at its last day` | `keyset`: remove SQL edge predicate; rows repeat and the expected next slice fails |
| AC2 (data) | satisfied | `stream.test.ts` — `AC2: przed takes the nearest 50, handles tied dates, and walks to the true top` | `newer-farthest`: keep last instead of first 50 newer candidates; exact nearest-page assertion fails |
| AC24 (server data) | **not satisfied** | `stream.test.ts` — `AC24/AC25: merchant, description and comment search across months, Polish folds, hashtag literal` passes; `AC26: every own-transfer category is resolved beyond the 1000-row categories read cap` fails the total and month sums | `comment` loses the comment hit; `summary-cap` fails all-match summary. Category-map failure is on the unmodified implementation |
| AC25 | satisfied | `stream.test.ts` — `AC24/AC25: merchant, description and comment search across months, Polish folds, hashtag literal` | `comment`: clear embedded comment before filtering; hashtag hit disappears |
| AC26 | **not satisfied** | `stream.test.ts` — `AC26: split counts once, selected parts sum, paired/excluded/own transfers count but contribute zero; non-PLN mixed` and `AC26/AC34: >1000 matches, summary and both page day nets cover the entire day` pass; `AC26: every own-transfer category is resolved beyond the 1000-row categories read cap` fails `netMinor: 0`, received `-100` | `summary-cap`: count/sum truncated at 1000; passing 1105-match test fails. Independent category-map regression already fails without mutation |
| AC31 (server data) | satisfied | `stream.test.ts` — `AC31/AC33: both konto values survive page 2 and all uncategorised; supplied months open bulk and pick/undo succeeds` | `uncategorised-page-only`: limit selection to 50; ids/months assertion fails |
| AC33 | satisfied | `stream.test.ts` — `AC31/AC33: both konto values survive page 2 and all uncategorised; supplied months open bulk and pick/undo succeeds` | `account-first`: discard second account; page 2 and selection assertions fail |
| AC34 | **not satisfied** | `stream.test.ts` — `AC26/AC34: >1000 matches, summary and both page day nets cover the entire day` proves the two day nets agree; `AC26: every own-transfer category is resolved beyond the 1000-row categories read cap` fails August's month net | `day-page-only`: day net computed from 50 instead of 1105 rows; day-net assertion fails. Month-net regression already fails without mutation |
| Security (K3) | satisfied | `search-db.test.ts` — `security: inventory pg_proc, grants and pg_policies; invoker, fixed path, fold permissions for writers`; `security: anon refused, outsider and aal1 see nothing including comment hits; aal2 member sees rows` | `definer`: metadata assertion and outsider/aal1 row count fail |
| Folding parity | **not satisfied** | `search-db.test.ts` — `folding parity: all Polish letters, mixed case, JS whitespace, NFD, digits and punctuation never lose JS matches` passes locally; `folding parity is ctype-independent for ordinary Polish merchant text, including ASCII I` fails | `fold-no-unaccent` breaks the passing corpus. The ctype failure is already present without mutation |
| Migration | satisfied locally | `search-db.test.ts` — `migration: extensions in extensions, GIN index inventory and EXPLAIN reaches all three bitmap scans`; actual `npm run db:reset` replay | `extension-missing`: drop pg_trgm in a rolled-back transaction; extension/index assertion fails |
| Indexed write paths | satisfied locally | `stream.test.ts` — `indexed write paths: service insertion, cash add/edit, comment insert/update/delete, pick/undo remain searchable`; `write-paths.test.ts` — `indexed owner import writes and member Sosna upload succeed and are searchable`; `owner definer writes: split save, automatic pairing and hold carry succeed after search indexes` | `fold-service-revoked`: writer-permission inventory assertion fails |
| Production/preview first page ≤1.0 s | **not testable in this verifier's permitted environment** | Production is forbidden; preview navigation measurement is expressly /cto's follow-up. No substitute local timing assertion | Not applicable |

AC2's viewport/no-jump half, loaded-client range refresh and forwarding `months` remain task 3b;
month headings and visible search sums remain tasks 4/5. They are not claimed verified here.

## Adversarial coverage

- 128 and 155 rows across months; tied-date UUID boundaries both ways; every row exactly once;
  nearest 50 above a cursor; actual terminal null cursors; August opening and Warsaw midnight.
- 1105 matching rows: windowed total, month net, two identical whole-day nets, inclusive 1105-row range,
  and 1105 uncategorised ids. More than 1000 rejected own-transfer rows still allow a full page of
  uncategorised rows further down; pending included, expired hold excluded.
- Direct **PostgREST AND** check: search RPC + visibility OR + bank/cash OR + both range-edge ORs,
  with `od=100` in the same address. It keeps precisely the two boundary bank rows and the cash row,
  excludes the wrong account, outside dates, expired hold and 99.99-zł row. `Server-Timing` is only
  `total;dur=<ms>`.
- `%`, `_`, `\` literal; empty/whitespace RPC query returns nothing; merchant/description spanning
  term does not match. All Polish letters both cases, mixed case, digits, hash, every JS whitespace
  family, NBSP/narrow NBSP and NFD match locally. Turkish-ICU ASCII `I`: **fails**.
- Comment-only hashtag match, comments in all non-chronological month sorts; paired/excluded/own
  transfer rows counted once but excluded from nets; split once and selected-part amount; counted
  EUR produces `—`; month-only search excludes other months.
- Closed changed-only and gaps-only modes: pages, range, day net, summary and selection all intersect
  the same id set. Open changed-only stays a stream. Invalid `miesiac` uses Warsaw today.
- Missing/multiple/duplicate cursor forms, impossible February date, uppercase UUID and filter
  injection return 400 before a database client is available. Handler guards return 401/403.
- Both account values reach page 2 and the uncategorised route; 110 ids with exact month set open
  the bulk route (200), pick succeeds, DB categories are checked and undo restores them.
  2001 ids are returned completely; bulk rejects oversize with 400, not a partial write.
- Category map with 1001 categories: **fails**, net includes an own transfer as expenditure.

## Implementer choices and scope

- Revoking search RPC from service_role: accepted. Inventory confirms authenticated-only application
  execution; sync's service-role writes still succeed. No application caller requires service-role search.
- Multiple `.or()` predicates: accepted, proven by the direct combined RPC/range/account/visibility test.
- Whole-`miesiac` state merged with opening page state: accepted on source review (`page.tsx`);
  page `state` key coverage is tested. Actual refresh/viewport/client reconciliation is **not**
  claimed tested here; it belongs to 3b.
- Filling comments in `toListRow` for category and amount sorts: accepted and directly tested.
- Invalid month opening on today: accepted and tested with fixed Warsaw midnight.
- The brief's cash “RPC” label is stale: `cash.ts` actually uses authenticated PostgREST insert/update.
  Those real add/edit paths were exercised; no fictitious RPC was used as evidence.
- No unrequested implementation work found in the ten-file commit. No changes to `.claude/`,
  `scripts/`, sync, auth, configuration, package metadata or application implementation by this verifier.
- Existing e2e changed **only** `tests/e2e/transakcje.spec.ts:67`,
  `AC8–AC14: bounded month, resolved dates, search, filters, uncategorised count and nets`:
  its nine bounded-month URLs now explicitly include `zakres=miesiac`, per §4.3. Every assertion remains.
  It passed alone against the local production build. The complete e2e suite was not rerun.

## Independently re-derived measurements

- Local: PostgreSQL 17.6, ICU provider `i`, locale `en-US`, collate/ctype `en_US.UTF-8`;
  unaccent 1.1 and pg_trgm 1.6, both installed in `extensions`. Catalogue output is below.
- New synthetic indexed-LIKE run (3000/30000 generated rows plus one fixture): **5.472 / 2.009 ms**,
  20/200 matches. Earlier independent runs: 6.010 / 2.008 and 5.899 / 1.799 ms. The smaller-case result is **outside**
  /cto's claimed 0.3–3.9 ms envelope; workload/cache conditions are not identical or preserved, so
  this is not a re-measurement of his exact benchmark and is not evidence of production latency.
- EXPLAIN of the actual stored SQL function body, with seqscan disabled and 3000 synthetic rows,
  has a Bitmap Index Scan on **each** mandated trigram index. The fixed function search_path prevents
  inlining; explaining `select ... from search_transactions` alone shows only Function Scan, so the
  stored body (from `pg_proc.prosrc`, not a handwritten replacement) was explained.
- Production locale, extension placement and browser measurements: not checked; owner preflight and
  /cto's preview/navigation check remain necessary.

## Mutation evidence and controls

`python3 tests/list-3a-data/mutate.py` creates an implementation copy under
`/private/tmp/list-3a-copy`, never copies function `.env`, and leaves repository implementation untouched.
SQL mutant definitions are outside-repository files applied only inside rolled-back transactions.
Two controls must pass before the eleven mutants run. The two known independent regressions are excluded
**only from mutation controls/runs**, never from normal targeted/full verification, so an existing red
cannot count as a mutation kill. All eleven mutants were caught. Full mutation command output follows.

## Test-harness corrections

The first runs exposed verifier-harness mistakes, not implementation findings: un-folded input passed
into `matchesSearch` (its argument is already folded), wrong pair RPC argument names, `prior` instead
of `undo`, missing pairing-window fixture, plain space instead of the UI's NBSP thousands separator,
and EXPLAIN of a non-inlined function wrapper/tiny-table planner choice. These were corrected to the
actual function signatures and existing formatting contract. No failing requirement assertion was
weakened/deleted. The 1001-category and locale failures remain.

## Database cleanup

SQL fixtures and SQL mutations always roll back. Committed loader fixtures use `snapshotPublic` and
restore after each test; invented auth users are explicitly deleted. Shared pairing settings are
restored; private hold-carry settings change only in rolled-back tests. The e2e runner performs its own
local reset. A final full local migration replay and empty-transaction/connection/comment/log check
are recorded below; no invented household rows were intentionally retained.

## Verbatim command evidence

### Focused suite: retained failures

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/list-3a-data/search-db.test.ts > folding parity is ctype-independent for ordinary Polish merchant text, including ASCII I
AssertionError: SQL fold under Turkish ICU for BIEDRONKA ŻÓŁW: expected 'bıedronka zolw' to be 'biedronka zolw' // Object.is equality

Expected: "biedronka zolw"
Received: "bıedronka zolw"

 ❯ tests/list-3a-data/search-db.test.ts:95:66
     93|   for(const text of ['BIEDRONKA ŻÓŁW','INTERNET ŁÓDŹ','ąćęłńóśźż ĄĆĘŁŃ…
     94|     const [row]=await tx`select public.fold_for_search(${text} collate…
     95|     expect(row!.folded,`SQL fold under Turkish ICU for ${text}`).toBe(…
       |                                                                  ^
     96|   }
     97| }));
 ❯ tests/list-3a-data/search-db.test.ts:14:38
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ run tests/list-3a-data/search-db.test.ts:11:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/list-3a-data/stream.test.ts > AC26: every own-transfer category is resolved beyond the 1000-row categories read cap
AssertionError: expected { total: { count: 1001, …(2) }, …(1) } to match object { total: { count: 1001, …(1) }, …(1) }
(3 matching properties omitted from actual)

- Expected
+ Received

  {
    "months": {
      "2026-08": {
        "count": 1001,
        "net": {
-         "netMinor": 0,
+         "netMinor": -100,
        },
      },
    },
    "total": {
      "count": 1001,
      "net": {
        "kind": "net",
-       "netMinor": 0,
+       "netMinor": -100,
      },
    },
  }

 ❯ tests/list-3a-data/stream.test.ts:221:74


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  2 failed | 1 passed (3)
      Tests  2 failed | 31 passed (33)
   Start at  13:00:50
   Duration  7.76s (transform 129ms, setup 0ms, import 215ms, tests 7.33s, environment 0ms)
```

### Mutation command output

```text
control stream.test.ts exit 0
control search-db.test.ts exit 0
keyset exit 1
⎯⎯⎯⎯⎯⎯ Failed Tests 10 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/list-3a-data/stream.test.ts > AC1: opening and po walk every visible row once across months; August opens at its last day
 FAIL  tests/list-3a-data/stream.test.ts > AC2: przed takes the nearest 50, handles tied dates, and walks to the true top
 FAIL  tests/list-3a-data/stream.test.ts > AC26/AC34: >1000 matches, summary and both page day nets cover the entire day
 FAIL  tests/list-3a-data/stream.test.ts > AC31/AC33: both konto values survive page 2 and all uncategorised; supplied months open bulk and pick/undo succeeds
 FAIL  tests/list-3a-data/stream.test.ts > SQL superset: fill pages after >1000 rejected rows, visibility preserved
 FAIL  tests/list-3a-data/stream.test.ts > one-month mode bounds pages, range, summary and uncategorised
 FAIL  tests/list-3a-data/stream.test.ts > multiple PostgREST or predicates AND: RPC visibility + cash/accounts + both inclusive range edges + od amount
 FAIL  tests/list-3a-data/stream.test.ts > one-month closed changed filter intersects every read, day net and summary
 FAIL  tests/list-3a-data/stream.test.ts > one-month gaps filter intersects pages, range, uncategorised, day nets and search summary
 FAIL  tests/list-3a-data/stream.test.ts > uncategorised over MAX_IDS is complete; bulk refuses oversize instead of silently applying a subset
      Tests  10 failed | 13 passed | 1 skipped (24)
newer-farthest exit 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/list-3a-data/stream.test.ts > AC2: przed takes the nearest 50, handles tied dates, and walks to the true top
      Tests  1 failed | 22 passed | 1 skipped (24)
comment exit 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/list-3a-data/stream.test.ts > AC24/AC25: merchant, description and comment search across months, Polish folds, hashtag literal
 FAIL  tests/list-3a-data/stream.test.ts > indexed write paths: service insertion, cash add/edit, comment insert/update/delete, pick/undo remain searchable
 FAIL  tests/list-3a-data/stream.test.ts > non-chronological month sorts match comments too and remain bounded to that month
      Tests  3 failed | 20 passed | 1 skipped (24)
summary-cap exit 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/list-3a-data/stream.test.ts > AC26/AC34: >1000 matches, summary and both page day nets cover the entire day
      Tests  1 failed | 22 passed | 1 skipped (24)
uncategorised-page-only exit 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 6 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/list-3a-data/stream.test.ts > AC26/AC34: >1000 matches, summary and both page day nets cover the entire day
 FAIL  tests/list-3a-data/stream.test.ts > AC31/AC33: both konto values survive page 2 and all uncategorised; supplied months open bulk and pick/undo succeeds
 FAIL  tests/list-3a-data/stream.test.ts > one-month mode bounds pages, range, summary and uncategorised
 FAIL  tests/list-3a-data/stream.test.ts > one-month closed changed filter intersects every read, day net and summary
 FAIL  tests/list-3a-data/stream.test.ts > one-month gaps filter intersects pages, range, uncategorised, day nets and search summary
 FAIL  tests/list-3a-data/stream.test.ts > uncategorised over MAX_IDS is complete; bulk refuses oversize instead of silently applying a subset
      Tests  6 failed | 17 passed | 1 skipped (24)
account-first exit 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/list-3a-data/stream.test.ts > AC31/AC33: both konto values survive page 2 and all uncategorised; supplied months open bulk and pick/undo succeeds
 FAIL  tests/list-3a-data/stream.test.ts > multiple PostgREST or predicates AND: RPC visibility + cash/accounts + both inclusive range edges + od amount
      Tests  2 failed | 21 passed | 1 skipped (24)
day-page-only exit 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/list-3a-data/stream.test.ts > AC26/AC34: >1000 matches, summary and both page day nets cover the entire day
 FAIL  tests/list-3a-data/stream.test.ts > one-month closed changed filter intersects every read, day net and summary
 FAIL  tests/list-3a-data/stream.test.ts > one-month gaps filter intersects pages, range, uncategorised, day nets and search summary
      Tests  3 failed | 20 passed | 1 skipped (24)
definer exit 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/list-3a-data/search-db.test.ts > security: inventory pg_proc, grants and pg_policies; invoker, fixed path, fold permissions for writers
 FAIL  tests/list-3a-data/search-db.test.ts > security: anon refused, outsider and aal1 see nothing including comment hits; aal2 member sees rows
      Tests  2 failed | 2 passed | 3 skipped (7)
fold-no-unaccent exit 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/list-3a-data/search-db.test.ts > folding parity: all Polish letters, mixed case, JS whitespace, NFD, digits and punctuation never lose JS matches
 FAIL  tests/list-3a-data/search-db.test.ts > migration: extensions in extensions, GIN index inventory and EXPLAIN reaches all three bitmap scans
      Tests  2 failed | 2 passed | 3 skipped (7)
extension-missing exit 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/list-3a-data/search-db.test.ts > migration: extensions in extensions, GIN index inventory and EXPLAIN reaches all three bitmap scans
      Tests  1 failed | 3 passed | 3 skipped (7)
fold-service-revoked exit 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/list-3a-data/search-db.test.ts > security: inventory pg_proc, grants and pg_policies; invoker, fixed path, fold permissions for writers
      Tests  1 failed | 3 passed | 3 skipped (7)
```

### Catalogue measurement

```text
 extname  | extversion |  nspname   
----------+------------+------------
 pg_trgm  | 1.6        | extensions
 unaccent | 1.1        | extensions
(2 rows)

 datname  | datlocprovider | datcollate  |  datctype   | locale 
----------+----------------+-------------+-------------+--------
 postgres | i              | en_US.UTF-8 | en_US.UTF-8 | en-US
(1 row)
```

### Function/grant and RLS inventory

```text
Function inventory: [{"proname":"fold_for_search","prosecdef":false,"provolatile":"i","proparallel":"s","proconfig":["search_path=\"\""],"proacl":"{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}"},{"proname":"search_transactions","prosecdef":false,"provolatile":"s","proparallel":"u","proconfig":["search_path=\"\""],"proacl":"{postgres=X/postgres,authenticated=X/postgres}"}]
RLS inventory: [{"tablename":"transaction_comments","policyname":"transaction_comments_delete","roles":["authenticated"],"cmd":"DELETE","qual":"is_household_member()","with_check":null},{"tablename":"transaction_comments","policyname":"transaction_comments_insert","roles":["authenticated"],"cmd":"INSERT","qual":null,"with_check":"is_household_member()"},{"tablename":"transaction_comments","policyname":"transaction_comments_select","roles":["authenticated"],"cmd":"SELECT","qual":"is_household_member()","with_check":null},{"tablename":"transaction_comments","policyname":"transaction_comments_update","roles":["authenticated"],"cmd":"UPDATE","qual":"is_household_member()","with_check":"is_household_member()"},{"tablename":"transactions","policyname":"transactions_delete","roles":["authenticated"],"cmd":"DELETE","qual":"is_household_member()","with_check":null},{"tablename":"transactions","policyname":"transactions_insert","roles":["authenticated"],"cmd":"INSERT","qual":null,"with_check":"is_household_member()"},{"tablename":"transactions","policyname":"transactions_select","roles":["authenticated"],"cmd":"SELECT","qual":"is_household_member()","with_check":null},{"tablename":"transactions","policyname":"transactions_update","roles":["authenticated"],"cmd":"UPDATE","qual":"is_household_member()","with_check":"is_household_member()"}]
```

### EXPLAIN: actual stored body

```text
Nested Loop
  CTE search
    ->  Result
  ->  Unique
        ->  Sort
              Sort Key: m.id
              ->  Append
                    ->  Bitmap Heap Scan on transactions m
                          Recheck Cond: (fold_for_search(merchant_display) ~~ (InitPlan 2).col1)
                          InitPlan 2
                            ->  CTE Scan on search s
                          ->  Bitmap Index Scan on transactions_merchant_search_idx
                                Index Cond: (fold_for_search(merchant_display) ~~ (InitPlan 2).col1)
                    ->  Bitmap Heap Scan on transactions d
                          Recheck Cond: (fold_for_search(description_raw) ~~ (InitPlan 3).col1)
                          InitPlan 3
                            ->  CTE Scan on search s_1
                          ->  Bitmap Index Scan on transactions_description_search_idx
                                Index Cond: (fold_for_search(description_raw) ~~ (InitPlan 3).col1)
                    ->  Bitmap Heap Scan on transaction_comments c
                          Recheck Cond: (fold_for_search(body) ~~ (InitPlan 4).col1)
                          InitPlan 4
                            ->  CTE Scan on search s_2
                          ->  Bitmap Index Scan on transaction_comments_body_search_idx
                                Index Cond: (fold_for_search(body) ~~ (InitPlan 4).col1)
  ->  Index Scan using transactions_pkey on transactions t
        Index Cond: (id = m.id)
```

### npm run typecheck

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

### npm run lint

```text

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)
```

### npm test (final full suite tail)

```text
> finhub@0.1.0 test
> vitest run


 RUN  v4.1.11 /path/to/finhub

 ❯ tests/list-3a-data/stream.test.ts (24 tests | 1 failed) 4402ms
   × AC26: every own-transfer category is resolved beyond the 1000-row categories read cap 226ms
 ❯ tests/list-3a-data/search-db.test.ts (7 tests | 1 failed) 1506ms
   × folding parity is ctype-independent for ordinary Polish merchant text, including ASCII I 15ms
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

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/list-3a-data/search-db.test.ts > folding parity is ctype-independent for ordinary Polish merchant text, including ASCII I
AssertionError: SQL fold under Turkish ICU for BIEDRONKA ŻÓŁW: expected 'bıedronka zolw' to be 'biedronka zolw' // Object.is equality

Expected: "biedronka zolw"
Received: "bıedronka zolw"

 ❯ tests/list-3a-data/search-db.test.ts:95:66
     93|   for(const text of ['BIEDRONKA ŻÓŁW','INTERNET ŁÓDŹ','ąćęłńóśźż ĄĆĘŁŃ…
     94|     const [row]=await tx`select public.fold_for_search(${text} collate…
     95|     expect(row!.folded,`SQL fold under Turkish ICU for ${text}`).toBe(…
       |                                                                  ^
     96|   }
     97| }));
 ❯ tests/list-3a-data/search-db.test.ts:14:38
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ run tests/list-3a-data/search-db.test.ts:11:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/list-3a-data/stream.test.ts > AC26: every own-transfer category is resolved beyond the 1000-row categories read cap
AssertionError: expected { total: { count: 1001, …(2) }, …(1) } to match object { total: { count: 1001, …(1) }, …(1) }
(3 matching properties omitted from actual)

- Expected
+ Received

  {
    "months": {
      "2026-08": {
        "count": 1001,
        "net": {
-         "netMinor": 0,
+         "netMinor": -100,
        },
      },
    },
    "total": {
      "count": 1001,
      "net": {
        "kind": "net",
-       "netMinor": 0,
+       "netMinor": -100,
      },
    },
  }

 ❯ tests/list-3a-data/stream.test.ts:221:74


⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  2 failed | 181 passed (183)
      Tests  2 failed | 2542 passed | 1 skipped (2545)
   Start at  13:02:41
   Duration  169.19s (transform 846ms, setup 0ms, import 3.47s, tests 154.18s, environment 7ms)
```

### Existing corrected e2e

```text
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)

Running 1 test using 1 worker

(node:24788) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  1 [webkit-iphone] › tests/e2e/transakcje.spec.ts:67:1 › AC8–AC14: bounded month, resolved dates, search, filters, uncategorised count and nets (2.6s)

  1 passed (36.1s)
```

### npm run db:reset (final replay tail)

```text
Applying migration 20261002110000_job2_cleared_on_transaction_update.sql...
Applying migration 20261002120000_job2_transaction_comments.sql...
Applying migration 20261002130000_job2_set_excluded.sql...
Applying migration 20261002140000_job2_set_excluded_noop.sql...
Applying migration 20261003100000_job3_banner_dismissals.sql...
Applying migration 20261003110000_job4_categories.sql...
Applying migration 20261003120000_job4_merchant_rpcs.sql...
Applying migration 20261003130000_job5_carries.sql...
Applying migration 20261003140000_job5_job2_carries.sql...
Applying migration 20261003150000_accounts_identification_hash.sql...
Applying migration 20261003160000_deactivate_category_explicit_forget.sql...
Applying migration 20261004100000_soft_month_close.sql...
Applying migration 20261004120000_manual_balances.sql...
Applying migration 20261004140000_sosna_uploads.sql...
Applying migration 20261004160000_own_transfer_pairs.sql...
Applying migration 20261004180000_counterparty_backfill.sql...
Applying migration 20261004200000_member_races.sql...
Applying migration 20261005100000_link_and_break_own_transfer_pairs.sql...
Applying migration 20261009100000_split_transactions.sql...
Applying migration 20261009110000_split_owner_write.sql...
Applying migration 20261009120000_split_pending_holds.sql...
Applying migration 20261014100000_list_search.sql...
Restarting containers...
Finished supabase db reset on branch main.
{"target":"local","version":"","message":"Reset local database."}
```

The full suite's one existing skipped test is `tests/categories/sprzedawcy-owner-calls-ac17-ac18.test.ts` — `an always-ask row with no recorded author is not import-origin and must not read 'z importu'`. No verifier test is skipped in ordinary runs.

### Final local cleanup check

```text
 transactions | connections | comments | activity_log | memberships 
--------------+-------------+----------+--------------+-------------
            0 |           0 |        0 |            0 |           0
(1 row)
```

Does this step meet its criteria? **No.**
