# #159 Iskra-4 — verifier report

Verified 2026-10-25 against implementation `a2d00c1` (merged `434076b`). Only `tests/` changed.
Read AGENTS.md, Iskra AC9/AC4 and Sosna AC35–AC38 / §4.5–4.6. Expectations come from the amended
whole-window inequality, not the implementation. No dependency added; no production access or bank API calls.

## Verdicts

| Criterion / required regression | Verdict | Tests proving it |
|---|---|---|
| Iskra AC9 / amended Sosna AC35: both inclusive bounds, every covered account kind | **Satisfied** | `gaps.test.ts`, `Iskra-4 AC9: synced current / synced card / uploaded savings`: `lower equality`, `lower bound one day too late`, `lower bound one day earlier`, `upper equality`, `upper bound one day short`, `upper bound one day later`, `row covered but both margins missing`; `readers.test.ts`, `Iskra-4 AC9 real current / card / upload coverage`: both tests |
| AC9: new Iskra history begins at D; rows before D + window must wait | **Satisfied** | `gaps.test.ts`: `new history D: every row before D + window waits, equality qualifies` for all three kinds; real-reader lower-bound test starts with equality and advances history one day, turning the gap off |
| AC9: Miesiąc checklist, linked gaps list and notify-checks (f) use the same rule | **Satisfied** | `readers.test.ts`: `lower equality is a gap; one day later waits — checklist, linked list and notify (f) agree` for current/card/upload. Asserts actual title, tick, URL, `loadMonth(..., {gapsOnly:true})` IDs and real Edge Function's month-ready occurrence. `notify.test.ts`: `both inclusive edges`, `lower edge one day late`, `upper edge one day short` for synced/uploaded |
| Iskra AC4, scoped to this task: fitted Lazur→Iskra inflow still pairs; paired sides are not gaps | **Satisfied** | `gaps.test.ts`: `Iskra inflow pairs at history's edge; coverage does not restrict pairing`; `readers.test.ts`: `actual Lazur→Iskra pairing at history start, no gap, neither side in totals` runs the real pairing RPC and checks pair members, list/month totals and no gap. This is not a verdict on Iskra's separate bootstrap/normalisation tasks |
| #145 unchanged: outside-totals category never creates a gap | **Satisfied** | `gaps.test.ts`: `outside-totals` exclusion with a covered, counted positive control; `readers.test.ts`: `outside-totals category never gaps, with counted positive control through all callers` (checklist/list/real notify) |
| Split AC3 unchanged; pairing unchanged | **Satisfied** | Amended existing `split-s1 AC3 automatic number/category pairing, gaps, manual list and details exclude split`; `gaps.test.ts` split exclusion positive control, pairing at four days vs five days, amount mismatch and ambiguous 1→2. Implementation diff changes only gap evaluation and its documentation, not pairing. Full suite passes |

### One rule, traced independently

- `src/lib/transakcje/data.ts:391` shares `readGapIds`; Miesiąc consumes that set at
  `src/lib/miesiac/data.ts:120–123`; `loadMonth` filters by it at `data.ts:419,432–434`.
  The stream also consumes `reads.gapIds()` (`src/lib/transakcje/stream.ts:285–288`).
- `src/lib/pairs/gaps.ts:127` calls shared `gapIdsFrom`, which calls `findGaps`.
- `notify-checks/index.ts` reads inputs; `_shared/notify/checks.ts:217,226` calls the same
  `gapIdsFrom` and counts its IDs. No second window predicate found in callers.
- Real notify tests have no push subscriptions, so they exercise (f)'s real reads and occurrence
  claim without making any outbound push request. The upper-bound notify tests use fake ports:
  in a real prior-month synced account, an upper coverage endpoint before month-end also fails
  the independent bank-freshness checklist item; fake ports isolate the gap decision from that blocker.

## Existing test changed, and why

Only `tests/split-s1/http-app.test.ts` was changed among pre-existing files (nine inserted lines).
Its AC3 test still asserts split debit excluded, unsplit credit included; no assertion was weakened.
It now adds one unrelated, 1-grosz booked history anchor on **each** account on 2026-01-29.
Both transfer rows remain 2026-02-03, window four days: coverage therefore starts before 2026-01-30.
This makes the negative split assertion non-vacuous and the credit a real gap under AC9.
The anchors have no counterparty number and cannot pair. Existing account-scoped cleanup deletes them.
No other pre-existing test was edited. New verification tests and this report are under `tests/iskra-4/`.

## Adversarial cases

Passed: missing either margin; row itself covered but neither margin covered; history starting after
(or on) the transfer day; exact D + window; zero and unset windows; no candidates/accounts/coverage;
unknown oldest or ending date; January/year boundary; February/month boundary; leap day; DST date;
Warsaw sync day differing from UTC; conflicting newest-booked versus sync endpoints; self/unknown/null
counterparty; pre-2026, pending, paired, member-broken, split and outside-totals rows.
Pairing positive controls use Iskra's inflow number when Lazur has none, with independently categorised
sides that count before pairing. Mismatched amount, five-day separation and ambiguous counts do not pair.

No browser test added: the changed behaviour is a business rule and server reads, asserted in Vitest.

## Focused command — verbatim output

`npm test -- iskra-4 split-s1/http-app` (exit 0):

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run iskra-4 split-s1/http-app


 RUN  v4.1.12 /path/to/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  4 passed (4)
      Tests  56 passed (56)
   Start at  11:05:43
   Duration  4.37s (transform 142ms, setup 0ms, import 252ms, tests 3.86s, environment 0ms)

```

## Mutation proof

`python3 tests/iskra-4/mutations.py` copies `_shared` and the pure tests into a throwaway directory
outside the repository. Every mutant restores the original scratch file before the next run.
No repository implementation or database was mutated. The baseline passes; all 13 mutants fail
with actual assertion errors, not import/compile failures. Verbatim output:

```text
BASELINE 0

 RUN  v4.1.12 /private/tmp/finhub-ing4-mutants-3grwi7lo


 Test Files  2 passed (2)
      Tests  38 passed (38)
   Start at  11:06:06
   Duration  220ms (transform 63ms, setup 0ms, import 94ms, tests 16ms, environment 0ms)


old day+window lower bound: CAUGHT (exit 1); Tests  8 failed | 30 passed (38)
  FAIL  tests/iskra-4/gaps.test.ts > Iskra-4 AC9: synced current > lower bound one day too late
ignore lower bound: CAUGHT (exit 1); Tests  8 failed | 30 passed (38)
  FAIL  tests/iskra-4/gaps.test.ts > Iskra-4 AC9: synced current > lower bound one day too late
exclusive lower equality: CAUGHT (exit 1); Tests  15 failed | 23 passed (38)
  FAIL  tests/iskra-4/gaps.test.ts > Iskra-4 AC9: synced current > lower equality
exclusive upper equality: CAUGHT (exit 1); Tests  18 failed | 20 passed (38)
  FAIL  tests/iskra-4/gaps.test.ts > Iskra-4 AC9: synced current > lower equality
ignore upper bound: CAUGHT (exit 1); Tests  5 failed | 33 passed (38)
  FAIL  tests/iskra-4/gaps.test.ts > Iskra-4 AC9: synced current > upper bound one day short
either margin instead of both: CAUGHT (exit 1); Tests  13 failed | 25 passed (38)
  FAIL  tests/iskra-4/gaps.test.ts > Iskra-4 AC9: synced current > lower bound one day too late
outside-totals becomes gap: CAUGHT (exit 1); Tests  1 failed | 37 passed (38)
  FAIL  tests/iskra-4/gaps.test.ts > Iskra-4 #145 and existing exclusions: a fully covered positive control, then never-gap rows
paired rows become gaps: CAUGHT (exit 1); Tests  1 failed | 37 passed (38)
  FAIL  tests/iskra-4/gaps.test.ts > Iskra-4 #145 and existing exclusions: a fully covered positive control, then never-gap rows
split rows become gaps: CAUGHT (exit 1); Tests  1 failed | 37 passed (38)
  FAIL  tests/iskra-4/gaps.test.ts > Iskra-4 #145 and existing exclusions: a fully covered positive control, then never-gap rows
synced endpoint uses newest booked: CAUGHT (exit 1); Tests  12 failed | 26 passed (38)
  FAIL  tests/iskra-4/gaps.test.ts > Iskra-4 AC9: synced current > lower equality
uploaded endpoint uses sync: CAUGHT (exit 1); Tests  2 failed | 36 passed (38)
  FAIL  tests/iskra-4/gaps.test.ts > Iskra-4 AC9: uploaded savings > upper bound one day short
sync day uses UTC: CAUGHT (exit 1); Tests  1 failed | 37 passed (38)
  FAIL  tests/iskra-4/gaps.test.ts > Iskra-4 AC9: synced coverage ends on the Warsaw sync day, even across midnight
notify ignores gaps: CAUGHT (exit 1); Tests  2 failed | 36 passed (38)
  FAIL  tests/iskra-4/notify.test.ts > Iskra-4 AC9 notify (f) synced: both inclusive edges
SURVIVED: 0/13
```

## Required validation

`npm run check` exited **0**. Typecheck passed. ESLint had zero errors and two existing warnings:
`tests/push-p4/decide.test.ts:311` (`_closed`) and `tests/split-s2/figures.test.ts:156` (`_raw`).
All 46 new Iskra-4 tests ran; none was skipped. Full-suite tail, verbatim:

```text
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

 Test Files  290 passed (290)
      Tests  5187 passed | 1 skipped (5188)
   Start at  11:06:28
   Duration  452.98s (transform 2.04s, setup 0ms, import 7.14s, tests 427.91s, environment 11ms)

```

## Database and safety

The local stack was restarted before real Edge Function checks. The initial check found zero users,
transactions, accounts, connections and members. Reader tests restore public-table snapshots after
**each** test, explicitly restore the private notification switch, and delete their invented auth user.
The amended split suite uses its existing explicit account-scoped cleanup. The full check used
throwaway redaction-list, archive and backup paths; none of the forbidden personal-data paths was opened.

Final inventory found 435 orphan activity-log rows and no users, transactions or accounts. The initial
activity-log count was not captured, so their origin cannot be attributed to this task. To honour the
brief's empty-database requirement, those local test logs were explicitly deleted, with a guard refusing
cleanup if any users/accounts/transactions existed. The corrected final count command actually passed
SQL to Docker (`-i`); the first stdin-less attempt produced no output and was not treated as evidence.
Final cleanup/count output, verbatim:

```text
BEGIN
DO
DELETE 435
COMMIT
auth.users|0
transactions|0
accounts|0
bank_connections|0
activity_log|0
```

The complete public-table inventory had no other nonempty tables except migration-seeded
`manual_items` (3 definitions) and `pairing_settings` (1 settings row). Those definitions remain.

## Findings / unrequested work

- No unrequested implementation work: the reviewed commit changes only `pairs/gaps.ts` and the
  requested Sosna AC35 amendment. No implementation repair made.
- Sosna §4.6's older prose still describes only “date plus the window”; its amended AC35 and Iskra AC9
  explicitly supersede that sentence. Documentation consistency note, not a failing behavioural criterion.
- The two pre-existing lint warnings and the orphan-log cleanup above are recorded, not concealed.
- No production UI/browser judgement claimed; no screen changed in this task.

Does this step meet its criteria? **Yes.**
