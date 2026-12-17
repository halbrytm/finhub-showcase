/** B1–B5: executable bootstrap, invented bank responses, local DB only.
 * Non-local hostnames are child-process aliases, never DNS queries. Committed
 * fixtures are explicitly deleted after each test (not a rollback).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import {
  accountsOf, cleanupFixtures, connect, DB_URL, fixtureConnections, happyScenario,
  REDIRECT_URL, requestsTo, runBootstrap, type RunOptions, type RunResult,
} from "./support.ts";

const QUESTION = "Uruchomić teraz synchronizację";
const SCHEDULED = "Dane z tego połączenia przyjdą przy najbliższej zaplanowanej synchronizacji (7:00, 13:00 albo 20:00).";
const UNTIL = "2099-06-02T00:00:00Z";
const DEFAULT_SYNC = "http://127.0.0.1:54321/functions/v1/sync";
let sql: Sql;

beforeAll(async () => { sql = await connect(); });
afterEach(async () => { await cleanupFixtures(sql); });
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

function dbAt(host: string): string {
  const url = new URL(DB_URL);
  url.hostname = host;
  return url.href;
}

function boot(overrides: Partial<RunOptions> = {}) {
  return runBootstrap({
    bank: "Lazur",
    scenario: {
      ...happyScenario("test-sesja-first-sync-offer", "AUTHORIZED", UNTIL),
      sync: { body: { status: "completed", pagesFetched: 1, accessesClaimed: 1, connectionOutcomes: [] } },
    },
    paste: `${REDIRECT_URL}?code=invented-offer-code&state={state}`,
    functionsUrl: null,
    syncConfirm: "tak",
    scriptPath: process.env.FINHUB_BOOTSTRAP_FIRST_SYNC_MUTATION,
    ...overrides,
  });
}

async function assertSaved(result: RunResult) {
  expect(result.exitCode, result.stderr).toBe(0);
  const connections = await fixtureConnections(sql);
  expect(connections).toHaveLength(1);
  const connection = connections[0]!;
  expect(connection).toMatchObject({
    institution_name: "Lazur", eb_session_id: "test-sesja-first-sync-offer", status: "active",
    consent_valid_until: new Date(UNTIL), last_successful_sync_at: null,
    last_error: null, last_error_at: null,
  });
  const accounts = await accountsOf(sql, connection.id);
  expect(accounts.map(({ eb_account_uid, name, product, currency, kind }) => ({ eb_account_uid, name, product, currency, kind })))
    .toEqual([
      { eb_account_uid: "test-uid-bez-produktu", name: "Konto wymyślone C", product: null, currency: "EUR", kind: "current" },
      { eb_account_uid: "test-uid-karta", name: "Karta wymyślona", product: "Karta kredytowa wymyślona", currency: "PLN", kind: "current" },
      { eb_account_uid: "test-uid-konto-osobiste", name: "Konto wymyślone A", product: "Konto osobiste wymyślone", currency: "PLN", kind: "current" },
    ]);
  expect(result.stdout.indexOf("Zapisano połączenie")).toBeGreaterThan(-1);
  return connection;
}

async function assertOffered(result: RunResult, endpoint: string) {
  const connection = await assertSaved(result);
  expect(result.stdout).toContain(`${QUESTION} tego połączenia (${endpoint})?`);
  expect(result.stdout.indexOf(QUESTION)).toBeGreaterThan(result.stdout.indexOf("Zapisano połączenie"));
  expect(result.stdout).not.toContain(SCHEDULED);
  expect(requestsTo(result, "POST", "/functions/v1/sync")).toEqual([
    expect.objectContaining({ url: endpoint, body: { connection_id: connection.id } }),
  ]);
}

async function assertScheduled(result: RunResult) {
  await assertSaved(result);
  expect(result.stdout).not.toContain(QUESTION);
  expect(result.stdout).toContain(SCHEDULED);
  expect(result.stdout.indexOf(SCHEDULED)).toBeGreaterThan(result.stdout.indexOf("Zapisano połączenie"));
  expect(result.requests.map(r => `${r.method} ${r.path}`)).toEqual([
    "POST /auth", "POST /sessions", "GET /sessions/test-sesja-first-sync-offer",
  ]);
}

/** Compare every stored field except generated ids/timestamps. Same fixture
 * session id is reused only after explicit cleanup, so it too is compared.
 */
async function storedBusinessRows() {
  const connections = await sql`select to_jsonb(c) - 'id' - 'created_at' - 'updated_at' as row
    from public.bank_connections c where eb_session_id = 'test-sesja-first-sync-offer'`;
  const accounts = await sql`select to_jsonb(a) - 'id' - 'connection_id' - 'created_at' - 'updated_at' as row
    from public.accounts a join public.bank_connections c on c.id = a.connection_id
    where c.eb_session_id = 'test-sesja-first-sync-offer' order by a.eb_account_uid`;
  return { connections: Array.from(connections), accounts: Array.from(accounts) };
}

describe("bootstrap first-sync offer B1–B5", () => {
  it("B5 classifier recognises IPv6 independently of the Postgres transport", () => {
    // The executable does not export its predicate. Evaluate only that declaration,
    // not main(), with expectations taken from B5 rather than from its body.
    const source = readFileSync(process.env.FINHUB_BOOTSTRAP_FIRST_SYNC_MUTATION ?? new URL("../../scripts/bootstrap-connection/index.ts", import.meta.url), "utf8");
    const start = source.indexOf("function mayOfferFirstSync(");
    const end = source.indexOf("\nfunction redactDatabaseUrl(", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const predicate = runInNewContext(`${stripTypeScriptTypes(source.slice(start, end))}; mayOfferFirstSync`, { URL }) as
      (databaseUrl: string, functionsUrl: string | undefined) => boolean;
    for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
      expect(predicate(dbAt(host), undefined), host).toBe(true);
      expect(predicate(dbAt(host), ""), host).toBe(true);
    }
    for (const host of ["bootstrap-db.test", "127.0.0.1.example.com", "localhost.attacker.test", "aws-0-eu-central-1.pooler.supabase.com"]) {
      expect(predicate(dbAt(host), undefined), host).toBe(false);
      expect(predicate(dbAt(host), ""), host).toBe(false);
    }
    expect(predicate("not-a-database-url", undefined)).toBe(false);
  });

  // "[::1]" left out by /cto (2026-12-05): postgres.js truncates a bracketed IPv6 host to "[" before connecting, the same
  // before this change (verifier, verdict); no one runs the script against [::1]. The predicate test above covers it.
  it.each(["127.0.0.1", "localhost"])("B1/B5 local host %s with URL unset offers and tak syncs the saved connection", async host => {
    await assertOffered(await boot({ databaseUrl: dbAt(host) }), DEFAULT_SYNC);
  });

  it.each(["127.0.0.1", "bootstrap-db.test", "aws-0-eu-central-1.pooler.supabase.com"])(
    "B2 explicit functions URL offers and calls that endpoint for database host %s", async host => {
      const functionsUrl = "https://invented-project.invalid/functions/v1";
      await assertOffered(await boot({ databaseUrl: dbAt(host), functionsUrl }), `${functionsUrl}/sync`);
    },
  );

  for (const host of ["bootstrap-db.test", "aws-0-eu-central-1.pooler.supabase.com", "127.0.0.1.example.com", "localhost.attacker.test"]) {
    it.each([null, ""])(`B3/B5 non-local ${host} with functions URL %j saves, schedules, never offers or syncs`, async functionsUrl => {
      await assertScheduled(await boot({ databaseUrl: dbAt(host), functionsUrl }));
    });
  }

  it.each([null, ""])("B3 functions URL %j leaves exactly B1's saved connection and account fields", async functionsUrl => {
    await assertOffered(await boot(), DEFAULT_SYNC);
    const baseline = await storedBusinessRows();
    await cleanupFixtures(sql);
    await assertScheduled(await boot({ databaseUrl: dbAt("bootstrap-db.test"), functionsUrl }));
    expect(await storedBusinessRows()).toEqual(baseline);
  });

  it.each(["127.0.0.1", "bootstrap-db.test"])("B4 refused save on %s never offers, schedules or syncs", async host => {
    const result = await boot({ databaseUrl: dbAt(host), confirm: "nie" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("nic nie zapisano");
    expect(result.stdout).not.toContain(QUESTION);
    expect(result.stdout).not.toContain(SCHEDULED);
    expect(result.requests.filter(r => r.path.endsWith("/sync"))).toEqual([]);
    expect(await fixtureConnections(sql)).toEqual([]);
  });

  it.each(["127.0.0.1", "bootstrap-db.test"])("B4 inactive session on %s keeps its earlier exit path", async host => {
    const result = await boot({ databaseUrl: dbAt(host), scenario: happyScenario("test-sesja-first-sync-offer", "REVOKED", UNTIL) });
    expect(result.exitCode, result.stderr).toBe(0);
    const [connection] = await fixtureConnections(sql);
    expect(connection?.status).toBe("rejected");
    expect(await accountsOf(sql, connection!.id)).toEqual([]);
    expect(result.stdout).not.toContain(QUESTION);
    expect(result.stdout).not.toContain(SCHEDULED);
    expect(result.requests.filter(r => r.path.endsWith("/sync"))).toEqual([]);
  });

  it("B4 non-local reauthorisation reuses accounts before skipping the sync offer", async () => {
    const first = await boot({ syncConfirm: "nie" });
    const old = await assertSaved(first);
    const originalAccounts = await accountsOf(sql, old.id);
    const result = await boot({ databaseUrl: dbAt("bootstrap-db.test"), scenario: happyScenario("test-sesja-first-sync-renewed", "AUTHORIZED", UNTIL) });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("użyj istniejącego konta");
    expect(result.stdout).toContain(SCHEDULED);
    expect(result.stdout).not.toContain(QUESTION);
    expect(result.requests.filter(r => r.path.endsWith("/sync"))).toEqual([]);
    const connections = await fixtureConnections(sql);
    expect(connections).toHaveLength(2);
    expect(connections.find(c => c.id === old.id)?.status).toBe("expired");
    const renewed = connections.find(c => c.eb_session_id === "test-sesja-first-sync-renewed")!;
    expect(renewed.status).toBe("active");
    expect(await accountsOf(sql, renewed.id)).toEqual(originalAccounts.map(a => ({ ...a, connection_id: renewed.id })));
    expect(await accountsOf(sql, old.id)).toEqual([]);
  });

  it("adversarial malformed database URL fails before save or first-sync decision", async () => {
    const result = await boot({ databaseUrl: "not-a-database-url" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Invalid URL");
    expect(result.stdout).not.toContain("Plan zapisu");
    expect(result.stdout).not.toContain(QUESTION);
    expect(result.stdout).not.toContain(SCHEDULED);
    expect(result.requests.filter(r => r.path.endsWith("/sync"))).toEqual([]);
    expect(await fixtureConnections(sql)).toEqual([]);
  });
});
