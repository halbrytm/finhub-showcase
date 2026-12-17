/**
 * Step 1.2 end to end: `scripts/bootstrap-connection/index.ts` run as a real
 * process against the real local database, with the network replaced and with
 * a throwaway key in a throwaway $HOME. Nothing here reaches Enable Banking
 * and nothing here reads ~/.config/finhub/.
 *
 * This is where AC32, AC36 and AC43 are actually decided. The unit files prove
 * the mappers; only this one proves that what they map reaches
 * `public.bank_connections` and `public.accounts`, that the expiry stored is
 * the one the bank granted rather than the one that was asked for, and that a
 * refusal stops the run after exactly one `POST /auth`.
 *
 * It also covers /cto's own fix, which is not an acceptance criterion: a new
 * connection expires that bank's previous ones only when the new one is
 * `active`, so a rejected re-authorisation cannot take a working connection
 * down with it.
 *
 * Every session id, account uid, name and product below is invented. The
 * database is left as it was found: every row this file writes carries the
 * fixture session prefix and is deleted after each test.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";

import {
  accountsOf,
  AUTH_RESPONSE,
  cleanupFixtures,
  connect,
  fixtureConnections,
  happyScenario,
  REDIRECT_URL,
  requestsTo,
  runBootstrap,
  seedConnection,
  sessionsGetBody,
  sessionsPostBody,
  TEST_APP_ID,
  testKeyPair,
  type RecordedRequest,
  type RunResult,
} from "./support.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const TIMEOUT = 40_000;

/** A pasted redirect whose state matches the one the run sent. */
const MATCHING_PASTE = `${REDIRECT_URL}?code=test-kod-autoryzacji&state={state}`;

let sql: Sql;

beforeAll(async () => {
  sql = await connect();
  await cleanupFixtures(sql);
});

afterEach(async () => {
  await cleanupFixtures(sql);
});

afterAll(async () => {
  await cleanupFixtures(sql);
  await sql.end({ timeout: 5 });
});

function jsonBody(request: RecordedRequest | undefined): Record<string, unknown> {
  if (!request?.body) throw new Error("expected a request with a JSON body");
  return request.body;
}

/** The `access.valid_until` the run asked the bank for, in days from `from`. */
function requestedDays(result: RunResult, from: number): number {
  const auth = requestsTo(result, "POST", "/auth")[0];
  const access = jsonBody(auth)["access"] as { valid_until?: unknown };
  if (typeof access?.valid_until !== "string") throw new Error("POST /auth sent no access.valid_until");
  return (new Date(access.valid_until).getTime() - from) / DAY_MS;
}

function describeRun(result: RunResult): string {
  return `exit=${result.exitCode}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`;
}

describe("AC32 — one row per account in the POST /sessions response reaches the database", () => {
  it(
    "writes the connection and one account row per account, with uid, name, product and currency",
    async () => {
      const sessionId = "test-sesja-lazur-ac32";
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario(sessionId, "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(0);

      const connections = await fixtureConnections(sql);
      expect(connections).toHaveLength(1);
      const connection = connections[0]!;
      expect(connection.institution_name).toBe("Lazur");
      expect(connection.eb_session_id).toBe(sessionId);

      const accounts = await accountsOf(sql, connection.id);
      const sent = sessionsPostBody(sessionId)["accounts"] as Record<string, unknown>[];
      expect(accounts).toHaveLength(sent.length);

      const byUid = new Map(accounts.map((row) => [row.eb_account_uid, row]));
      for (const account of sent) {
        const stored = byUid.get(account["uid"] as string);
        expect(stored, `no row stored for ${String(account["uid"])}`).toBeDefined();
        expect(stored!.name).toBe(account["name"]);
        expect(stored!.currency).toBe(account["currency"]);
        // Orbita's account carries an empty product (§6); empty and absent are
        // the same absence, so either is accepted, but a *different* product is not.
        expect(stored!.product ?? "").toBe(account["product"] ?? "");
      }
    },
    TIMEOUT,
  );

  it(
    // #196 (Codex A2-1) E1 re-expressed this test: it used to assert that a zero-account,
    // authorised session *was* written (exit 0, one connection). That is the defect.
    "writes nothing and exits non-zero when the bank authorises but returns no accounts",
    async () => {
      const sessionId = "test-sesja-lazur-bez-kont";
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: {
          auth: AUTH_RESPONSE,
          sessionsPost: { body: { session_id: sessionId, accounts: [] } },
          sessionsGet: { body: sessionsGetBody("AUTHORIZED", "2026-12-18T09:15:00Z") },
        },
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).not.toBe(0);
      expect(result.exitCode, describeRun(result)).not.toBeNull();
      expect(requestsTo(result, "GET", `/sessions/${sessionId}`), describeRun(result)).toHaveLength(1);
      expect(await fixtureConnections(sql)).toHaveLength(0);
    },
    TIMEOUT,
  );

  it(
    "writes nothing when an account carries a currency the schema refuses",
    async () => {
      // The mapper does not validate the currency; the column does
      // (`currency ~ '^[A-Z]{3}$'`). What matters is that the refusal takes the
      // whole bootstrap with it rather than leaving a connection with some of
      // its accounts.
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: {
          auth: AUTH_RESPONSE,
          sessionsPost: {
            body: {
              session_id: "test-sesja-lazur-zla-waluta",
              accounts: [
                { uid: "test-uid-ok", name: "Konto poprawne", product: "A", currency: "PLN" },
                { uid: "test-uid-zle", name: "Konto błędne", product: "B", currency: "złoty" },
              ],
            },
          },
          sessionsGet: { body: sessionsGetBody("AUTHORIZED", "2026-12-18T09:15:00Z") },
        },
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(await fixtureConnections(sql)).toHaveLength(0);
    },
    TIMEOUT,
  );

  it(
    "writes nothing at all when the same uid appears twice in one response",
    async () => {
      const sessionId = "test-sesja-lazur-duplikat";
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: {
          auth: AUTH_RESPONSE,
          sessionsPost: {
            body: {
              session_id: sessionId,
              accounts: [
                { uid: "test-uid-ten-sam", name: "Konto pierwsze", product: "A", currency: "PLN" },
                { uid: "test-uid-ten-sam", name: "Konto drugie", product: "B", currency: "PLN" },
              ],
            },
          },
          sessionsGet: { body: sessionsGetBody("AUTHORIZED", "2026-12-18T09:15:00Z") },
        },
        paste: MATCHING_PASTE,
      });

      // Either outcome would satisfy "one row per account" for the distinct
      // uid; what must not happen is a half-written connection. The insert is
      // in one transaction, so nothing is stored and the run fails loudly.
      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(await fixtureConnections(sql)).toHaveLength(0);
    },
    TIMEOUT,
  );
});

describe("AC36 — the expiry and status stored are the bank's answer, not the request", () => {
  it(
    "stores the 90 days the GET reports even though Lazur was asked for 180",
    async () => {
      const grantedUntil = "2026-12-18T09:15:00Z";
      const before = Date.now();
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-ac36", "AUTHORIZED", grantedUntil),
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(0);

      // The institution's advertised maximum lives behind `GET /aspsps`, which
      // reports 180 days for both banks and is exactly what AC36 forbids the
      // expiry coming from. The run never asks.
      expect(result.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
        "POST /auth",
        "POST /sessions",
        "GET /sessions/test-sesja-lazur-ac36",
      ]);

      // The run really did ask for 180 days (§7.2) …
      expect(requestedDays(result, before)).toBeGreaterThan(179.9);
      expect(requestedDays(result, before)).toBeLessThan(180.1);

      // … and stored the value the GET answered with, not the one it asked for.
      const connection = (await fixtureConnections(sql))[0]!;
      expect(connection.consent_valid_until.toISOString()).toBe("2026-12-18T09:15:00.000Z");
      const storedDays = (connection.consent_valid_until.getTime() - before) / DAY_MS;
      expect(storedDays).toBeLessThan(150);
    },
    TIMEOUT,
  );

  it(
    "ignores the access.valid_until that the POST /sessions response also carries",
    async () => {
      // The POST body in the fixtures says 2099-01-01 and the GET says
      // 2026-12-18. Reading the wrong one of the two responses is the exact
      // mistake §7.0 was written to prevent.
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-dwa-terminy", "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(0);
      const connection = (await fixtureConnections(sql))[0]!;
      expect(connection.consent_valid_until.toISOString()).toBe("2026-12-18T09:15:00.000Z");
    },
    TIMEOUT,
  );

  it(
    "reads the GET for the session the POST just created, not for anything else",
    async () => {
      const sessionId = "test-sesja-lazur-sciezka";
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario(sessionId, "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(0);
      expect(requestsTo(result, "GET", `/sessions/${sessionId}`)).toHaveLength(1);
    },
    TIMEOUT,
  );

  it.each([
    ["AUTHORIZED", "active"],
    ["PENDING", "rejected"],
    ["REVOKED", "rejected"],
    ["authorized", "rejected"],
  ])(
    "stores a GET status of %s as %s",
    async (reported, stored) => {
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario(
          `test-sesja-lazur-status-${reported}`,
          reported,
          "2026-12-18T09:15:00Z",
        ),
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(0);
      const connections = await fixtureConnections(sql);
      expect(connections).toHaveLength(1);
      expect(connections[0]!.status).toBe(stored);
    },
    TIMEOUT,
  );

  it(
    "writes nothing when the GET carries no access.valid_until",
    async () => {
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: {
          auth: AUTH_RESPONSE,
          sessionsPost: { body: sessionsPostBody("test-sesja-lazur-bez-terminu") },
          sessionsGet: { body: { status: "AUTHORIZED", access: {} } },
        },
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(await fixtureConnections(sql)).toHaveLength(0);
    },
    TIMEOUT,
  );

  it(
    "writes nothing when the GET fails",
    async () => {
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: {
          auth: AUTH_RESPONSE,
          sessionsPost: { body: sessionsPostBody("test-sesja-lazur-get-5xx") },
          sessionsGet: { status: 502, body: { message: "bad gateway" } },
        },
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(await fixtureConnections(sql)).toHaveLength(0);
    },
    TIMEOUT,
  );
});

describe("AC43 — a refusal is reported with the length requested, and nothing is retried", () => {
  it(
    "reports the refusal and the 180 days it asked Lazur for, and stops",
    async () => {
      const before = Date.now();
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-odmowa", "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: `${REDIRECT_URL}?error=invalid_request&state={state}`,
      });

      const output = `${result.stdout}\n${result.stderr}`;
      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(output, "the refusal itself must be reported").toContain("invalid_request");
      expect(output, "the requested consent length must be reported (AC43)").toMatch(/\b180\b/);
      expect(output, "the bank must be named").toContain("Lazur");

      // It really did request 180, so the 180 in the message is the value sent.
      expect(requestedDays(result, before)).toBeGreaterThan(179.9);

      // The no-retry half, behaviourally: one authorisation attempt, no second
      // attempt at another length, and no session created from a refused flow.
      expect(requestsTo(result, "POST", "/auth")).toHaveLength(1);
      expect(requestsTo(result, "POST", "/sessions")).toHaveLength(0);
      expect(result.requests).toHaveLength(1);
      expect(await fixtureConnections(sql)).toHaveLength(0);
    },
    TIMEOUT,
  );

  it(
    "reports the 150 days it asked Orbita for — not the other bank's length",
    async () => {
      const before = Date.now();
      const result = await runBootstrap({
        bank: "Orbita",
        scenario: happyScenario("test-sesja-orbita-odmowa", "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: `${REDIRECT_URL}?error=invalid_request&state={state}`,
      });

      const output = `${result.stdout}\n${result.stderr}`;
      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(output).toContain("invalid_request");
      expect(output, "Orbita's requested length is 150 days (granted 2026-12-04)").toMatch(/\b150\b/);
      expect(output, "180 is Lazur's length and must not appear here").not.toMatch(/\b180\b/);

      expect(requestedDays(result, before)).toBeGreaterThan(149.9);
      expect(requestedDays(result, before)).toBeLessThan(150.1);
      expect(requestsTo(result, "POST", "/auth")).toHaveLength(1);
      expect(await fixtureConnections(sql)).toHaveLength(0);
    },
    TIMEOUT,
  );

  it(
    "reports the refusal even when the redirect also carries a usable code",
    async () => {
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-odmowa-z-kodem", "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: `${REDIRECT_URL}?code=test-kod&error=invalid_request&state={state}`,
      });

      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(`${result.stdout}${result.stderr}`).toContain("invalid_request");
      expect(requestsTo(result, "POST", "/sessions")).toHaveLength(0);
      expect(await fixtureConnections(sql)).toHaveLength(0);
    },
    TIMEOUT,
  );

  it(
    "reports the refusal when the redirect carries no state",
    async () => {
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-odmowa-bez-stanu", "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: `${REDIRECT_URL}?error=invalid_request`,
      });

      const output = `${result.stdout}\n${result.stderr}`;
      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(output, "a refusal must be reported as a refusal, not as a state mismatch").toContain(
        "invalid_request",
      );
      expect(output).toMatch(/\b180\b/);
      expect(requestsTo(result, "POST", "/sessions")).toHaveLength(0);
    },
    TIMEOUT,
  );
});

describe("the pasted redirect is checked before it is used", () => {
  it(
    "refuses a redirect whose state is not the one this run sent",
    async () => {
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-obcy-stan", "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: `${REDIRECT_URL}?code=test-kod&state=stan-z-innej-autoryzacji`,
      });

      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(requestsTo(result, "POST", "/sessions")).toHaveLength(0);
      expect(await fixtureConnections(sql)).toHaveLength(0);
    },
    TIMEOUT,
  );

  it(
    "refuses a redirect with no state at all",
    async () => {
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-brak-stanu", "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: `${REDIRECT_URL}?code=test-kod`,
      });

      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(requestsTo(result, "POST", "/sessions")).toHaveLength(0);
      expect(await fixtureConnections(sql)).toHaveLength(0);
    },
    TIMEOUT,
  );

  it(
    "accepts a redirect pasted with surrounding whitespace and a trailing newline",
    async () => {
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-spacje", "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: `   ${REDIRECT_URL}?code=test-kod&state={state}   `,
      });

      expect(result.exitCode, describeRun(result)).toBe(0);
      expect(jsonBody(requestsTo(result, "POST", "/sessions")[0])).toEqual({ code: "test-kod" });
      expect(await fixtureConnections(sql)).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    "refuses something that is not a URL, and writes nothing",
    async () => {
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-nie-url", "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: "zalogowałem się, co dalej?",
      });

      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(requestsTo(result, "POST", "/sessions")).toHaveLength(0);
      expect(await fixtureConnections(sql)).toHaveLength(0);
    },
    TIMEOUT,
  );

  it(
    "LI-1: refuses a present-but-empty `code=` before it ever calls POST /sessions",
    async () => {
      // A pasted redirect carrying `code=` with the empty string as its value
      // is as unusable as one carrying no `code` at all: it must be refused
      // locally, never handed to the session endpoint.
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: {
          auth: AUTH_RESPONSE,
          sessionsPost: { status: 400, body: { message: "invalid code" } },
          sessionsGet: { body: sessionsGetBody("AUTHORIZED", "2026-12-18T09:15:00Z") },
        },
        paste: `${REDIRECT_URL}?code=&state={state}`,
      });

      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(requestsTo(result, "POST", "/sessions")).toHaveLength(0);
      expect(await fixtureConnections(sql)).toHaveLength(0);
    },
    TIMEOUT,
  );
});

describe("the run refuses to start on bad arguments, before it calls anyone", () => {
  it(
    "refuses an unknown bank without making a single request",
    async () => {
      const result = await runBootstrap({
        bank: "PKO",
        scenario: happyScenario("test-sesja-nieznany", "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(result.requests).toHaveLength(0);
      expect(await fixtureConnections(sql)).toHaveLength(0);
    },
    TIMEOUT,
  );

  it(
    "refuses a run with no --redirect-url",
    async () => {
      const result = await runBootstrap({
        bank: "Lazur",
        argv: ["--bank", "Lazur"],
        scenario: happyScenario("test-sesja-bez-adresu", "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(result.requests).toHaveLength(0);
    },
    TIMEOUT,
  );

  it(
    "stops, without prompting, when POST /auth answers with an error",
    async () => {
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: { auth: { status: 429, body: { message: "ASPSP_RATE_LIMIT_EXCEEDED" } } },
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(requestsTo(result, "POST", "/auth")).toHaveLength(1);
      expect(result.requests).toHaveLength(1);
      expect(await fixtureConnections(sql)).toHaveLength(0);
    },
    TIMEOUT,
  );

  it(
    "stops when POST /auth answers without the authorisation url",
    async () => {
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: { auth: { body: { authorization_id: "test-authorization-id" } } },
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(1);
      expect(requestsTo(result, "POST", "/auth")).toHaveLength(1);
      expect(requestsTo(result, "POST", "/sessions")).toHaveLength(0);
    },
    TIMEOUT,
  );

  it(
    "sends the redirect URL it was given, unchanged — Enable Banking matches it exactly (§7.0)",
    async () => {
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-adres", "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(0);
      const auth = jsonBody(requestsTo(result, "POST", "/auth")[0]);
      expect(auth["redirect_url"]).toBe(REDIRECT_URL);
      expect(auth["aspsp"]).toEqual({ name: "Lazur", country: "PL" });
    },
    TIMEOUT,
  );
});

describe("nothing secret is printed", () => {
  it(
    "prints neither the private key nor the bearer token, and redacts the database password",
    async () => {
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-sekrety", "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: MATCHING_PASTE,
      });

      const output = `${result.stdout}\n${result.stderr}`;
      const keyBody = testKeyPair()
        .privateKeyPem.split("\n")
        .filter((line) => line.length > 40 && !line.startsWith("-----"));

      expect(output).not.toContain("BEGIN PRIVATE KEY");
      for (const line of keyBody.slice(0, 3)) {
        expect(output).not.toContain(line);
      }

      const token = requestsTo(result, "POST", "/auth")[0]?.authorization ?? "";
      expect(token.startsWith("Bearer ")).toBe(true);
      expect(output).not.toContain(token.slice("Bearer ".length));

      // The database URL is printed on purpose (D-F) but not its password.
      expect(output).toContain("postgresql://postgres:***@");
      expect(output).not.toContain("postgres:postgres@");
    },
    TIMEOUT,
  );

  it(
    "signs every call with the application id as kid",
    async () => {
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-kid", "AUTHORIZED", "2026-12-18T09:15:00Z"),
        paste: MATCHING_PASTE,
      });

      expect(result.requests).toHaveLength(3);
      for (const request of result.requests) {
        const token = (request.authorization ?? "").slice("Bearer ".length);
        const header = JSON.parse(
          Buffer.from(token.split(".")[0] ?? "", "base64").toString("utf8"),
        ) as Record<string, unknown>;
        expect(header["kid"]).toBe(TEST_APP_ID);
        expect(header["alg"]).toBe("RS256");
      }
    },
    TIMEOUT,
  );
});

/**
 * /cto's fix, not an acceptance criterion. `bank_connections.eb_session_id` is
 * unique, so re-authorising a bank creates a new row; two `active` rows for one
 * bank would make every later sync call that bank twice and spend two of the
 * four daily PSD2 accesses. But a re-authorisation that comes back `rejected`
 * must not take a working connection down with it — the sync would then skip
 * that bank entirely (AC17) and the symptom would be data quietly not arriving.
 */
describe("a new connection supersedes that bank's previous ones only when it is active", () => {
  it(
    "expires the previous active connection when the new one is active, leaving exactly one",
    async () => {
      const oldId = await seedConnection(sql, {
        institution: "Lazur",
        ebSessionId: "test-sesja-lazur-poprzednia",
        status: "active",
        consentValidUntil: "2026-10-01T00:00:00Z",
      });

      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-nowa-aktywna", "AUTHORIZED", "2027-03-18T00:00:00Z"),
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(0);
      const connections = await fixtureConnections(sql);
      expect(connections).toHaveLength(2);

      const byId = new Map(connections.map((row) => [row.id, row]));
      expect(byId.get(oldId)!.status).toBe("expired");
      expect(connections.filter((row) => row.status === "active")).toHaveLength(1);
      expect(connections.find((row) => row.status === "active")!.eb_session_id).toBe(
        "test-sesja-lazur-nowa-aktywna",
      );
    },
    TIMEOUT,
  );

  it(
    "leaves the working connection untouched when the re-authorisation is rejected",
    async () => {
      const oldId = await seedConnection(sql, {
        institution: "Lazur",
        ebSessionId: "test-sesja-lazur-dziala",
        status: "active",
        consentValidUntil: "2027-01-01T00:00:00Z",
      });
      const before = (await fixtureConnections(sql)).find((row) => row.id === oldId)!;

      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-nowa-odrzucona", "REVOKED", "2026-10-01T00:00:00Z"),
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(0);
      const connections = await fixtureConnections(sql);
      const after = connections.find((row) => row.id === oldId)!;

      expect(after.status, "a rejected re-authorisation must not disable a working one").toBe(
        "active",
      );
      expect(after).toEqual(before);
      expect(
        connections.find((row) => row.eb_session_id === "test-sesja-lazur-nowa-odrzucona")!.status,
      ).toBe("rejected");
      expect(connections.filter((row) => row.status === "active")).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    "does not touch another bank's active connection",
    async () => {
      const orbitaId = await seedConnection(sql, {
        institution: "Orbita",
        ebSessionId: "test-sesja-orbita-dziala",
        status: "active",
        consentValidUntil: "2026-12-18T00:00:00Z",
      });
      await seedConnection(sql, {
        institution: "Lazur",
        ebSessionId: "test-sesja-lazur-stara",
        status: "active",
        consentValidUntil: "2026-10-01T00:00:00Z",
      });

      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-nowa", "AUTHORIZED", "2027-03-18T00:00:00Z"),
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(0);
      const connections = await fixtureConnections(sql);
      expect(connections.find((row) => row.id === orbitaId)!.status).toBe("active");
      expect(
        connections.filter((row) => row.institution_name === "Lazur" && row.status === "active"),
      ).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    "leaves that bank's already expired and already rejected rows as they are",
    async () => {
      await seedConnection(sql, {
        institution: "Lazur",
        ebSessionId: "test-sesja-lazur-wygasla",
        status: "expired",
        consentValidUntil: "2026-03-01T00:00:00Z",
      });
      await seedConnection(sql, {
        institution: "Lazur",
        ebSessionId: "test-sesja-lazur-odrzucona",
        status: "rejected",
        consentValidUntil: "2026-04-01T00:00:00Z",
      });

      const result = await runBootstrap({
        bank: "Lazur",
        scenario: happyScenario("test-sesja-lazur-nowa-po-historii", "AUTHORIZED", "2027-03-18T00:00:00Z"),
        paste: MATCHING_PASTE,
      });

      expect(result.exitCode, describeRun(result)).toBe(0);
      const connections = await fixtureConnections(sql);
      const statuses = Object.fromEntries(
        connections.map((row) => [row.eb_session_id, row.status]),
      );
      expect(statuses).toEqual({
        "test-sesja-lazur-wygasla": "expired",
        "test-sesja-lazur-odrzucona": "rejected",
        "test-sesja-lazur-nowa-po-historii": "active",
      });
    },
    TIMEOUT,
  );

  it(
    "leaves two active connections for one bank when a second bootstrap is rejected twice over",
    async () => {
      // The boundary the fix draws: two rejected re-authorisations in a row
      // must still leave exactly one active connection, and it must be the
      // original one. If the guard were inverted, this is where it would show.
      const workingId = await seedConnection(sql, {
        institution: "Lazur",
        ebSessionId: "test-sesja-lazur-oryginalna",
        status: "active",
        consentValidUntil: "2027-01-01T00:00:00Z",
      });

      for (const suffix of ["a", "b"]) {
        const result = await runBootstrap({
          bank: "Lazur",
          scenario: happyScenario(`test-sesja-lazur-odmowa-${suffix}`, "PENDING", "2026-10-01T00:00:00Z"),
          paste: MATCHING_PASTE,
        });
        expect(result.exitCode, describeRun(result)).toBe(0);
      }

      const connections = await fixtureConnections(sql);
      const active = connections.filter((row) => row.status === "active");
      expect(active).toHaveLength(1);
      expect(active[0]!.id).toBe(workingId);
    },
    TIMEOUT,
  );
});

/**
 * #196 (Codex A2-1), E1 and E2 — written from `.ai/review/codex-a2-1-impl.md`'s own words.
 *
 * E1: an authorised session that lists zero accounts writes nothing — no new connection, the
 * previous connection(s) stay as they are — prints in Polish that the bank shared no accounts and
 * what to check (restricted-mode account linking in Enable Banking's panel, then run again), and
 * exits non-zero. E2: with at least one account, plan → „tak” → insert → expire the previous, as
 * before.
 *
 * Every value is invented; every row carries the `test-sesja-` prefix and is deleted by
 * `cleanupFixtures` after each test (explicit cleanup, not a rolled-back transaction: the script
 * commits from its own process).
 */
describe("#196 E1 — an authorised session with no accounts replaces nothing", () => {
  /** A working connection with one account and a recent successful sync, as production has. */
  async function seedWorkingConnection(institution: string, ebSessionId: string): Promise<string> {
    const id = await seedConnection(sql, {
      institution,
      ebSessionId,
      status: "active",
      consentValidUntil: "2027-01-15T00:00:00Z",
    });
    await sql`
      update public.bank_connections
      set last_successful_sync_at = '2026-10-29T06:00:00Z'
      where id = ${id}
    `;
    await sql`
      insert into public.accounts (connection_id, eb_account_uid, name, product, currency)
      values (${id}, ${`test-uid-dzialajace-${institution}`}, 'Konto działające wymyślone', 'Produkt wymyślony', 'PLN')
    `;
    return id;
  }

  async function snapshot() {
    const connections = await fixtureConnections(sql);
    const accounts = await sql`
      select a.id, a.connection_id, a.eb_account_uid, a.name, a.product, a.currency, a.kind,
             a.identification_hash, a.resume_continuation_key, a.resume_date_from
      from public.accounts a
      join public.bank_connections c on c.id = a.connection_id
      where c.eb_session_id like 'test-sesja-%'
      order by a.id
    `;
    return { connections, accounts: [...accounts] };
  }

  function zeroAccountScenario(sessionId: string, status = "AUTHORIZED") {
    return {
      auth: AUTH_RESPONSE,
      sessionsPost: { body: { session_id: sessionId, accounts: [] } },
      sessionsGet: { body: sessionsGetBody(status, "2027-03-18T00:00:00Z") },
    };
  }

  it.each(["Lazur", "Orbita"])(
    "%s: leaves the working connection and its accounts exactly as they were, and exits non-zero",
    async (bank) => {
      const workingId = await seedWorkingConnection(bank, `test-sesja-${bank}-dziala-196`);
      const before = await snapshot();

      const result = await runBootstrap({
        bank,
        scenario: zeroAccountScenario(`test-sesja-${bank}-puste-196`),
        paste: MATCHING_PASTE,
        // If the run reaches the confirmation prompt at all, answer „tak”: E1 must hold even then.
        confirm: "tak",
      });

      expect(result.exitCode, describeRun(result)).not.toBe(0);
      expect(result.exitCode, describeRun(result)).not.toBeNull();
      // It got as far as reading the session — the refusal is the guard, not an early crash.
      expect(requestsTo(result, "GET", `/sessions/test-sesja-${bank}-puste-196`), describeRun(result)).toHaveLength(1);
      expect(`${result.stdout}\n${result.stderr}`).toMatch(/nie udostępnił żadnych kont/);
      const after = await snapshot();
      expect(after, "nothing written, nothing changed").toEqual(before);
      expect(after.connections.find((row) => row.id === workingId)!.status).toBe("active");
      expect(
        after.connections.some((row) => row.eb_session_id === `test-sesja-${bank}-puste-196`),
        "no new connection row",
      ).toBe(false);
    },
    TIMEOUT,
  );

  it(
    "says in Polish that the bank shared no accounts, and what to check before running it again",
    async () => {
      await seedWorkingConnection("Lazur", "test-sesja-lazur-dziala-komunikat-196");
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: zeroAccountScenario("test-sesja-lazur-puste-komunikat-196"),
        paste: MATCHING_PASTE,
      });

      const output = `${result.stdout}\n${result.stderr}`;
      expect(result.exitCode, describeRun(result)).not.toBe(0);
      // "the bank shared no accounts"
      expect(output).toMatch(/nie udostępnił żadnych kont/);
      // "what to check: the restricted-mode account linking in Enable Banking's panel"
      expect(output).toContain("Enable Banking");
      expect(output).toMatch(/panel/i);
      expect(output).toMatch(/tryb ograniczony|restricted mode/i);
      // "then run it again"
      expect(output).toMatch(/uruchom .*ponownie|ponownie uruchom/i);
      // Not a stack trace or an English mapper error.
      expect(output).not.toMatch(/\bat .*\.ts:\d+/);
      expect(output).not.toMatch(/Error:/);
    },
    TIMEOUT,
  );

  it(
    "a zero-account session that is not authorised still never takes a working connection down",
    async () => {
      // Not an E1 clause (E1 is about AUTHORIZED); the invariant the guard exists for, checked on
      // the neighbouring path. Exit code and the rejected row are the pre-existing behaviour.
      const workingId = await seedWorkingConnection("Lazur", "test-sesja-lazur-dziala-pending-196");
      const result = await runBootstrap({
        bank: "Lazur",
        scenario: zeroAccountScenario("test-sesja-lazur-puste-pending-196", "PENDING"),
        paste: MATCHING_PASTE,
      });

      const connections = await fixtureConnections(sql);
      expect(connections.find((row) => row.id === workingId)!.status, describeRun(result)).toBe("active");
      expect(connections.filter((row) => row.status === "active")).toHaveLength(1);
    },
    TIMEOUT,
  );
});

describe("#196 E2 — with at least one account the bootstrap behaves as before", () => {
  function oneAccountScenario(sessionId: string) {
    return {
      auth: AUTH_RESPONSE,
      sessionsPost: {
        body: {
          session_id: sessionId,
          accounts: [
            { uid: "test-uid-jedyne-196", name: "Konto jedyne wymyślone", product: "Produkt B", currency: "PLN" },
          ],
        },
      },
      sessionsGet: { body: sessionsGetBody("AUTHORIZED", "2027-03-18T00:00:00Z") },
    };
  }

  it(
    "one account: shows the plan, on „tak” inserts the connection and its account, expires the previous one",
    async () => {
      const oldId = await seedConnection(sql, {
        institution: "Lazur",
        ebSessionId: "test-sesja-lazur-stara-e2-196",
        status: "active",
        consentValidUntil: "2026-11-30T00:00:00Z",
      });

      const result = await runBootstrap({
        bank: "Lazur",
        scenario: oneAccountScenario("test-sesja-lazur-nowa-e2-196"),
        paste: MATCHING_PASTE,
        confirm: "tak",
      });

      expect(result.exitCode, describeRun(result)).toBe(0);
      expect(result.stdout).toContain("Plan zapisu");
      expect(result.stdout).toContain("Konto jedyne wymyślone");
      expect(result.stdout).toContain("Zapisać? (tak/nie)");

      const connections = await fixtureConnections(sql);
      const byId = new Map(connections.map((row) => [row.id, row]));
      expect(byId.get(oldId)!.status).toBe("expired");
      const created = connections.find((row) => row.eb_session_id === "test-sesja-lazur-nowa-e2-196");
      expect(created?.status).toBe("active");
      const accounts = await accountsOf(sql, created!.id);
      expect(accounts.map((row) => row.eb_account_uid)).toEqual(["test-uid-jedyne-196"]);
    },
    TIMEOUT,
  );

  it(
    "one account: on „nie” writes nothing and the previous connection stays active",
    async () => {
      const oldId = await seedConnection(sql, {
        institution: "Lazur",
        ebSessionId: "test-sesja-lazur-stara-nie-196",
        status: "active",
        consentValidUntil: "2026-11-30T00:00:00Z",
      });
      const before = await fixtureConnections(sql);

      const result = await runBootstrap({
        bank: "Lazur",
        scenario: oneAccountScenario("test-sesja-lazur-nowa-nie-196"),
        paste: MATCHING_PASTE,
        confirm: "nie",
      });

      expect(result.exitCode, describeRun(result)).not.toBe(0);
      expect(result.stdout).toContain("Plan zapisu");
      expect(await fixtureConnections(sql)).toEqual(before);
      expect(before.find((row) => row.id === oldId)!.status).toBe("active");
    },
    TIMEOUT,
  );
});
