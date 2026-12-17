# #100 independent verification

Source: `.ai/specs/2026-10-08-split-transaction.md`, as read on 2026-10-09.

## On-disk criteria (verbatim)

- **AC1** — When a booked or pending transaction of at least 0,02 zł that is not paired and whose category is not an
  own-transfer category is shown on details, the Kategoria card shall show the row „Podziel na kategorie”.

- **AC2** — When the transaction is one side of an own-transfer pair, has an
  own-transfer category, or is under 0,02 zł, the details screen shall not show „Podziel na kategorie”, and
  the save operation shall reject a split of it.

- **AC33** — When a split pending hold is booked and the booked row has no manual category, the booked row
  shall carry the same extra parts (category and amount) and the hold's remainder category, and the hold's
  parts shall not survive anywhere else (amended 2026-10-09).

- **AC34** — When the booked amount differs from the split hold's amount, the booked row's remainder shall
  absorb the difference; when it would be 0,00 or less, the booked row shall be plain with the remainder's
  category (AC27's rule).

- **AC35** — When a split hold is booked onto a row that already has a manual category or a split, the booked
  row's own category or split shall stay unchanged.

- **AC36** — When a split pending hold's amount changes before booking, AC27 shall apply to it.

- **AC28** — When a sync or a hold carry writes onto a split transaction's row, the split shall stay unchanged.
  (A saved split marks the category manual, which the current carry respects,
  `supabase/migrations/20261003140000_job5_job2_carries.sql:147-170`; the sync's upsert never names
  `category_id` or `category_source`, `supabase/functions/_shared/normalise/transaction.ts:295-316`, and its
  categorisation writes only rows with `category_id is null`, `supabase/functions/sync/index.ts:893-895` —
  confirmed by /cto 2026-10-08. The upsert does carry `amount_minor`, so a bank correction reaches AC27.)


### §6a.4

4. **Split vs pairing race.** Pairing serialises on an advisory lock (`own_transfer_pairs.sql:351`,
   `20261005100000_link_and_break_own_transfer_pairs.sql:122`), not on row locks, and the pair guard reads with a
   plain select (`own_transfer_pairs.sql:170-171`). The split save takes the same advisory lock, or the guard
   takes `for share` on both rows — so a row can never end paired and split.


### §8 new row

| The hold books while a member has Podziel open on it (save refused, the hold is now paired) | „Ta transakcja została właśnie zaksięgowana — podziel ją jeszcze raz.” with a button „Otwórz zaksięgowaną”, which opens the booked row's details; the typed parts are not kept (rare: a sync lands mid-edit) | Nothing saved on either row (amended 2026-10-09) |

## Per-criterion verdicts

All scoped behavior below is satisfied by the unmutated implementation. The overall verdict is **no** because the required complete e2e run is red; a passing isolated recheck is not a replacement for that run.

| Criterion | Verdict | Evidence |
|---|---|---|
| AC1 | satisfied | `database.test.ts`: pending/two-grosz acceptance; `split-hold.spec.ts`: pending UI save; existing `split-s3-s4.spec.ts`: booked entry eligibility |
| AC2 | satisfied | `database.test.ts`: paired/expired SP002, own pair SP003, own category SP004, 0/1 grosz SP005, unchanged row/parts/logs; new e2e hidden-hold entry/direct-URL checks and existing own-pair/category/amount e2e cases |
| AC33, including original member/day | satisfied | `database.test.ts`: exact parts/stamps, multiple EUR parts and no surviving hold parts; `split-hold.spec.ts`: booked card, exact amounts, original member and Warsaw day (`1 lut · Ty`, not the sync day) |
| AC34 | satisfied | `database.test.ts`: booked amounts 150/41 retain parts and positive remainder; 40/39/1/0 drop all extras on both rows, retain remainder category |
| AC35 | satisfied | `database.test.ts`: manual plain, manual split, nonmanual split preserve category/source/parts/stamps and return; HTTP actual readers exclude hidden hold parts |
| AC36 | satisfied | `database.test.ts`: service-role conflict upsert on split pending hold, amount 100/150/41/40/39/0; positive-remainder branches retain exact parts, nonpositive branches drop and log source `app` |
| AC28 | satisfied | Same upsert and existing `split-s1` AC28 tests, plus manual/nonmanual split target preservation; amount changes explicitly follow AC27 rather than claiming unchanged parts when they cannot fit |
| §6a.4 / no deadlock | satisfied | `races.test.ts`: hold save, booked save, manual link and automatic apply versus carry, both commit orders; forced advisory-before-row interleaving; no own-transfer member ends split |
| Carry never raises in the named carry states | satisfied | Inactive part category, booked split with nonmanual source, currency mismatch, expired hold, idempotent already-paired hold, booked amount zero, paired booked row and switch off |
| No unauthorized new write path | satisfied | SQL membership/aal2 role probes, forged carry/save markers, deployed privilege refusals and rollback-only extra grants/policy to reach guards; real Auth/TOTP and PostgREST INSERT/UPDATE/DELETE/category probes; pg_policies inventory and revoked stamp functions |
| §8 new row | satisfied | `split-hold.spec.ts`: exact copy, discarded draft, booked-details link and no split saved on either row; expiry and changed-amount refusals retain prior copy/draft and offer no booked button |
| Required full e2e validation | not satisfied | `miesiac.spec.ts:100`, `:156`, `:236` failed in the full run below |

## Adversarial coverage and limits

- Both role-boundary barriers and the underlying guards were exercised. Additional DML grants and an UPDATE policy existed only inside rolled-back test transactions; the guards still refused forged markers with SP015/SP013.
- Both orders of each named race were exercised in independent committed sessions. Deadlock and statement timeouts are failing results, not successful refusals.
- The AC35 retained parts on expired/paired hidden holds were checked through the actual member transaction loader and expanded net calculation: only the booked 100-grosz transaction counted, never the hidden split.
- Original split stamps were deliberately put on another day, at a Warsaw-date boundary. The production UI showed the original member/day.
- No production, matcher, bank website or real bank API was tested. The production carry switch was not touched. Local carry was enabled explicitly; the off branch was also tested.
- Existing structural argument rejection in `pair_hold` is not a parts-carry failure: a second hold onto the same booked id violates the pre-existing unique constraint, and re-pairing onto a different row is not the idempotent already-paired case. The tests use valid hold/booked arguments.

## Mutations (copies outside the repository)

Each copy was under `/tmp/finhub-hold-verifier/`. Single-transaction definitions rolled back; committed race definitions were restored in afterAll. The unmutated focused and full suites subsequently passed.

| Mutation | Catch |
|---|---|
| Force `v_move_parts=false` | AC33/AC34 100-grosz test: hold extras incorrectly survived |
| Re-stamp carried parts with auth.uid()/now() | Same test: original member/time became null/current time |
| Restore booked-only save guard | AC1 pending save: SP002 instead of success |
| Acquire row locks before advisory lock | Forced lock-order race: real SQLSTATE 40P01 |
| Remove booked own-transfer membership exclusion | Link-first race: the invariant query returned a row that was both own-transfer paired and split |

### Mutation: no-move

```text
 FAIL  tests/split-hold/database.test.ts > AC33/AC34 booked amount 100: moves exact parts or drops at nonpositive remainder
AssertionError: expected [ { …(5) } ] to deeply equal []
 Test Files  1 failed (1)
      Tests  1 failed | 35 skipped (36)
```

### Mutation: restamp

```text
 FAIL  tests/split-hold/database.test.ts > AC33/AC34 booked amount 100: moves exact parts or drops at nonpositive remainder
AssertionError: expected [ { …(5) } ] to deeply equal [ { …(5) } ]
 Test Files  1 failed (1)
      Tests  1 failed | 35 skipped (36)
```

### Mutation: booked-only

```text
 FAIL  tests/split-hold/database.test.ts > AC1/AC2 pending: save eligibility and exact refusal is atomic
AssertionError: expected 'SP002' to be null // Object.is equality
 Test Files  1 failed (1)
      Tests  1 failed | 35 skipped (36)
```

### Mutation: row-before-advisory

```text
 FAIL  tests/split-hold/races.test.ts > §6a.4 lock order: save holds advisory before row; carry must not hold row while waiting for advisory
AssertionError: both real paths must return without deadlock: expected [ '40P01', null ] to deeply equal [ null, null ]
 Test Files  1 failed (1)
      Tests  1 failed | 8 skipped (9)
```

### Mutation: pair-overlap

```text
 FAIL  tests/split-hold/races.test.ts > §6a.4 link vs pair_hold: other first, waits, no deadlock or paired+split
AssertionError: a row never ends own-transfer paired and split: expected [ Array(1) ] to deeply equal []
 Test Files  1 failed (1)
      Tests  1 failed | 8 skipped (9)
```

## Harness corrections (no assertions weakened or deleted)

The first security probe over-specified SP015 where the deployed grants/RLS stopped the statement earlier (42501 or zero rows). Rather than remove those guard assertions, I added rollback-only grants and a policy to reach the guards, plus a deployed-privilege assertion. An initial HTTP fixture attempted a second hold onto one already-paired booked row; fixture setup now removes the earlier hidden hold. Cleanup now deletes paired rows together to satisfy the FK and removes the new race booked rows' audit entries. All original expected outcomes remain. The initial full check failed that invalid fixture/cleanup; the final full check is shown below.

## Full e2e failure evidence

These failures occurred before the new #100 browser tests ran. No month-navigation implementation was changed by #100. I have not established the primary failure's root cause. The later doubled total and missing `+ 1` link are consistent with this file's beforeAll reseeding on a restarted worker without per-file cleanup; that explanation is an inference, not a demonstrated implementation cause. The first failure was rechecked in isolation and passed; the full run is still reported as failed.

```text
  1) [webkit-iphone] › tests/e2e/miesiac.spec.ts:71:1 › AC6 and current-month link: one switcher shares its month through both tabs; forward is disabled 

    Error: expect(page).toHaveURL(expected) failed

    Expected pattern: /miesiac=2026-09/
    Received string:  "http://localhost:3100/miesiac?miesiac=2026-10"
    Timeout: 5000ms

    Call log:
      - Expect "toHaveURL" with timeout 5000ms
        14 × locator resolved to <html lang="pl">…</html>
           - unexpected value "http://localhost:3100/miesiac?miesiac=2026-10"


       98 |   await expect(page).toHaveURL(new RegExp(`miesiac=${month}`));
       99 |   await page.getByRole("button", { name: "Poprzedni miesiąc" }).click();
    > 100 |   await expect(page).toHaveURL(/miesiac=2026-09/);
          |                      ^
      101 |   await page.getByRole("navigation", { name: "Nawigacja główna" }).getByRole("link", { name: "Transakcje" }).click();
      102 |   await expect(page).toHaveURL(/transakcje\?miesiac=2026-09/);
      103 |   await page.getByRole("navigation", { name: "Nawigacja główna" }).getByRole("link", { name: "Miesiąc" }).click();
        at /path/to/finhub/tests/e2e/miesiac.spec.ts:100:22

    Error Context: test-results/miesiac-AC6-and-current-mo-7b8c1-th-tabs-forward-is-disabled-webkit-iphone/error-context.md

    attachment #2: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/miesiac-AC6-and-current-mo-7b8c1-th-tabs-forward-is-disabled-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/miesiac-AC6-and-current-mo-7b8c1-th-tabs-forward-is-disabled-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  2) [webkit-iphone] › tests/e2e/miesiac.spec.ts:148:1 › AC32/AC46/AC50: Bilans, every Skąd category, top five Gdzie and cash use counted nets and group colours 

    Error: expect(locator).toContainText(expected) failed

    Locator: getByRole('heading', { name: 'Bilans miesiąca', exact: true }).locator('xpath=ancestor::section')
    Expected substring: "+185,00 zł"
    Received string:    "Bilans miesiącaza wrzesieńZOSTAJE+370,00 złPrzychody+1 080,00 złWydatki−710,00 zł"
    Timeout: 5000ms

    Call log:
      - Expect "toContainText" getByRole('heading', { name: 'Bilans miesiąca', exact: true }).locator('xpath=ancestor::section') with timeout 5000ms
      - waiting for getByRole('heading', { name: 'Bilans miesiąca', exact: true }).locator('xpath=ancestor::section')
        14 × locator resolved to <section aria-labelledby="bilans-title" class="flex flex-col gap-3 rounded-2xl bg-accent-soft p-4">…</section>
           - unexpected value "Bilans miesiącaza wrzesieńZOSTAJE+370,00 złPrzychody+1 080,00 złWydatki−710,00 zł"


      154 |   // In grosze: income 20k+15k+10k+5k+3k+1k = 54k; spending
      155 |   // (10k-2k)+7k+6k+5k+4k cash+3k+2k+5*100 uncategorised = 35.5k.
    > 156 |   await expect(balance).toContainText("+185,00 zł");
          |                         ^
      157 |   await expect(balance).toContainText("+540,00 zł");
      158 |   await expect(balance).toContainText("−355,00 zł");
      159 |   await expect(income).toContainText("+540,00 zł");
        at /path/to/finhub/tests/e2e/miesiac.spec.ts:156:25

    Error Context: test-results/miesiac-AC32-AC46-AC50-Bil-743d9-nted-nets-and-group-colours-webkit-iphone/error-context.md

    attachment #2: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/miesiac-AC32-AC46-AC50-Bil-743d9-nted-nets-and-group-colours-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/miesiac-AC32-AC46-AC50-Bil-743d9-nted-nets-and-group-colours-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  3) [webkit-iphone] › tests/e2e/miesiac.spec.ts:227:1 › past-open list: four-row preview, filtered overflow link and categorisation updates count and list 

    Test timeout of 30000ms exceeded.

    Error: locator.click: Test timeout of 30000ms exceeded.
    Call log:
      - waiting for getByRole('heading', { name: 'Bez kategorii w tym miesiącu', exact: true }).locator('xpath=ancestor::section').getByRole('link', { name: /^\+ 1 kolejn/ })


      234 |   await expect(list).not.toContainText(uncategorised[0]!);
      235 |   const more = list.getByRole("link", { name: /^\+ 1 kolejn/ });
    > 236 |   await more.click();
          |              ^
      237 |   await expect(page).toHaveURL(/miesiac=2026-09.*bez=1/);
      238 |   await expect(page.getByText(uncategorised[0]!, { exact: true })).toBeVisible();
      239 |   await page.goto(`/miesiac?miesiac=${MONTH}`);
        at /path/to/finhub/tests/e2e/miesiac.spec.ts:236:14

    Error Context: test-results/miesiac-past-open-list-fou-eaab2-tion-updates-count-and-list-webkit-iphone/error-context.md

    attachment #2: trace (application/zip) ─────────────────────────────────────────────────────────
    test-results/miesiac-past-open-list-fou-eaab2-tion-updates-count-and-list-webkit-iphone/trace.zip
    Usage:

        npx playwright show-trace test-results/miesiac-past-open-list-fou-eaab2-tion-updates-count-and-list-webkit-iphone/trace.zip

    ────────────────────────────────────────────────────────────────────────────────────────────────

  3 failed
    [webkit-iphone] › tests/e2e/miesiac.spec.ts:71:1 › AC6 and current-month link: one switcher shares its month through both tabs; forward is disabled 
    [webkit-iphone] › tests/e2e/miesiac.spec.ts:148:1 › AC32/AC46/AC50: Bilans, every Skąd category, top five Gdzie and cash use counted nets and group colours 
    [webkit-iphone] › tests/e2e/miesiac.spec.ts:227:1 › past-open list: four-row preview, filtered overflow link and categorisation updates count and list 
  5 skipped
  278 passed (7.7m)

```
## Per-test #100 output (verbatim)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run split-hold --reporter=verbose


 RUN  v4.1.11 /path/to/finhub

 ✓ tests/split-hold/races.test.ts > §6a.4 save hold vs pair_hold: carry first, waits, no deadlock or paired+split 276ms
 ✓ tests/split-hold/races.test.ts > §6a.4 save hold vs pair_hold: other first, waits, no deadlock or paired+split 246ms
 ✓ tests/split-hold/races.test.ts > §6a.4 save booked vs pair_hold: carry first, waits, no deadlock or paired+split 237ms
 ✓ tests/split-hold/races.test.ts > §6a.4 save booked vs pair_hold: other first, waits, no deadlock or paired+split 245ms
 ✓ tests/split-hold/races.test.ts > §6a.4 link vs pair_hold: carry first, waits, no deadlock or paired+split 230ms
 ✓ tests/split-hold/races.test.ts > §6a.4 link vs pair_hold: other first, waits, no deadlock or paired+split 242ms
 ✓ tests/split-hold/races.test.ts > §6a.4 apply vs pair_hold: carry first, waits, no deadlock or paired+split 238ms
 ✓ tests/split-hold/races.test.ts > §6a.4 apply vs pair_hold: other first, waits, no deadlock or paired+split 245ms
 ✓ tests/split-hold/races.test.ts > §6a.4 lock order: save holds advisory before row; carry must not hold row while waiting for advisory 247ms
 ✓ tests/split-hold/http.test.ts > PostgREST pending member save and service carry succeed; authenticated cannot call pair_hold 21ms
 ✓ tests/split-hold/http.test.ts > PostgREST forged carry headers give no parts/category write path to either role; stamps stable 15ms
 ✓ tests/split-hold/http.test.ts > catalogue: list split policies; only service invokes pair_hold, stamp trigger functions revoked 3ms
 ✓ tests/split-hold/http.test.ts > AC35/AC28 hidden hold parts do not enter actual transaction/figure readers, expired or paired 21ms
 ✓ tests/split-hold/database.test.ts > AC33/AC34 booked amount 100: moves exact parts or drops at nonpositive remainder 25ms
 ✓ tests/split-hold/database.test.ts > AC33/AC34 booked amount 150: moves exact parts or drops at nonpositive remainder 18ms
 ✓ tests/split-hold/database.test.ts > AC33/AC34 booked amount 41: moves exact parts or drops at nonpositive remainder 15ms
 ✓ tests/split-hold/database.test.ts > AC33/AC34 booked amount 40: moves exact parts or drops at nonpositive remainder 16ms
 ✓ tests/split-hold/database.test.ts > AC33/AC34 booked amount 39: moves exact parts or drops at nonpositive remainder 16ms
 ✓ tests/split-hold/database.test.ts > AC33/AC34 booked amount 1: moves exact parts or drops at nonpositive remainder 15ms
 ✓ tests/split-hold/database.test.ts > AC33/AC34 booked amount 0: moves exact parts or drops at nonpositive remainder 14ms
 ✓ tests/split-hold/database.test.ts > AC35/AC28 manual plain: existing booked category and parts unchanged; carry returns 13ms
 ✓ tests/split-hold/database.test.ts > AC35/AC28 manual split: existing booked category and parts unchanged; carry returns 13ms
 ✓ tests/split-hold/database.test.ts > AC35/AC28 nonmanual split: existing booked category and parts unchanged; carry returns 13ms
 ✓ tests/split-hold/database.test.ts > carry never raises: inactive part 12ms
 ✓ tests/split-hold/database.test.ts > carry never raises: other currency 11ms
 ✓ tests/split-hold/database.test.ts > carry never raises: expired 11ms
 ✓ tests/split-hold/database.test.ts > carry never raises: already paired 12ms
 ✓ tests/split-hold/database.test.ts > carry never raises: own-transfer pair 13ms
 ✓ tests/split-hold/database.test.ts > carry never raises: carry off 11ms
 ✓ tests/split-hold/database.test.ts > AC36 sync upsert pending amount 100: AC27 both branches and app log 10ms
 ✓ tests/split-hold/database.test.ts > AC36 sync upsert pending amount 150: AC27 both branches and app log 9ms
 ✓ tests/split-hold/database.test.ts > AC36 sync upsert pending amount 41: AC27 both branches and app log 9ms
 ✓ tests/split-hold/database.test.ts > AC36 sync upsert pending amount 40: AC27 both branches and app log 9ms
 ✓ tests/split-hold/database.test.ts > AC36 sync upsert pending amount 39: AC27 both branches and app log 9ms
 ✓ tests/split-hold/database.test.ts > AC36 sync upsert pending amount 0: AC27 both branches and app log 9ms
 ✓ tests/split-hold/database.test.ts > AC1/AC2 pending: save eligibility and exact refusal is atomic 8ms
 ✓ tests/split-hold/database.test.ts > AC1/AC2 expired: save eligibility and exact refusal is atomic 10ms
 ✓ tests/split-hold/database.test.ts > AC1/AC2 paired: save eligibility and exact refusal is atomic 9ms
 ✓ tests/split-hold/database.test.ts > AC1/AC2 own category: save eligibility and exact refusal is atomic 9ms
 ✓ tests/split-hold/database.test.ts > AC1/AC2 own pair: save eligibility and exact refusal is atomic 10ms
 ✓ tests/split-hold/database.test.ts > AC1/AC2 zero: save eligibility and exact refusal is atomic 9ms
 ✓ tests/split-hold/database.test.ts > AC1/AC2 one: save eligibility and exact refusal is atomic 9ms
 ✓ tests/split-hold/database.test.ts > AC1/AC2 two: save eligibility and exact refusal is atomic 8ms
 ✓ tests/split-hold/database.test.ts > pair_hold executable only by service_role: anon 8ms
 ✓ tests/split-hold/database.test.ts > pair_hold executable only by service_role: authenticated 7ms
 ✓ tests/split-hold/database.test.ts > pair_hold executable only by service_role: service_role 7ms
 ✓ tests/split-hold/database.test.ts > no new write path: authenticated forged carry/save markers cannot write parts or category 13ms
 ✓ tests/split-hold/database.test.ts > no new write path: service_role forged carry/save markers cannot write parts or category 12ms
 ✓ tests/split-hold/database.test.ts > AC33 multiple parts in EUR: categories, amounts, currency, member and time all move exactly 10ms

 Test Files  3 passed (3)
      Tests  49 passed (49)
   Start at  21:53:25
   Duration  3.97s (transform 77ms, setup 0ms, import 144ms, tests 3.58s, environment 0ms)


```
## #100 browser output from the full production-build run (verbatim)

```text
  ✓  202 [webkit-iphone] › tests/e2e/split-hold.spec.ts:37:1 › AC1/AC33 + AC15: member saves pending hold, carry moves parts, booked UI names original member and Warsaw day (1.2s)
  ✓  203 [webkit-iphone] › tests/e2e/split-hold.spec.ts:55:1 › §8: hold books mid-edit, exact copy, discard draft, booked-details button, neither row saved (1.2s)
  ✓  204 [webkit-iphone] › tests/e2e/split-hold.spec.ts:65:49 › §8 other refusal expired keeps prior copy and draft, no booked button (1.0s)
  ✓  205 [webkit-iphone] › tests/e2e/split-hold.spec.ts:65:49 › §8 other refusal amount keeps prior copy and draft, no booked button (1.1s)
  ✓  206 [webkit-iphone] › tests/e2e/split-hold.spec.ts:75:50 › AC1/AC2 expired hold: entry absent and direct Podziel refused (783ms)
  ✓  207 [webkit-iphone] › tests/e2e/split-hold.spec.ts:75:50 › AC1/AC2 paired hold: entry absent and direct Podziel refused (774ms)
```
## Isolated diagnostic output tail (verbatim)

```text

Running 1 test using 1 worker

(node:38039) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
(Use `node --trace-warnings ...` to show where the warning was created)
  ✓  1 [webkit-iphone] › tests/e2e/miesiac.spec.ts:71:1 › AC6 and current-month link: one switcher shares its month through both tabs; forward is disabled (1.4s)

  1 passed (33.1s)
```
## Work not explicitly prescribed by an AC

No unrelated feature change was found in commit 44be1de. The brief discloses these implementation choices, which the ACs themselves do not prescribe: take the advisory lock with carry off too; mark the AC34 plain-row remainder source manual; omit a `split` log for a carry. Currency-mismatch skipping and the owner-only stamp trigger were likewise disclosed, not hidden extra features.

## Safety and cleanup

Only tests/ files were changed. Pre-existing dirty product/spec files were left untouched. Invented fixtures only. Database tests roll back, HTTP/race tests explicitly clean their ids and restore settings, and e2e teardown replays migrations using a throwaway HOME, archive directory and age identity. The final full suite is followed by the same safe local reset because older suites leave audit logs. No dependency was added; no commit, push or deploy was performed.

## Final npm run check output (verbatim)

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

 Test Files  163 passed (163)
      Tests  2413 passed | 1 skipped (2414)
   Start at  21:53:48
   Duration  148.28s (transform 750ms, setup 0ms, import 2.90s, tests 135.40s, environment 6ms)


```
## Final cleanup evidence (verbatim)

```text
Final local reset completed with throwaway archive and age identity.
transactions|0
split_parts|0
users|0
activity_log|0
connections|0
```

The 49-test focused run was also checked independently before the full suite and left the same five counts at zero. Older suites' audit remnants were removed by the final safe reset.

## Overall decision

The scoped implementation checks pass, including all six new browser tests and all five mutation catches. The required complete e2e run does not pass: 3 failed, 5 skipped, 278 passed. Its first failure passed one isolated diagnostic, but the full run was not replaced with that result. Root cause and a clean complete e2e run remain unverified. No failing existing test was edited or deleted.

Does this step meet its criteria — no.
