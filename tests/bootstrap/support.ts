/**
 * Plumbing for the step 1.2 bootstrap tests (AC32, AC36, AC43).
 *
 * Two kinds of test use this file:
 *
 *  - unit tests of `supabase/functions/_shared/eb/*`, which need nothing here
 *    but the invented fixture bodies; and
 *  - end-to-end runs of `scripts/bootstrap-connection/index.ts` as a real
 *    process, against the real local database, with the network replaced by
 *    `fetch-stub.mjs` and `$HOME` replaced by a throwaway directory holding a
 *    throwaway RSA key.
 *
 * No test here ever reaches api.enablebanking.com and no test here ever reads
 * ~/.config/finhub/. The credentials that bootstrap a real connection sit in
 * front of two real bank accounts; a test suite has no business near them.
 *
 * Every fixture value is invented: session ids are prefixed `test-sesja-`,
 * account uids `test-uid-`, and the throwaway key pair is generated inside the
 * test process and thrown away with the temporary directory.
 */
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import postgres from "postgres";
import type { Sql } from "postgres";

export const DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SCRIPT_PATH = join(REPO_ROOT, "scripts", "bootstrap-connection", "index.ts");
const PRELOAD_URL = pathToFileURL(fileURLToPath(new URL("./fetch-stub.mjs", import.meta.url))).href;
const LOCAL_DB_PRELOAD_URL = pathToFileURL(fileURLToPath(new URL("./local-database-only.mjs", import.meta.url))).href;

/** Every fixture connection this suite writes carries this prefix, so cleanup can never touch anything else. */
export const FIXTURE_SESSION_PREFIX = "test-sesja-";

/** The redirect URL the script is told to send. Invented; `.invalid` can never resolve. */
export const REDIRECT_URL = "https://localhost.invalid/finhub/callback";

/** An invented Enable Banking application id. Not the real one, which is never read by a test. */
export const TEST_APP_ID = "test-app-id-0000-1111";

const STACK_IS_DOWN =
  `Cannot reach the local Supabase stack at ${DB_URL}. ` +
  "Start it with `npm run db:start`, apply the schema with `npm run db:reset`, " +
  "then run `npm test -- bootstrap` again.";

// ---------------------------------------------------------------------------
// A throwaway key pair, generated in this process
// ---------------------------------------------------------------------------

export interface TestKeyPair {
  privateKeyPem: string;
  publicKeyPem: string;
  publicKeyDer: ArrayBuffer;
}

let cachedKeyPair: TestKeyPair | undefined;

/** Generates (once per test process) an RSA key pair that exists only here. */
export function testKeyPair(): TestKeyPair {
  if (cachedKeyPair) return cachedKeyPair;
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const base64 = publicKey
    .replace(/-----BEGIN [^-]+-----/, "")
    .replace(/-----END [^-]+-----/, "")
    .replace(/\s+/g, "");
  const raw = Buffer.from(base64, "base64");
  const der = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  cachedKeyPair = { privateKeyPem: privateKey, publicKeyPem: publicKey, publicKeyDer: der };
  return cachedKeyPair;
}

// ---------------------------------------------------------------------------
// Running the bootstrap script as a process
// ---------------------------------------------------------------------------

export interface CannedResponse {
  status?: number;
  body?: unknown;
  /** Raw response text, for the "not JSON" case. Wins over `body`. */
  text?: string;
}

export interface Scenario {
  auth?: CannedResponse;
  sessionsPost?: CannedResponse;
  sessionsGet?: CannedResponse;
  sync?: CannedResponse;
}

export interface RecordedRequest {
  method: string;
  url: string;
  path: string;
  body: Record<string, unknown> | null;
  authorization: string | null;
}

export interface RunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** Every HTTP call the script attempted, in order. */
  requests: RecordedRequest[];
  /** The `state` the script sent on `POST /auth`, if it got that far. */
  sentState: string | null;
}

export interface RunOptions {
  bank: string;
  scenario: Scenario;
  /**
   * What the owner pastes back. `{state}` is replaced with the state this run
   * actually sent, so a test can paste either a matching or a mismatched one.
   */
  paste: string;
  /** The second prompt's answer. Null closes stdin without an answer. */
  confirm?: string | null;
  /** Third prompt; null (default) closes stdin without authorising a bank access. */
  syncConfirm?: string | null;
  /** Only for running an isolated implementation mutation outside the repository. */
  scriptPath?: string;
  /** null removes the variable; empty string is deliberately distinct from unset. */
  functionsUrl?: string | null;
  /** TCP is restricted to the local test database by local-database-only.mjs. */
  databaseUrl?: string;
  /** Run while the plan is visible but before confirmation is sent. */
  beforeConfirm?: () => Promise<void>;
  /** Overrides `--redirect-url`. */
  redirectUrl?: string;
  /** Overrides the whole argv, for the argument-handling tests. */
  argv?: string[];
}

const AUTH_URL_PATTERN = /https:\/\/bank\.invalid\/authorize\?state=(\S+)/;

/** Runs the bootstrap script in a child process with no network and a throwaway $HOME. */
export function runBootstrap(options: RunOptions): Promise<RunResult> {
  const home = mkdtempSync(join(tmpdir(), "finhub-bootstrap-test-"));
  const keyPath = join(home, "throwaway-key.pem");
  const configDir = join(home, ".config", "finhub");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(keyPath, testKeyPair().privateKeyPem, { mode: 0o600 });
  writeFileSync(configDir + "/eb.env", `EB_APP_ID=${TEST_APP_ID}\nEB_KEY_PATH=${keyPath}\n`, {
    mode: 0o600,
  });

  const scenarioPath = join(home, "scenario.json");
  const logPath = join(home, "requests.jsonl");
  writeFileSync(scenarioPath, JSON.stringify(options.scenario));
  writeFileSync(logPath, "");

  const argv = options.argv ?? [
    "--bank",
    options.bank,
    "--redirect-url",
    options.redirectUrl ?? REDIRECT_URL,
  ];

  return new Promise<RunResult>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      FINHUB_DATABASE_URL: options.databaseUrl ?? DB_URL,
      FINHUB_TEST_SCENARIO: scenarioPath,
      FINHUB_TEST_REQUEST_LOG: logPath,
      FINHUB_SYNC_FUNCTIONS_URL: options.functionsUrl ?? "http://sync.invalid/functions/v1",
      FINHUB_SYNC_API_KEY: "invented-bootstrap-api-key",
      SYNC_TRIGGER_SECRET: "invented-bootstrap-trigger",
    };
    if (options.functionsUrl === null) delete env.FINHUB_SYNC_FUNCTIONS_URL;
    const child = spawn(process.execPath, ["--import", LOCAL_DB_PRELOAD_URL, "--import", PRELOAD_URL, options.scriptPath ?? SCRIPT_PATH, ...argv], {
      cwd: REPO_ROOT,
      stdio: ["pipe", "pipe", "pipe"],
      env,
    });

    let stdout = "";
    let stderr = "";
    let sentState: string | null = null;
    let pasted = false;
    let confirmed = false;
    let syncConfirmed = false;

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`bootstrap script did not finish in 30s.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, 30_000);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (!pasted) {
        const match = AUTH_URL_PATTERN.exec(stdout);
        if (!match?.[1]) return;
        pasted = true;
        sentState = decodeURIComponent(match[1]);
        child.stdin.write(`${options.paste.replaceAll("{state}", sentState)}\n`);
      }
      if (!confirmed && stdout.includes("Zapisać? (tak/nie)")) {
        confirmed = true;
        void (async () => {
          await options.beforeConfirm?.();
          if (options.confirm !== null) child.stdin.write(`${options.confirm ?? "tak"}\n`);
          if (options.syncConfirm == null) child.stdin.end();
        })().catch(reject);
      }
      if (!syncConfirmed && stdout.includes("Uruchomić teraz synchronizację")) {
        syncConfirmed = true;
        if (options.syncConfirm != null) child.stdin.end(`${options.syncConfirm}\n`);
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (!pasted) child.stdin.end();
      const lines = readFileSync(logPath, "utf8").split("\n").filter(Boolean);
      const entries = lines.map((line) => JSON.parse(line) as { kind: string } & RecordedRequest);
      if (!entries.some((entry) => entry.kind === "stub-loaded")) {
        rmSync(home, { recursive: true, force: true });
        reject(
          new Error(
            "the network stub did not load — refusing to report a result that may have reached the real API",
          ),
        );
        return;
      }
      const requests = entries
        .filter((entry) => entry.kind === "request")
        .map(({ method, url, path, body, authorization }) => ({
          method,
          url,
          path,
          body,
          authorization,
        }));
      rmSync(home, { recursive: true, force: true });
      resolve({ exitCode: code, stdout, stderr, requests, sentState });
    });
  });
}

/** The reads of the request log the AC43 no-retry assertions need. */
export function requestsTo(result: RunResult, method: string, path: string): RecordedRequest[] {
  return result.requests.filter((request) => request.method === method && request.path === path);
}

// ---------------------------------------------------------------------------
// The database
// ---------------------------------------------------------------------------

export async function connect(): Promise<Sql> {
  const sql = postgres(DB_URL, { max: 2, prepare: false, connect_timeout: 5, onnotice: () => {} });
  try {
    await sql`select 1`;
  } catch (cause) {
    await sql.end({ timeout: 1 }).catch(() => {});
    throw new Error(`${STACK_IS_DOWN}\nUnderlying error: ${String(cause)}`);
  }
  return sql;
}

export interface ConnectionRow {
  id: string;
  institution_name: string;
  eb_session_id: string;
  consent_valid_until: Date;
  status: string;
  last_successful_sync_at: Date | null;
  last_error: string | null;
  last_error_at: Date | null;
}

export interface AccountRow {
  id: string;
  connection_id: string;
  eb_account_uid: string;
  name: string;
  product: string | null;
  currency: string;
  kind: string;
}

/** Every fixture connection, oldest first. Only rows this suite wrote. */
export async function fixtureConnections(sql: Sql): Promise<ConnectionRow[]> {
  return sql<ConnectionRow[]>`
    select id, institution_name, eb_session_id, consent_valid_until, status,
           last_successful_sync_at, last_error, last_error_at
    from public.bank_connections
    where eb_session_id like ${`${FIXTURE_SESSION_PREFIX}%`}
    order by eb_session_id
  `;
}

export async function accountsOf(sql: Sql, connectionId: string): Promise<AccountRow[]> {
  return sql<AccountRow[]>`
    select id, connection_id, eb_account_uid, name, product, currency, kind
    from public.accounts
    where connection_id = ${connectionId}
    order by eb_account_uid
  `;
}

/** Writes an invented connection directly, standing in for an earlier bootstrap. */
export async function seedConnection(
  sql: Sql,
  row: { institution: string; ebSessionId: string; status: string; consentValidUntil: string },
): Promise<string> {
  if (!row.ebSessionId.startsWith(FIXTURE_SESSION_PREFIX)) {
    throw new Error(`fixture session ids must start with ${FIXTURE_SESSION_PREFIX}`);
  }
  const rows = await sql<{ id: string }[]>`
    insert into public.bank_connections (institution_name, eb_session_id, consent_valid_until, status)
    values (${row.institution}, ${row.ebSessionId}, ${row.consentValidUntil}, ${row.status})
    returning id
  `;
  const id = rows[0]?.id;
  if (!id) throw new Error("seed insert returned no id");
  return id;
}

/** Removes everything this suite wrote, and nothing else. */
export async function cleanupFixtures(sql: Sql): Promise<void> {
  const pattern = `${FIXTURE_SESSION_PREFIX}%`;
  await sql`
    delete from public.accounts
    where connection_id in (select id from public.bank_connections where eb_session_id like ${pattern})
  `;
  await sql`delete from public.bank_connections where eb_session_id like ${pattern}`;
}

// ---------------------------------------------------------------------------
// Invented response bodies
// ---------------------------------------------------------------------------

/** The `POST /auth` response shape: url, authorization_id, psu_id_hash. */
export const AUTH_RESPONSE: CannedResponse = {
  body: {
    url: "https://bank.invalid/authorize",
    authorization_id: "test-authorization-id",
    psu_id_hash: "test-psu-hash",
  },
};

/**
 * A `POST /sessions` body: `accounts[]` as full objects (§7.0). Three invented
 * accounts, the third shaped like Orbita's — `product` empty.
 */
export function sessionsPostBody(sessionId: string): Record<string, unknown> {
  return {
    session_id: sessionId,
    aspsp: { name: "Lazur", country: "PL" },
    // Present on the POST too, and deliberately different from the GET's, so a
    // test can tell which response a stored expiry came from (AC36).
    access: { valid_until: "2099-01-01T00:00:00Z" },
    accounts: [
      {
        uid: "test-uid-konto-osobiste",
        name: "Konto wymyślone A",
        product: "Konto osobiste wymyślone",
        currency: "PLN",
        cash_account_type: "CACC",
        credit_limit: null,
      },
      {
        uid: "test-uid-karta",
        name: "Karta wymyślona",
        product: "Karta kredytowa wymyślona",
        currency: "PLN",
        cash_account_type: "CACC",
        credit_limit: { amount: "1000.00", currency: "PLN" },
      },
      {
        uid: "test-uid-bez-produktu",
        name: "Konto wymyślone C",
        product: "",
        currency: "EUR",
        cash_account_type: "CACC",
        credit_limit: null,
      },
    ],
  };
}

/** A `GET /sessions/{id}` body: status, access.valid_until, bare uid strings. */
export function sessionsGetBody(status: string, validUntil: string): Record<string, unknown> {
  return {
    status,
    access: { valid_until: validUntil },
    created: "2026-09-19T08:00:00Z",
    authorized: "2026-09-19T08:00:30Z",
    closed: null,
    accounts: ["test-uid-konto-osobiste", "test-uid-karta", "test-uid-bez-produktu"],
    accounts_data: [
      { uid: "test-uid-konto-osobiste", identification_hash: "test-hash-a" },
      { uid: "test-uid-karta", identification_hash: "test-hash-b" },
      { uid: "test-uid-bez-produktu", identification_hash: "test-hash-c" },
    ],
  };
}

/** The whole happy path, parameterised on what the GET says the bank granted. */
export function happyScenario(sessionId: string, status: string, validUntil: string): Scenario {
  return {
    auth: AUTH_RESPONSE,
    sessionsPost: { body: sessionsPostBody(sessionId) },
    sessionsGet: { body: sessionsGetBody(status, validUntil) },
  };
}
