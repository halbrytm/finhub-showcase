/** AC63/AC64 verifier: real local Edge Function, invented in-process bank replies. */
import { createServer, type Server } from "node:http";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "./rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "./sync/local-edge-credentials.ts";

const port = 54390;
let db: Sql;
let server: Server;
let credentials: LocalEdgeCredentials;
const connections: string[] = [];
let baselineRuns: string[] = [];
const replies = new Map<string, unknown>();
const settingKey = "INVENTED SYNC SETTING";

function entry(ref: string, overrides: Record<string, unknown>) {
  return { entry_reference: ref, booking_date: "2026-04-03", transaction_date: "2026-04-02",
    value_date: "2026-04-01", status: "BOOK", credit_debit_indicator: "DBIT",
    transaction_amount: { amount: "12.34", currency: "PLN" },
    remittance_information: ["Invented fallback title"], ...overrides };
}
async function connection(name: string) {
  const uid = `invented-${crypto.randomUUID()}`;
  const [c] = await db<{id:string}[]>`insert into public.bank_connections
    (institution_name,eb_session_id,consent_valid_until,status)
    values (${name},${uid},'2035-01-01','active') returning id`;
  connections.push(c!.id);
  const [a] = await db<{id:string}[]>`insert into public.accounts
    (connection_id,eb_account_uid,name,currency) values
    (${c!.id},${uid},'Invented account','PLN') returning id`;
  return { accountId: a!.id, uid };
}

beforeAll(async () => {
  db = await connect();
  baselineRuns = (await db<{id:string}[]>`select id from public.sync_runs`).map(r => r.id);
  credentials = readLocalEdgeCredentials();
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", `http://127.0.0.1:${port}`).pathname;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(path.endsWith("/balances") ? { balances: [] } :
      replies.get(path) ?? { transactions: [] }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject); server.listen(port, "0.0.0.0", resolve);
  });
}, 30_000);
afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (!db) return;
  for (const id of connections) {
    await db`delete from public.transactions where account_id in (select id from public.accounts where connection_id = ${id})`;
    await db`delete from public.raw_payloads where connection_id = ${id}`;
    await db`delete from public.connection_accesses where connection_id = ${id}`;
    await db`delete from public.accounts where connection_id = ${id}`;
    await db`delete from public.bank_connections where id = ${id}`;
  }
  await db`delete from public.merchant_settings where merchant_key = ${settingKey}`;
  const runs = await db<{id:string}[]>`select id from public.sync_runs`;
  for (const run of runs) if (!baselineRuns.includes(run.id)) await db`delete from public.sync_runs where id = ${run.id}`;
  await db.end({ timeout: 5 });
});

describe("AC63/AC64 — real sync persists source and does not change human merchant settings", () => {
  it("persists both source values and null for both banks", async () => {
    const mb = await connection("Lazur");
    const rv = await connection("Orbita");
    await db`insert into public.merchant_settings (merchant_key,is_mixed,mixed_source,always_ask)
      values (${settingKey},true,'user',true)`;
    replies.set(`/accounts/${mb.uid}/transactions`, { transactions: [
      entry("mb-transfer", { creditor: { name: "Invented recipient" } }),
      entry("mb-card", { creditor: { name: "\u00a0" } }),
      entry("mb-empty", { creditor: undefined, remittance_information: [] }),
    ] });
    replies.set(`/accounts/${rv.uid}/transactions`, { transactions: [
      entry("rv-transfer", { creditor: { name: "Invented Orbita recipient" } }),
      entry("rv-card", { creditor: { name: "\u3000" } }),
      entry("rv-empty", { creditor: undefined, remittance_information: [] }),
    ] });
    const response = await fetch(`${credentials.functionsUrl}/sync`, {
      method: "POST", headers: { apikey: credentials.publishableKey,
        "x-finhub-sync-trigger": credentials.syncTriggerSecret },
    });
    expect(response.status).toBe(200);
    expect((await response.json()) as Record<string,unknown>).toMatchObject({ status: "completed" });
    const rows = await db<{entry_reference:string;merchant_source:string|null}[]>`
      select entry_reference,merchant_source from public.transactions
      where account_id in (${mb.accountId},${rv.accountId}) order by entry_reference`;
    expect(Object.fromEntries(rows.map(r => [r.entry_reference,r.merchant_source]))).toEqual({
      "mb-card": "description", "mb-empty": null, "mb-transfer": "counterparty",
      "rv-card": "description", "rv-empty": null, "rv-transfer": "counterparty",
    });
    const [setting] = await db<{is_mixed:boolean;mixed_source:string;always_ask:boolean}[]>`
      select is_mixed,mixed_source,always_ask from public.merchant_settings where merchant_key = ${settingKey}`;
    expect(setting).toEqual({ is_mixed: true, mixed_source: "user", always_ask: true });
    expect((await db`select merchant_key from public.merchant_settings`).length).toBe(1);
  }, 30_000);
});
