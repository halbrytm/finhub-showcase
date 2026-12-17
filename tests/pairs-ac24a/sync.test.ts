/** Real local Edge Function -> local bank stub -> DB -> member's Miesiąc loader.
 * Committed synthetic fixtures are removed by a public-table snapshot and explicit user cleanup. */
import { createServer, type Server } from "node:http";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Sql } from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connect, dropUsers, realUser, seedBank, snapshotPublic } from "../support/real-household.ts";
import { readLocalEdgeCredentials } from "../sync/local-edge-credentials.ts";
import { computeMonthSummary } from "../../supabase/functions/_shared/month/summary.ts";
import { Iskra, ISKRA_NUMBER, LAZUR_NUMBER, ingRow } from "../iskra-2/fixtures.ts";
const state = vi.hoisted(() => ({ client: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadMiesiac } from "../../src/lib/miesiac/data.ts";
import { buildMiesiac } from "../../src/lib/miesiac/view.ts";

let sql: Sql, server: Server, credentials: ReturnType<typeof readLocalEdgeCredentials>;
let user: Awaited<ReturnType<typeof realUser>>;
let restoreSuite: (() => Promise<void>) | undefined, restore: (() => Promise<void>) | undefined;
let requests: URL[] = [];
const pages = new Map<string, unknown[]>();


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

function transfer(ref: string, day: string, direction: "DBIT" | "CRDT", number: string | null) {
  return ingRow({ entry_reference: ref, booking_date: day, transaction_date: day,
    credit_debit_indicator: direction, transaction_amount: { amount: "175.43", currency: "PLN" },
    remittance_information: [`Invented AC24a ${ref}`],
    creditor_account: direction === "DBIT" && number ? { iban: number } : null,
    debtor_account: direction === "CRDT" && number ? { iban: number } : null });
}
async function setup(debits: unknown[], credits: unknown[]) {
  const lazur = await bank("Lazur", LAZUR_NUMBER), iskra = await bank(Iskra, ISKRA_NUMBER);
  await sql`update pairing_settings set enabled=true, window_days=4`;
  pages.set(`/accounts/${lazur.uid}/transactions`, debits);
  pages.set(`/accounts/${iskra.uid}/transactions`, credits);
}
async function storedPairs() {
  return sql`select d.entry_reference as debit, c.entry_reference as credit, p.evidence
    from transaction_pairs p join transactions d on d.id=p.debit_id join transactions c on c.id=p.credit_id
    order by d.entry_reference, c.entry_reference`;
}
async function monthTotals(month: string, rows: number, paired: number, income: number, expenses: number) {
  // Separate counting categories prevent R07's category netting from cancelling the two
  // directions before the pair-exclusion rule is measured. Keep every original assertion.
  const [debitCategory, creditCategory] = await sql`insert into categories (name, color_group, is_own_transfer, counts_in_totals)
    values (${`Invented AC24a debit ${crypto.randomUUID()}`}, 'neutral', false, true),
      (${`Invented AC24a credit ${crypto.randomUUID()}`}, 'neutral', false, true) returning id`;
  await sql`update transactions set category_id=${debitCategory!.id}, category_source='manual' where direction='DBIT'`;
  await sql`update transactions set category_id=${creditCategory!.id}, category_source='manual' where direction='CRDT'`;
  const data = await loadMiesiac(month);
  expect(data.month.rows).toHaveLength(rows);
  const summary = computeMonthSummary({ currency: "PLN", rows: data.month.rows.map(r => ({ ...r, colorGroup: null })),
    previousRows: [], categoryName: () => undefined });
  if ("kind" in summary) throw new Error("Invented PLN-only fixture unexpectedly has mixed currencies");
  expect(summary.balance).toMatchObject({ incomeMinor: income, expensesMinor: expenses, remainderMinor: income + expenses });
  expect(summary.income.totalMinor).toBe(income);
  expect(summary.expenses.totalMinor).toBe(expenses);
  expect(data.month.rows.filter(r => r.paired)).toHaveLength(paired);
  expect(buildMiesiac(data, month, new Date()).figures.available).toBe(true);
  return data;
}

describe("#164 AC24a real Lazur/Iskra sync -> database -> Miesiąc", () => {
  it.each([
    { shape: "11.09 one named and one unnamed", month: "2026-09", day: "2026-09-11", otherDays: ["2026-09-11"] },
    { shape: "09.10 one named and three unnamed within four days", month: "2026-10", day: "2026-10-09", otherDays: ["2026-10-05", "2026-10-07", "2026-10-13"] },
    { shape: "Friday to Monday", month: "2026-10", day: "2026-10-09", creditDay: "2026-10-12", otherDays: ["2026-10-12"] },
  ])("$shape: only named pairs; unnamed expenses and zero gaps survive replay", async scenario => {
    await setup([transfer("named", scenario.day, "DBIT", ISKRA_NUMBER),
      ...scenario.otherDays.map((day, i) => transfer(`unnamed-${i}`, day, "DBIT", null))],
    [transfer("credit", scenario.creditDay ?? scenario.day, "CRDT", LAZUR_NUMBER)]);
    await sync();
    const expected = [{ debit: "named", credit: "credit", evidence: "number" }];
    expect(await storedPairs()).toEqual(expected);
    const data = await monthTotals(scenario.month, 2 + scenario.otherDays.length, 2, 0, -17543 * scenario.otherDays.length);
    expect(data.gapCount).toBe(0);
    // Read the rows' exclusion switches: pairing must not silently flip them.
    expect(await sql`select excluded_from_totals from transactions`).toEqual(
      Array.from({ length: 2 + scenario.otherDays.length }, () => ({ excluded_from_totals: false })));
    await sync();
    expect(await storedPairs()).toEqual(expected);
    expect(await sql`select id from transactions`).toHaveLength(2 + scenario.otherDays.length);
    expect(requests.some(u => u.pathname.endsWith("/transactions") && u.searchParams.get("transaction_status") === "HOLD")).toBe(true);
  });
  it("two named: AC24 pairs nothing and all amounts remain in totals", async () => {
    await setup([transfer("named-1", "2026-09-11", "DBIT", ISKRA_NUMBER), transfer("named-2", "2026-09-11", "DBIT", ISKRA_NUMBER)],
      [transfer("credit", "2026-09-11", "CRDT", LAZUR_NUMBER)]);
    await sync();
    expect(await storedPairs()).toEqual([]);
    await monthTotals("2026-09", 3, 0, 17543, -35086);
  });
  it("single-fit leaves must not suppress the mutually unique named pair required by AC24a", async () => {
    await setup([transfer("named", "2026-09-11", "DBIT", ISKRA_NUMBER), transfer("unnamed-debit", "2026-09-11", "DBIT", null)],
      [transfer("named-credit", "2026-09-11", "CRDT", LAZUR_NUMBER), transfer("unnamed-credit", "2026-09-11", "CRDT", null)]);
    await sync();
    // Assert totals first so a dropped pair cannot hide behind a planner-only observation.
    await monthTotals("2026-09", 4, 2, 17543, -17543);
    expect(await storedPairs()).toEqual([{ debit: "named", credit: "named-credit", evidence: "number" }]);
  });
  it("all-numbered date chain has no AC24a several-fit winner; sync must not hide four rows from totals", async () => {
    await setup([transfer("early-debit", "2026-09-07", "DBIT", ISKRA_NUMBER), transfer("late-debit", "2026-09-14", "DBIT", ISKRA_NUMBER)],
      [transfer("early-credit", "2026-09-11", "CRDT", LAZUR_NUMBER), transfer("late-credit", "2026-09-18", "CRDT", LAZUR_NUMBER)]);
    await sync();
    await monthTotals("2026-09", 4, 0, 35086, -35086);
    expect(await storedPairs()).toEqual([]);
  });
});
