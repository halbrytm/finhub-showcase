# #144 Iskra probe — independent verification, round 2

Target: `2605c25`, `scripts/iskra-probe/{index,summary}.ts`.
Contract: `.ai/review/iskra-144-probe.round2.md`, the original probe brief and its implementation brief.

**Verdict: No.** The original canaries are fixed, but currency values remain regex-filtered rather than allowlisted,
and an unmatched `--aspsp` echoes arbitrary input. These are separate from the explicitly permitted lower-case-key limitation.

Final focused suite: **77 passed, 5 failed (82 tests)**. All **9 mutations caught**, with an individually passing baseline
for each selected test. Typecheck passes; lint exits 0 with one pre-existing warning. No implementation was edited.

## Per-check verdicts and test evidence

Test names refer to files in this directory.

| Check | Verdict | Evidence |
|---|---|---|
| Re-run every round-1 canary | **Satisfied** | All 23 tests in `summary.test.ts`; the original unknown-flag and redirect-error canaries in `index.test.ts`; all original I/O, raw-byte, failure-path and counts tests pass. The only changed original expectation is the authorised bank-maximum correction below. Before that correction the unchanged suite gave 46 pass / 1 fail, solely the old zero-network expectation. |
| Product text never printed | **Satisfied** | Original `does not print a customer-bearing product: %s`, plus `withholds even product text identical to an approved code`: code-looking text, Unicode and 10,000-character input withheld; blank/non-string input handled; only presence/length shown. |
| Closed, per-field lists for account type, usage, balance type, direction, transaction status and session status | **Satisfied for these six gates** | `contains only independently verified ISO or EB codes`; six `%s uses its own list, not a union of valid codes` and six `%s rejects new code-shaped and malformed personal canaries` tests. `does not print an unlisted session status in the actual CLI` proves the session refusal output too. Canonical-code caveat below. |
| Every code filter is a closed allowlist; no personal value printed as currency | **Not satisfied** | Four failing `%s currency does not print an unassigned personal/code-shaped value: %s` tests: account and balance both print `EWA` and `XYZ`. `summary.ts:98-101` accepts every three-uppercase-letter string. |
| JSON keys restricted to `^[a-z][a-z_]{0,39}$` | **Satisfied** | Old key canaries pass; `allows 40 lower-case key characters but hides 41 and malformed nested keys` checks length boundaries, underscore-first, digits, uppercase, hyphen, non-ASCII, escape characters, nested account keys, balance and transaction inventories, and top-level diagnostics. |
| Lower-case holder-like key `zofia_fikcyjna` | **Prints; documented non-blocking limitation** | `prints the permitted lower-case holder-like key zofia_fikcyjna (documented limitation)` passes: it prints in account, balance and transaction inventories and in `topLevelKeys`; the value remains hidden. This is not a reason for the No. |
| Unknown arguments never echoed | **Satisfied** | Original `does not echo a secret supplied as an unknown flag` passes with the invented IBAN. |
| Redirect errors print only OAuth authorisation codes | **Satisfied** | Seven `prints only the OAuth error code %s, not error_description` positive controls; six `withholds unlisted redirect error %s` cases plus the original session-shaped canary. Denials stop after `/aspsps` and `/auth`; no session/data call. Description canaries remain out of stdout, stderr and requests.log. |
| No secret printed, including other argument error paths | **Not satisfied** | `does not echo an IBAN pasted as an unmatched --aspsp value` fails. `index.ts:533` prints `selection.requested` verbatim: `W katalogu PL nie ma banku o nazwie "PL00112233445566778899001122".` |
| Pre-network refusals / advertised bank maximum | **Satisfied under authorised round-2 correction** | Original `--help`, missing config, invalid/missing/zero days, blank bank, unknown flag, repository-path and symlink refusals all pass with zero fetch calls. Renamed maximum test asserts exit 1, maximum_consent_validity message, exactly one GET `/aspsps`, and no `/auth`, session or account call. |
| Raw output permissions, unchanged bytes, outside repo | **Satisfied** | `stores every response byte-for-byte outside the repository with directory 0700 and files 0600`; four `never logs secrets on %s failure and preserves received raw bytes`; later-HTTP-failure and invalid-key cases. Permissive umask, invalid UTF-8, whitespace/newlines and pagination are exercised. |
| Blank values absent, counts and floor | **Satisfied** | `counts blank strings as absent, including nested account numbers and remittance arrays`; `floors 199/200 to 99% in all printed shares`; `reports empty input without NaN, Infinity or a made-up 100%`; `counts duplicate rows, both directions and all observed statuses without deduplication`. |
| Required validation commands | **Typecheck/lint satisfied; standard npm test invocation blocked before Vitest** | Exact `npm test -- tests/iskra-probe` ran but its pretest could not access Docker. The identical focused Vitest selection ran with `npm_config_ignore_scripts=true` to bypass the database bootstrap. Its 5 assertion failures are implementation findings, not Docker errors. No stack start/restart/reset was attempted. |

## New adversarial cases and findings

1. **Currency is still an open, code-shaped text channel.** The invented holder-name canary `EWA` and unassigned code
   `XYZ` both print in the account currency line and balance currency histogram. Independently downloaded SIX List One
   contains 178 distinct currency/fund codes, including PLN and neither canary. This contradicts the round-2 claim
   that every code filter is a closed list; it is the same kind of code-shaped personal-value attack as round 1.
   No claim is made that Iskra has actually returned a holder name in its currency field.
2. **Recognised argument, unmatched bank:** the same invented IBAN hidden as an unknown flag is echoed if supplied as
   the value of `--aspsp`. The fake catalogue contains no such name. This is a reproducible CLI error-path leak, not
   an assertion about customer-bearing public catalogue entries.
3. **Per-field isolation and fresh canaries:** `EWA`, `XYZ`, `LENA_TESTOWA`, `PRIVATE_42`, an approved code with an
   appended holder, whitespace/newline/terminal escapes, lower-case variants, arrays, numbers and objects are rejected
   by each of the six enumerated gates. A valid code from another field is also rejected, with positive controls.
4. **Products and keys:** even otherwise approved code text is withheld as a product; short Unicode products report
   code-point length only. Lower-case holder-like keys print by the explicitly allowed grammar; malformed keys do not.
5. **OAuth:** each of RFC 6749's seven authorisation error codes prints; `invalid_client` (not an authorisation-response
   error in §4.1.2.1), unknown lower-case text, uppercase, suffix injection, trailing newline and IBAN do not. Secret-bearing
   `error_description` stays hidden.

## Independent code-list audit

I checked the public documentation rather than taking /cto's lists as evidence:

- [Enable Banking API reference](https://enablebanking.com/docs/api/reference/): direction, usage, session and balance
  codes are supported. The six EB cash types are a subset of the ISO cash list. **Its current transaction-status table
  lists seven entries, not eight: INFO is absent.** INFO is a documented balance/ISO code, so it is not a personal-data
  canary; nevertheless the claim that all eight are EB transaction statuses is not confirmed. The test explicitly
  records this exception instead of claiming field-specific documentation that does not exist.
- [ISO external code sets](https://www.iso20022.org/catalogue/additional-content-messages/external-code-sets), linked
  [XSD download](https://www.iso20022.org/sites/default/files/media/file/ExternalCodeSets_XSD.zip): archive member
  `2Q2026_externalcodesets_v3.xsd` contains 28 ExternalCashAccountType1Code values; all 23 probe cash-type entries are
  members. The probe's 12 balance codes are all present in EB's BalanceStatus table; ISO's external balance set alone
  is shorter. Thus these finite lists contain public standard/vendor codes, not arbitrary personal-looking strings.
- [SIX currency-code maintenance page](https://www.six-group.com/en/products-services/financial-information/market-reference-data/data-standards.html),
  linked [List One XML](https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml):
  parsed `Ccy` elements and independently established the 178-code count and EWA/XYZ absence. The probe does not consult
  this or any other currency list.
- [RFC 6749 §4.1.2.1](https://www.rfc-editor.org/rfc/rfc6749.html#section-4.1.2.1): all seven hardcoded OAuth entries match.

Public reference downloads only, no bank API. Snapshot SHA-256:

```text
9cfd783cb2d27ef9013bfba2815a505b28c25dc635a715c4f196593be64cf442  ExternalCodeSets_XSD.zip
33139b438657d1cee116ba737807ea71d19d6de4b90f799a09c56f0cc6a1b0ff  list-one.xml
```

## Changes to tests

Authorised changes to pre-existing expectations/tools:

1. `index.test.ts`: renamed the over-maximum-days test and changed zero calls to exactly one GET `/aspsps`, explicitly
   none to `/auth` or beyond. Original exit status and error-message assertions retained.
2. `mutations.mjs`: case 5 retargeted from removed `safeCode` code to `allowedCode`, removing its membership check.

Additional changes:

- `allowlists.test.ts`: 20 new tests, with independently checked public reference lists and new code/product/key/currency attacks.
- `index.test.ts`: 15 new tests; the fake runner accepts an invented error_description to test its suppression.
- `mutations.mjs`: four extra mutants (product, keys, OAuth, cross-field code union), and copies the new test file.
- This report. The round-1 report and all its canary assertions are retained.

New-test harness correction, not an implementation concession: a lower-case `book` assertion initially matched the
fixed schema label `booking_date`. I changed that check to compare value lines against a redacted-string control;
key inventory lines are asserted separately because object input legitimately creates nested key paths. An intermediate
comparison also exposed those extra key paths and was corrected accordingly. No real implementation failure was removed:
all five final failure assertions remain unchanged from their first run.

## Mutation testing

`node tests/iskra-probe/mutations.mjs`, exit 0. Each mutant was applied only to a throwaway copy outside the repository;
each selected test first passed unmodified, then failed by assertion. Copies are removed in `finally`.

| Mutation | Catching test | Result |
|---|---|---|
| Floor → round | `floors 199/200 to 99% in all printed shares` | Caught |
| Print application JWT | `--list-only performs exactly one fake catalogue call` | Caught |
| Decode raw bytes as text before saving | `never logs secrets on http failure and preserves received raw bytes` | Caught |
| File/log mode 0600 → 0644 | `stores every response byte-for-byte outside the repository with directory 0700 and files 0600` | Caught |
| Bypass allowedCode membership | Original IBAN-in-code-fields canary | Caught |
| Print product text | Original `Konto Zofia Fikcyjna` product canary | Caught |
| Permit uppercase JSON keys | Original `Zofia_Fikcyjna` key canary | Caught |
| Permit arbitrary redirect errors | Original session-shaped redirect-error canary | Caught |
| Union codes across fields | `cash_account_type uses its own list, not a union of valid codes` | Caught |

## Scope, unrequested work and limitations

- `git show 2605c25` changes only the expected two script files: no dependency, database, schema or app changes; no
  additional unrequested implementation work found in this round. Key inventories, date-format counts and malformed-row
  diagnostics already noted in round 1 remain; they earn no extra acceptance credit.
- No local database connection, query, reset, seed or write. Docker env preflight and npm pretest both lacked socket
  permission; neither reached the database. No database cleanup was needed because it was untouched.
- Every script run uses the fake-fetch preload; native fetch is not retained/called. Child HOME, config and raw-output
  overrides all point to temporary invented fixtures; explicit afterAll cleanup removes them. No forbidden data or
  credential directory was read. No real bank API was called.
- Interactive terminal echo, real Iskra payloads and the owner's actual consent flow were not exercised. Nothing here
  claims a successful real-bank measurement.

## Verbatim validation output

### npm run typecheck (exit 0)

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

### npm run lint (exit 0)

```text

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 1 problem (0 errors, 1 warning)
```

### npm test -- tests/iskra-probe (exit 1, pretest blocked)

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts

permission denied while trying to connect to the docker API at unix:///Users/owner/.orbstack/run/docker.sock
test-env: Docker (OrbStack) does not appear to be running. Start it, then run `npm test` again.
```

### npm_config_ignore_scripts=true npm test -- tests/iskra-probe (exit 1, full focused output)

```text

> finhub@0.1.0 test
> vitest run tests/iskra-probe


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/iskra-probe/index.test.ts (39 tests | 1 failed) 2813ms
     × does not echo an IBAN pasted as an unmatched --aspsp value 91ms
 ❯ tests/iskra-probe/allowlists.test.ts (20 tests | 4 failed) 9ms
     × account currency does not print an unassigned personal/code-shaped value: EWA 2ms
     × account currency does not print an unassigned personal/code-shaped value: XYZ 0ms
     × balance currency does not print an unassigned personal/code-shaped value: EWA 0ms
     × balance currency does not print an unassigned personal/code-shaped value: XYZ 0ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 5 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/iskra-probe/allowlists.test.ts > Iskra probe round-2 currency privacy > account currency does not print an unassigned personal/code-shaped value: EWA
AssertionError: expected '  fixture:\n    cash_account_type: (b…' not to contain 'EWA'

- Expected
+ Received

- EWA
+   fixture:
+     cash_account_type: (brak) · product: (brak) · usage: (brak) · waluta: EWA
+     IBAN: nie
+     pola z wartością: currency

 ❯ tests/iskra-probe/allowlists.test.ts:112:33
    110|     it.each(["EWA", "XYZ"])(`${field} currency does not print an unass…
    111|       expect(render("PLN")).toContain("PLN");
    112|       expect(render(value)).not.toContain(value);
       |                                 ^
    113|     });
    114|   }

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/5]⎯

 FAIL  tests/iskra-probe/allowlists.test.ts > Iskra probe round-2 currency privacy > account currency does not print an unassigned personal/code-shaped value: XYZ
AssertionError: expected '  fixture:\n    cash_account_type: (b…' not to contain 'XYZ'

- Expected
+ Received

- XYZ
+   fixture:
+     cash_account_type: (brak) · product: (brak) · usage: (brak) · waluta: XYZ
+     IBAN: nie
+     pola z wartością: currency

 ❯ tests/iskra-probe/allowlists.test.ts:112:33
    110|     it.each(["EWA", "XYZ"])(`${field} currency does not print an unass…
    111|       expect(render("PLN")).toContain("PLN");
    112|       expect(render(value)).not.toContain(value);
       |                                 ^
    113|     });
    114|   }

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/5]⎯

 FAIL  tests/iskra-probe/allowlists.test.ts > Iskra probe round-2 currency privacy > balance currency does not print an unassigned personal/code-shaped value: EWA
AssertionError: expected '  salda: 1 · balance_type: (brak): 1 …' not to contain 'EWA'

- Expected
+ Received

- EWA
+   salda: 1 · balance_type: (brak): 1 · waluta: EWA: 1
+     z reference_date: 0/1 (0%)
+     pola: balance_amount: 1

 ❯ tests/iskra-probe/allowlists.test.ts:112:33
    110|     it.each(["EWA", "XYZ"])(`${field} currency does not print an unass…
    111|       expect(render("PLN")).toContain("PLN");
    112|       expect(render(value)).not.toContain(value);
       |                                 ^
    113|     });
    114|   }

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/5]⎯

 FAIL  tests/iskra-probe/allowlists.test.ts > Iskra probe round-2 currency privacy > balance currency does not print an unassigned personal/code-shaped value: XYZ
AssertionError: expected '  salda: 1 · balance_type: (brak): 1 …' not to contain 'XYZ'

- Expected
+ Received

- XYZ
+   salda: 1 · balance_type: (brak): 1 · waluta: XYZ: 1
+     z reference_date: 0/1 (0%)
+     pola: balance_amount: 1

 ❯ tests/iskra-probe/allowlists.test.ts:112:33
    110|     it.each(["EWA", "XYZ"])(`${field} currency does not print an unass…
    111|       expect(render("PLN")).toContain("PLN");
    112|       expect(render(value)).not.toContain(value);
       |                                 ^
    113|     });
    114|   }

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/5]⎯

 FAIL  tests/iskra-probe/index.test.ts > Iskra probe fake-fetch I/O and secrecy > does not echo an IBAN pasted as an unmatched --aspsp value
AssertionError: expected 'Sonda Iskra (#144, krok 1) — pomiar ksz…' not to contain 'PL00112233445566778899001122'

- Expected
+ Received

- PL00112233445566778899001122
+ Sonda Iskra (#144, krok 1) — pomiar kształtu danych z Enable Banking. Nic nie zapisuje w bazie.
+ Surowe odpowiedzi: /var/folders/r6/vl1kllz137jf0f_jqzmq760c0000gn/T/finhub-iskra-verifier-Er3oKL/39/raw/2026-10-24T19-51-57-742Z (poza repozytorium, katalog 0700, pliki 0600).
+ Tryb --list-only: jedno zapytanie, GET /aspsps?country=PL — nie zużywa dostępu PSD2, bez logowania w banku.
+
+ Banki w katalogu PL: 1. Nazwy zawierające „Iskra” (1):
+   - Iskra Invented Bank
+ W katalogu PL nie ma banku o nazwie "PL00112233445566778899001122".
+ Zapisano już 1 plików w /var/folders/r6/vl1kllz137jf0f_jqzmq760c0000gn/T/finhub-iskra-verifier-Er3oKL/39/raw/2026-10-24T19-51-57-742Z (lista w requests.log).
+

 ❯ expectNoSecrets tests/iskra-probe/index.test.ts:98:22
     96| function expectNoSecrets(text: string, requests: Request[]) {
     97|   for (const secret of [appId, sessionId, uid, iban, continuation, pem…
     98|     expect(text).not.toContain(secret);
       |                      ^
     99|   expect(text).not.toContain("BEGIN PRIVATE KEY");
    100|   expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z…
 ❯ tests/iskra-probe/index.test.ts:279:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/5]⎯


 Test Files  2 failed | 1 passed (3)
      Tests  5 failed | 77 passed (82)
   Start at  21:51:54
   Duration  3.06s (transform 27ms, setup 0ms, import 45ms, tests 2.83s, environment 0ms)
```

### node tests/iskra-probe/mutations.mjs (exit 0)

```text
round instead of floor: baseline PASS; mutant CAUGHT; test: floors 199/200
 Test Files  1 failed | 2 skipped (3)
      Tests  1 failed | 81 skipped (82)
AssertionError: expected '199/200 (100%)' to be '199/200 (99%)' // Object.is equality
log the application JWT: baseline PASS; mutant CAUGHT; test: performs exactly one fake catalogue call
 Test Files  1 failed | 2 skipped (3)
      Tests  1 failed | 81 skipped (82)
AssertionError: expected 'Sonda Iskra (#144, krok 1) — pomiar ksz…' not to contain 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiIsI…'
decode raw bytes as UTF-8: baseline PASS; mutant CAUGHT; test: never logs secrets on http failure
 Test Files  1 failed | 2 skipped (3)
      Tests  1 failed | 81 skipped (82)
AssertionError: expected Buffer[ 105, 110, 118, 101, 110, …(1750) ] to deeply equal Buffer[ 105, 110, 118, 101, 110, …(1746) ]
world-readable raw files: baseline PASS; mutant CAUGHT; test: stores every response byte-for-byte
 Test Files  1 failed | 2 skipped (3)
      Tests  1 failed | 81 skipped (82)
AssertionError: expected 420 to be 384 // Object.is equality
allow IBANs through allowedCode: baseline PASS; mutant CAUGHT; test: personal values smuggled into code fields: PL00112233445566778899001122
 Test Files  1 failed | 2 skipped (3)
      Tests  1 failed | 81 skipped (82)
AssertionError: expected '  fixture:\n    cash_account_type: PL…' not to contain 'PL00112233445566778899001122'
print product text: baseline PASS; mutant CAUGHT; test: does not print a customer-bearing product: Konto Zofia Fikcyjna
 Test Files  1 failed | 2 skipped (3)
      Tests  1 failed | 81 skipped (82)
AssertionError: expected '  fixture:\n    cash_account_type: (b…' not to contain 'Konto Zofia Fikcyjna'
allow uppercase JSON keys: baseline PASS; mutant CAUGHT; test: does not print a personal value used as a JSON key: Zofia_Fikcyjna
 Test Files  1 failed | 2 skipped (3)
      Tests  1 failed | 81 skipped (82)
AssertionError: expected '  fixture:\n    cash_account_type: (b…' not to contain 'Zofia_Fikcyjna'
allow arbitrary redirect error text: baseline PASS; mutant CAUGHT; test: does not echo a session-shaped secret in a bank redirect error
 Test Files  1 failed | 2 skipped (3)
      Tests  1 failed | 81 skipped (82)
AssertionError: expected 'Sonda Iskra (#144, krok 1) — pomiar ksz…' not to contain 'invented_session_private_canary'
share valid codes between unrelated fields: baseline PASS; mutant CAUGHT; test: cash_account_type uses its own list, not a union
 Test Files  1 failed | 2 skipped (3)
      Tests  1 failed | 81 skipped (82)
AssertionError: expected '  fixture:\n    cash_account_type: DB…' not to contain 'DBIT'
```

Does this step meet its criteria? **No.**
