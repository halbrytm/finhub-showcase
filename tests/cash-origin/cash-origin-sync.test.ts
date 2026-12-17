/** Job 1 §6.1: exercise the running local Edge Function against an invented bank stub. */
import { createServer, type Server } from "node:http";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";

const STUB_PORT = 54390; // scripts/test-env points the local edge runtime here.
let db: Sql;
let server: Server;
let credentials: LocalEdgeCredentials;
let connectionId: string | undefined;
const priorRunIds = new Set<string>();

beforeAll(async () => {
  db = await connect();
  credentials = readLocalEdgeCredentials();
  for (const row of await db<{ id: string }[]>`select id from public.sync_runs`) priorRunIds.add(row.id);
  server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    const path = new URL(request.url ?? "/", `http://127.0.0.1:${STUB_PORT}`).pathname;
    response.end(JSON.stringify(path.endsWith("/balances")
      ? { balances: [] }
      : { transactions: [{
          entry_reference: "invented-cash-origin-sync", status: "BOOK",
          booking_date: "2026-09-30", transaction_date: "2026-09-30",
          transaction_amount: { amount: "12.34", currency: "PLN" },
          credit_debit_indicator: "DBIT", remittance_information: ["Invented local purchase"],
        }] }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(STUB_PORT, "0.0.0.0", resolve);
  });
}, 30_000);

afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (db) {
    if (connectionId) {
      await db`delete from public.activity_log where entity = 'transaction' and entity_id in
        (select id::text from public.transactions where account_id in
          (select id from public.accounts where connection_id = ${connectionId}))`;
      await db`delete from public.transactions where account_id in
        (select id from public.accounts where connection_id = ${connectionId})`;
      await db`delete from public.raw_payloads where connection_id = ${connectionId}`;
      await db`delete from public.connection_accesses where connection_id = ${connectionId}`;
      await db`delete from public.accounts where connection_id = ${connectionId}`;
      await db`delete from public.bank_connections where id = ${connectionId}`;
    }
    for (const row of await db<{ id: string }[]>`select id from public.sync_runs`) {
      if (!priorRunIds.has(row.id)) await db`delete from public.sync_runs where id = ${row.id}`;
    }
    await db.end({ timeout: 5 });
  }
});

async function sync(): Promise<Record<string, unknown>> {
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

describe("job 1 §6.1 — bank sync remains unchanged", () => {
  it("inserts and re-upserts one bank row on (account_id, entry_reference) with no creator", async () => {
    const uid = `invented-account-${crypto.randomUUID()}`;
    const [connection] = await db<{ id: string }[]>`
      insert into public.bank_connections
        (institution_name, eb_session_id, consent_valid_until, status)
      values ('Lazur', ${crypto.randomUUID()}, '2035-01-01T00:00:00Z', 'active')
      returning id`;
    connectionId = connection!.id;
    await db`insert into public.accounts (connection_id, eb_account_uid, name, currency)
      values (${connectionId}, ${uid}, 'Invented account', 'PLN')`;

    for (let delivery = 0; delivery < 2; delivery++) {
      const body = await sync();
      const failures = (body.connectionOutcomes as Array<{ failures?: Array<{ error_code: string }> }> | undefined)
        ?.flatMap(outcome => outcome.failures ?? []).map(failure => failure.error_code);
      expect(body, `delivery ${delivery}, safe sync failure codes: ${JSON.stringify(failures)}`).toMatchObject({ status: "completed", pagesFetched: 1 });
      const rows = await db<{
        id: string; origin: string; created_by: string | null; account_id: string;
        entry_reference: string; booking_date: string; raw_payload_id: string;
      }[]>`
        select t.id, t.origin, t.created_by, t.account_id, t.entry_reference,
               t.booking_date::text as booking_date, t.raw_payload_id
        from public.transactions t join public.accounts a on a.id = t.account_id
        where a.connection_id = ${connectionId}`;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        origin: "bank", created_by: null, entry_reference: "invented-cash-origin-sync",
        booking_date: "2026-09-30",
      });
      expect(rows[0]?.account_id).toBeTruthy();
      expect(rows[0]?.raw_payload_id).toBeTruthy();
      if (delivery === 0) priorId = rows[0]!.id;
      else expect(rows[0]?.id).toBe(priorId);
    }
  }, 30_000);
});

let priorId: string;
