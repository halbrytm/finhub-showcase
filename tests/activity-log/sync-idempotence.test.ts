/** AC43, through the real local Edge Function and an invented in-process bank.
 * This test commits only because HTTP sync uses another connection; finally deletes
 * its rows and its activity_log entries as postgres. Never contacts a real bank.
 */
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { connect } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";

const PORT = 54390; // scripts/test-env points the local Edge Function here.
let sql: Sql;
let server: Server;
let credentials: LocalEdgeCredentials;

beforeAll(async () => {
  sql = await connect();
  credentials = readLocalEdgeCredentials();
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", `http://127.0.0.1:${PORT}`).pathname;
    response.setHeader("content-type", "application/json");
    if (path.endsWith("/balances")) {
      response.end(JSON.stringify({ balances: [] }));
    } else if (path.endsWith("/transactions")) {
      response.end(JSON.stringify({ transactions: [{
        entry_reference: "invented-audit-repeat", status: "BOOK",
        booking_date: "2026-09-10", transaction_date: "2026-09-10",
        transaction_amount: { amount: "12.34", currency: "PLN" },
        credit_debit_indicator: "DBIT", remittance_information: ["Verifier audit"],
      }] }));
    } else {
      response.statusCode = 404;
      response.end(JSON.stringify({ error: "invented unknown endpoint" }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(PORT, "0.0.0.0", resolve);
  });
}, 30_000);

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (sql) await sql.end({ timeout: 5 });
});

async function sync(connectionId: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${credentials.functionsUrl}/sync`, {
    method: "POST",
    headers: {
      apikey: credentials.publishableKey,
      "x-finhub-sync-trigger": credentials.syncTriggerSecret,
      "content-type": "application/json",
    },
    body: JSON.stringify({ connection_id: connectionId }),
  });
  expect(response.status).toBe(200);
  return await response.json() as Record<string, unknown>;
}

describe("AC43 — unchanged real sync adds no entries", () => {
  it("runs twice on identical bank data, logs the first category and none on the second", async () => {
    const key = "VERIFIER AUDIT";
    const [connection] = await sql<{ id: string }[]>`insert into public.bank_connections
      (institution_name, eb_session_id, consent_valid_until, status)
      values ('Lazur', ${`invented-audit-${crypto.randomUUID()}`}, '2035-01-01T00:00:00Z', 'active')
      returning id`;
    if (!connection) throw new Error("fixture connection failed");
    const connectionId = connection.id;
    const existingRuns = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((r) => r.id));
    let categoryId: string | null = null;
    try {
      await sql`insert into public.accounts (connection_id, eb_account_uid, name, currency)
        values (${connectionId}, ${`invented-audit-${crypto.randomUUID()}`}, 'Invented audit account', 'PLN')`;
      const [category] = await sql<{ id: string }[]>`insert into public.categories (name)
        values (${`Invented audit category ${crypto.randomUUID()}`}) returning id`;
      if (!category) throw new Error("fixture category failed");
      categoryId = category.id;
      await sql`insert into public.merchant_categories (merchant_key, category_id, origin)
        values (${key}, ${categoryId}, 'import')`;

      const first = await sync(connectionId);
      expect(first).toMatchObject({ status: "completed", pagesFetched: 1 });
      const rows = await sql<{ id: string; category_id: string }[]>`select t.id, t.category_id
        from public.transactions t join public.accounts a on a.id = t.account_id
        where a.connection_id = ${connectionId}`;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.category_id).toBe(categoryId);
      const logCount = async () => {
        const [row] = await sql<{ n: number }[]>`select count(*)::int as n from public.activity_log
          where entity = 'transaction' and entity_id = ${rows[0]!.id}`;
        return row?.n;
      };
      const firstCount = await logCount();
      expect(firstCount).toBe(1);
      const second = await sync(connectionId);
      expect(second).toMatchObject({ status: "completed", pagesFetched: 1 });
      expect(await logCount()).toBe(firstCount);
    } finally {
      await sql`delete from public.activity_log where entity = 'transaction' and entity_id in
        (select t.id::text from public.transactions t join public.accounts a on a.id = t.account_id
         where a.connection_id = ${connectionId})`;
      await sql`delete from public.transactions where account_id in
        (select id from public.accounts where connection_id = ${connectionId})`;
      await sql`delete from public.raw_payloads where connection_id = ${connectionId}`;
      await sql`delete from public.connection_accesses where connection_id = ${connectionId}`;
      await sql`delete from public.accounts where connection_id = ${connectionId}`;
      await sql`delete from public.bank_connections where id = ${connectionId}`;
      await sql`delete from public.merchant_categories where merchant_key = ${key}`;
      await sql`delete from public.merchant_settings where merchant_key = ${key}`;
      await sql`delete from public.activity_log where entity in ('merchant_category', 'merchant_setting')
        and (entity_id = ${key} or new_value->>'merchant_key' = ${key} or old_value->>'merchant_key' = ${key})`;
      if (categoryId) await sql`delete from public.categories where id = ${categoryId}`;
      const addedRuns = (await sql<{ id: string }[]>`select id from public.sync_runs`)
        .filter((r) => !existingRuns.has(r.id));
      for (const run of addedRuns) await sql`delete from public.sync_runs where id = ${run.id}`;
    }
  }, 60_000);
});
