import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bankRow, category, connect, dropUsers, localKeys, realUser, seedBank, snapshotPublic, API_URL,
  type RealUser } from "../support/real-household.ts";
import { warsawDate } from "../../supabase/functions/_shared/calendar.ts";
import { computeTotals } from "../../supabase/functions/_shared/month/net.ts";
import { NO_FILTERS } from "../../supabase/functions/_shared/transactions/filter.ts";
import { runOwnTransferPairing } from "../../supabase/functions/_shared/pairs/run.ts";
import { isLargeSpendExcluded } from "../../supabase/functions/_shared/notify/decide.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadMonth } from "../../src/lib/transakcje/data.ts";
import { buildSummary, buildDayNets } from "../../src/lib/transakcje/view.ts";
import { loadPage, loadSearchSummary } from "../../src/lib/transakcje/stream.ts";
import { loadHome } from "../../src/lib/home/data.ts";
import { buildLists } from "../../src/lib/home/view.ts";
import { loadMiesiac } from "../../src/lib/miesiac/data.ts";
import { buildMiesiac } from "../../src/lib/miesiac/view.ts";
import { loadDetails } from "../../src/lib/transakcje/details.ts";
import { loadBulkDrawer } from "../../src/lib/transakcje/bulk-drawer.ts";
import { loadBudgetMonth } from "../../src/lib/budget/month.ts";
import { readPrefillContext } from "../../src/lib/budget/data.ts";
// CZĘŚCI 3.4 (migration 20261109200600) revoked save_split and the member's split_save_requests insert: a member splits
// through save_czesci (tests/czesci-ui/split-seed.ts); the split here is a fixture, not the subject.
import { saveSplitAsMember } from "../czesci-ui/split-seed.ts";

const sql = connect();
let restore: () => Promise<void>;
let member: RealUser;
const now = new Date();
const today = warsawDate(now);
const month = today.slice(0, 7);
const year = Number(today.slice(0, 4));
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  state.client = member.client;
}, 60000);
beforeEach(async () => { await restore(); });
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { if (member) await dropUsers(sql, [member.id]); await sql.end({ timeout: 5 }); }
});

async function fixture(date = today) {
  const withdrawal = await category(sql, "Wypłata gotówki");
  const food = await category(sql, "Invented food");
  await sql`update public.categories set counts_in_totals=false where id=${withdrawal}`;
  const bank = await seedBank(sql);
  const atm = await bankRow(sql, bank, "Invented ATM", { date, categoryId: withdrawal, amount: 70000 });
  const [cash] = await sql`insert into public.transactions(origin,transaction_date_resolved,status,amount_minor,currency,
    direction,category_id,category_source,created_by,merchant_display)
    values ('manual',${date},'BOOK',1234,'PLN','DBIT',${food},'manual',${member.id},'Invented cash lunch') returning id`;
  return { withdrawal, food, bank, atm, cash: cash!.id as string };
}

describe("#145 loaders through a real local aal2 household session", () => {
  it("W1/W3: month, stream, search and Home preserve the flag and count only real cash spending", async () => {
    const f = await fixture();
    const loaded = await loadMonth(month);
    const atm = loaded.rows.find(r => r.id === f.atm)!;
    expect(atm).toMatchObject({ categoryOutsideTotals: true, categoryIsOwnTransfer: false });
    expect(buildSummary(loaded, NO_FILTERS)).toMatchObject({ expenses: "−12,34 zł", income: "0,00 zł" });
    expect(buildDayNets(loaded, NO_FILTERS)[today]).toEqual({ text: "−12,34 zł", outside: false });
    const page = await loadPage({ miesiac: month, zakres: "miesiac" }, { kind: "opening" }, now);
    expect(page.rows.map(r => r.id)).toContain(f.atm);
    expect(page.dayNets[today]).toEqual({ text: "−12,34 zł", outside: false });
    const summary = await loadSearchSummary({ miesiac: month, zakres: "miesiac", q: "Invented" }, now);
    expect(summary?.total).toMatchObject({ text: "−12,34 zł" });
    const home = await loadHome();
    expect(home.data.rows.find(r => r.id === f.atm)).toMatchObject({ categoryOutsideTotals: true });
    expect(buildLists(home).today.net).toEqual({ text: "−12,34 zł", outside: false });
    expect(isLargeSpendExcluded({ ...atm, categoryOutsideTotals: atm.categoryOutsideTotals === true,
      merchant: "Invented ATM", counterpartyNumber: null }, [])).toBe(true);
    expect((await loadDetails(f.atm))?.row.id).toBe(f.atm);
    expect((await loadBulkDrawer(month, [f.atm], now))?.rows.map(r => r.id)).toEqual([f.atm]);
  });

  it("W4: the stored closed historical month recomputes when postgres changes the category flag", async () => {
    const historical = `${year - 1}-06`;
    const f = await fixture(`${historical}-15`);
    await sql`update public.categories set counts_in_totals=true where id=${f.withdrawal}`;
    await sql`insert into public.closed_months(month,closed_by) values (${historical + "-01"},${member.id})`;
    const before = await loadMiesiac(historical);
    expect(before.closed).toBe(true);
    expect(buildMiesiac(before, historical, now).figures).toMatchObject({ balance: { expenses: "−712,34 zł" } });
    await sql`update public.categories set counts_in_totals=false where id=${f.withdrawal}`;
    const after = await loadMiesiac(historical);
    expect(buildMiesiac(after, historical, now).figures).toMatchObject({ balance: { expenses: "−12,34 zł" } });
    expect(after.changedCount).toBe(before.changedCount);
    expect((await sql`select counts_in_totals,is_own_transfer from public.categories where id=${f.withdrawal}`)[0])
      .toEqual({ counts_in_totals: false, is_own_transfer: false });
  });

  it("W5: budget month and next-year prefill retain the outside-totals flag", async () => {
    const f = await fixture();
    const [plan] = await sql`insert into public.budget_plans(year) values (${year}) returning id`;
    await sql`insert into public.budget_category_sides(plan_id,category_id,side) values
      (${plan!.id},${f.withdrawal},'poza_planem'),(${plan!.id},${f.food},'wydatki')`;
    const [line] = await sql`insert into public.budget_lines(plan_id,kind,category_id) values (${plan!.id},'category',${f.food}) returning id`;
    await sql`insert into public.budget_line_months(line_id,month,amount_minor) select ${line!.id},m,2000 from generate_series(1,12) g(m)`;
    const budget = await loadBudgetMonth(month);
    expect(budget.monthData.rows.find(r => r.id === f.atm)).toMatchObject({ categoryOutsideTotals: true });
    expect(budget.view?.figures).toMatchObject({ actualExpensesMinor: 1234, actualInflowsMinor: 0, plannedExpensesMinor: 2000 });
    const prefill = await readPrefillContext(member.client, year + 1, now);
    expect(prefill.ok).toBe(true);
    if (!prefill.ok) throw Error("Expected previous-year context");
    expect(prefill.context.previousYear.rows.find(r => r.id === f.atm)).toMatchObject({ categoryOutsideTotals: true });
  });

  it.each(["extra", "remainder"])("W1 with split AC18: a withdrawal %s counts nowhere; the food part still counts", async placement => {
    const f = await fixture();
    const remainder = placement === "extra" ? f.food : f.withdrawal;
    const extra = placement === "extra" ? f.withdrawal : f.food;
    const split = await bankRow(sql, f.bank, "Invented split", { date: today, categoryId: remainder, amount: 10000 });
    await sql.begin(async tx => {
      await tx`select set_config('request.jwt.claims',${JSON.stringify({ sub: member.id, role: "authenticated", aal: "aal2" })},true)`;
      await tx`set local role authenticated`;
      await saveSplitAsMember(tx, split, remainder, [{ categoryId: extra, amountMinor: 2000 }]);
    });
    const loaded = await loadMonth(month);
    expect(buildSummary(loaded, NO_FILTERS).expenses).toBe(placement === "extra" ? "−92,34 zł" : "−32,34 zł");
  });

  it("W6: the automatic pairing loader never pairs an ATM withdrawal naming the other household account", async () => {
    const f = await fixture();
    const otherBank = await seedBank(sql, "Invented other bank");
    await sql`update public.accounts set own_number='PL22222222222222222222222222' where id=${otherBank.accountId}`;
    await sql`update public.transactions set counterparty_number='PL22222222222222222222222222' where id=${f.atm}`;
    await bankRow(sql, otherBank, "Invented matched credit", { date: today, amount: 70000, direction: "CRDT", categoryId: f.food });
    await sql`update public.pairing_settings set enabled=true,window_days=4`;
    expect(await runOwnTransferPairing(member.client)).toMatchObject({ ran: true, formed: 0 });
    expect(await sql`select * from public.transaction_pair_members where transaction_id=${f.atm}`).toHaveLength(0);
  });

  it("W7: Miesiąc and the gap-only list omit a historical ATM withdrawal even after partner coverage passes its window", async () => {
    const historical = `${year}-06`;
    const f = await fixture(`${historical}-15`);
    const otherBank = await seedBank(sql, "Invented covered bank");
    await sql`update public.accounts set own_number='PL11111111111111111111111111' where id=${f.bank.accountId}`;
    await sql`update public.accounts set own_number='PL22222222222222222222222222' where id=${otherBank.accountId}`;
    await sql`update public.bank_connections set last_successful_sync_at=${historical + "-30T12:00:00Z"} where id=${otherBank.connectionId}`;
    await bankRow(sql, otherBank, "Invented coverage start", { date: `${historical}-01`, amount: 1, categoryId: f.food });
    await sql`update public.transactions set counterparty_number='PL22222222222222222222222222' where id=${f.atm}`;
    await sql`update public.pairing_settings set enabled=true,window_days=4`;
    const loaded = await loadMiesiac(historical);
    expect(loaded.gapCount).toBe(0);
    expect((await loadMonth(historical, { gapsOnly: true })).rows).toEqual([]);
  });

  it.each(["member", "service_role"])("%s PostgREST cannot change or insert the flag", async role => {
    const f = await fixture();
    const client = role === "member" ? member.client : createClient(API_URL, localKeys().secret, { auth: { persistSession: false } });
    for (const query of [
      client.from("categories").update({ counts_in_totals: true }).eq("id", f.withdrawal),
      client.from("categories").update({ counts_in_totals: false }).eq("id", f.food),
      client.from("categories").insert({ name: "Invented forbidden HTTP", counts_in_totals: false }),
    ]) expect((await query).error?.code).toBe("42501");
    expect(computeTotals((await loadMonth(month)).rows, "PLN")).toMatchObject({ expensesMinor: -1234 });
  });
});
