#!/usr/bin/env node
/**
 * Pending-entries probe — a one-off local run for step 1.9 of
 * .ai/specs/2026-09-16-eb-sync-and-history-import.md (AC50-AC54).
 *
 * Why it exists: no request this codebase has ever sent to Enable Banking
 * carries `transaction_status`, so whether Lazur serves pending (`PDNG`)
 * entries through the API was never observed, only assumed. This script
 * asks, once, against production. It spends exactly one of the connection's
 * four daily PSD2 accesses (via `claim_connection_access`, the same gate
 * every sync run goes through) and changes nothing the product reads: no
 * row in `raw_payloads`, `sync_runs`, `bank_connections` or `transactions`,
 * no update to any of those. The only database write it makes is the access
 * `claim_connection_access` itself records (AC52).
 *
 * The first run (2026-09-24) asked for `PDNG` and returned nothing. Enable
 * Banking's own `TransactionStatus` enum (their API reference, verified the
 * same day) has eight values — BOOK, PDNG, HOLD, CNCL, RJCT, SCHD, OTHR,
 * INFO — and the owner's pending card operations are holds, not `PDNG`, so
 * `--status` lets a later run ask for any of them.
 *
 * Usage:
 *   node scripts/pending-probe/index.ts --connection-id <uuid> [--status <status>]
 *
 *   --status defaults to PDNG. The only accepted values, exact uppercase,
 *   are Enable Banking's own eight above; anything else fails before any
 *   database call or file write, the same as an invalid --connection-id.
 *
 * Order of operations (AC50-AC54):
 *   1. Resolve and validate where raw responses will be written (AC53) —
 *      refuses before anything else touches the database if that directory
 *      would resolve inside this repository.
 *   2. Read the connection's accounts (id, eb_account_uid, kind). No rows
 *      means an unknown connection id: error, no claim, no bank call.
 *   3. `select * from public.claim_connection_access('<id>')`. Refused ->
 *      print when the next access is allowed and exit non-zero, no bank
 *      call at all (AC50).
 *   4. For every account, `GET /accounts/{uid}/transactions` with the
 *      requested `transaction_status` (default `PDNG`) and `date_from` 30
 *      days before today (UTC), following `continuation_key` to the end of
 *      the chain (AC51). Every response body is written verbatim to its
 *      own file (AC53), even a non-2xx one.
 *   5. For entries labelled with the requested status, count how many exist
 *      already in `public.transactions` for that account — by loading that
 *      account's own `entry_reference`s into memory and comparing in this
 *      process, never by putting a bank-supplied value into SQL or into an
 *      argv (keeps a bank string out of both the query text and the process
 *      list).
 *   6. Print the report (AC54): per account, numbered, with its `kind`;
 *      each request's HTTP status; entries per bank-labelled `status`;
 *      for entries labelled with the requested status, the field names
 *      present and the entry_reference coverage/overlap counts. Never an
 *      amount, description, counterparty, IBAN, account uid, entry_reference
 *      *value*, session id, key or token. A non-2xx response reports only
 *      its HTTP status and the name of the file holding its body, never
 *      anything read out of the body.
 *
 * Configuration, all by environment variable, following
 * scripts/bootstrap-connection/index.ts and scripts/production-backup/index.ts's
 * own conventions:
 *
 *   FINHUB_PROBE_DB_URL — passed as `--db-url` to every `supabase db query`
 *     call below. Unset means `--remote`, the real, already-authorised
 *     production project (scripts/production-backup/index.ts's
 *     `resolveSupabaseTargetArgs` follows the same two-then-default shape,
 *     with one extra tier this script does not need).
 *
 *   FINHUB_PROBE_DIR — overrides the base directory raw responses are
 *     written under. Default: ~/.local/share/finhub/probes, matching
 *     scripts/production-backup/'s own
 *     default location (never inside the repository, never under iCloud).
 *     A new `<UTC timestamp>` subdirectory is created under it for this
 *     run, mode 0700; every file inside it is mode 0600.
 *
 * Credentials come from ~/.config/finhub/eb.env (EB_APP_ID, EB_KEY_PATH),
 * read by path exactly as scripts/bootstrap-connection/index.ts does —
 * never inlined, never printed, never logged (AGENTS.md).
 *
 * Database access goes through the Supabase CLI (`supabase db query`), not
 * a direct Postgres connection — same as scripts/production-backup/index.ts,
 * and for the same reason: this script has no `FINHUB_DATABASE_URL`-style
 * default of its own to invent, and reads should go through the one
 * already-authorised path to whichever project the caller means. Output is
 * requested as machine-readable JSON explicitly (`--output-format json`):
 * verified 2026-09-23 against the local stack that the CLI's *default*
 * output is a human-oriented table, and only `--output-format json` (a
 * GLOBAL FLAG in `supabase db query --help`, so it applies to `db query`
 * exactly as it does to every other command) produces `{"rows": [...]}` on
 * stdout — the `_tag: "Error"` shape on a failed query, also verified
 * locally, arrives on stdout too, with the connection banner
 * ("Connecting to ... database...") going to stderr instead. Never inspect
 * a failed `execFileSync` call's own `.message`: it is built from the full
 * command line, which can contain `--db-url`, which can contain a database
 * password — the exact leak scripts/production-backup/index.ts's own
 * `describeSubprocessFailure` doc comment records, verified 2026-09-21 in
 * that file's own review. This script never calls `.message` on a
 * subprocess error either, for the same reason and via the same-shaped
 * helper.
 *
 * I/O only. No dependency added — only `node:*` builtins, the `supabase`
 * binary already on this machine, and the two `_shared/eb/` modules step
 * 1.9's own design names: `signApplicationJwt` (jwt.ts) and
 * `transactionsEndpoint`/`parseContinuationKey` (transactions.ts).
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseContinuationKey, transactionsEndpoint } from "../../supabase/functions/_shared/eb/transactions.ts";
import { signApplicationJwt } from "../../supabase/functions/_shared/eb/jwt.ts";

const EB_BASE_URL = "https://api.enablebanking.com"; // spike/eb/eb.py:35, matching every other script here
const REQUEST_TIMEOUT_MS = 30_000; // matches spike/eb/eb.py:548 (`timeout=30`) and every other script here
// Enable Banking's own `TransactionStatus` enum (their API reference,
// verified 2026-09-24) — the only values `--status` accepts, exact
// uppercase.
const TRANSACTION_STATUSES = ["BOOK", "PDNG", "HOLD", "CNCL", "RJCT", "SCHD", "OTHR", "INFO"] as const;
type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];
const DEFAULT_TRANSACTION_STATUS: TransactionStatus = "PDNG";
const DATE_FROM_WINDOW_DAYS = 30; // AC51: "30 days before the day it runs"


class PendingProbeFailure extends Error {}

function fail(message: string): never {
  throw new PendingProbeFailure(message);
}

// ---------------------------------------------------------------------------
// CLI arguments
// ---------------------------------------------------------------------------

export interface Args {
  connectionId: string;
  status: TransactionStatus;
}

const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Validated once, here, before this value is ever interpolated into SQL
 * (the design's own requirement) — never re-validated at each call site. */
export function assertUuid(value: string, label: string): string {
  if (!UUID_PATTERN.test(value)) {
    fail(`${label} nie jest poprawnym identyfikatorem UUID: "${value}".`);
  }
  return value;
}

const USAGE =
  "Użycie: node scripts/pending-probe/index.ts --connection-id <uuid> " +
  "[--status <BOOK|PDNG|HOLD|CNCL|RJCT|SCHD|OTHR|INFO>]";

/** Validated once, here, before this value is ever sent to Enable Banking
 * (the design's own requirement, same as `assertUuid` above) — only the
 * eight values of their own `TransactionStatus` enum, exact uppercase, are
 * accepted. */
export function assertTransactionStatus(value: string): TransactionStatus {
  if (!(TRANSACTION_STATUSES as readonly string[]).includes(value)) {
    fail(`--status nie jest jedną z dozwolonych wartości: "${value}". Dozwolone: ${TRANSACTION_STATUSES.join(", ")}.`);
  }
  return value as TransactionStatus;
}

export function parseArgs(argv: readonly string[]): Args {
  let connectionId: string | undefined;
  let status: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--connection-id") {
      connectionId = argv[++i];
    } else if (arg?.startsWith("--connection-id=")) {
      connectionId = arg.slice("--connection-id=".length);
    } else if (arg === "--status") {
      status = argv[++i];
    } else if (arg?.startsWith("--status=")) {
      status = arg.slice("--status=".length);
    } else {
      fail(`Nieznany argument: "${arg}".\n${USAGE}`);
    }
  }

  if (!connectionId) {
    fail(USAGE);
  }

  return {
    connectionId: assertUuid(connectionId, "--connection-id"),
    status: status === undefined ? DEFAULT_TRANSACTION_STATUS : assertTransactionStatus(status),
  };
}

// ---------------------------------------------------------------------------
// Credentials (~/.config/finhub/eb.env) — mirrors
// scripts/bootstrap-connection/index.ts's readCredentials() exactly.
// ---------------------------------------------------------------------------

interface Credentials {
  appId: string;
  privateKeyPem: string;
}

function readCredentials(): Credentials {
  const configPath = join(homedir(), ".config", "finhub", "eb.env");
  let raw: string;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch {
    fail(
      `Brak pliku konfiguracyjnego: ${configPath}\n` +
        "Utwórz go (zalecany tryb 600) z dwiema liniami:\n" +
        "  EB_APP_ID=<identyfikator aplikacji Enable Banking>\n" +
        "  EB_KEY_PATH=<bezwzględna ścieżka do klucza prywatnego .pem>",
    );
  }

  const config: Record<string, string> = {};
  for (const rawLine of raw.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#") || !line.includes("=")) continue;
    const separatorIndex = line.indexOf("=");
    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim();
    config[key] = value;
  }

  const missing = ["EB_APP_ID", "EB_KEY_PATH"].filter((key) => !config[key]);
  if (missing.length > 0) {
    fail(`Brak wymaganych kluczy w ${configPath}: ${missing.join(", ")}`);
  }

  const appId = config["EB_APP_ID"] as string;
  const keyPath = config["EB_KEY_PATH"] as string;

  let privateKeyPem: string;
  try {
    privateKeyPem = readFileSync(keyPath, "utf8");
  } catch {
    fail(`Nie można odczytać klucza prywatnego pod ścieżką z EB_KEY_PATH: ${keyPath}`);
  }

  return { appId, privateKeyPem };
}

// ---------------------------------------------------------------------------
// Which Supabase project every `supabase db query` call targets
// ---------------------------------------------------------------------------

function resolveSupabaseTargetArgs(): string[] {
  const dbUrl = process.env["FINHUB_PROBE_DB_URL"];
  if (dbUrl) return ["--db-url", dbUrl];
  return ["--remote"];
}

function describeDbTarget(targetArgs: readonly string[]): string {
  return targetArgs[0] === "--db-url" ? "FINHUB_PROBE_DB_URL (niestandardowe połączenie)" : "produkcja (--remote)";
}

// ---------------------------------------------------------------------------
// `supabase db query`, JSON in, JSON out (see module comment for why
// --output-format json is required explicitly)
// ---------------------------------------------------------------------------

/** For a filesystem error only (mkdirSync, writeFileSync, chmodSync, ...):
 * Node's `.message` there is built from a path and an errno code, never
 * from a command line, so it is safe to print as-is. Never used for a
 * subprocess (execFileSync) failure. */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The only safe detail to print about a failed `supabase` subprocess call.
 * See the module comment: `execFileSync`'s own thrown `.message` embeds the
 * full command line, which can contain `--db-url` and therefore a database
 * password. `.stderr` does not. Falls back to a system error code (e.g.
 * `ENOENT` when the binary is missing) and, failing that, a fixed string —
 * nothing this function returns depends on what this script was invoked
 * with. */
function describeSubprocessFailure(error: unknown): string {
  if (error && typeof error === "object") {
    const stderr = (error as { stderr?: unknown }).stderr;
    if (typeof stderr === "string" && stderr.trim().length > 0) return stderr.trim();
    if (Buffer.isBuffer(stderr) && stderr.length > 0) return stderr.toString("utf8").trim();
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return `błąd systemowy: ${code}`;
  }
  return "(brak dodatkowych szczegółów)";
}

function parseDbQueryOutput(stdout: string): Record<string, unknown>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    fail("`supabase db query` nie zwróciło poprawnego JSON-u na standardowym wyjściu.");
  }
  if (typeof parsed === "object" && parsed !== null && (parsed as Record<string, unknown>)["_tag"] === "Error") {
    const errorField = (parsed as Record<string, unknown>)["error"];
    const message =
      typeof errorField === "object" && errorField !== null && typeof (errorField as Record<string, unknown>)["message"] === "string"
        ? ((errorField as Record<string, unknown>)["message"] as string)
        : "nieznany błąd zapytania";
    fail(`\`supabase db query\` zgłosiło błąd: ${message}`);
  }
  // Ignore envelope fields beside rows (boundary/warning and target where emitted).
  // CLI 3’s target banner goes to captured stderr. Retain the bare-array route too.
  // Two shapes, depending on the route (both measured 2026-09-24):
  // `--db-url` answers `{"rows": [...]}`, `--remote` goes through the
  // Management API and answers a bare array.
  const rows = Array.isArray(parsed) ? parsed : (parsed as Record<string, unknown> | null)?.["rows"];
  if (!Array.isArray(rows)) {
    fail("Odpowiedź `supabase db query` nie zawiera pola 'rows'.");
  }
  return rows as Record<string, unknown>[];
}

// Only the ledger claim gets consent. All other queries run in read-only transactions.
function runDbQuery(targetArgs: readonly string[], sql: string, access: "read" | "claim" = "read"): Record<string, unknown>[] {
  let stdout: string;
  try {
    stdout = execFileSync("supabase", ["db", "query", access === "claim" ? "--yes" : "--read-only", "--output-format", "json", sql, ...targetArgs], {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    // A query that fails still prints its JSON error body to stdout (verified
    // 2026-09-23, see module comment) — recover it from the thrown error
    // rather than falling back to the unsafe `.message`.
    const stdoutFromFailure = (error as { stdout?: unknown } | null)?.stdout;
    if (typeof stdoutFromFailure === "string" && stdoutFromFailure.trim().length > 0) {
      stdout = stdoutFromFailure;
    } else {
      fail(`\`supabase db query\` zakończyło się niepowodzeniem: ${describeSubprocessFailure(error)}`);
    }
  }
  return parseDbQueryOutput(stdout);
}

// ---------------------------------------------------------------------------
// Rows -> typed data
// ---------------------------------------------------------------------------

export interface AccountRow {
  id: string;
  ebAccountUid: string;
  kind: string;
}

function parseAccountRows(rows: readonly Record<string, unknown>[]): AccountRow[] {
  return rows.map((row) => {
    const id = row["id"];
    const ebAccountUid = row["eb_account_uid"];
    const kind = row["kind"];
    if (typeof id !== "string" || typeof ebAccountUid !== "string" || typeof kind !== "string") {
      fail("Nieoczekiwany kształt wiersza z tabeli accounts.");
    }
    return { id: assertUuid(id, "accounts.id"), ebAccountUid, kind };
  });
}

interface ClaimResult {
  allowed: boolean;
  used: number;
  nextAllowedAt: string | null;
}

function parseClaimRow(rows: readonly Record<string, unknown>[]): ClaimResult {
  const row = rows[0];
  if (!row) fail("`claim_connection_access` nie zwróciło żadnego wiersza.");
  const allowed = row["allowed"];
  const used = row["used"];
  const nextAllowedAt = row["next_allowed_at"];
  if (typeof allowed !== "boolean" || typeof used !== "number") {
    fail("Nieoczekiwany kształt wyniku `claim_connection_access`.");
  }
  return { allowed, used, nextAllowedAt: typeof nextAllowedAt === "string" ? nextAllowedAt : null };
}

function parseEntryReferenceRows(rows: readonly Record<string, unknown>[]): Set<string> {
  const set = new Set<string>();
  for (const row of rows) {
    const value = row["entry_reference"];
    if (typeof value === "string" && value.length > 0) set.add(value);
  }
  return set;
}

// ---------------------------------------------------------------------------
// Probe output directory (AC53)
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_PROBE_BASE_DIR = join(homedir(), ".local", "share", "finhub", "probes");

function resolveProbeBaseDir(): string {
  return process.env["FINHUB_PROBE_DIR"] ?? DEFAULT_PROBE_BASE_DIR;
}

/** Walks up from `path` to the nearest ancestor that actually exists, so a
 * not-yet-created target directory can still be checked against the
 * repository root by real path (resolving symlinks on both sides — e.g.
 * macOS's /tmp -> /private/tmp — so a lexical-only comparison cannot be
 * fooled either way). */
function resolveExistingAncestor(path: string): string {
  let current = resolve(path);
  for (;;) {
    if (existsSync(current)) return current;
    const parent = dirname(current);
    if (parent === current) return current; // filesystem root; give up climbing
    current = parent;
  }
}

/** AC53: "shall refuse to run if that directory resolves inside the
 * repository." Checked, and can fail, before anything else in main() talks
 * to the database. */
function assertProbeDirOutsideRepo(targetDir: string): void {
  const repoRootReal = realpathSyncSafe(REPO_ROOT);
  const ancestorReal = realpathSyncSafe(resolveExistingAncestor(targetDir));
  const rel = relative(repoRootReal, ancestorReal);
  const isInsideRepo = rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  if (isInsideRepo) {
    fail(
      `Katalog na surowe odpowiedzi (${targetDir}) znajduje się wewnątrz repozytorium (${repoRootReal}) — odmawiam. ` +
        "Ustaw FINHUB_PROBE_DIR na katalog poza repozytorium.",
    );
  }
}

function realpathSyncSafe(path: string): string {
  // realpathSync can throw for a path that turns out not to exist after
  // all — not a concern in practice for a local, interactive, one-off
  // script, but handled rather than left to crash uninformatively.
  try {
    return realpathSync(path);
  } catch (error) {
    fail(`Nie można rozwiązać ścieżki ${path}: ${describeError(error)}`);
  }
}

function timestampSlug(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-");
}

function writeResponseFile(dir: string, accountNumber: number, pageNumber: number, bodyBytes: Buffer): void {
  const filePath = join(dir, `account-${accountNumber}-page-${pageNumber}.txt`);
  writeFileSync(filePath, bodyBytes, { mode: 0o600 });
  chmodSync(filePath, 0o600); // explicit, in case umask affected the mode above
}

// ---------------------------------------------------------------------------
// date_from (AC51: "30 days before the day it runs", UTC)
// ---------------------------------------------------------------------------

function computeDateFrom(now: Date): string {
  // Calendar arithmetic in UTC, not a milliseconds-per-day constant: a day
  // span has nothing to do with the access budget's 24-hour window, and
  // tests/sync/access-budget.test.ts guards against that window being copied
  // into TypeScript.
  const from = new Date(now.getTime());
  from.setUTCDate(from.getUTCDate() - DATE_FROM_WINDOW_DAYS);
  return from.toISOString().slice(0, 10); // YYYY-MM-DD, matching _shared/eb/window.ts's own convention
}

// ---------------------------------------------------------------------------
// The bank call
// ---------------------------------------------------------------------------

type PageFetchResult =
  | { kind: "network_error" }
  | { kind: "response"; httpStatus: number; bodyBytes: Buffer; bodyText: string };

async function fetchTransactionsPage(
  token: string,
  accountUid: string,
  status: TransactionStatus,
  dateFrom: string,
  continuationKey: string | null,
): Promise<PageFetchResult> {
  const url = new URL(`${EB_BASE_URL}${transactionsEndpoint(accountUid)}`);
  url.searchParams.set("date_from", dateFrom);
  url.searchParams.set("transaction_status", status);
  if (continuationKey) url.searchParams.set("continuation_key", continuationKey);

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return { kind: "network_error" };
  }

  // AC53 asks for the body verbatim, so the bytes are kept as received and
  // written as they are; the decoded text is only for parsing.
  let bodyBytes: Buffer;
  try {
    bodyBytes = Buffer.from(await response.arrayBuffer());
  } catch {
    return { kind: "network_error" };
  }
  const bodyText = bodyBytes.toString("utf8");

  return { kind: "response", httpStatus: response.status, bodyBytes, bodyText };
}


/** Mirrors supabase/functions/_shared/normalise/lazur.ts's own
 * `extractTransactionsArray` (lines 94-98): the transactions page body
 * carries its entries under a top-level `transactions` array; anything
 * else (missing key, non-object body, non-array value) means nothing to
 * read on this page. */
function extractTransactionsArray(body: unknown): unknown[] {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return [];
  const value = (body as Record<string, unknown>)["transactions"];
  return Array.isArray(value) ? value : [];
}

function readEntryStatus(entry: unknown): string {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return "(brak)";
  const value = (entry as Record<string, unknown>)["status"];
  return typeof value === "string" && value.length > 0 ? value : "(brak)";
}

// ---------------------------------------------------------------------------
// Per-account report
// ---------------------------------------------------------------------------

interface AccountReport {
  label: string;
  requestedStatus: TransactionStatus;
  requestStatuses: { httpStatus: number | null; errorCode: string | null }[];
  statusCounts: Map<string, number>;
  matchingFieldNames: Set<string>;
  matchingWithEntryReference: number;
  matchingAlreadyStored: number;
  failed: boolean;
}

async function probeAccount(params: {
  token: string;
  account: AccountRow;
  accountNumber: number;
  requestedStatus: TransactionStatus;
  dateFrom: string;
  probeDir: string;
  storedEntryReferences: Set<string>;
}): Promise<AccountReport> {
  const { token, account, accountNumber, requestedStatus, dateFrom, probeDir, storedEntryReferences } = params;
  const report: AccountReport = {
    label: `konto ${accountNumber} (${account.kind})`,
    requestedStatus,
    requestStatuses: [],
    statusCounts: new Map(),
    matchingFieldNames: new Set(),
    matchingWithEntryReference: 0,
    matchingAlreadyStored: 0,
    failed: false,
  };

  // Followed to the end of the chain (AC51), with no page ceiling: a ceiling
  // would let the probe report success on a chain it never finished. The
  // runaway case a ceiling guards against — a bank answering with the key
  // it was just sent — is caught directly instead, and reported as a
  // failure.
  const seenContinuationKeys = new Set<string>();
  let continuationKey: string | null = null;
  for (let pageNumber = 1; ; pageNumber++) {
    const fetched = await fetchTransactionsPage(token, account.ebAccountUid, requestedStatus, dateFrom, continuationKey);

    if (fetched.kind === "network_error") {
      // AC4's own precedent (pageChain.ts): a transport failure has nothing
      // to write, because no response ever reached this process.
      report.requestStatuses.push({ httpStatus: null, errorCode: "network_error" });
      report.failed = true;
      break;
    }

    // AC53: written verbatim, even for a non-2xx response, before anything
    // is derived from it.
    writeResponseFile(probeDir, accountNumber, pageNumber, fetched.bodyBytes);

    if (fetched.httpStatus < 200 || fetched.httpStatus >= 300) {
      // AC54: the status and where the body is, never anything read out of
      // the body — Enable Banking's error field names are unconfirmed, and a
      // free-text field such as `message` can carry anything.
      report.requestStatuses.push({
        httpStatus: fetched.httpStatus,
        errorCode: `treść w pliku account-${accountNumber}-page-${pageNumber}.txt`,
      });
      report.failed = true;
      break;
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(fetched.bodyText);
    } catch {
      report.requestStatuses.push({ httpStatus: fetched.httpStatus, errorCode: "invalid_json" });
      report.failed = true;
      break;
    }

    report.requestStatuses.push({ httpStatus: fetched.httpStatus, errorCode: null });

    for (const entry of extractTransactionsArray(parsedBody)) {
      const status = readEntryStatus(entry);
      report.statusCounts.set(status, (report.statusCounts.get(status) ?? 0) + 1);

      if (status === requestedStatus && typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
        for (const key of Object.keys(entry as Record<string, unknown>)) {
          report.matchingFieldNames.add(key);
        }
        const entryReference = (entry as Record<string, unknown>)["entry_reference"];
        if (typeof entryReference === "string" && entryReference.length > 0) {
          report.matchingWithEntryReference++;
          if (storedEntryReferences.has(entryReference)) report.matchingAlreadyStored++;
        }
      }
    }

    continuationKey = parseContinuationKey(parsedBody);
    if (continuationKey === null) break;
    if (seenContinuationKeys.has(continuationKey)) {
      report.requestStatuses.push({ httpStatus: null, errorCode: "powtórzony continuation_key — przerwano" });
      report.failed = true;
      break;
    }
    seenContinuationKeys.add(continuationKey);
  }

  return report;
}

// ---------------------------------------------------------------------------
// Printing (AC54) — never an amount, description, counterparty, IBAN,
// account uid, entry_reference value, session id, key or token.
// ---------------------------------------------------------------------------

function printAccountReport(report: AccountReport): void {
  console.log(`\n${report.label}:`);
  report.requestStatuses.forEach((request, index) => {
    const statusText = request.httpStatus === null ? "brak odpowiedzi (błąd sieci)" : `HTTP ${request.httpStatus}`;
    const errorSuffix = request.errorCode ? ` (${request.errorCode})` : "";
    console.log(`  żądanie ${index + 1}: ${statusText}${errorSuffix}`);
  });

  console.log("  liczba wpisów wg pola status (jak oznaczył bank):");
  if (report.statusCounts.size === 0) {
    console.log("    (brak wpisów)");
  } else {
    for (const status of [...report.statusCounts.keys()].sort()) {
      console.log(`    ${status}: ${report.statusCounts.get(status)}`);
    }
  }

  const fieldNames = [...report.matchingFieldNames].sort();
  console.log(
    `  wpisy ${report.requestedStatus} — pola obecne: ${fieldNames.length > 0 ? fieldNames.join(", ") : `(brak wpisów ${report.requestedStatus})`}`,
  );
  console.log(`  wpisy ${report.requestedStatus} z niepustym entry_reference: ${report.matchingWithEntryReference}`);
  console.log(`  z tego już zapisane w transactions dla tego konta: ${report.matchingAlreadyStored}`);
}

// ---------------------------------------------------------------------------
// Main (§ "Order" in this step's design)
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const credentials = readCredentials();
  const targetArgs = resolveSupabaseTargetArgs();
  console.log(`Cel bazy danych: ${describeDbTarget(targetArgs)}`);

  // AC53: resolved and validated before any database call, including the
  // accounts lookup below.
  const probeBaseDir = resolveProbeBaseDir();
  const runTimestamp = new Date();
  const probeDir = join(probeBaseDir, timestampSlug(runTimestamp));
  assertProbeDirOutsideRepo(probeDir);

  // 1. Unknown connection -> error, no claim, no bank call.
  const accountRows = runDbQuery(
    targetArgs,
    `select id, eb_account_uid, kind from public.accounts where connection_id = '${args.connectionId}' order by id`,
  );
  const accounts = parseAccountRows(accountRows);
  if (accounts.length === 0) {
    fail(`Nieznane połączenie: ${args.connectionId} (brak kont dla tego connection_id).`);
  }

  // 2. Claim the one access this run spends. Refused -> no bank call.
  const claimRows = runDbQuery(targetArgs, `select * from public.claim_connection_access('${args.connectionId}')`, "claim");
  const claim = parseClaimRow(claimRows);
  if (!claim.allowed) {
    console.log(
      `Odmówiono dostępu dla połączenia ${args.connectionId} — budżet PSD2 wyczerpany ` +
        `(wykorzystano ${claim.used}/4 w ciągu ostatnich 24 godzin).`,
    );
    console.log(`Kolejny dostęp będzie możliwy od: ${claim.nextAllowedAt ?? "(nieznane)"}`);
    process.exitCode = 1;
    return;
  }

  // Only now, having actually claimed the access, create the directory
  // responses will be written to.
  mkdirSync(probeDir, { recursive: true, mode: 0o700 });
  chmodSync(probeDir, 0o700); // explicit, in case umask affected the mode above
  console.log(`Katalog z surowymi odpowiedziami: ${probeDir}`);

  const token = await signApplicationJwt(credentials.appId, credentials.privateKeyPem, runTimestamp);
  const dateFrom = computeDateFrom(runTimestamp);
  console.log(`Liczba kont: ${accounts.length}. date_from=${dateFrom}, transaction_status=${args.status}.`);

  let anyFailed = false;
  let accountNumber = 0;
  for (const account of accounts) {
    accountNumber++;
    const entryReferenceRows = runDbQuery(
      targetArgs,
      `select entry_reference from public.transactions where account_id = '${account.id}'`,
    );
    const storedEntryReferences = parseEntryReferenceRows(entryReferenceRows);

    const report = await probeAccount({
      token,
      account,
      accountNumber,
      requestedStatus: args.status,
      dateFrom,
      probeDir,
      storedEntryReferences,
    });
    printAccountReport(report);
    if (report.failed) anyFailed = true;
  }

  console.log(
    anyFailed
      ? "\nWynik: co najmniej jedno żądanie do Enable Banking zakończyło się błędem."
      : "\nWynik: wszystkie żądania zakończyły się powodzeniem.",
  );

  if (anyFailed) process.exitCode = 1;
}

main().catch((error) => {
  if (error instanceof PendingProbeFailure) {
    console.error(error.message);
  } else {
    console.error("Nieoczekiwany błąd:", error);
  }
  process.exitCode = 1;
});
