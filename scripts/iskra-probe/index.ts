#!/usr/bin/env node
/**
 * Iskra measurement probe — #144 step 1 (`.ai/review/iskra-144-probe-impl.md`).
 *
 * A one-off the owner runs from his Terminal, once, to measure what Enable
 * Banking returns for Iskra Bank before any spec is written. It writes
 * no database row of any kind — there is no database connection in this
 * script at all — and changes nothing the product reads.
 *
 * Order (each step refuses cleanly on failure, before the next one):
 *   0. Arguments. `--help` prints usage and exits 0 before anything is read.
 *   1. Credentials from ~/.config/finhub/eb.env (EB_APP_ID, EB_KEY_PATH), read
 *      by path exactly as scripts/bootstrap-connection/index.ts:107-147 does;
 *      `FINHUB_EB_ENV` points at another file (added so a test can aim it at
 *      a missing or throwaway file). Missing → refusal, no network call.
 *   2. The run directory: `~/.local/share/finhub/iskra-probe/<UTC timestamp>/`
 *      (`FINHUB_ING_PROBE_DIR` overrides the base), refused if it resolves
 *      inside this repository (scripts/pending-probe/index.ts:399-439), mode
 *      0700, every file in it 0600. Every response body is written there
 *      verbatim before anything is read out of it.
 *   3. `GET /aspsps?country=PL` (spends no PSD2 access): the names containing
 *      „Iskra”, then the chosen entry's maximum consent length, PSU types and
 *      auth methods. `--list-only` stops here. A `--valid-days` above the
 *      advertised `maximum_consent_validity` is refused here — after this
 *      one public catalogue call, before `POST /auth`. It cannot be refused
 *      before any call: the maximum is only known from the catalogue.
 *   4. `POST /auth` (body as scripts/bootstrap-connection/index.ts:337-343),
 *      the authorisation URL printed, the redirect pasted back into this
 *      Terminal, `POST /sessions`, `GET /sessions/{id}`.
 *   5. Per account: `GET /accounts/{uid}/details` (a non-2xx there is
 *      reported as "not available", not as a failure), `/balances`, and
 *      `/transactions` from 90 days back, following `continuation_key`.
 *   6. Shapes and counts only (summary.ts). Never an amount, name, number,
 *      description, date value, key, JWT, session id, account uid or IBAN.
 *      A non-2xx response is reported by HTTP status and file name only,
 *      never by anything read out of its body.
 *
 * I/O only; no dependency beyond `node:*` and `_shared/eb/` (jwt.ts,
 * redirect.ts, transactions.ts, consent.ts's `requestedValidUntil`).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

import { requestedValidUntil } from "../../supabase/functions/_shared/eb/consent.ts";
import { signApplicationJwt } from "../../supabase/functions/_shared/eb/jwt.ts";
import { parseRedirectUrl } from "../../supabase/functions/_shared/eb/redirect.ts";
import { parseContinuationKey, transactionsEndpoint } from "../../supabase/functions/_shared/eb/transactions.ts";
import {
  type AspspDescription,
  type JsonObject,
  computeDateFrom,
  describeAspsp,
  extractAspspList,
  extractTransactions,
  formatAccountLines,
  formatBalancesLines,
  formatSeconds,
  formatTransactionsLines,
  ingNames,
  parseArgs,
  readSessionCreate,
  readSessionStatus,
  readSessionUids,
  selectAspsp,
  summariseAccount,
  summariseBalances,
  summariseTransactions,
  topLevelKeys,
  USAGE,
} from "./summary.ts";

const EB_BASE_URL = "https://api.enablebanking.com"; // scripts/bootstrap-connection/index.ts:49
const REQUEST_TIMEOUT_MS = 30_000; // scripts/bootstrap-connection/index.ts:51 ("Timeouts as the bootstrap")
const ASPSP_COUNTRY = "PL";
const PSU_TYPE = "personal"; // scripts/bootstrap-connection/index.ts:342
const TRANSACTION_WINDOW_DAYS = 90; // brief §2c
// RFC 6749 §4.1.2.1's authorisation-response error codes, as listed by /cto's round-2 brief for #144.
const OAUTH_ERROR_CODES = [
  "access_denied",
  "invalid_request",
  "invalid_scope",
  "server_error",
  "temporarily_unavailable",
  "unauthorized_client",
  "unsupported_response_type",
] as const;

class ProbeFailure extends Error {}

function fail(message: string): never {
  throw new ProbeFailure(message);
}

// Closed on every exit path so a failure after the prompt cannot leave stdin open.
let activeRl: ReturnType<typeof createInterface> | undefined;
// Reported if the run stops after something was already written (known-traps.md #11).
let activeRunDir: string | null = null;
let filesWritten = 0;

// ---------------------------------------------------------------------------
// Credentials — scripts/bootstrap-connection/index.ts:107-147, with the path
// overridable by FINHUB_EB_ENV. Never printed: only the path is.
// ---------------------------------------------------------------------------

interface Credentials {
  appId: string;
  privateKeyPem: string;
}

function resolveConfigPath(): string {
  const override = process.env["FINHUB_EB_ENV"];
  return override !== undefined && override.trim() !== "" ? override : join(homedir(), ".config", "finhub", "eb.env");
}

function readCredentials(configPath: string): Credentials {
  if (!existsSync(configPath)) {
    fail(
      `Brak pliku konfiguracyjnego: ${configPath}\n` +
        "Odmawiam — nie wysłano żadnego zapytania do Enable Banking.\n" +
        "Plik (zalecany tryb 600) ma dwie linie:\n" +
        "  EB_APP_ID=<identyfikator aplikacji Enable Banking>\n" +
        "  EB_KEY_PATH=<bezwzględna ścieżka do klucza prywatnego .pem>",
    );
  }
  let raw: string;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch {
    fail(`Nie można odczytać pliku konfiguracyjnego: ${configPath}. Nie wysłano żadnego zapytania.`);
  }

  const config: Record<string, string> = {};
  for (const rawLine of raw.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#") || !line.includes("=")) continue;
    const separatorIndex = line.indexOf("=");
    config[line.slice(0, separatorIndex).trim()] = line.slice(separatorIndex + 1).trim();
  }

  const missing = ["EB_APP_ID", "EB_KEY_PATH"].filter((key) => !config[key]);
  if (missing.length > 0) {
    fail(`Brak wymaganych kluczy w ${configPath}: ${missing.join(", ")}. Nie wysłano żadnego zapytania.`);
  }

  const keyPath = config["EB_KEY_PATH"] as string;
  let privateKeyPem: string;
  try {
    privateKeyPem = readFileSync(keyPath, "utf8");
  } catch {
    fail(`Nie można odczytać klucza prywatnego pod ścieżką z EB_KEY_PATH: ${keyPath}. Nie wysłano żadnego zapytania.`);
  }
  return { appId: config["EB_APP_ID"] as string, privateKeyPem };
}

// ---------------------------------------------------------------------------
// The run directory — outside the repository, 0700, files 0600
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function resolveBaseDir(): string {
  const override = process.env["FINHUB_ING_PROBE_DIR"];
  return override !== undefined && override.trim() !== ""
    ? resolve(override)
    : join(homedir(), ".local", "share", "finhub", "iskra-probe");
}

function nearestExistingAncestor(path: string): string {
  let current = resolve(path);
  for (;;) {
    if (existsSync(current)) return current;
    const parent = dirname(current);
    if (parent === current) return current;
    current = parent;
  }
}

function realpathOrFail(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    fail(`Nie można rozwiązać ścieżki: ${path}`);
  }
}

/** Compared by real path on both sides (macOS /tmp → /private/tmp), as
 * scripts/pending-probe/index.ts:414-428 does. */
function assertOutsideRepo(targetDir: string): void {
  const repoReal = realpathOrFail(REPO_ROOT);
  const ancestorReal = realpathOrFail(nearestExistingAncestor(targetDir));
  const rel = relative(repoReal, ancestorReal);
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
    fail(
      `Katalog na surowe odpowiedzi (${targetDir}) leży wewnątrz repozytorium — odmawiam. ` +
        "Ustaw FINHUB_ING_PROBE_DIR na katalog poza repozytorium.",
    );
  }
}

function createRunDir(baseDir: string, now: Date): string {
  const runDir = join(baseDir, now.toISOString().replace(/[:.]/g, "-"));
  assertOutsideRepo(runDir);
  try {
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    chmodSync(runDir, 0o700); // explicit, in case umask affected the mode above
  } catch (error) {
    fail(`Nie można utworzyć katalogu ${runDir}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return runDir;
}

/** Writes the body verbatim (bytes as received) and logs the request line
 * — label, HTTP status, file — to `requests.log`. Labels carry an account
 * number, never a uid. */
function writeResponse(runDir: string, fileName: string, label: string, httpStatus: number, bodyBytes: Buffer): void {
  const filePath = join(runDir, fileName);
  writeFileSync(filePath, bodyBytes, { mode: 0o600 });
  chmodSync(filePath, 0o600);
  filesWritten++;
  const logPath = join(runDir, "requests.log");
  appendFileSync(logPath, `${label}\tHTTP ${httpStatus}\t${fileName}\n`, { mode: 0o600 });
  chmodSync(logPath, 0o600);
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

type Fetched =
  | { kind: "network_error"; reason: "timeout" | "network" }
  | { kind: "response"; httpStatus: number; bodyBytes: Buffer; body: unknown | undefined };

let callCount = 0;

async function ebCall(
  method: "GET" | "POST",
  url: URL,
  token: string,
  jsonBody?: unknown,
): Promise<Fetched> {
  callCount++;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(jsonBody !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(jsonBody !== undefined ? { body: JSON.stringify(jsonBody) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    return { kind: "network_error", reason: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network" };
  }
  let bodyBytes: Buffer;
  try {
    bodyBytes = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    return { kind: "network_error", reason: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network" };
  }
  let body: unknown | undefined;
  try {
    body = JSON.parse(bodyBytes.toString("utf8"));
  } catch {
    body = undefined;
  }
  return { kind: "response", httpStatus: response.status, bodyBytes, body };
}

function describeNetworkError(reason: "timeout" | "network"): string {
  return reason === "timeout" ? `brak odpowiedzi w ${REQUEST_TIMEOUT_MS / 1000} s` : "błąd sieci";
}

/** For the steps whose failure ends the run: written, then checked. */
async function requiredCall(
  runDir: string,
  fileName: string,
  label: string,
  method: "GET" | "POST",
  url: URL,
  token: string,
  jsonBody?: unknown,
): Promise<unknown> {
  const fetched = await ebCall(method, url, token, jsonBody);
  if (fetched.kind === "network_error") {
    fail(`${label}: ${describeNetworkError(fetched.reason)}. Przerywam.`);
  }
  writeResponse(runDir, fileName, label, fetched.httpStatus, fetched.bodyBytes);
  if (fetched.httpStatus < 200 || fetched.httpStatus >= 300) {
    fail(`${label}: HTTP ${fetched.httpStatus} (treść w pliku ${fileName}). Przerywam.`);
  }
  if (fetched.body === undefined) {
    fail(`${label}: odpowiedź nie jest poprawnym JSON-em (plik ${fileName}). Przerywam.`);
  }
  return fetched.body;
}

function ebUrl(path: string): URL {
  return new URL(`${EB_BASE_URL}${path}`);
}

// ---------------------------------------------------------------------------
// Per-account data calls
// ---------------------------------------------------------------------------

interface AccountResult {
  number: number;
  sessionAccount: unknown;
  details: { available: true; body: unknown } | { available: false; note: string };
  balances: { ok: true; body: unknown } | { ok: false; note: string };
  transactions: { entries: unknown[]; pages: number; note: string | null };
  failed: boolean;
}

async function probeAccount(params: {
  runDir: string;
  token: string;
  number: number;
  uid: string;
  sessionAccount: unknown;
  dateFrom: string;
}): Promise<AccountResult> {
  const { runDir, token, number, uid, sessionAccount, dateFrom } = params;
  const result: AccountResult = {
    number,
    sessionAccount,
    details: { available: false, note: "" },
    balances: { ok: false, note: "" },
    transactions: { entries: [], pages: 0, note: null },
    failed: false,
  };
  const encodedUid = encodeURIComponent(uid);

  // Details — optional by the brief's own words ("if Enable Banking has it").
  {
    const label = `GET konto ${number} /details`;
    const fileName = `acc-${number}-details.txt`;
    const fetched = await ebCall("GET", ebUrl(`/accounts/${encodedUid}/details`), token);
    if (fetched.kind === "network_error") {
      result.details = { available: false, note: describeNetworkError(fetched.reason) };
    } else {
      writeResponse(runDir, fileName, label, fetched.httpStatus, fetched.bodyBytes);
      if (fetched.httpStatus >= 200 && fetched.httpStatus < 300 && fetched.body !== undefined) {
        result.details = { available: true, body: fetched.body };
      } else {
        result.details = {
          available: false,
          note: `HTTP ${fetched.httpStatus}${fetched.body === undefined ? ", nie JSON" : ""} (plik ${fileName})`,
        };
      }
    }
  }

  // Balances.
  {
    const label = `GET konto ${number} /balances`;
    const fileName = `acc-${number}-balances.txt`;
    const fetched = await ebCall("GET", ebUrl(`/accounts/${encodedUid}/balances`), token);
    if (fetched.kind === "network_error") {
      result.balances = { ok: false, note: describeNetworkError(fetched.reason) };
      result.failed = true;
    } else {
      writeResponse(runDir, fileName, label, fetched.httpStatus, fetched.bodyBytes);
      if (fetched.httpStatus >= 200 && fetched.httpStatus < 300 && fetched.body !== undefined) {
        result.balances = { ok: true, body: fetched.body };
      } else {
        result.balances = {
          ok: false,
          note: `HTTP ${fetched.httpStatus}${fetched.body === undefined ? ", nie JSON" : ""} (plik ${fileName})`,
        };
        result.failed = true;
      }
    }
  }

  // Transactions, to the end of the chain; a repeated key stops it as a
  // failure (scripts/pending-probe/index.ts:562-631).
  const seenKeys = new Set<string>();
  let continuationKey: string | null = null;
  for (let page = 1; ; page++) {
    const url = new URL(`${EB_BASE_URL}${transactionsEndpoint(encodedUid)}`);
    url.searchParams.set("date_from", dateFrom);
    if (continuationKey !== null) url.searchParams.set("continuation_key", continuationKey);
    const label = `GET konto ${number} /transactions strona ${page}`;
    const fileName = `acc-${number}-transactions-page-${page}.txt`;
    const fetched = await ebCall("GET", url, token);
    if (fetched.kind === "network_error") {
      result.transactions.note = `strona ${page}: ${describeNetworkError(fetched.reason)}`;
      result.failed = true;
      break;
    }
    writeResponse(runDir, fileName, label, fetched.httpStatus, fetched.bodyBytes);
    if (fetched.httpStatus < 200 || fetched.httpStatus >= 300) {
      result.transactions.note = `strona ${page}: HTTP ${fetched.httpStatus} (plik ${fileName})`;
      result.failed = true;
      break;
    }
    if (fetched.body === undefined) {
      result.transactions.note = `strona ${page}: odpowiedź nie jest JSON-em (plik ${fileName})`;
      result.failed = true;
      break;
    }
    result.transactions.pages = page;
    result.transactions.entries.push(...extractTransactions(fetched.body));
    continuationKey = parseContinuationKey(fetched.body);
    if (continuationKey === null) break;
    if (seenKeys.has(continuationKey)) {
      result.transactions.note = `strona ${page}: powtórzony continuation_key — przerwano`;
      result.failed = true;
      break;
    }
    seenKeys.add(continuationKey);
  }

  return result;
}

function printAccountResult(result: AccountResult): void {
  console.log(`\nKonto ${result.number}:`);
  for (const line of formatAccountLines("z POST /sessions", summariseAccount(result.sessionAccount))) console.log(line);
  if (result.details.available) {
    for (const line of formatAccountLines("z GET /details", summariseAccount(result.details.body))) console.log(line);
  } else {
    console.log(`  GET /details: niedostępne — ${result.details.note}`);
  }
  if (result.balances.ok) {
    for (const line of formatBalancesLines(summariseBalances(result.balances.body))) console.log(line);
  } else {
    console.log(`  salda: błąd — ${result.balances.note}`);
  }
  console.log(`  strony transakcji: ${result.transactions.pages}` + (result.transactions.note ? ` · błąd: ${result.transactions.note}` : ""));
  for (const line of formatTransactionsLines(summariseTransactions(result.transactions.entries))) console.log(line);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function printHeader(listOnly: boolean, runDir: string): void {
  console.log("Sonda Iskra (#144, krok 1) — pomiar kształtu danych z Enable Banking. Nic nie zapisuje w bazie.");
  console.log(`Surowe odpowiedzi: ${runDir} (poza repozytorium, katalog 0700, pliki 0600).`);
  if (listOnly) {
    console.log("Tryb --list-only: jedno zapytanie, GET /aspsps?country=PL — nie zużywa dostępu PSD2, bez logowania w banku.");
    return;
  }
  console.log("Przebieg: GET /aspsps → POST /auth → logujesz się w ekranach Iskra → wklejasz adres przekierowania tutaj →");
  console.log("  POST /sessions → GET /sessions/{id} → dla każdego konta: /details, /balances, /transactions (90 dni).");
  console.log("To jest dostęp tuż po udzieleniu zgody, gdy jesteś przy komputerze: wszystkie zapytania o dane idą od razu.");
  console.log("Liczba zapytań: 4 + na każde konto (2 + liczba stron transakcji); dokładna liczba na końcu.");
  console.log("--valid-days sprawdzam względem maximum_consent_validity z publicznego katalogu banków (GET /aspsps,");
  console.log("  bez dostępu PSD2): po tym jednym zapytaniu, a przed POST /auth — za duża wartość kończy przebieg przed logowaniem.");
  console.log("Wypisuję tylko kształty i liczby — żadnej kwoty, nazwy, numeru, opisu ani daty. Wynik można wkleić do czatu.");
}

function printAspsp(name: string, entry: JsonObject): AspspDescription {
  const aspsp = describeAspsp(entry);
  console.log(`\nBank: ${name}`);
  console.log(
    `  maximum_consent_validity: ${aspsp.maximumConsentSeconds === null ? "(brak lub nie liczba całkowita)" : formatSeconds(aspsp.maximumConsentSeconds)}`,
  );
  console.log(`  psu_types: ${aspsp.psuTypesJson ?? "(pole nieobecne)"}`);
  if (aspsp.authMethodsJson === null) {
    console.log("  auth_methods: (pole nieobecne)");
  } else {
    console.log(`  auth_methods (${aspsp.authMethodsJson.length}):`);
    for (const method of aspsp.authMethodsJson) console.log(`    ${method}`);
  }
  console.log(`  klucze wpisu: ${aspsp.keys.join(", ") || "(brak)"}`);
  return aspsp;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.kind === "help") {
    console.log(USAGE);
    return;
  }
  if (args.kind === "error") fail(args.message);

  // 1. Credentials, before any network call or directory.
  const credentials = readCredentials(resolveConfigPath());

  // Signed before the directory exists, so a key that does not import
  // refuses without leaving an empty run directory behind.
  const startedAt = new Date();
  let token: string;
  try {
    token = await signApplicationJwt(credentials.appId, credentials.privateKeyPem, startedAt);
  } catch {
    fail("Nie można podpisać tokenu kluczem z EB_KEY_PATH (oczekiwany klucz PKCS#8 PEM). Nie wysłano żadnego zapytania.");
  }

  // 2. Run directory.
  const runDir = createRunDir(resolveBaseDir(), startedAt);
  activeRunDir = runDir;
  printHeader(args.kind === "list-only", runDir);

  // 3. GET /aspsps?country=PL.
  const aspspsUrl = ebUrl("/aspsps");
  aspspsUrl.searchParams.set("country", ASPSP_COUNTRY);
  const aspspsBody = await requiredCall(runDir, "01-aspsps.txt", "GET /aspsps?country=PL", "GET", aspspsUrl, token);
  const list = extractAspspList(aspspsBody);
  if (list === null) {
    fail(
      `GET /aspsps: nieoczekiwany kształt odpowiedzi (klucze najwyższego poziomu: ${topLevelKeys(aspspsBody).join(", ") || "(brak)"}). ` +
        "Treść w pliku 01-aspsps.txt.",
    );
  }

  const names = ingNames(list);
  console.log(`\nBanki w katalogu PL: ${list.length}. Nazwy zawierające „Iskra” (${names.length}):`);
  for (const name of names) console.log(`  - ${name}`);

  const selection = selectAspsp(list, args.aspsp);
  if (selection.kind === "no_ing") fail("Żadna nazwa w katalogu nie zawiera „Iskra”. Przerywam.");
  if (selection.kind === "ambiguous") {
    if (args.kind === "list-only") {
      // Listing only: describe every candidate so the owner can choose.
      for (const name of selection.names) {
        const candidate = selectAspsp(list, name);
        if (candidate.kind === "selected") printAspsp(candidate.name, candidate.entry);
        else console.log(`\n${name}: w katalogu więcej niż raz — nie opisuję.`);
      }
      console.log(`\nKoniec (--list-only). Zapytań do Enable Banking: ${callCount}.`);
      console.log('Do pełnego przebiegu wybierz bank: --aspsp "<dokładna nazwa z listy powyżej>".');
      return;
    }
    fail('Kilka nazw zawiera „Iskra” — wybierz jedną: --aspsp "<dokładna nazwa z listy powyżej>".');
  }
  if (selection.kind === "requested_not_found") fail("W katalogu PL nie ma banku o podanej nazwie (treść pominięta) — sprawdź --list-only.");
  if (selection.kind === "requested_duplicate") {
    fail(`Nazwa "${selection.requested}" występuje w katalogu ${selection.count} razy — nie wybieram za Ciebie. Przerywam.`);
  }

  const aspsp = printAspsp(selection.name, selection.entry);

  if (args.kind === "list-only") {
    console.log(`\nKoniec (--list-only). Zapytań do Enable Banking: ${callCount}.`);
    return;
  }

  // Refusals that need the catalogue entry, before any consent screen.
  if (aspsp.supportsPersonal === false) {
    fail(`psu_types tego banku nie zawiera "${PSU_TYPE}" — sonda wysyła psu_type "${PSU_TYPE}". Przerywam przed POST /auth.`);
  }
  if (aspsp.maximumConsentSeconds !== null && args.validDays * 86_400 > aspsp.maximumConsentSeconds) {
    fail(
      `--valid-days ${args.validDays} przekracza maximum_consent_validity banku (${formatSeconds(aspsp.maximumConsentSeconds)}). ` +
        "Przerywam przed POST /auth.",
    );
  }

  // 4. POST /auth → bank login → paste → POST /sessions → GET /sessions/{id}.
  const authAt = new Date();
  const state = crypto.randomUUID();
  console.log(`\nŻądana długość zgody: ${args.validDays} dni.`);
  const authBody = await requiredCall(runDir, "02-auth.txt", "POST /auth", "POST", ebUrl("/auth"), token, {
    access: { valid_until: requestedValidUntil(authAt, args.validDays) },
    aspsp: { name: selection.name, country: ASPSP_COUNTRY },
    state,
    redirect_url: args.redirectUrl,
    psu_type: PSU_TYPE,
  });
  const authUrl = (authBody as { url?: unknown } | null)?.url;
  if (typeof authUrl !== "string" || authUrl.trim() === "") {
    fail("Odpowiedź POST /auth nie zawiera pola 'url' (plik 02-auth.txt).");
  }
  console.log(`\nOtwórz ten adres w przeglądarce i zaloguj się w Iskra:\n\n  ${authUrl}\n`);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  activeRl = rl;
  const lines = rl[Symbol.asyncIterator]();
  process.stdout.write("Po zatwierdzeniu dostępu w Iskra wklej tutaj pełny adres przekierowania: ");
  const next = await lines.next();
  rl.close();
  activeRl = undefined;
  if (next.done || next.value.trim() === "") fail("Brak wklejonego adresu przekierowania.");

  const parsed = parseRedirectUrl(next.value);
  if (!parsed.ok) {
    if (parsed.reason === "bank_error") {
      // Only a standard OAuth 2.0 authorisation error code (RFC 6749 §4.1.2.1) is
      // printed; anything else is withheld. `error_description` is never read.
      const code = (OAUTH_ERROR_CODES as readonly string[]).includes(parsed.error) ? parsed.error : "(inny kod)";
      fail(`Bank odmówił autoryzacji: error=${code}, żądana długość zgody: ${args.validDays} dni. Nie ponawiam.`);
    }
    if (parsed.reason === "not_a_url") fail("Wklejona wartość nie jest adresem URL.");
    fail("Adres przekierowania nie zawiera ani 'code', ani 'error'. Wklej pełny adres z paska przeglądarki.");
  }
  if (parsed.state !== state) {
    fail("Parametr 'state' w adresie przekierowania nie zgadza się z wysłanym — to może być adres z innej autoryzacji. Przerywam.");
  }

  // Re-signed: the login may have taken longer than the first token's hour (jwt.ts: 3600 s).
  token = await signApplicationJwt(credentials.appId, credentials.privateKeyPem, new Date());
  const sessionBody = await requiredCall(runDir, "03-sessions-post.txt", "POST /sessions", "POST", ebUrl("/sessions"), token, {
    code: parsed.code,
  });
  const session = readSessionCreate(sessionBody);
  if (session === null) {
    fail("Odpowiedź POST /sessions nie ma session_id lub tablicy accounts (plik 03-sessions-post.txt).");
  }

  const statusBody = await requiredCall(
    runDir,
    "04-sessions-get.txt",
    "GET /sessions/{id}",
    "GET",
    ebUrl(`/sessions/${encodeURIComponent(session.sessionId)}`),
    token,
  );
  const status = readSessionStatus(statusBody, new Date());
  console.log(`\nSesja: status ${status.status}; zgoda przyznana na: ${status.grantedDays === null ? "(brak access.valid_until)" : `${status.grantedDays} dni`} (żądano ${args.validDays}).`);
  console.log(`Konta w sesji: ${session.accounts.length}` + (session.skipped > 0 ? ` (+${session.skipped} wpisów bez uid, pominięte)` : "") + ".");
  const statusUids = readSessionUids(statusBody);
  console.log(`Konta w GET /sessions/{id}: ${statusUids.length}.`);
  if (!status.authorized) fail("Sesja nie ma statusu AUTHORIZED — nie pobieram danych.");
  if (session.accounts.length === 0 && statusUids.length > 0) {
    console.log("POST /sessions nie podał kont — używam listy z GET /sessions/{id}.");
    session.accounts.push(...statusUids.map((uid) => ({ uid, object: {} })));
  }
  if (session.accounts.length === 0) {
    console.log(`\nKoniec: brak kont. Zapytań do Enable Banking: ${callCount}.`);
    return;
  }
  console.log(`Minimalna liczba zapytań w tym przebiegu: ${4 + session.accounts.length * 3} (więcej, jeśli transakcje mają kilka stron).`);

  // 5. Per account.
  const dateFrom = computeDateFrom(new Date(), TRANSACTION_WINDOW_DAYS);
  let anyFailed = false;
  let number = 0;
  for (const account of session.accounts) {
    number++;
    const result = await probeAccount({ runDir, token, number, uid: account.uid, sessionAccount: account.object, dateFrom });
    // 6. Shapes and counts only.
    printAccountResult(result);
    if (result.failed) anyFailed = true;
  }

  console.log(
    `\nZapytań do Enable Banking: ${callCount}. Plików zapisanych: ${filesWritten}. ` +
      (anyFailed ? "Co najmniej jedno zapytanie o dane zakończyło się błędem." : "Wszystkie zapytania o salda i transakcje się powiodły."),
  );
  if (anyFailed) process.exitCode = 1;
}

main().catch((error) => {
  activeRl?.close();
  if (error instanceof ProbeFailure) {
    console.error(error.message);
  } else {
    // The class name always; the message only for a Node system error (an
    // errno `code` — a filesystem failure, whose message is a path and a
    // code). Any other message could carry a fragment of a response.
    const isSystemError = error instanceof Error && typeof (error as { code?: unknown }).code === "string";
    console.error(
      `Nieoczekiwany błąd (${error instanceof Error ? error.name : typeof error})` +
        (isSystemError ? `: ${(error as Error).message}` : "."),
    );
  }
  if (activeRunDir !== null && filesWritten > 0) {
    console.error(`Zapisano już ${filesWritten} plików w ${activeRunDir} (lista w requests.log).`);
  }
  process.exitCode = 1;
});
