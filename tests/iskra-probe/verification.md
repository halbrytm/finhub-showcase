# #144 step 1 — independent verification

Target: commit `6015185`, `scripts/iskra-probe/index.ts` and `summary.ts`.
Contract: the supplied verification brief and `.ai/review/iskra-144-probe-impl.md` (a measurement before a feature spec).

**Verdict: No. Do not run this against real customer data yet.**

47 new tests: **39 pass, 8 fail**. Implementation files were not changed. No dependency was added.

## Per-criterion verdicts

Test names below refer to `summary.test.ts` or `index.test.ts` in this directory.

| Check | Verdict | Evidence |
|---|---|---|
| Nothing personal reaches printable summaries; try breaking `safeLabel`, `safeCode`, `safeKey` | **Not satisfied** | `does not print a customer-bearing product: Konto Zofia Fikcyjna` and `...: Zofia Fikcyjna` fail. `does not print personal values smuggled into code fields: ZOFIA_FIKCYJNA` fails. `does not print a personal value used as a JSON key: PL00112233445566778899001122` and `...: Zofia_Fikcyjna` fail. |
| No key, JWT, session id, account uid or IBAN in output/logs, including errors | **Not satisfied** | `does not echo a secret supplied as an unknown flag` prints the invented IBAN; `does not echo a session-shaped secret in a bank redirect error` prints the invented secret. Happy-path and generic HTTP/network/body-read/key-signing failure tests pass, including `requests.log` checks. |
| `--help` before network/config read | **Satisfied** | `--help succeeds without config or network`: exit 0, usage, zero intercepted calls with a missing config. |
| Missing `FINHUB_EB_ENV` file refused before network | **Satisfied** | `missing FINHUB_EB_ENV refuses without network`: exit 1, explicit missing-file refusal, zero calls. |
| Output inside repository refused before network | **Satisfied** | `refuses an output directory inside the repository before network`; `refuses an external symlink to the repository before network`. Both assert the specific refusal and zero calls. |
| Missing/zero/invalid/over-CLI-limit valid-days refused before network | **Satisfied** | Parameterized `refuses %s before network`: missing flag, missing value, zero, 10000, negative and fractional days. |
| Above the bank's advertised maximum refused before **any** network call | **Not satisfied as written** | `refuses valid-days above the bank's advertised maximum before ANY network call`: expected 0 calls, got 1 catalogue call. It does refuse before `/auth`. The advertised bank maximum is obtained from `/aspsps`; the implementation brief's ordering requires that call. This part of the verification brief conflicts with that ordering, not evidence of a PSD2 data request. |
| Empty/blank `--aspsp` and unknown flag refused before network | **Satisfied** | Parameterized `refuses %s before network`: empty string, whitespace-only equals-form, unknown flag. Refusal works; privacy of echoed unknown inputs fails separately above. |
| Directory 0700, all files/log 0600, response bytes unchanged, outside repository | **Satisfied** | `stores every response byte-for-byte outside the repository with directory 0700 and files 0600`; `never logs secrets on http failure and preserves received raw bytes`; corresponding invalid-JSON case. Tests use a permissive umask, whitespace/newlines, UTF-8 and invalid UTF-8 bytes `ff 00 80`. |
| Blank strings absent; shares floored, including 199/200 -> 99% | **Satisfied** | `counts blank strings as absent, including nested account numbers and remittance arrays`; `floors 199/200 to 99% in all printed shares`; `reports empty input without NaN, Infinity or a made-up 100%`; `counts duplicate rows, both directions and all observed statuses without deduplication`. |

## Findings

1. **Holder-like product strings are printed verbatim.** `summary.ts:78-86` rejects length/digits/email/control characters, not customer names. A short `Konto Zofia Fikcyjna` passes through and appears on the product line.
2. **Code-shaped personal strings pass.** `summary.ts:61-65` accepts `ZOFIA_FIKCYJNA`, which reaches account type/usage, balance type and transaction direction/status printouts. A regex for code shape does not establish that something is a public enumerated code.
3. **Identifier-shaped personal JSON keys pass.** `summary.ts:90-91` prints the invented IBAN and holder-like key. All account, balance and transaction inventories expose them.
4. **Unknown arguments are echoed without filtering.** `summary.ts:242-243` includes arbitrary input in its error message; an IBAN pasted as `--<IBAN>` is printed.
5. **Redirect errors are accepted by shape rather than a known-code list.** `index.ts:569-571` prints arbitrary lowercase/underscore text; an invented string also accepted as a session id by this probe reaches stderr through `error=`. This is an adversarial canary, not a claim that Iskra currently sends session ids in error codes.
6. **Bank maximum / zero-network requirement conflict.** `index.ts:534-538` checks after fetching the catalogue, before starting authorization. The test retains the supplied zero-network expectation; this must not be silently redefined as satisfied.

## Adversarial cases and results

- Invented IBAN, holder, amount, ISO date, description, long product: ordinary value fields withheld; holder-bearing short products leak.
- Code fields: IBAN, amount, date, newline and email rejected; uppercase underscore-separated holder leaks.
- JSON keys: date, newline and email withheld; IBAN and underscore-separated holder leak.
- CLI/paths: missing config, invalid days, empty/blank bank, unknown flag, direct repository path and external symlink into it all refuse without network. Unknown-argument text leaks its canary.
- Error responses: HTTP 503, malformed JSON, failed fetch and failed body read do not print response secrets or JWTs. HTTP/invalid JSON bytes are preserved verbatim. An HTTP 500 after session creation reports four saved responses without the session id/uid. Invalid private key refuses without printing its content.
- Redirect failure: arbitrary lowercase secret canary leaks.
- Empty input, duplicate rows, DBIT/CRDT, BOOK/HOLD, blank nested numbers and blank remittance arrays are counted as asserted. Every 199/200 printed share is 99%, not 100%.
- Happy path: independently observed **8 calls = 4 bootstrap + 2 account metadata/balance + 2 transaction pages**. Both pages are stored; the second request carries the continuation key without printing it.

## Mutation testing

Run: `node tests/iskra-probe/mutations.mjs`.

Five temporary copies outside the repository were tested. Each selected assertion first passed against the unchanged copy, then failed against its mutation. Copies were removed in `finally`. No live network or database was used.

| Mutation | Test that caught it |
|---|---|
| Floor -> round | `floors 199/200 to 99% in all printed shares` |
| Print application JWT in HTTP wrapper | `--list-only performs exactly one fake catalogue call` |
| Decode raw bytes as UTF-8 text before saving | `never logs secrets on http failure and preserves received raw bytes` |
| Raw file/log modes 0600 -> 0644 | `stores every response byte-for-byte outside the repository with directory 0700 and files 0600` |
| Allow IBAN through `safeCode` | `does not print personal values smuggled into code fields: PL00112233445566778899001122` |

## Scope, cleanup and limitations

- Only files under `tests/iskra-probe/` were added. No implementation, migration, dependency or configuration edit.
- `fake-fetch.mjs` replaces global fetch before loading the real entry point and never retains/calls native fetch. Scenarios, RSA key, config, raw output and request traces are invented and temporary. Child HOME and both probe path overrides point at throwaway locations. Temporary fixture directories are explicitly removed.
- No prohibited credential/export/raw-data path was read and no Enable Banking call was made. Actual Iskra payloads, bank authorization screens and interactive TTY echo were deliberately not exercised.
- Full `npm run check` passed typecheck, and lint had only the existing unused `_raw` warning in `tests/split-s2/figures.test.ts:156`. Vitest reported the eight new failures plus an additional failure in untouched `tests/speed-114/outputs.test.ts:221`, `changed/gap filters cannot leak new ids from broader cleared lookups or share clears across members` (three row ids returned, two expected). That additional failure was not attributed to a cause or repaired.
- The full suite left invented rows in the local database. Explicit cleanup: `npm run db:reset -- --local`, successful migration replay. Exact counts before verification and after cleanup were identical: `manual_items|3`, `pairing_settings|1`, `auth.users|0`; every other public table had zero rows. These are migration seed rows, not household data. This was a local reset to the initial seed-only state, not a row-by-row snapshot restore. The probe tests themselves never connect to a database.
- Additional output beyond the brief's explicit list: observed key inventories, date-format subcounts and malformed-entry/skipped-account diagnostics. These are findings, not extra acceptance credit; the key inventory introduces a demonstrated privacy leak. No app/schema changes appeared in the target commit.
- Test-harness correction: the initial raw-byte assertion paired alphabetically sorted filenames with request order. It was corrected to pair filenames using request-log order; the byte-equality expectation was not weakened. All implementation failures remain in the suite.
- `npm test -- iskra-probe` also selects the existing `pending-probe` path (12 additional passing tests). The exact path filter below selects only the 47 new tests.

## Verbatim output: `npm test -- tests/iskra-probe`

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run tests/iskra-probe


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/iskra-probe/index.test.ts (24 tests | 3 failed) 1499ms
     × refuses valid-days above the bank's advertised maximum before ANY network call 69ms
     × does not echo a secret supplied as an unknown flag 57ms
     × does not echo a session-shaped secret in a bank redirect error 69ms
 ❯ tests/iskra-probe/summary.test.ts (23 tests | 5 failed) 8ms
     × does not print a customer-bearing product: Konto Zofia Fikcyjna 2ms
     × does not print a customer-bearing product: Zofia Fikcyjna 0ms
     × does not print personal values smuggled into code fields: ZOFIA_FIKCYJNA 1ms
     × does not print a personal value used as a JSON key: PL00112233445566778899001122 0ms
     × does not print a personal value used as a JSON key: Zofia_Fikcyjna 1ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 8 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/iskra-probe/index.test.ts > Iskra probe pre-network refusals > refuses valid-days above the bank's advertised maximum before ANY network call
AssertionError: expected [ { path: '/aspsps', …(3) } ] to have a length of +0 but got 1

- Expected
+ Received

- 0
+ 1

 ❯ tests/iskra-probe/index.test.ts:149:29
    147|     expect(result.code).toBe(1);
    148|     expect(result.stderr).toContain("maximum_consent_validity");
    149|     expect(result.requests).toHaveLength(0);
       |                             ^
    150|   });
    151| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/8]⎯

 FAIL  tests/iskra-probe/index.test.ts > Iskra probe fake-fetch I/O and secrecy > does not echo a secret supplied as an unknown flag
AssertionError: expected 'Nieznany argument: "--PL0011223344556…' not to contain 'PL00112233445566778899001122'

- Expected
+ Received

- PL00112233445566778899001122
+ Nieznany argument: "--PL00112233445566778899001122".
+ Użycie:
+   node scripts/iskra-probe/index.ts --list-only [--aspsp "<dokładna nazwa>"]
+   node scripts/iskra-probe/index.ts --redirect-url <adres> --valid-days <liczba dni> [--aspsp "<dokładna nazwa>"]
+   node scripts/iskra-probe/index.ts --help
+
+   --list-only     tylko GET /aspsps?country=PL: nazwy banków zawierające „Iskra”, maksymalna długość zgody,
+                   typy PSU i metody autoryzacji. Nie zużywa dostępu PSD2, nie otwiera logowania w banku.
+   --aspsp         dokładna nazwa banku z listy (potrzebna, gdy nazw z „Iskra” jest kilka).
+   --redirect-url  adres przekierowania zarejestrowany w aplikacji Enable Banking (ten sam co przy bootstrapie).
+   --valid-days    żądana długość zgody w dniach (access.valid_until); bez wartości domyślnej.
+
+ Konfiguracja: ~/.config/finhub/eb.env (EB_APP_ID, EB_KEY_PATH), czytana tylko przez ścieżkę;
+   FINHUB_EB_ENV wskazuje inny plik. Surowe odpowiedzi: ~/.local/share/finhub/iskra-probe/<znacznik czasu>/;
+   FINHUB_ING_PROBE_DIR wskazuje inny katalog bazowy (zawsze poza repozytorium).
+

 ❯ expectNoSecrets tests/iskra-probe/index.test.ts:98:22
     96| function expectNoSecrets(text: string, requests: Request[]) {
     97|   for (const secret of [appId, sessionId, uid, iban, continuation, pem…
     98|     expect(text).not.toContain(secret);
       |                      ^
     99|   expect(text).not.toContain("BEGIN PRIVATE KEY");
    100|   expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z…
 ❯ tests/iskra-probe/index.test.ts:232:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/8]⎯

 FAIL  tests/iskra-probe/index.test.ts > Iskra probe fake-fetch I/O and secrecy > does not echo a session-shaped secret in a bank redirect error
AssertionError: expected 'Sonda Iskra (#144, krok 1) — pomiar ksz…' not to contain 'invented_session_private_canary'

- Expected
+ Received

- invented_session_private_canary
+ Sonda Iskra (#144, krok 1) — pomiar kształtu danych z Enable Banking. Nic nie zapisuje w bazie.
+ Surowe odpowiedzi: /var/folders/r6/vl1kllz137jf0f_jqzmq760c0000gn/T/finhub-iskra-verifier-Y9s9XE/24/raw/2026-10-24T19-40-46-683Z (poza repozytorium, katalog 0700, pliki 0600).
+ Przebieg: GET /aspsps → POST /auth → logujesz się w ekranach Iskra → wklejasz adres przekierowania tutaj →
+   POST /sessions → GET /sessions/{id} → dla każdego konta: /details, /balances, /transactions (90 dni).
+ To jest dostęp tuż po udzieleniu zgody, gdy jesteś przy komputerze: wszystkie zapytania o dane idą od razu.
+ Liczba zapytań: 4 + na każde konto (2 + liczba stron transakcji); dokładna liczba na końcu.
+ Wypisuję tylko kształty i liczby — żadnej kwoty, nazwy, numeru, opisu ani daty. Wynik można wkleić do czatu.
+
+ Banki w katalogu PL: 1. Nazwy zawierające „Iskra” (1):
+   - Iskra Invented Bank
+
+ Bank: Iskra Invented Bank
+   maximum_consent_validity: 86400 s (1 dni)
+   psu_types: ["personal"]
+   auth_methods (1):
+     "redirect"
+   klucze wpisu: auth_methods, maximum_consent_validity, name, psu_types
+
+ Żądana długość zgody: 1 dni.
+
+ Otwórz ten adres w przeglądarce i zaloguj się w Iskra:
+
+   https://example.invalid/authorize
+
+ Po zatwierdzeniu dostępu w Iskra wklej tutaj pełny adres przekierowania: Bank odmówił autoryzacji: error=invented_session_private_canary, żądana długość zgody: 1 dni. Nie ponawiam.
+ Zapisano już 2 plików w /var/folders/r6/vl1kllz137jf0f_jqzmq760c0000gn/T/finhub-iskra-verifier-Y9s9XE/24/raw/2026-10-24T19-40-46-683Z (lista w requests.log).
+

 ❯ expectNoSecrets tests/iskra-probe/index.test.ts:98:22
     96| function expectNoSecrets(text: string, requests: Request[]) {
     97|   for (const secret of [appId, sessionId, uid, iban, continuation, pem…
     98|     expect(text).not.toContain(secret);
       |                      ^
     99|   expect(text).not.toContain("BEGIN PRIVATE KEY");
    100|   expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z…
 ❯ tests/iskra-probe/index.test.ts:239:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/8]⎯

 FAIL  tests/iskra-probe/summary.test.ts > Iskra probe printable summaries > does not print a customer-bearing product: Konto Zofia Fikcyjna
AssertionError: expected '  fixture:\n    cash_account_type: (b…' not to contain 'Konto Zofia Fikcyjna'

- Expected
+ Received

- Konto Zofia Fikcyjna
+   fixture:
+     cash_account_type: (brak) · product: "Konto Zofia Fikcyjna" · usage: (brak) · waluta: (brak)
+     IBAN: nie
+     pola z wartością: product

 ❯ tests/iskra-probe/summary.test.ts:44:43
     42|     "PL00 1122 3344 5566 7788 9900 1122",
     43|   ])("does not print a customer-bearing product: %s", (product) => {
     44|     expect(accountLines({ product })).not.toContain(product.trim());
       |                                           ^
     45|   });
     46|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/8]⎯

 FAIL  tests/iskra-probe/summary.test.ts > Iskra probe printable summaries > does not print a customer-bearing product: Zofia Fikcyjna
AssertionError: expected '  fixture:\n    cash_account_type: (b…' not to contain 'Zofia Fikcyjna'

- Expected
+ Received

- Zofia Fikcyjna
+   fixture:
+     cash_account_type: (brak) · product: "Zofia Fikcyjna" · usage: (brak) · waluta: (brak)
+     IBAN: nie
+     pola z wartością: product

 ❯ tests/iskra-probe/summary.test.ts:44:43
     42|     "PL00 1122 3344 5566 7788 9900 1122",
     43|   ])("does not print a customer-bearing product: %s", (product) => {
     44|     expect(accountLines({ product })).not.toContain(product.trim());
       |                                           ^
     45|   });
     46|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[5/8]⎯

 FAIL  tests/iskra-probe/summary.test.ts > Iskra probe printable summaries > does not print personal values smuggled into code fields: ZOFIA_FIKCYJNA
AssertionError: expected '  fixture:\n    cash_account_type: ZO…' not to contain 'ZOFIA_FIKCYJNA'

- Expected
+ Received

- ZOFIA_FIKCYJNA
+   fixture:
+     cash_account_type: ZOFIA_FIKCYJNA · product: (brak) · usage: ZOFIA_FIKCYJNA · waluta: (inna wartość)
+     IBAN: nie
+     pola z wartością: cash_account_type, currency, usage
+   salda: 1 · balance_type: ZOFIA_FIKCYJNA: 1 · waluta: (brak): 1
+     z reference_date: 0/1 (0%)
+     pola: balance_type: 1
+   transakcje: 1
+     booking_date: 0/1 (0%), z tego w formacie RRRR-MM-DD: 0
+     value_date: 0/1 (0%), z tego w formacie RRRR-MM-DD: 0
+     transaction_date: 0/1 (0%), z tego w formacie RRRR-MM-DD: 0
+     z numerem rachunku kontrahenta: 0/1 (0%)
+     z tekstem w remittance_information: 0/1 (0%)
+     credit_debit_indicator: ZOFIA_FIKCYJNA: 1
+     status: ZOFIA_FIKCYJNA: 1
+     pola (ile wierszy ma wartość): credit_debit_indicator: 1, status: 1

 ❯ tests/iskra-probe/summary.test.ts:52:26
     50|         ...formatBalancesLines(summariseBalances({ balances: [{ balanc…
     51|         ...formatTransactionsLines(summariseTransactions([{ status: va…
     52|       expect(output).not.toContain(value);
       |                          ^
     53|     },
     54|   );

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[6/8]⎯

 FAIL  tests/iskra-probe/summary.test.ts > Iskra probe printable summaries > does not print a personal value used as a JSON key: PL00112233445566778899001122
AssertionError: expected '  fixture:\n    cash_account_type: (b…' not to contain 'PL00112233445566778899001122'

- Expected
+ Received

- PL00112233445566778899001122
+   fixture:
+     cash_account_type: (brak) · product: (brak) · usage: (brak) · waluta: (brak)
+     IBAN: nie
+     pola z wartością: PL00112233445566778899001122
+   salda: 1 · balance_type: (brak): 1 · waluta: (brak): 1
+     z reference_date: 0/1 (0%)
+     pola: PL00112233445566778899001122: 1
+   transakcje: 1
+     booking_date: 0/1 (0%), z tego w formacie RRRR-MM-DD: 0
+     value_date: 0/1 (0%), z tego w formacie RRRR-MM-DD: 0
+     transaction_date: 0/1 (0%), z tego w formacie RRRR-MM-DD: 0
+     z numerem rachunku kontrahenta: 0/1 (0%)
+     z tekstem w remittance_information: 0/1 (0%)
+     credit_debit_indicator: (brak): 1
+     status: (brak): 1
+     pola (ile wierszy ma wartość): PL00112233445566778899001122: 1

 ❯ tests/iskra-probe/summary.test.ts:61:26
     59|         ...formatBalancesLines(summariseBalances({ balances: [{ [key]:…
     60|         ...formatTransactionsLines(summariseTransactions([{ [key]: "fi…
     61|       expect(output).not.toContain(key);
       |                          ^
     62|     },
     63|   );

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[7/8]⎯

 FAIL  tests/iskra-probe/summary.test.ts > Iskra probe printable summaries > does not print a personal value used as a JSON key: Zofia_Fikcyjna
AssertionError: expected '  fixture:\n    cash_account_type: (b…' not to contain 'Zofia_Fikcyjna'

- Expected
+ Received

- Zofia_Fikcyjna
+   fixture:
+     cash_account_type: (brak) · product: (brak) · usage: (brak) · waluta: (brak)
+     IBAN: nie
+     pola z wartością: Zofia_Fikcyjna
+   salda: 1 · balance_type: (brak): 1 · waluta: (brak): 1
+     z reference_date: 0/1 (0%)
+     pola: Zofia_Fikcyjna: 1
+   transakcje: 1
+     booking_date: 0/1 (0%), z tego w formacie RRRR-MM-DD: 0
+     value_date: 0/1 (0%), z tego w formacie RRRR-MM-DD: 0
+     transaction_date: 0/1 (0%), z tego w formacie RRRR-MM-DD: 0
+     z numerem rachunku kontrahenta: 0/1 (0%)
+     z tekstem w remittance_information: 0/1 (0%)
+     credit_debit_indicator: (brak): 1
+     status: (brak): 1
+     pola (ile wierszy ma wartość): Zofia_Fikcyjna: 1

 ❯ tests/iskra-probe/summary.test.ts:61:26
     59|         ...formatBalancesLines(summariseBalances({ balances: [{ [key]:…
     60|         ...formatTransactionsLines(summariseTransactions([{ [key]: "fi…
     61|       expect(output).not.toContain(key);
       |                          ^
     62|     },
     63|   );

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[8/8]⎯


 Test Files  2 failed (2)
      Tests  8 failed | 39 passed (47)
   Start at  21:40:45
   Duration  1.67s (transform 24ms, setup 0ms, import 36ms, tests 1.51s, environment 0ms)

```

## Verbatim mutation output

```text
round instead of floor: baseline PASS; mutant CAUGHT; test: floors 199/200
 Test Files  1 failed | 1 skipped (2)
      Tests  1 failed | 46 skipped (47)
AssertionError: expected '199/200 (100%)' to be '199/200 (99%)' // Object.is equality
log the application JWT: baseline PASS; mutant CAUGHT; test: performs exactly one fake catalogue call
 Test Files  1 failed | 1 skipped (2)
      Tests  1 failed | 46 skipped (47)
AssertionError: expected 'Sonda Iskra (#144, krok 1) — pomiar ksz…' not to contain 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiIsI…'
decode raw bytes as UTF-8: baseline PASS; mutant CAUGHT; test: never logs secrets on http failure
 Test Files  1 failed | 1 skipped (2)
      Tests  1 failed | 46 skipped (47)
AssertionError: expected Buffer[ 105, 110, 118, 101, 110, …(1750) ] to deeply equal Buffer[ 105, 110, 118, 101, 110, …(1746) ]
world-readable raw files: baseline PASS; mutant CAUGHT; test: stores every response byte-for-byte
 Test Files  1 failed | 1 skipped (2)
      Tests  1 failed | 46 skipped (47)
AssertionError: expected 420 to be 384 // Object.is equality
allow IBANs through safeCode: baseline PASS; mutant CAUGHT; test: personal values smuggled into code fields: PL00112233445566778899001122
 Test Files  1 failed | 1 skipped (2)
      Tests  1 failed | 46 skipped (47)
AssertionError: expected '  fixture:\n    cash_account_type: PL…' not to contain 'PL00112233445566778899001122'
```

## Verbatim `npm run check` tail (exit 1)

```text
+   salda: 1 · balance_type: (brak): 1 · waluta: (brak): 1
+     z reference_date: 0/1 (0%)
+     pola: Zofia_Fikcyjna: 1
+   transakcje: 1
+     booking_date: 0/1 (0%), z tego w formacie RRRR-MM-DD: 0
+     value_date: 0/1 (0%), z tego w formacie RRRR-MM-DD: 0
+     transaction_date: 0/1 (0%), z tego w formacie RRRR-MM-DD: 0
+     z numerem rachunku kontrahenta: 0/1 (0%)
+     z tekstem w remittance_information: 0/1 (0%)
+     credit_debit_indicator: (brak): 1
+     status: (brak): 1
+     pola (ile wierszy ma wartość): Zofia_Fikcyjna: 1

 ❯ tests/iskra-probe/summary.test.ts:61:26
     59|         ...formatBalancesLines(summariseBalances({ balances: [{ [key]:…
     60|         ...formatTransactionsLines(summariseTransactions([{ [key]: "fi…
     61|       expect(output).not.toContain(key);
       |                          ^
     62|     },
     63|   );

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[8/9]⎯

 FAIL  tests/speed-114/outputs.test.ts > #114 AC1 — manual histories and independent expected figures > changed/gap filters cannot leak new ids from broader cleared lookups or share clears across members
AssertionError: expected [ …(3) ] to deeply equal [ …(2) ]

- Expected
+ Received

  [
    "9c7521a4-64e9-4e87-91bb-2fe8b50b4472",
    "26696eb3-2033-4ada-a4cd-efef9cf476ad",
+   "256aad26-03d7-4a6e-8775-f25ba1a7c949",
  ]

 ❯ tests/speed-114/outputs.test.ts:221:48
    219|     await sql`insert into public.transaction_cleared (user_id, transac…
    220|     const filtered = await loadMonth(previous, { changedAfterClose: tr…
    221|     expect(filtered.rows.map((row) => row.id)).toEqual([cleared, kept]…
       |                                                ^
    222|     expect(filtered.newIds).toEqual([kept]);
    223|     expect(filtered.newIds).not.toContain(outside);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[9/9]⎯


 Test Files  3 failed | 248 passed (251)
      Tests  9 failed | 4260 passed | 1 skipped (4270)
   Start at  21:35:28
   Duration  250.28s (transform 1.63s, setup 0ms, import 5.85s, tests 228.93s, environment 9ms)
```

Does this step meet its criteria? **No.**
