# Bootstrap first-sync offer — independent verification

Commit under review: `1dd7289891f2796f8e87dc8cd84fb90ba966341c` (24 added lines, independently checked with `git show --numstat`). Brief: `.ai/review/bootstrap-sync-offer.md`; no feature spec exists for this task.

## Verdict by criterion

Tests below are in `tests/bootstrap/first-sync-offer.test.ts` unless noted.

| Criterion | Verdict | Evidence |
| --- | --- | --- |
| B1 | **Not satisfied for the complete B5 local-host set** | `B1/B5 local host 127.0.0.1 ...` and `... localhost ...` pass: question after save, exact default endpoint, one POST carrying the committed connection id. `... [::1] ...` fails `assertSaved`: expected exit 0, received 1; cannot save or reach the question. This is a pre-existing driver defect, reproduced against the parent commit, not a regression in the new predicate. |
| B2 | **Satisfied on reachable database targets** | Three `B2 explicit functions URL ...` cases: IPv4 local, controlled non-local alias and pooler hostname. Each asks with the supplied URL and sends exactly one sync request there for the new connection. IPv6 transport has the B1 limitation; no claim that this change repairs that transport. |
| B3 | **Satisfied** | Eight `B3/B5 non-local ...` cases cover unset and empty URL for four non-local names, including both lookalikes and the pooler. Exit 0, exact schedule text after save, no question, only the three fake bank requests. Two `B3 functions URL ... leaves exactly B1's saved ... fields` cases compare every stored connection/account field except generated ids/timestamps; account ownership is checked separately by `accountsOf`. |
| B4 | **Not satisfied** | Refused-save (two hosts), inactive-session (two hosts), and non-local reuse tests pass. All 152 pre-existing bootstrap-filter tests pass. Typecheck passes. However, the required full `npm test -- bootstrap` exits 1: 174 passed, 1 failed. |
| B5 | **Satisfied for host classification** | `B5 classifier recognises IPv6 independently of the Postgres transport` evaluates the actual private predicate without running main: exact local hosts accepted; lookalikes and pooler rejected, with both unset and empty URL. Executable IPv4/localhost and lookalike tests also prove the integration. The independent IPv6 executable test remains failing rather than hiding the transport defect. |

**Blocking finding:** an IPv6-literal database URL is broken before the new gate is reached. `postgres` 3.4.9 splits the URL hostname on `:`, turning `[::1]` into `[`. The test's fail-closed TCP guard intercepts that invalid target before DNS/TCP. The guard's error text is test-generated; the independently inspected driver's parsed host is the evidence for the defect. The predicate itself returns true correctly for `[::1]`. Bootstrap constructs the client at `scripts/bootstrap-connection/index.ts:448`; the active-session plan at line 454 first needs a connection, before any save or first-sync decision (lines 595–605).

The mutation runner executes the same IPv6 test against a disposable copy of `1dd72898^`: the identical failure establishes that this predates the change. The failing test is retained. No implementation repair or dependency change was made.

## Adversarial checks and containment

- Unset versus `FINHUB_SYNC_FUNCTIONS_URL=""`: both tested independently for all four non-local hostnames; no sync and persisted rows match B1.
- `127.0.0.1.example.com` and `localhost.attacker.test`: neither is treated as local.
- `aws-0-eu-central-1.pooler.supabase.com`: both the skipped-offer path and an explicit-functions-URL positive control pass. It is an in-process alias, never resolved or contacted.
- Malformed database URL: exit 1 with `Invalid URL`, no plan/save/offer/schedule/sync. It fails during `postgres(databaseUrl, { max: 1 })` URL parsing at line 448, **before connecting**, not in the later `new URL` catch in `mayOfferFirstSync`.
- Refused save and inactive session never show the new schedule message and never sync; non-local reauthorisation reuses the same account ids and expires the old connection.
- Positive sync tests prove the HTTP recorder can see a sync request; the no-request assertions are not based on an unexercised recorder.
- Only the existing fake Enable Banking harness is used. Each child has a throwaway HOME and generated RSA key. Fetch is replaced before main loads. A separate child preload accepts only the local test DB port and a fixed set of loopback/test aliases; aliases are rewritten before DNS/TCP. No system hosts file, production database, real bank endpoint, real credentials or exports were used.
- Explicit fixture cleanup after each test, not rollback: child processes commit. Temporary mutation copies and child HOME directories are removed. Cleanup counts below are zero. Local stack stopped after all tests finished.

## Defect-class search: URL-based Postgres clients and IPv6

Search run:

```sh
git grep -n -E 'postgres\(' -- scripts
```

All seven hits are URL constructors with no host-normalisation override. For **each hit**, its actual constructor expression was evaluated with the invented URL `postgresql://postgres:invented@[::1]:54322/postgres`; only `.options.host` and `.options.port` were inspected. No query/socket was opened. Every constructor has the same defect, not merely bootstrap. Their broader workflows were not run in this review.

```text
scripts/bootstrap-connection/index.ts:448: IPv6 URL -> driver hosts=["["], ports=[54322] (no query or socket opened)
scripts/budget-import-2026/index.ts:745: IPv6 URL -> driver hosts=["["], ports=[54322] (no query or socket opened)
scripts/budget-import-2026/index.ts:766: IPv6 URL -> driver hosts=["["], ports=[54322] (no query or socket opened)
scripts/import-history/import-corrections.ts:228: IPv6 URL -> driver hosts=["["], ports=[54322] (no query or socket opened)
scripts/import-history/index.ts:580: IPv6 URL -> driver hosts=["["], ports=[54322] (no query or socket opened)
scripts/notify-test/index.ts:159: IPv6 URL -> driver hosts=["["], ports=[54322] (no query or socket opened)
scripts/seed-mixed-merchants/index.ts:348: IPv6 URL -> driver hosts=["["], ports=[54322] (no query or socket opened)
```

Search of the change's gate/configuration mechanism:

```sh
git grep -n -E 'FINHUB_SYNC_FUNCTIONS_URL|mayOfferFirstSync|resolveFunctionsUrl' -- scripts tests/bootstrap
git grep -n -E 'new URL\(.*\)\.hostname|hostname ===|host ===' -- scripts/bootstrap-connection scripts/run-sync
```

The only hostname classifier in this flow is `index.ts:178–186`, tested directly and through child runs. Its only call is after the inactive-session return at line 599, before the question at 608. The question uses the unchanged `resolveFunctionsUrl()`; the sync path uses that same resolver at `scripts/run-sync/run.ts:102`. The resolver at lines 31–32 treats an empty string as an empty URL rather than the default; B3 prevents reaching it for the non-local empty-URL cases. An empty functions URL with a local database remains a pre-existing unsupported sync configuration, not covered by B1's *unset* requirement or B3's *non-local* requirement. No broader validation of arbitrary functions URLs is claimed.

## Full requested bootstrap output (verbatim)

Command: `npm test -- bootstrap` (exit 1). The first sandbox-only attempt could not access Docker; the following completed run used approved local Docker access.

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run bootstrap


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/bootstrap/first-sync-offer.test.ts (23 tests | 1 failed) 2604ms
     × B1/B5 local host [::1] with URL unset offers and tak syncs the saved connection 74ms
Stopped services: [supabase_imgproxy_FinHubClaude supabase_pooler_FinHubClaude]
WARN: INBUCKET_URL is deprecated and will be removed in v3, use MAILPIT_URL instead.
A new version of Supabase CLI is available: v3.5.0 (currently installed v2.122.1)
We recommend updating regularly for new features and bug fixes: https://supabase.com/docs/guides/cli/getting-started#updating-the-supabase-cli

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B1/B5 local host [::1] with URL unset offers and tak syncs the saved connection
AssertionError: file:///path/to/finhub/tests/bootstrap/local-database-only.mjs:20
      throw new Error("postgres truncated the local IPv6 URL host [::1] to [ before TCP; no DNS or TCP attempted");
            ^

Error: postgres truncated the local IPv6 URL host [::1] to [ before TCP; no DNS or TCP attempted
    at net.Socket.connect (file:///path/to/finhub/tests/bootstrap/local-database-only.mjs:20:13)
    at Timeout.connect [as _onTimeout] (file:///path/to/finhub/node_modules/postgres/src/connection.js:354:12)

Node.js v24.21.0
: expected 1 to be +0 // Object.is equality

- Expected
+ Received

- 0
+ 1

 ❯ net.Socket.connect tests/bootstrap/local-database-only.mjs:20:13
 ❯ Timeout.connect [as _onTimeout] node_modules/postgres/src/connection.js:354:12
 ❯ assertSaved tests/bootstrap/first-sync-offer.test.ts:47:42
     45|
     46| async function assertSaved(result: RunResult) {
     47|   expect(result.exitCode, result.stderr).toBe(0);
       |                                          ^
     48|   const connections = await fixtureConnections(sql);
     49|   expect(connections).toHaveLength(1);
 ❯ assertOffered tests/bootstrap/first-sync-offer.test.ts:68:28
 ❯ tests/bootstrap/first-sync-offer.test.ts:122:11

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 7 passed (8)
      Tests  1 failed | 174 passed (175)
   Start at  15:37:14
   Duration  13.44s (transform 91ms, setup 0ms, import 201ms, tests 12.77s, environment 0ms)

```

## Typecheck output (verbatim)

Command: `npm run typecheck` (exit 0).

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

`git diff --check` and ESLint on all four changed/added test-code files also exited 0.

## Mutations and prior-commit control

Command: `node tests/bootstrap/first-sync-offer.mutations.mjs` (exit 0). The runner asserts each changed-copy run exits 1 with an assertion failure. It never mutates repository implementation files. Its IPv4 copy baseline passes. Seven deliberate faults were caught: always offer; never recognise local; ignore configured endpoint; substring hostname matching; accept empty URL as configured; return before saving; wrong schedule time. The final control reproduces the IPv6 failure on the parent commit.

Verbatim runner output (the runner intentionally prints assertion/result excerpts rather than entire individual Vitest logs):

```text
isolated-copy IPv4 baseline: PASS
always offer: CAUGHT
 Test Files  1 failed (1)
      Tests  2 failed | 21 skipped (23)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B3/B5 non-local bootstrap-db.test with functions URL null saves, schedules, never offers or syncs
AssertionError: expected 'Docelowa baza danych: postgresql://po…' not to contain 'Uruchomić teraz synchronizację'
 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B3/B5 non-local bootstrap-db.test with functions URL "" saves, schedules, never offers or syncs
AssertionError: Nieoczekiwany błąd: TypeError: Invalid URL
never recognise local DB: CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 22 skipped (23)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B1/B5 local host 127.0.0.1 with URL unset offers and tak syncs the saved connection
AssertionError: expected 'Docelowa baza danych: postgresql://po…' to contain 'Uruchomić teraz synchronizację tego p…'
ignore explicit functions URL: CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 22 skipped (23)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B2 explicit functions URL offers and calls that endpoint for database host bootstrap-db.test
AssertionError: expected 'Docelowa baza danych: postgresql://po…' to contain 'Uruchomić teraz synchronizację tego p…'
substring host matching: CAUGHT
 Test Files  1 failed (1)
      Tests  4 failed | 19 skipped (23)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B3/B5 non-local 127.0.0.1.example.com with functions URL null saves, schedules, never offers or syncs
AssertionError: expected 'Docelowa baza danych: postgresql://po…' not to contain 'Uruchomić teraz synchronizację'
 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B3/B5 non-local 127.0.0.1.example.com with functions URL "" saves, schedules, never offers or syncs
 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B3/B5 non-local localhost.attacker.test with functions URL "" saves, schedules, never offers or syncs
AssertionError: Nieoczekiwany błąd: TypeError: Invalid URL
 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B3/B5 non-local localhost.attacker.test with functions URL null saves, schedules, never offers or syncs
AssertionError: expected 'Docelowa baza danych: postgresql://po…' not to contain 'Uruchomić teraz synchronizację'
empty functions URL treated as configured: CAUGHT
 Test Files  1 failed (1)
      Tests  1 failed | 1 passed | 21 skipped (23)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B3/B5 non-local bootstrap-db.test with functions URL "" saves, schedules, never offers or syncs
AssertionError: Nieoczekiwany błąd: TypeError: Invalid URL
skip before committing the save: CAUGHT
 Test Files  1 failed (1)
      Tests  2 failed | 21 skipped (23)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B3/B5 non-local bootstrap-db.test with functions URL null saves, schedules, never offers or syncs
 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B3/B5 non-local bootstrap-db.test with functions URL "" saves, schedules, never offers or syncs
AssertionError: expected [] to have a length of 1 but got +0
wrong scheduled time: CAUGHT
 Test Files  1 failed (1)
      Tests  2 failed | 21 skipped (23)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B3/B5 non-local bootstrap-db.test with functions URL null saves, schedules, never offers or syncs
AssertionError: expected 'Docelowa baza danych: postgresql://po…' to contain 'Dane z tego połączenia przyjdą przy n…'
 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B3/B5 non-local bootstrap-db.test with functions URL "" saves, schedules, never offers or syncs
AssertionError: expected 'Docelowa baza danych: postgresql://po…' to contain 'Dane z tego połączenia przyjdą przy n…'
prior commit IPv6 control: SAME FAILURE before first-sync gating
 Test Files  1 failed (1)
      Tests  1 failed | 22 skipped (23)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/bootstrap/first-sync-offer.test.ts > bootstrap first-sync offer B1–B5 > B1/B5 local host [::1] with URL unset offers and tak syncs the saved connection
AssertionError: file:///path/to/finhub/tests/bootstrap/local-database-only.mjs:20
      throw new Error("postgres truncated the local IPv6 URL host [::1] to [ before TCP; no DNS or TCP attempted");
Error: postgres truncated the local IPv6 URL host [::1] to [ before TCP; no DNS or TCP attempted
```

## Cleanup evidence

Local-only read after the suite and mutations:

```sql
select 'fixture_connections' as fixture, count(*) from public.bank_connections where eb_session_id like 'test-sesja-%'
union all select 'fixture_accounts', count(*) from public.accounts where eb_account_uid like 'test-uid-%';
```

```text
       fixture       | count 
---------------------+-------
 fixture_connections |     0
 fixture_accounts    |     0
(2 rows)

```

## Unrequested work and limits

- No unrequested implementation work in the reviewed commit: only the documented predicate and its post-save gate/message (24 added lines). No change to `scripts/run-sync/run.ts`.
- The IPv6 driver defect is pre-existing, but prevents the full local-host behaviour and the required green command; it has not been silently waived.
- All verifier edits are under `tests/`. Existing unrelated untracked design assets were untouched. No browser/UI work, production run, deployment or commit was performed.

Does this step meet its criteria? no
