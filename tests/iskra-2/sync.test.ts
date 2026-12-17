/** Real local Edge Function -> local bank stub -> DB -> member's Miesiąc loader.
 * Committed synthetic fixtures are removed by a public-table snapshot and explicit user cleanup. */
import { createServer, type Server } from "node:http";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Sql } from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connect, dropUsers, realUser, seedBank, snapshotPublic } from "../support/real-household.ts";
import { readLocalEdgeCredentials } from "../sync/local-edge-credentials.ts";
import { warsawDate } from "../../supabase/functions/_shared/calendar.ts";
import { computeMonthSummary } from "../../supabase/functions/_shared/month/summary.ts";
import { Iskra, ISKRA_NUMBER, LAZUR_NUMBER, TITLES, ingRow } from "./fixtures.ts";
const state = vi.hoisted(() => ({ client: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadMiesiac } from "../../src/lib/miesiac/data.ts";
import { buildMiesiac } from "../../src/lib/miesiac/view.ts";

let sql: Sql, server: Server, credentials: ReturnType<typeof readLocalEdgeCredentials>;
let user: Awaited<ReturnType<typeof realUser>>;
let restoreSuite: (() => Promise<void>) | undefined, restore: (() => Promise<void>) | undefined;
let requests: URL[] = [];
const pages = new Map<string, unknown[]>();
const today = warsawDate(new Date()), month = today.slice(0, 7);

beforeAll(async () => {
  sql = connect(); restoreSuite = await snapshotPublic(sql);
  credentials = readLocalEdgeCredentials();
  user = await realUser(sql, { member: true, totp: true }); state.client = user.client;
  server = createServer((req, res) => {
    const url = new URL(req.url!, "http://bank.invalid"); requests.push(url);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(url.pathname.endsWith("/balances") ? { balances: [] } : {
      transactions: url.searchParams.get("transaction_status") === "HOLD" ? [] : pages.get(url.pathname) ?? [],
    }));
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(54390, "0.0.0.0", resolve); });
}, 30_000);
beforeEach(async () => { restore = await snapshotPublic(sql); });
afterEach(async () => { await restore?.(); pages.clear(); requests = []; });
afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (sql) {
    try { if (user) await dropUsers(sql, [user.id]); await restoreSuite?.(); }
    finally { await sql.end({ timeout: 5 }); }
  }
});
async function sync() {
  const response = await fetch(`${credentials.functionsUrl}/sync`, { method: "POST", headers: {
    apikey: credentials.publishableKey, "x-finhub-sync-trigger": credentials.syncTriggerSecret,
    "content-type": "application/json",
  }, body: "{}" });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ status: "completed" });
}
async function bank(name: string, own: string) {
  const b = await seedBank(sql, name);
  await sql`update accounts set own_number=${own} where id=${b.accountId}`;
  const [a] = await sql`select eb_account_uid from accounts where id=${b.accountId}`;
  return { ...b, uid: String(a!.eb_account_uid) };
}

describe("Iskra-2 AC4 / AC5 through real sync and Miesiąc", () => {
  it.each(["both", "Iskra only", "Lazur only"])("pairs by number with evidence on %s; expenses remain and Iskra never requests HOLD", async evidence => {
    const lazur = await bank("Lazur", LAZUR_NUMBER), iskra = await bank(Iskra, ISKRA_NUMBER);
    await sql`update pairing_settings set enabled=true, window_days=4`;
    const date = { booking_date: today, transaction_date: today };
    pages.set(`/accounts/${lazur.uid}/transactions`, [ingRow({ ...date,
      entry_reference: "invented-lazur-transfer", transaction_amount: { amount: "500.00", currency: "PLN" },
      remittance_information: ["Invented transfer out"],
      creditor_account: evidence === "Iskra only" ? null : { iban: null, other: { identification: ISKRA_NUMBER.slice(2) } },
    })]);
    pages.set(`/accounts/${iskra.uid}/transactions`, [
      ingRow({ ...date, entry_reference: "invented-iskra-transfer", credit_debit_indicator: "CRDT",
        transaction_amount: { amount: "500.00", currency: "PLN" }, remittance_information: ["Invented transfer in"],
        debtor_account: evidence === "Lazur only" ? null : { iban: null, other: { identification: LAZUR_NUMBER.slice(2) } },
      }),
      ingRow({ ...date, entry_reference: "invented-instalment" }),
      ingRow({ ...date, entry_reference: "invented-insurance", transaction_amount: { amount: "6.78", currency: "PLN" },
        remittance_information: [TITLES[1][0]],
      }),
      { status: "HOLD", transaction_amount: null }, { status: "PDNG", transaction_amount: null },
    ]);
    await sync();
    const booked = requests.filter(u => u.pathname === `/accounts/${iskra.uid}/transactions`);
    expect(booked).toHaveLength(1);
    expect(booked[0]!.searchParams.get("date_from")).toBe("2026-01-01");
    expect(booked.every(u => u.searchParams.get("transaction_status") !== "HOLD")).toBe(true);
    // Positive control: holds are enabled, and Lazur really does receive that stage in this same run.
    expect(requests.filter(u => u.pathname === `/accounts/${lazur.uid}/transactions`
      && u.searchParams.get("transaction_status") === "HOLD")).toHaveLength(1);
    const stored = await sql`select entry_reference, counterparty_number, amount_minor, direction, value_date, merchant_key
      from transactions order by entry_reference`;
    expect(stored).toHaveLength(4);
    expect(stored.find(r => r.entry_reference === "invented-lazur-transfer")).toMatchObject({
      direction: "DBIT", counterparty_number: evidence === "Iskra only" ? null : ISKRA_NUMBER,
    });
    expect(stored.find(r => r.entry_reference === "invented-iskra-transfer")).toMatchObject({
      direction: "CRDT", counterparty_number: evidence === "Lazur only" ? null : LAZUR_NUMBER, value_date: null,
    });
    expect(stored.find(r => r.entry_reference === "invented-instalment")).toMatchObject({
      amount_minor: "12345", direction: "DBIT", merchant_key: "#KAPITAL RATA KREDYTU #",
    });
    expect(stored.find(r => r.entry_reference === "invented-insurance")).toMatchObject({
      amount_minor: "678", direction: "DBIT", merchant_key: "#POLISA OCHRONA DOMU #",
    });
    expect(await sql`select evidence from transaction_pairs`).toEqual([{ evidence: "number" }]);
    expect(await sql`select transaction_id from transaction_pair_members`).toHaveLength(2);
    const data = await loadMiesiac(month);
    expect(data.month.rows).toHaveLength(4);
    expect(data.month.rows.filter(r => r.paired)).toHaveLength(2);
    expect(data.month.rows.filter(r => !r.paired).map(r => r.amountMinor).sort((a,b) => a-b)).toEqual([678, 12345]);
    const summary = computeMonthSummary({ currency: "PLN", rows: data.month.rows.map(r => ({ ...r, colorGroup: null })),
      previousRows: [], categoryName: () => undefined });
    expect(summary).toMatchObject({ balance: { incomeMinor: 0, expensesMinor: -13023, remainderMinor: -13023 },
      expenses: { totalMinor: -13023 }, income: { totalMinor: 0 } });
    const view = buildMiesiac(data, month, new Date());
    expect(view.figures.available).toBe(true);
    // Replaying the same bank pages is idempotent, including the already formed pair.
    await sync();
    expect(await sql`select id from transactions`).toHaveLength(4);
    expect(await sql`select evidence from transaction_pairs`).toEqual([{ evidence: "number" }]);
    expect(requests.filter(u => u.pathname === `/accounts/${iskra.uid}/transactions`
      && u.searchParams.get("transaction_status") === "HOLD")).toEqual([]);
  });
});
