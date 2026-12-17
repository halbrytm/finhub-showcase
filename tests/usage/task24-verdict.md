# Task 24 verification

The NBSP expectation changes from `false` to `true`. This is the owner's authorized
clarification of what “with comment” means: a comment was saved. The explanatory test
comment changes with it; no other assertion or implementation changes.

| Criterion | Verdict | Evidence |
|---|---|---|
| Confirm the NBSP comment is saved and shown | Satisfied | Independent local `save_comment` probe stored exactly U+00A0; `commentLength` returned 1 and `firstLine` retained it. Probe rolled back. `src/lib/transakcje/cash-comment.ts` calls the comment save when its length is positive; `src/lib/comments/save.ts` returns the saved body; `read.ts` preserves it; the details comment card renders `comment.body` with `whitespace-pre-wrap`. |
| Correct that one expectation according to saved-comment semantics | Satisfied | NBSP case expects `true`; targeted file passes all 36 tests. Ordinary whitespace still expects `false`. |
| Run `npm run check` | Satisfied as an execution requirement; full check is red | Typecheck and lint passed. Vitest exited 1: 10 failed files, 15 failed tests, 3112 passed, 1 skipped. Complete output below; no claim that the full suite passes. |
| Change files only under `tests/`; leave database empty | Satisfied | Only the specified test and this report changed. Probe used rollback. Explicit local cleanup removed suite-created activity log, one-time-pass and auth audit rows. Exact counts over every public/private/auth table confirmed no fixture rows remain; migration defaults retained. |

The verdict covers this narrow task, whose wording requires running the check, rather than
making the entire suite green. The 15 failures remain findings for /cto; their cause was not
independently established against a second baseline. Their traces concern transaction write
guards and pair refusal codes, rather than the NBSP event assertion. None was weakened or deleted.

Adversarial checks: empty/ASCII-whitespace comments remain false; NBSP and invented content
are true; edits with an existing comment, failed/thrown saves, partial save and abandonment
remain false. Duplicate submits and repeated departure callbacks are covered by the existing tests.

Mutations ran on an allowlisted external copy using the existing Task 22 runner. All 14 were
caught. In particular, forcing the comment flag false now fails the NBSP assertion as well as
the invented-content assertion; forcing it true fails empty/ASCII-whitespace/edit cases.
Baseline and restored copies each passed 99 tests. Full mutation output follows.

Unrequested implementation work: none. Additional findings: the full-suite failures above.
No bank API or prohibited credential/data paths were accessed. No dependency was added.

## Independent NBSP save/read probe

```text
PASS: NBSP stored as U+00A0; comment length 1; row first line retains U+00A0.
PASS: probe fixtures rolled back.
```

## Targeted test output

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/usage/events-142-143.test.ts


 RUN  v4.1.12 /Users/second/finhub


 Test Files  1 passed (1)
      Tests  36 passed (36)
   Start at  01:11:50
   Duration  134ms (transform 44ms, setup 0ms, import 25ms, tests 59ms, environment 0ms)

```

## Full npm run check output (exit 1)

```text

> finhub@0.1.0 check
> npm run typecheck && npm run lint && npm run test


> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully

> finhub@0.1.0 lint
> eslint


/Users/second/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)


> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run


 RUN  v4.1.12 /Users/second/finhub

Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Home: gate 2 calls; data 20 calls / 3 rounds
1: GET bank_connections | GET sync_runs | GET backups | POST rpc/open_app | GET banner_dismissals
2: GET user | GET categories | GET transactions | GET accounts | GET transactions | GET transactions | GET categories | GET member_profiles | GET manual_items
3: GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET transaction_cleared
Więcej: gate 2 calls; data 14 calls / 2 rounds
1: GET user | GET member_profiles | GET manual_items | GET bank_connections | GET sync_runs | GET backups | GET categories | GET merchant_categories | GET merchant_settings
2: GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances
Miesiąc open: gate 2 calls; data 17 calls / 2 rounds
1: GET closed_months | GET accounts | GET categories | GET member_seen | GET transactions | GET transactions | GET bank_connections | GET manual_items | GET pairing_settings | GET categories | GET transactions
2: GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET transaction_cleared
Miesiąc closed: gate 2 calls; data 21 calls / 2 rounds
1: GET closed_months | GET accounts | GET categories | GET member_seen | GET transactions | GET transactions | GET bank_connections | GET manual_items | GET pairing_settings | GET categories | GET transactions
2: GET user | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET member_profiles | GET transactions | GET activity_log | GET transaction_cleared
Transakcje chronologicznie: gate 2 calls; data 16 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | GET transactions | GET transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared | GET transactions | GET transaction_cleared
Transakcje chronologicznie search: gate 2 calls; data 14 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | POST rpc/search_transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared | GET transactions
Transakcje kategorie: gate 2 calls; data 12 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kategorie search: gate 2 calls; data 13 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | POST rpc/search_transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kwota-malejaco: gate 2 calls; data 12 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kwota-malejaco search: gate 2 calls; data 13 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | POST rpc/search_transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kwota-rosnaco: gate 2 calls; data 12 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje kwota-rosnaco search: gate 2 calls; data 13 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | POST rpc/search_transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared
Transakcje one-month: gate 2 calls; data 15 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | GET transactions | GET transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared | GET transactions
details: gate 2 calls; data 10 calls / 2 rounds
1: GET categories | GET transactions | GET accounts | GET categories | GET transactions
2: GET user | GET activity_log | POST transaction_cleared | GET member_profiles | GET transaction_split_parts
Transakcje changed-after-close (dependency exception): gate 2 calls; data 16 calls / 3 rounds
1: GET accounts | GET categories | GET member_seen | GET closed_months | GET transactions | GET categories | GET transactions | GET closed_months
2: GET user | GET member_profiles | GET transactions | GET activity_log | GET transaction_cleared | GET transactions | GET transactions
3: GET transactions
Transakcje gaps (dependency exception): gate 2 calls; data 19 calls / 3 rounds
1: GET accounts | GET categories | GET member_seen | GET pairing_settings | GET transactions | GET categories | GET transactions | GET closed_months | GET transactions | GET transactions
2: GET user | GET member_profiles | GET transactions | GET transactions | GET transactions | GET transaction_pair_members | GET transaction_pair_breaks | GET transaction_cleared
3: GET transactions
Miesiąc pairing enabled: gate 2 calls; data 26 calls / 2 rounds
1: GET closed_months | GET accounts | GET categories | GET member_seen | GET transactions | GET transactions | GET bank_connections | GET manual_items | GET pairing_settings | GET categories | GET transactions
2: GET user | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET member_profiles | GET transactions | GET activity_log | GET transactions | GET transactions | GET transactions | GET transaction_pair_members | GET transaction_pair_breaks | GET transaction_cleared
Home 105 new: gate 2 calls; data 21 calls / 3 rounds
1: GET bank_connections | GET sync_runs | GET backups | POST rpc/open_app | GET banner_dismissals
2: GET user | GET categories | GET transactions | GET accounts | GET transactions | GET transactions | GET categories | GET member_profiles | GET manual_items
3: GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET manual_balances | GET transaction_cleared | GET transaction_cleared
Transakcje 105 new one-month: gate 2 calls; data 16 calls / 2 rounds
1: GET accounts | GET categories | GET member_seen | GET transactions | GET categories | GET transactions | GET closed_months | GET transactions | GET transactions
2: GET user | GET user | GET member_profiles | GET member_profiles | GET transaction_cleared | GET transaction_cleared | GET transactions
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
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
A new version of Supabase CLI is available: v2.122.0 (currently installed v2.120.0)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli
 ❯ tests/sosna-85/pairs-manual.test.ts (11 tests | 1 failed) 209ms
     × AC33: each stated refusal code leaves no pair or break mark 15ms
 ❯ tests/sosna-78/pairs-db.test.ts (14 tests | 2 failed) 173ms
     × AC22: direct writes reject invalid shape and an evidence-free automatic-looking pair 11ms
     × AC26/27: a failed run preserves unpaired candidates; an unrelated later trigger catches them all 8ms
 ❯ tests/rls/household-access.test.ts (35 tests | 1 failed) 157ms
     × lets a provisioned user read, insert, update and delete in transactions 6ms
 ❯ tests/holds-db/holds-db.test.ts (15 tests | 2 failed) 124ms
     × does not let a member alter hold_state or paired_with or execute pair_hold; anon is denied too 5ms
     × refuses a member status change with 42501, but permits naming the same status 6ms
 ❯ tests/holds-db/holds-carries.test.ts (11 tests | 1 failed) 118ms
     × date pin: paired date resists member and service_role updates, even forged settings; unpaired date remains editable 8ms
 ❯ tests/comments-db/comments-db.test.ts (10 tests | 2 failed) 92ms
   × §6.5: nonmember, aal1 and anon cannot read or write comments 5ms
   × §9: pending hold accepts a comment; paired, expired, and nonexistent ids are refused 10ms
 ❯ tests/seen-db/seen-db.test.ts (14 tests | 1 failed) 95ms
     × forces now on member insert; rejects a changed update but permits same-value and ordinary updates 4ms
 ❯ tests/month-lock/month-lock.test.ts (9 tests | 3 failed) 83ms
     × accepts bank category, exclusion and date moves while closed 10ms
     × accepts cash insert, edit, delete and both date moves while closed 9ms
     × allows category and exclusion writes without a hold exception 10ms
 ❯ tests/activity-log/cash-rows.test.ts (12 tests | 1 failed) 81ms
     × member bank→manual and manual→bank changes each use the cash log, including origin and category 5ms
 ❯ tests/seen-db/clearing.test.ts (7 tests | 1 failed) 70ms
   × AC2 Ignoruj on and off clear once; no-op and unrelated edit do not clear 6ms

⎯⎯⎯⎯⎯⎯ Failed Tests 15 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/activity-log/cash-rows.test.ts > §6.3 — origin flips use cash logging exactly once > member bank→manual and manual→bank changes each use the cash log, including origin and category
PostgresError: W transakcji bankowej lub importowanej można zmieniać tylko kategorię i wyłączenie z sum.
 ❯ ErrorResponse node_modules/postgres/src/connection.js:815:30
 ❯ handle node_modules/postgres/src/connection.js:489:6
 ❯ Socket.data node_modules/postgres/src/connection.js:324:9
 ❯ cachedError node_modules/postgres/src/query.js:170:23
 ❯ new Query node_modules/postgres/src/query.js:36:24
 ❯ sql node_modules/postgres/src/index.js:112:11
 ❯ tests/activity-log/cash-rows.test.ts:250:15
    248|       const id = await bankRow(tx, h);
    249|       await become(tx, "authenticated", h.memberId);
    250|       await tx`update public.transactions set origin = 'manual', accou…
       |               ^
    251|         entry_reference = null, raw_payload_id = null, booking_date = …
    252|         category_id = ${h.categoryId}, category_source = 'manual',

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/15]⎯

 FAIL  tests/comments-db/comments-db.test.ts > §6.5: nonmember, aal1 and anon cannot read or write comments
PostgresError: Można dodawać tylko transakcje gotówkowe lub importowane na konto bez połączenia bankowego.
 ❯ ErrorResponse node_modules/postgres/src/connection.js:815:30
 ❯ handle node_modules/postgres/src/connection.js:489:6
 ❯ Socket.data node_modules/postgres/src/connection.js:324:9
 ❯ cachedError node_modules/postgres/src/query.js:170:23
 ❯ new Query node_modules/postgres/src/query.js:36:24
 ❯ sql node_modules/postgres/src/index.js:112:11
 ❯ insertTransaction tests/rls/support.ts:378:23
    376|   rawPayloadId: string,
    377| ): Promise<string> {
    378|   return idOf(await tx`
       |                       ^
    379|     insert into public.transactions
    380|       (account_id, entry_reference, booking_date, transaction_date, tr…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/15]⎯

 FAIL  tests/comments-db/comments-db.test.ts > §9: pending hold accepts a comment; paired, expired, and nonexistent ids are refused
PostgresError: Można dodawać tylko transakcje gotówkowe lub importowane na konto bez połączenia bankowego.
 ❯ ErrorResponse node_modules/postgres/src/connection.js:815:30
 ❯ handle node_modules/postgres/src/connection.js:489:6
 ❯ Socket.data node_modules/postgres/src/connection.js:324:9
 ❯ cachedError node_modules/postgres/src/query.js:170:23
 ❯ new Query node_modules/postgres/src/query.js:36:24
 ❯ sql node_modules/postgres/src/index.js:112:11
 ❯ tests/comments-db/comments-db.test.ts:239:47
    237|       expect(result.refused).toBe(true);
    238|     }
    239|     const [fresh] = await tx<{ id: string }[]>`insert into public.tran…
       |                                               ^
    240|       (account_id, entry_reference, transaction_date, transaction_date…
    241|        status, amount_minor, currency, direction, raw_payload_id)

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/15]⎯

 FAIL  tests/holds-db/holds-carries.test.ts > job 5 step 2.2 carries > date pin: paired date resists member and service_role updates, even forged settings; unpaired date remains editable
PostgresError: W transakcji bankowej lub importowanej można zmieniać tylko kategorię i wyłączenie z sum.
 ❯ ErrorResponse node_modules/postgres/src/connection.js:815:30
 ❯ handle node_modules/postgres/src/connection.js:489:6
 ❯ Socket.data node_modules/postgres/src/connection.js:324:9
 ❯ cachedError node_modules/postgres/src/query.js:170:23
 ❯ new Query node_modules/postgres/src/query.js:36:24
 ❯ sql node_modules/postgres/src/index.js:112:11
 ❯ tests/holds-db/holds-carries.test.ts:230:17
    228|       for (const role of ["authenticated", "service_role"] as const) {
    229|         await become(tx, role, role === "authenticated" ? h.memberId :…
    230|         await tx`update public.transactions set transaction_date_resol…
       |                 ^
    231|         await becomeOwner(tx);
    232|         expect((await row(tx, booked)).transaction_date_resolved).toBe…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/15]⎯

 FAIL  tests/holds-db/holds-db.test.ts > §4.1 and §6 — pairing lifecycle and permissions > does not let a member alter hold_state or paired_with or execute pair_hold; anon is denied too
PostgresError: W transakcji bankowej lub importowanej można zmieniać tylko kategorię i wyłączenie z sum.
 ❯ ErrorResponse node_modules/postgres/src/connection.js:815:30
 ❯ handle node_modules/postgres/src/connection.js:489:6
 ❯ Socket.data node_modules/postgres/src/connection.js:324:9
 ❯ cachedError node_modules/postgres/src/query.js:170:23
 ❯ new Query node_modules/postgres/src/query.js:36:24
 ❯ sql node_modules/postgres/src/index.js:112:11
 ❯ tests/holds-db/holds-db.test.ts:219:15
    217|       const bookedId = await bank(tx, h, "BOOK");
    218|       await become(tx, "authenticated", h.memberId);
    219|       await tx`update public.transactions set hold_state = 'expired', …
       |               ^
    220|         where id = ${holdId}`;
    221|       expect(await state(tx, holdId)).toMatchObject({ hold_state: "pen…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/15]⎯

 FAIL  tests/holds-db/holds-db.test.ts > §4.1 and §6 — pairing lifecycle and permissions > refuses a member status change with 42501, but permits naming the same status
AssertionError: expected true to be false // Object.is equality

- Expected
+ Received

- false
+ true

 ❯ tests/holds-db/holds-db.test.ts:323:33
    321|       const unchanged = await attempt(tx, (sp) => sp`update public.tra…
    322|         set status = 'HOLD', merchant_display = 'Invented renamed card…
    323|       expect(unchanged.refused).toBe(false);
       |                                 ^
    324|       expect(await state(tx, holdId)).toMatchObject({ status: "HOLD", …
    325|         merchant_display: "Invented renamed card shop" });
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/holds-db/holds-db.test.ts:313:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[6/15]⎯

 FAIL  tests/month-lock/month-lock.test.ts > Soft close AC1/AC2 — member writes in a closed month > accepts bank category, exclusion and date moves while closed
AssertionError: W transakcji bankowej lub importowanej można zmieniać tylko kategorię i wyłączenie z sum.: expected true to be false // Object.is equality

- Expected
+ Received

- false
+ true

 ❯ allowed tests/month-lock/month-lock.test.ts:53:65
     51| async function allowed(tx: TransactionSql, body: (sp: TransactionSql) …
     52|   const result = await attempt(tx, async (sp) => { await body(sp); ret…
     53|   expect(result.refused, result.message ?? "statement refused").toBe(f…
       |                                                                 ^
     54| }
     55|
 ❯ tests/month-lock/month-lock.test.ts:119:7
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/month-lock/month-lock.test.ts:110:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[7/15]⎯

 FAIL  tests/month-lock/month-lock.test.ts > Soft close AC1/AC2 — member writes in a closed month > accepts cash insert, edit, delete and both date moves while closed
AssertionError: W transakcji bankowej lub importowanej można zmieniać tylko kategorię i wyłączenie z sum.: expected true to be false // Object.is equality

- Expected
+ Received

- false
+ true

 ❯ allowed tests/month-lock/month-lock.test.ts:53:65
     51| async function allowed(tx: TransactionSql, body: (sp: TransactionSql) …
     52|   const result = await attempt(tx, async (sp) => { await body(sp); ret…
     53|   expect(result.refused, result.message ?? "statement refused").toBe(f…
       |                                                                 ^
     54| }
     55|
 ❯ tests/month-lock/month-lock.test.ts:148:7
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/month-lock/month-lock.test.ts:135:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[8/15]⎯

 FAIL  tests/month-lock/month-lock.test.ts > Soft close AC3/AC4 and §6.2 — service role > allows category and exclusion writes without a hold exception
PostgresError: W transakcji bankowej lub importowanej można zmieniać tylko kategorię i wyłączenie z sum.
 ❯ ErrorResponse node_modules/postgres/src/connection.js:815:30
 ❯ handle node_modules/postgres/src/connection.js:489:6
 ❯ Socket.data node_modules/postgres/src/connection.js:324:9
 ❯ cachedError node_modules/postgres/src/query.js:170:23
 ❯ new Query node_modules/postgres/src/query.js:36:24
 ❯ sql node_modules/postgres/src/index.js:112:11
 ❯ tests/month-lock/month-lock.test.ts:218:15
    216|       await becomeOwner(tx);
    217|       await become(tx, "authenticated", h.memberId);
    218|       await tx`update public.transactions set amount_minor = 2300 wher…
       |               ^
    219|       await becomeOwner(tx);
    220|       await tx`update public.transactions set category_id = null, cate…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[9/15]⎯

 FAIL  tests/rls/household-access.test.ts > AC27 — a provisioned household user reads and writes every row > lets a provisioned user read, insert, update and delete in transactions
AssertionError: a provisioned user must be able to insert into transactions: expected true to be false // Object.is equality

- Expected
+ Received

- false
+ true

 ❯ tests/rls/household-access.test.ts:88:91
     86|           return [];
     87|         });
     88|         expect(insert.refused, `a provisioned user must be able to ins…
       |                                                                                           ^
     89|
     90|         const update = await attempt(
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/rls/household-access.test.ts:73:7

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[10/15]⎯

 FAIL  tests/seen-db/clearing.test.ts > AC2 Ignoruj on and off clear once; no-op and unrelated edit do not clear
PostgresError: W transakcji bankowej lub importowanej można zmieniać tylko kategorię i wyłączenie z sum.
 ❯ ErrorResponse node_modules/postgres/src/connection.js:815:30
 ❯ handle node_modules/postgres/src/connection.js:489:6
 ❯ Socket.data node_modules/postgres/src/connection.js:324:9
 ❯ cachedError node_modules/postgres/src/query.js:170:23
 ❯ new Query node_modules/postgres/src/query.js:36:24
 ❯ sql node_modules/postgres/src/index.js:112:11
 ❯ tests/seen-db/clearing.test.ts:100:13
     98|     const other = await insertTransaction(tx, h.accountId, h.rawPayloa…
     99|     await become(tx, "authenticated", h.memberId);
    100|     await tx`update public.transactions set description_raw = 'Invente…
       |             ^
    101|       where id = ${h.transactionId}`;
    102|     await tx`update public.transactions set category_id = category_id,

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[11/15]⎯

 FAIL  tests/seen-db/seen-db.test.ts > §6.1 inserted_at > forces now on member insert; rejects a changed update but permits same-value and ordinary updates
PostgresError: Można dodawać tylko transakcje gotówkowe lub importowane na konto bez połączenia bankowego.
 ❯ ErrorResponse node_modules/postgres/src/connection.js:815:30
 ❯ handle node_modules/postgres/src/connection.js:489:6
 ❯ Socket.data node_modules/postgres/src/connection.js:324:9
 ❯ cachedError node_modules/postgres/src/query.js:170:23
 ❯ new Query node_modules/postgres/src/query.js:36:24
 ❯ sql node_modules/postgres/src/index.js:112:11
 ❯ tests/seen-db/seen-db.test.ts:206:72
    204|       const h = await seedHousehold(tx);
    205|       await become(tx, "authenticated", h.memberId);
    206|       const [created] = await tx<{ id: string; inserted_at: string }[]…
       |                                                                        ^
    207|         (account_id, entry_reference, booking_date, transaction_date_r…
    208|          direction, raw_payload_id, inserted_at)

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[12/15]⎯

 FAIL  tests/sosna-78/pairs-db.test.ts > #78 switch, access, and stored pair invariants > AC22: direct writes reject invalid shape and an evidence-free automatic-looking pair
 FAIL  tests/sosna-78/pairs-db.test.ts > #78 end-to-end planner -> database writer and carry > AC26/27: a failed run preserves unpaired candidates; an unrelated later trigger catches them all
PostgresError: Można dodawać tylko transakcje gotówkowe lub importowane na konto bez połączenia bankowego.
 ❯ ErrorResponse node_modules/postgres/src/connection.js:815:30
 ❯ handle node_modules/postgres/src/connection.js:489:6
 ❯ Socket.data node_modules/postgres/src/connection.js:324:9
 ❯ cachedError node_modules/postgres/src/query.js:170:23
 ❯ new Query node_modules/postgres/src/query.js:36:24
 ❯ sql node_modules/postgres/src/index.js:112:11
 ❯ add tests/sosna-78/pairs-db.test.ts:42:43
     40|   const category = opts.category ?? null;
     41|   const status = opts.status ?? "BOOK";
     42|   const [row] = await tx<{ id: string }[]>`insert into public.transact…
       |                                           ^
     43|     (account_id, entry_reference, booking_date, transaction_date, tran…
     44|      status, amount_minor, currency, direction, raw_payload_id, counte…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[13/15]⎯

 FAIL  tests/sosna-85/pairs-manual.test.ts > #85 member link and break > AC33: each stated refusal code leaves no pair or break mark
AssertionError: PR007 for 1ed9a9e6-ae68-4695-a9a0-a2c4ee4268f9 2f029be7-878b-40be-8cfb-6c937c3b1ba6: expected null to be 'PR007' // Object.is equality

- Expected:
"PR007"

+ Received:
null

 ❯ tests/sosna-85/pairs-manual.test.ts:319:54
    317|       for (const [a, b, code] of cases) {
    318|         const result = await attempt(tx, sp => sp`select public.link_o…
    319|         expect(result.code, `${code} for ${a} ${b}`).toBe(code);
       |                                                      ^
    320|         expect(await memberIds(tx, [debit, good])).toEqual([]);
    321|         expect(await tx`select id from public.transaction_pairs`).toHa…
 ❯ tests/rls/support.ts:84:27
 ❯ scope node_modules/postgres/src/index.js:260:18
 ❯ sql.begin node_modules/postgres/src/index.js:243:14
 ❯ inRolledBackTransaction tests/rls/support.ts:83:5
 ❯ tests/sosna-85/pairs-manual.test.ts:297:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[14/15]⎯


 Test Files  10 failed | 197 passed (207)
      Tests  15 failed | 3112 passed | 1 skipped (3128)
   Start at  01:08:30
   Duration  176.93s (transform 1.34s, setup 0ms, import 4.52s, tests 161.76s, environment 7ms)

```

## External-copy mutation output

```text
baseline: exit=0, passed=99, failed=0
retap-wrong-via: exit=1, passed=84, failed=15
  CAUGHT: #142 pre-move scroll 0 → 0 (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 0 → 0 (screen takes re-tap=true)
  CAUGHT: #142 pre-move scroll 1 → 1-200 (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 1 → 1-200 (screen takes re-tap=true)
  CAUGHT: #142 pre-move scroll 200 → 1-200 (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 200 → 1-200 (screen takes re-tap=true)
  CAUGHT: #142 pre-move scroll 201 → 201-600 (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 201 → 201-600 (screen takes re-tap=true)
  CAUGHT: #142 pre-move scroll 600 → 201-600 (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 600 → 201-600 (screen takes re-tap=true)
  CAUGHT: #142 pre-move scroll 601 → 600+ (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 601 → 600+ (screen takes re-tap=true)
  CAUGHT: #142 same-screen re-tap uses the route template /
  CAUGHT: #142 same-screen re-tap uses the route template /miesiac
  CAUGHT: #142 same-screen re-tap uses the route template /wiecej
retap-reads-after-move: exit=1, passed=89, failed=10
  CAUGHT: #142 pre-move scroll 1 → 1-200 (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 1 → 1-200 (screen takes re-tap=true)
  CAUGHT: #142 pre-move scroll 200 → 1-200 (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 200 → 1-200 (screen takes re-tap=true)
  CAUGHT: #142 pre-move scroll 201 → 201-600 (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 201 → 201-600 (screen takes re-tap=true)
  CAUGHT: #142 pre-move scroll 600 → 201-600 (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 600 → 201-600 (screen takes re-tap=true)
  CAUGHT: #142 pre-move scroll 601 → 600+ (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 601 → 600+ (screen takes re-tap=true)
retap-always-zero: exit=1, passed=89, failed=10
  CAUGHT: #142 pre-move scroll 1 → 1-200 (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 1 → 1-200 (screen takes re-tap=true)
  CAUGHT: #142 pre-move scroll 200 → 1-200 (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 200 → 1-200 (screen takes re-tap=true)
  CAUGHT: #142 pre-move scroll 201 → 201-600 (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 201 → 201-600 (screen takes re-tap=true)
  CAUGHT: #142 pre-move scroll 600 → 201-600 (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 600 → 201-600 (screen takes re-tap=true)
  CAUGHT: #142 pre-move scroll 601 → 600+ (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 601 → 600+ (screen takes re-tap=true)
scroll-boundary-200: exit=1, passed=97, failed=2
  CAUGHT: #142 pre-move scroll 200 → 1-200 (screen takes re-tap=false)
  CAUGHT: #142 pre-move scroll 200 → 1-200 (screen takes re-tap=true)
catalogue-drops-retap-scroll: exit=1, passed=97, failed=2
  CAUGHT: #142: re-tap accepts each scroll bucket and the new via, never raw scroll coordinates
  CAUGHT: A1/A2 catalogue from approved §0/§2 screen_viewed: accepts every approved enum and ergonomics value; rejects unknown values
catalogue-drops-rename: exit=1, passed=97, failed=2
  CAUGHT: #143: cash_rename and cash flow comment flags survive sanitization without content
  CAUGHT: A1/A2 catalogue from approved §0/§2 detail_action: accepts every approved enum and ergonomics value; rejects unknown values
catalogue-drops-comment-flag: exit=1, passed=98, failed=1
  CAUGHT: #143: cash_rename and cash flow comment flags survive sanitization without content
comment-always-false: exit=1, passed=97, failed=2
  CAUGHT: #143 cash_new saved: comment " Invented private comment " gives with_comment=true once, including after leaving
  CAUGHT: #143 cash_new saved: comment " \n\t  " gives with_comment=true once, including after leaving
comment-always-true: exit=1, passed=96, failed=3
  CAUGHT: #143 cash_edit saved: with_comment is false, even when the entry already has a comment
  CAUGHT: #143 cash_new saved: comment " \r\n\t " gives with_comment=false once, including after leaving
  CAUGHT: #143 cash_new saved: comment "" gives with_comment=false once, including after leaving
partial-save-claims-comment: exit=1, passed=98, failed=1
  CAUGHT: #143 partial save: failed comment on an entry that remains saved reports saved/false once and blocks a duplicate save
abandon-omits-comment-flag: exit=1, passed=94, failed=5
  CAUGHT: #143 abandon with a typed comment: with_comment is false
  CAUGHT: #143 cash_edit: pagehide then unmount sends abandoned/false only once
  CAUGHT: #143 cash_new: pagehide then unmount sends abandoned/false only once
  CAUGHT: #143 refused save: emits no saved flow; leaving reports abandoned/false
  CAUGHT: #143 thrown save: emits no saved flow; leaving reports abandoned/false
saved-omits-properties: exit=1, passed=93, failed=6
  CAUGHT: #143 cash_edit saved: with_comment is false, even when the entry already has a comment
  CAUGHT: #143 cash_new saved: comment " Invented private comment " gives with_comment=true once, including after leaving
  CAUGHT: #143 cash_new saved: comment " \n\t  " gives with_comment=true once, including after leaving
  CAUGHT: #143 cash_new saved: comment " \r\n\t " gives with_comment=false once, including after leaving
  CAUGHT: #143 cash_new saved: comment "" gives with_comment=false once, including after leaving
  CAUGHT: #143 partial save: failed comment on an entry that remains saved reports saved/false once and blocks a duplicate save
rename-event-before-success: exit=1, passed=97, failed=2
  CAUGHT: #143 cash_rename: refused rename sends no action
  CAUGHT: #143 cash_rename: thrown rename sends no action
rename-event-missing: exit=1, passed=97, failed=2
  CAUGHT: #143 cash_rename " \t ": waits for successful persistence, emits one action, never the name or row id
  CAUGHT: #143 cash_rename "Private renamed name": waits for successful persistence, emits one action, never the name or row id
restored: exit=0, passed=99, failed=0
All 14 mutants caught. Artifacts: /var/folders/l_/s88cyjj926qdrzl000_hbqqr0000gp/T/finhub-task22-mutants-zWboC7
```

## Database after cleanup

```text
auth.schema_migrations: 82 (schema default)
private.carry_settings: 1 (schema default)
private.notify_settings: 1 (schema default)
public.manual_items: 3 (schema default)
public.pairing_settings: 1 (schema default)
PASS: all household/auth fixture tables empty; schema defaults retained.
```

Does this step meet its criteria? **Yes.**
