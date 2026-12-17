/** AC17 (date-expired half), AC20, and D1/D2. All data is invented. */
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Sql } from "postgres";
import { vi, afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isConsentExpired } from "../../supabase/functions/_shared/eb/consent.ts";
import { runSync, type ConnectionToSync, type SyncRunPorts } from "../../supabase/functions/_shared/eb/syncRun.ts";
import { become, connect, createUser, inRolledBackTransaction, insertConnection, provision } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "./local-edge-credentials.ts";

const NOW = new Date("2030-01-01T00:00:00.000Z");
const STUB_PORT = 54390;

function connection(id: string, until: string): ConnectionToSync {
  return {
    id, lastSuccessfulSyncAt: null, consentValidUntil: new Date(until), institutionName: "Orbita",
    accounts: [{ id: `${id}-account`, ebAccountUid: `${id}-uid`, product: null,
      resumeContinuationKey: null, resumeDateFrom: null }],
  };
}

function fixture(connections: ConnectionToSync[], now = NOW) {
  const events: string[] = [];
  const failures: Parameters<SyncRunPorts["recordConnectionFailure"]>[0][] = [];
  const ports: SyncRunPorts = {
    now: () => now,
    createRun: async () => "invented-run",
    listActiveConnections: async () => connections,
    markConnectionRejected: vi.fn(async () => {}),
    markConnectionExpired: async (id) => { events.push(`expire:${id}`); },
    claimConnectionAccess: async (id) => { events.push(`claim:${id}`); return { allowed: true }; },
    fetchBalances: async ({ accountUid }) => {
      events.push(`bank-balances:${accountUid}`);
      return { ok: true, body: { balances: [] }, httpStatus: 200 };
    },
    storeAccountBalances: async () => {},
    fetchPage: async ({ accountUid }) => {
      events.push(`bank-transactions:${accountUid}`);
      return { ok: true, body: { transactions: [] }, httpStatus: 200 };
    },
    storeRawPayload: async () => ({ ok: true }),
    updateAccountResumeState: async () => {},
    recordConnectionFailure: async (failure) => { failures.push(failure); },
    holdsEnabled: true,
    readHoldPools: async () => ({ holds: [], booked: [] }),
    pairHold: async () => {},
    readPendingHolds: async () => [],
    expireHolds: async () => {},
    finishRun: async () => {},
  };
  return { ports, events, failures };
}

describe("AC17 / D1 — expiry is a stop before PSD2 access or bank I/O", () => {
  it("the database write is limited to a row still active", () => {
    const source = readFileSync(fileURLToPath(new URL("../../supabase/functions/sync/index.ts", import.meta.url)), "utf8");
    const start = source.indexOf("async function markConnectionExpired(");
    const end = source.indexOf("async function claimConnectionAccess(", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(source.slice(start, end)).toMatch(/\.update\(\{\s*status:\s*"expired"\s*\}\)[\s\S]*?\.eq\("id", connectionId\)[\s\S]*?\.eq\("status", "active"\)/);
  });

  it("treats the exact expiry instant as expired, but one millisecond later as valid", async () => {
    const f = fixture([
      connection("exact", "2030-01-01T00:00:00.000Z"),
      connection("later", "2030-01-01T00:00:00.001Z"),
    ]);
    const result = await runSync(f.ports);
    expect(isConsentExpired(new Date("2030-01-01T00:00:00.000Z"), NOW)).toBe(true);
    expect(isConsentExpired(new Date("2030-01-01T00:00:00.001Z"), NOW)).toBe(false);
    expect(f.events).toEqual([
      "expire:exact", "claim:later", "bank-balances:later-uid", "bank-transactions:later-uid",
    ]);
    expect(result).toMatchObject({ status: "completed", accessesClaimed: 1, pagesFetched: 1,
      successfulConnectionIds: ["later"],
      connectionOutcomes: [
        { connection_id: "exact", pages_fetched: 0, failures: [], windows: [] },
        { connection_id: "later", pages_fetched: 1, failures: [],
          windows: [{ endpoint: "/accounts/later-uid/transactions", date_from: "2028-01-02", resumed: false }] },
      ],
    });
  });

  it("only-expired run is nothing_synced, with neither access nor fetch", async () => {
    const f = fixture([connection("old", "2029-12-31T23:59:59Z")]);
    const result = await runSync(f.ports);
    expect(f.events).toEqual(["expire:old"]);
    expect(result).toMatchObject({ status: "nothing_synced", accessesClaimed: 0,
      successfulConnectionIds: [], connectionOutcomes: [{ connection_id: "old", pages_fetched: 0,
        failures: [], windows: [] }] });
  });

  it("uses the injected clock, not wall time", async () => {
    const f = fixture([connection("relative", "2020-01-01T00:00:00Z")], new Date("2010-01-01T00:00:00Z"));
    expect((await runSync(f.ports)).status).toBe("completed");
    expect(f.events).toContain("claim:relative");
    expect(f.events).not.toContain("expire:relative");
  });

  it("an expiry write failure is isolated and reported while a healthy connection proceeds", async () => {
    const f = fixture([connection("old", "2029-01-01T00:00:00Z"), connection("good", "2099-01-01T00:00:00Z")]);
    f.ports.markConnectionExpired = async () => { throw new Error("invented internal detail"); };
    const result = await runSync(f.ports);
    expect(result.status).toBe("failed");
    expect(result.successfulConnectionIds).toEqual(["good"]);
    expect(result.accessesClaimed).toBe(1);
    expect(f.events).toEqual(["claim:good", "bank-balances:good-uid", "bank-transactions:good-uid"]);
    expect(f.failures).toEqual([{ connectionId: "old", errorCode: "unexpected_error", endpoint: "unknown" }]);
  });
});

let sql: Sql;
let server: Server;
let credentials: LocalEdgeCredentials;
let requests: string[] = [];
let holdRequests: URL[] = [];
let baselineRuns = new Set<string>();
const inserted = new Set<string>();

beforeAll(async () => {
  sql = await connect();
  credentials = readLocalEdgeCredentials();
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${STUB_PORT}`);
    const path = url.pathname;
    if (url.searchParams.get("transaction_status") === "HOLD") holdRequests.push(url);
    else requests.push(path);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(path.endsWith("/balances") ? { balances: [] } : { transactions: [] }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(STUB_PORT, "0.0.0.0", resolve);
  });
}, 30_000);

beforeEach(async () => {
  holdRequests = [];
  requests = [];
  const rows = await sql<{ id: string }[]>`select id from public.sync_runs`;
  baselineRuns = new Set(rows.map((row) => row.id));
});

afterEach(async () => {
  for (const url of holdRequests) {
    expect(url.searchParams.get("transaction_status")).toBe("HOLD");
    expect(url.searchParams.get("date_from")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  }
  for (const id of inserted) {
    await sql`delete from public.transactions where account_id in (select id from public.accounts where connection_id = ${id})`;
    await sql`delete from public.balances where account_id in (select id from public.accounts where connection_id = ${id})`;
    await sql`delete from public.raw_payloads where connection_id = ${id}`;
    await sql`delete from public.connection_accesses where connection_id = ${id}`;
    await sql`delete from public.accounts where connection_id = ${id}`;
    await sql`delete from public.bank_connections where id = ${id}`;
  }
  inserted.clear();
  const runs = await sql<{ id: string }[]>`select id from public.sync_runs`;
  for (const { id } of runs) if (!baselineRuns.has(id)) await sql`delete from public.sync_runs where id = ${id}`;
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (sql) await sql.end({ timeout: 5 });
});

async function addConnection(status: "active" | "expired" | "rejected", until: string): Promise<{ id: string; uid: string }> {
  const uid = `invented-${crypto.randomUUID()}`;
  const [row] = await sql<{ id: string }[]>`
    insert into public.bank_connections (institution_name, eb_session_id, consent_valid_until, status)
    values ('Lazur', ${`invented-session-${crypto.randomUUID()}`}, ${until}, ${status}) returning id
  `;
  if (!row) throw new Error("invented fixture missing");
  inserted.add(row.id);
  await sql`insert into public.accounts (connection_id, eb_account_uid, name, currency)
    values (${row.id}, ${uid}, 'Invented account', 'PLN')`;
  return { id: row.id, uid };
}

async function callSync(): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${credentials.functionsUrl}/sync`, {
    method: "POST",
    headers: { apikey: credentials.publishableKey,
      "x-finhub-sync-trigger": credentials.syncTriggerSecret },
  });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

async function accessCount(id: string): Promise<number> {
  const [row] = await sql<{ count: string }[]>`select count(*)::text as count from public.connection_accesses where connection_id = ${id}`;
  return Number(row?.count);
}

describe("AC17 / D2 — real Edge Function skips until new authorisation", () => {
  it("keeps an expired row untouched by the bank over two runs and even after its date is moved forward", async () => {
    const old = await addConnection("active", "2020-01-01T00:00:00Z");
    const first = await callSync();
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ status: "nothing_synced", accessesClaimed: 0,
      connectionOutcomes: [{ connection_id: old.id, pages_fetched: 0, failures: [], windows: [] }] });
    expect(requests).toEqual([]);
    expect(await accessCount(old.id)).toBe(0);
    const [afterFirst] = await sql<{ status: string }[]>`select status from public.bank_connections where id = ${old.id}`;
    expect(afterFirst?.status).toBe("expired");

    await sql`update public.bank_connections set consent_valid_until = '2099-01-01T00:00:00Z' where id = ${old.id}`;
    const second = await callSync();
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ status: "nothing_synced", accessesClaimed: 0 });
    expect(requests).toEqual([]);
    expect(await accessCount(old.id)).toBe(0);
    const [afterSecond] = await sql<{ status: string }[]>`select status from public.bank_connections where id = ${old.id}`;
    expect(afterSecond?.status).toBe("expired");

    const renewed = await addConnection("active", "2099-01-01T00:00:00Z");
    const third = await callSync();
    expect(third.status).toBe(200);
    expect(third.body).toMatchObject({ status: "completed", accessesClaimed: 1 });
    expect(requests).toEqual([`/accounts/${renewed.uid}/balances`, `/accounts/${renewed.uid}/transactions`]);
    expect(await accessCount(old.id)).toBe(0);
    expect(await accessCount(renewed.id)).toBe(1);
  });

  it("an expired connection does not prevent a healthy one in the same run", async () => {
    const old = await addConnection("active", "2020-01-01T00:00:00Z");
    const healthy = await addConnection("active", "2099-01-01T00:00:00Z");
    const run = await callSync();
    expect(run.status).toBe(200);
    expect(run.body).toMatchObject({ status: "completed", accessesClaimed: 1 });
    expect(requests).toEqual([`/accounts/${healthy.uid}/balances`, `/accounts/${healthy.uid}/transactions`]);
    expect(await accessCount(old.id)).toBe(0);
    expect(await accessCount(healthy.id)).toBe(1);
  });

  it("never calls or promotes a rejected row with a future date", async () => {
    const rejected = await addConnection("rejected", "2099-01-01T00:00:00Z");
    const run = await callSync();
    expect(run.status).toBe(200);
    expect(run.body).toMatchObject({ status: "nothing_synced", accessesClaimed: 0 });
    expect(requests).toEqual([]);
    expect(await accessCount(rejected.id)).toBe(0);
    const [row] = await sql<{ status: string }[]>`select status from public.bank_connections where id = ${rejected.id}`;
    expect(row?.status).toBe("rejected");
  });
});

describe("AC20 — provisioned member can see dates for every connection; outsider cannot", () => {
  it("returns both stored values for each row, and no row to a non-member", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const member = await createUser(tx, "consent-member");
      const outsider = await createUser(tx, "consent-outsider");
      await provision(tx, member);
      const first = await insertConnection(tx);
      const second = await insertConnection(tx);
      await tx`update public.bank_connections set consent_valid_until = '2031-04-05T06:07:08Z',
        last_successful_sync_at = '2029-02-03T04:05:06Z' where id = ${first}`;
      await tx`update public.bank_connections set consent_valid_until = '2032-05-06T07:08:09Z',
        last_successful_sync_at = null where id = ${second}`;
      await become(tx, "authenticated", member);
      const visible = await tx<{ id: string; consent_valid_until: Date; last_successful_sync_at: Date | null }[]>`
        select id, consent_valid_until, last_successful_sync_at from public.bank_connections
        where id in (${first}, ${second}) order by id`;
      expect(visible).toHaveLength(2);
      expect(visible.find((row) => row.id === first)).toMatchObject({
        consent_valid_until: new Date("2031-04-05T06:07:08Z"),
        last_successful_sync_at: new Date("2029-02-03T04:05:06Z"),
      });
      expect(visible.find((row) => row.id === second)).toMatchObject({
        consent_valid_until: new Date("2032-05-06T07:08:09Z"), last_successful_sync_at: null,
      });
      await become(tx, "authenticated", outsider);
      const hidden = await tx`select id, consent_valid_until, last_successful_sync_at
        from public.bank_connections where id in (${first}, ${second})`;
      expect(hidden).toHaveLength(0);
    });
  });
});
