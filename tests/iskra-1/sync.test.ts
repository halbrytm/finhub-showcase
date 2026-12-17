/** #156 AC2/AC3: running local Edge Function, in-process invented bank on the
 * test-env stub port. Explicit FK-ordered cleanup, never a real bank request. */
import { createServer, type Server } from "node:http";
import type { Sql } from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";
import { computeWindowDateFrom } from "../../supabase/functions/_shared/eb/window.ts";
import { ingRow } from "../iskra-2/fixtures.ts";

const Iskra = "Iskra Bank";
let sql: Sql, server: Server, credentials: LocalEdgeCredentials;
let ids: string[] = [], runs: string[] = [];
let requests: URL[] = [];
let transactionPages = new Map<string, unknown[]>();
beforeAll(async () => {
  sql = await connect(); credentials = readLocalEdgeCredentials();
  server = createServer((req, res) => {
    const url = new URL(req.url!, "http://bank.invalid"); requests.push(url);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(url.pathname.endsWith("/balances") ? { balances: [] } : { transactions: transactionPages.get(url.pathname) ?? [] }));
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(54390, "0.0.0.0", resolve); });
});
afterEach(async () => {
  for (const id of ids) {
    await sql`delete from transactions where account_id in (select id from accounts where connection_id=${id})`;
    await sql`delete from balances where account_id in (select id from accounts where connection_id=${id})`;
    await sql`delete from raw_payloads where connection_id=${id}`;
    await sql`delete from connection_accesses where connection_id=${id}`;
    await sql`delete from accounts where connection_id=${id}`;
    await sql`delete from bank_connections where id=${id}`;
  }
  for (const id of runs) await sql`delete from sync_runs where id=${id}`;
  ids = []; runs = []; requests = []; transactionPages = new Map();
});
afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (sql) await sql.end({ timeout: 5 });
});
async function fixture(bank = Iskra, watermark: string | null = null, resume: string | null = null) {
  const [c] = await sql`insert into bank_connections (institution_name, eb_session_id, consent_valid_until, status, last_successful_sync_at)
    values (${bank}, ${`invented-iskra-156-${crypto.randomUUID()}`}, '2099-01-01', 'active', ${watermark}) returning id`;
  const id = String(c!.id); ids.push(id);
  const uid = `invented-156-${crypto.randomUUID()}`;
  await sql`insert into accounts (connection_id, eb_account_uid, name, currency, resume_date_from, resume_continuation_key)
    values (${id}, ${uid}, 'Invented Iskra test', 'PLN', ${resume}, ${resume ? 'invented-continuation-156' : null})`;
  return { id, uid };
}
async function call(connectionId?: string) {
  const before = new Set((await sql`select id from sync_runs`).map(r => String(r.id)));
  try {
    const res = await fetch(`${credentials.functionsUrl}/sync`, { method: "POST", headers: {
      apikey: credentials.publishableKey, "x-finhub-sync-trigger": credentials.syncTriggerSecret, "content-type": "application/json",
    }, body: JSON.stringify(connectionId ? { connection_id: connectionId } : {}) });
    expect(res.status).toBe(200);
    return await res.json();
  } finally {
    runs.push(...(await sql`select id from sync_runs`).map(r => String(r.id)).filter(id => !before.has(id)));
  }
}
function booked(uid: string) {
  return requests.filter(u => u.pathname === `/accounts/${uid}/transactions` && u.searchParams.get("transaction_status") !== "HOLD");
}

describe("Iskra-1 window and access through real sync", () => {
  it("AC2 / Iskra-2: never-synced Iskra requests 2026-01-01, completes and stores its mapped rows", async () => {
    const iskra = await fixture(), other = await fixture("Orbita");
    transactionPages.set(`/accounts/${iskra.uid}/transactions`, [ingRow()]);
    const out = await call(); // scheduled request shape, no per-bank selection
    expect(booked(iskra.uid)).toHaveLength(1);
    expect(booked(iskra.uid)[0]!.searchParams.get("date_from")).toBe("2026-01-01");
    expect(out.status).toBe("completed");
    const [completed] = await sql`select status, last_successful_sync_at, last_error from bank_connections where id=${iskra.id}`;
    expect(completed).toMatchObject({ status: "active", last_error: null });
    expect(completed!.last_successful_sync_at).not.toBeNull();
    const [run] = await sql`select status, finished_at from sync_runs where id=${runs[0]!}`;
    expect(run!.status).toBe("completed"); expect(run!.finished_at).not.toBeNull();
    const [healthy] = await sql`select last_successful_sync_at from bank_connections where id=${other.id}`;
    expect(healthy!.last_successful_sync_at).not.toBeNull();
    expect((await sql`select id from raw_payloads where connection_id=${iskra.id}`)).not.toHaveLength(0);
    expect(await sql`select entry_reference, amount_minor, direction, merchant_key, value_date from transactions
      where account_id in (select id from accounts where connection_id=${iskra.id})`).toEqual([{
        entry_reference: "A000000000000001", amount_minor: "12345", direction: "DBIT",
        merchant_key: "#KAPITAL RATA KREDYTU #", value_date: null,
      }]);
    expect((await sql`select id from connection_accesses where connection_id=${iskra.id}`)).toHaveLength(1);
    expect((await sql`select id from connection_accesses where connection_id=${other.id}`)).toHaveLength(1);
  });

  it("AC2: previously successful Iskra uses seven-day overlap, not January", async () => {
    const iskra = await fixture(Iskra, "2026-10-20T23:00:00Z"); await call(iskra.id);
    expect(booked(iskra.uid)[0]!.searchParams.get("date_from")).toBe("2026-10-13");
  });
  it.each([null, "2026-10-20T23:00:00Z"])("AC2: resumed Iskra replays stored date and continuation regardless of watermark %s", async watermark => {
    const iskra = await fixture(Iskra, watermark, "2026-02-17"); await call(iskra.id);
    expect(booked(iskra.uid)[0]!.searchParams.get("date_from")).toBe("2026-02-17");
    expect(booked(iskra.uid)[0]!.searchParams.get("continuation_key")).toBe("invented-continuation-156");
  });
  it.each(["Lazur", "Orbita"])("AC2 regression: first %s request is still 730 days back", async bank => {
    const first = await fixture(bank); const before = Date.now(); await call(first.id); const after = Date.now();
    const start = booked(first.uid)[0]!.searchParams.get("date_from");
    expect([before, after].map(t => new Date(t - 730 * 86400000).toISOString().slice(0, 10))).toContain(start);
  });
  it("AC3: Iskra's four-access budget blocks a fifth request without blocking another bank", async () => {
    const iskra = await fixture(), other = await fixture("Orbita");
    await sql`insert into connection_accesses (connection_id, accessed_at) select ${iskra.id}::uuid, clock_timestamp() from generate_series(1,4)`;
    await call();
    expect(requests.filter(u => u.pathname.includes(iskra.uid))).toEqual([]);
    expect(booked(other.uid)).toHaveLength(1);
    expect((await sql`select id from connection_accesses where connection_id=${iskra.id}`)).toHaveLength(4);
    expect((await sql`select id from connection_accesses where connection_id=${other.id}`)).toHaveLength(1);
  });
  it("AC2 pure boundaries: only Iskra's null watermark has the fixed date, also across year/leap boundaries", () => {
    for (const now of ["2026-10-25T00:00:00Z", "2027-01-01T00:00:00Z", "2028-02-29T23:59:59Z"]) {
      expect(computeWindowDateFrom(null, new Date(now), Iskra)).toBe("2026-01-01");
      expect(computeWindowDateFrom(new Date("2026-01-05T00:00:00Z"), new Date(now), Iskra)).toBe("2025-12-29");
    }
  });
});
