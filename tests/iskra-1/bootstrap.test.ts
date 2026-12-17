/** #156 AC1/AC2/AC3a: real executable + local DB, all HTTP replaced by the fail-closed
 * bootstrap preload. Invented values only; committed fixtures explicitly removed. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Sql } from "postgres";
import { AUTH_RESPONSE, cleanupFixtures, connect, fixtureConnections, REDIRECT_URL, runBootstrap, sessionsGetBody, type Scenario } from "../bootstrap/support.ts";
import { planOwnTransferPairs, type PairCandidate } from "../../supabase/functions/_shared/pairs/match.ts";
import { realUser, dropUsers, type RealUser } from "../support/real-household.ts";
const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadConnectionsData } from "../../src/lib/health/data.ts";

const Iskra = "Iskra Bank";
const IBAN = " pl00 0000 0000 0000 0000 0000 0001 ";
const STORED = "PL00000000000000000000000001";
const PRODUCT = "Invented private product KARTA 156";
let sql: Sql;
let member: RealUser;
beforeAll(async () => { sql = await connect(); member = await realUser(sql, { member: true, totp: true }); state.client = member.client; });
afterEach(async () => { await cleanupFixtures(sql); });
afterAll(async () => { if (sql) { if (member) await dropUsers(sql, [member.id]); await sql.end({ timeout: 5 }); } });

function scenario(accounts: unknown[] = [{ uid: "test-uid-iskra-156", name: "Invented account 156", product: PRODUCT, currency: "PLN", account_id: { iban: IBAN } }]): Scenario {
  return {
    auth: AUTH_RESPONSE,
    sessionsPost: { body: { session_id: `test-sesja-iskra-156-${crypto.randomUUID()}`, accounts } },
    sessionsGet: { body: sessionsGetBody("AUTHORIZED", "2027-04-01T00:00:00Z") },
    sync: { body: { status: "completed", pagesFetched: 1, accessesClaimed: 1, connectionOutcomes: [] } },
  };
}
function boot(bank = Iskra, syncConfirm: string | null = null, response = scenario()) {
  return runBootstrap({ bank, scenario: response, paste: `${REDIRECT_URL}?code=invented&state={state}`, syncConfirm,
    scriptPath: process.env.FINHUB_ING_BOOTSTRAP_MUTATION });
}
async function storedAccounts() {
  return sql`select a.id, a.own_number, a.eb_account_uid from accounts a join bank_connections c on c.id=a.connection_id where c.eb_session_id like 'test-sesja-%' order by a.eb_account_uid`;
}

describe("Iskra-1 bootstrap", () => {
  it("AC1: requests PL/180d and persists the granted consent and account, not requested expiry", async () => {
    const before = Date.now();
    const result = await boot();
    expect(result.exitCode, result.stderr).toBe(0);
    const auth = result.requests.find(r => r.path === "/auth")!.body!;
    expect(auth.aspsp).toEqual({ name: Iskra, country: "PL" });
    const days = (Date.parse((auth.access as { valid_until: string }).valid_until) - before) / 86400000;
    expect(days).toBeGreaterThan(179.99); expect(days).toBeLessThan(180.01);
    expect(await fixtureConnections(sql)).toEqual([expect.objectContaining({ institution_name: Iskra, status: "active", consent_valid_until: new Date("2027-04-01T00:00:00Z") })]);
    expect(await storedAccounts()).toHaveLength(1);
    const [connection] = await fixtureConnections(sql);
    const screen = await loadConnectionsData();
    expect(screen.health.banks).toEqual([expect.objectContaining({ connectionId: connection!.id, institutionName: Iskra })]);
    expect(screen.consentValidUntil.get(connection!.id)).toBe("2027-04-01T00:00:00+00:00");
    expect(screen.accountNames.get(connection!.id)).toEqual(["Iskra"]);
    expect(result.stdout).toContain("produkt wskazuje kartę: tak");
    for (const privateText of [PRODUCT, IBAN.trim(), STORED, "invented-bootstrap-api-key", "invented-bootstrap-trigger", "BEGIN PRIVATE KEY"]) {
      expect(result.stdout + result.stderr).not.toContain(privateText);
    }
  });

  it.each([null, "nie", "", "TAK", " tak", "yes", "tak "])("AC2: answer %j never calls sync; prints the exact later command", async answer => {
    const result = await boot(Iskra, answer);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.requests.filter(r => r.path.endsWith("/sync"))).toEqual([]);
    const [connection] = await fixtureConnections(sql);
    expect(result.stdout).toContain(`\n  node scripts/run-sync/index.ts --connection-id ${connection!.id}`);
    expect(result.stdout).toContain("Zużyje jeden z dziennych dostępów banku Iskra Bank");
  });

  it("AC2: only exact tak calls sync once, for the just-committed connection", async () => {
    const result = await boot(Iskra, "tak");
    expect(result.exitCode, result.stderr).toBe(0);
    const [connection] = await fixtureConnections(sql);
    expect(result.requests.filter(r => r.path.endsWith("/sync"))).toEqual([expect.objectContaining({ method: "POST", body: { connection_id: connection!.id } })]);
    expect(result.stdout).toContain("wykorzystane dostępy=1");
  });

  it.each([Iskra, "Lazur", "Orbita"])("AC3a: %s stores normalised IBAN only for new accounts; number evidence pairs Lazur → Iskra", async bank => {
    const result = await boot(bank);
    expect(result.exitCode, result.stderr).toBe(0);
    const [account] = await storedAccounts();
    expect(account!.own_number).toBe(STORED);
    const base: PairCandidate = { id: "debit", accountId: "lazur", status: "BOOK", direction: "DBIT", amountMinor: 12345, currency: "PLN", resolvedDate: "2026-01-01", categoryId: null, counterpartyNumber: "00000000000000000000000001", paired: false, brokenByMember: false };
    expect(planOwnTransferPairs({ accounts: [{ id: "lazur", ownNumber: null }, { id: String(account!.id), ownNumber: String(account!.own_number) }],
      candidates: [base, { ...base, id: "credit", accountId: String(account!.id), direction: "CRDT", counterpartyNumber: null }], ownTransferCategoryIds: new Set(), windowDays: 3,
    })).toEqual([{ debitId: "debit", creditId: "credit", evidence: "number" }]);
  });

  it("AC3a: missing, empty and malformed account_id do not manufacture an own number", async () => {
    const ids = [undefined, null, {}, { iban: "" }, { iban: "  " }, { iban: 123 }, []];
    const result = await boot(Iskra, null, scenario(ids.map((id, i) => ({ uid: `test-uid-absent-${i}`, name: `Invented absent ${i}`, currency: "PLN", account_id: id }))));
    expect(result.exitCode, result.stderr).toBe(0);
    expect((await storedAccounts()).map(a => a.own_number)).toEqual(ids.map(() => null));
    expect(result.stdout).toContain("produkt wskazuje kartę: nie");
  });

  it.each([null, "PL00000000000000000000000099"])("AC3a: reused account keeps own_number=%j despite a different bank IBAN", async own => {
    expect((await boot()).exitCode).toBe(0);
    const [old] = await storedAccounts();
    await sql`update accounts set own_number=${own} where id=${old!.id}`;
    const result = await boot();
    expect(result.exitCode, result.stderr).toBe(0);
    expect(await storedAccounts()).toEqual([expect.objectContaining({ id: old!.id, own_number: own })]);
  });

  it("AC3a: identification-hash reuse preserves the own number when uid, name and product change", async () => {
    const account = { uid: "test-uid-hash-old", name: "Invented hash old", product: "Invented old", currency: "PLN", identification_hash: "invented-hash-156", account_id: { iban: IBAN } };
    expect((await boot(Iskra, null, scenario([account]))).exitCode).toBe(0);
    const [old] = await storedAccounts();
    await sql`update accounts set own_number='PL00000000000000000000000099' where id=${old!.id}`;
    const result = await boot(Iskra, null, scenario([{ ...account, uid: "test-uid-hash-new", name: "Invented hash new", product: "Invented new" }]));
    expect(result.exitCode, result.stderr).toBe(0);
    expect(await storedAccounts()).toEqual([expect.objectContaining({ id: old!.id, eb_account_uid: "test-uid-hash-new", own_number: "PL00000000000000000000000099" })]);
  });

  it.each([
    { status: 500, body: { error: "invented failure" } },
    { body: { status: "failed", pagesFetched: 1, accessesClaimed: 1, connectionOutcomes: [] } },
    { text: "not JSON" },
  ])("AC2: first-sync refusal %j exits nonzero but keeps consent and prints recovery command", async sync => {
    const result = await boot(Iskra, "tak", { ...scenario(), sync });
    expect(result.exitCode).toBe(1);
    const [c] = await fixtureConnections(sql);
    expect(c).toBeDefined(); expect(await storedAccounts()).toHaveLength(1);
    expect(result.stderr).toContain(`node scripts/run-sync/index.ts --connection-id ${c!.id}`);
  });

  it("privacy: a refused database write must not print product or IBAN in its error", async () => {
    const result = await boot(Iskra, null, scenario([{ uid: "test-uid-invalid-156", name: "Invented invalid", product: PRODUCT, currency: "INVALID", account_id: { iban: IBAN } }]));
    expect(result.exitCode).toBe(1);
    expect(await fixtureConnections(sql)).toEqual([]);
    // Boolean assertions avoid echoing private content even when the check fails.
    expect((result.stdout + result.stderr).includes(PRODUCT), "product leaked on database refusal").toBe(false);
    expect((result.stdout + result.stderr).includes(STORED), "IBAN leaked on database refusal").toBe(false);
  });
});
