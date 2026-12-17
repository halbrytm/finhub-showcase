/** #199 F2, verifier (Claude): an item two or more plan years old that is still overdue appears in the current
 * month's ZALEGŁE, as last year's do since #189; the read stays paged. Invented fixtures; real local member
 * HTTP; public data snapshot-restored before each test, the invented user deleted after all. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { approve, bankRow, category, connect, dropUsers, item, observe, pin, plan, realUser,
  seedBank, snapshotPublic, type Call, type RealUser } from "../budget-b5b2/support.ts";
const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
const { loadBudgetMonth }: typeof import("../../src/lib/budget/month.ts") =
  await import(process.env.FINHUB_199_LOADER_COPY ?? "../../src/lib/budget/month.ts");
import { buildBudgetScreen } from "../../src/lib/budget/screen.ts";

const sql = connect();
let restore: () => Promise<void>, member: RealUser;
const Y = 2028; // "Today 2028-01-xx" from the brief: explicit dates, not relative to the machine clock.
const TODAY = "2028-01-15T12:00:00Z";
const RealDate = Date;
function clock(instant: string) {
  vi.stubGlobal("Date", new Proxy(RealDate, {
    construct(target, args) { return Reflect.construct(target, args.length ? args : [instant]); },
  }));
}
type Data = Awaited<ReturnType<typeof loadBudgetMonth>>;
const ids = (d: Data) => d.items.map(i => i.item.id).sort();
const overdueKeys = (d: Data, years: { year: number; status: "draft" | "approved" }[]) => buildBudgetScreen(d, years).overdue.map(i => i.key).sort();
/** Any budget_items request other than the current plan's own items (plan_id=eq.<current>). */
const earlierReads = (calls: Call[], currentPlan: string | null) => calls.filter(c => c.table === "budget_items"
  && c.url.searchParams.get("plan_id") !== `eq.${currentPlan}` && !c.url.searchParams.has("id"));

beforeAll(async () => { restore = await snapshotPublic(sql); member = await realUser(sql, { member: true, totp: true }); }, 60000);
beforeEach(async () => { await restore(); state.client = member.client; });
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => { try { await restore?.(); } finally { await dropUsers(sql, member ? [member.id] : []); await sql.end({ timeout: 5 }); } });

describe("#199 F2: overdue items of plans two or more years old stay in the current month's ZALEGŁE", () => {
  it("today 2028-01: a still-overdue 2026 expense, inflow and unpaid refund appear; realised, hand-realised, refunded and suggestion 2026 items do not; 2027 unchanged; no figure moves", async () => {
    const c = await category(sql, "Invented 199 annual");
    const p26 = await plan(sql, [c], Y - 2), p27 = await plan(sql, [c], Y - 1), p28 = await plan(sql, [c], Y);
    await approve(sql, p28.id, member.id);
    const last = await item(sql, p27.id, c, { m: 12, amount: 7001 });
    const own = await item(sql, p28.id, c, { m: 1, amount: 3003 });
    const b = await seedBank(sql);
    clock(TODAY);
    const before = await loadBudgetMonth("2028-01");
    expect(ids(before)).toEqual([last, own].sort());

    const unpaid = await item(sql, p26.id, c, { m: 12, amount: 10001 });
    const inflow = await item(sql, p26.id, c, { m: 3, amount: 20003, kind: "wplyw" });
    const partly = await item(sql, p26.id, c, { m: 5, amount: 900 });
    await pin(sql, await bankRow(sql, b, "Invented 199 partial 2026", { date: "2026-05-02", categoryId: c, amount: 899 }), partly);
    const paid = await item(sql, p26.id, c, { m: 3, amount: 500 });
    await pin(sql, await bankRow(sql, b, "Invented 199 paid 2026", { date: "2026-03-10", categoryId: c, amount: 500 }), paid);
    const byHand = await item(sql, p26.id, c, { m: 4, amount: 600 });
    expect((await member.client.rpc("budget_mark_item_realised", { p_item_id: byHand })).error).toBeNull();
    const suggestion = await item(sql, p26.id, c, { m: 2, suggestion: true });
    // Paid in full but its planned 2026 refund never came back: *zwrot zaległy*.
    const refundOwed = await item(sql, p26.id, c, { m: 2, amount: 800 });
    await pin(sql, await bankRow(sql, b, "Invented 199 refund-owed paid", { date: "2026-02-03", categoryId: c, amount: 800 }), refundOwed);
    await sql`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${refundOwed},6,200,0)`;
    // Paid in full and refunded in full: settled.
    const refunded = await item(sql, p26.id, c, { m: 2, amount: 800 });
    await pin(sql, await bankRow(sql, b, "Invented 199 refunded paid", { date: "2026-02-04", categoryId: c, amount: 800 }), refunded);
    await sql`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${refunded},6,200,0)`;
    await pin(sql, await bankRow(sql, b, "Invented 199 refund received", { date: "2026-06-04", categoryId: c, amount: 200, direction: "CRDT" }), refunded);

    const data = await loadBudgetMonth("2028-01");
    expect(ids(data)).toEqual([last, own, unpaid, inflow, partly, refundOwed].sort());
    expect(data.items.find(i => i.item.id === unpaid)).toMatchObject({ planYear: 2026, status: "zalegla", plannedInMonth: false, pinnedInMonth: false,
      progress: { plannedMinor: 10001, spentMinor: 0 } });
    expect(data.items.find(i => i.item.id === inflow)).toMatchObject({ planYear: 2026, status: "zalegla", progress: { receivedMinor: 0 } });
    expect(data.items.find(i => i.item.id === partly)).toMatchObject({ status: "zalegla", progress: { spentMinor: 899 } });
    expect(data.items.find(i => i.item.id === refundOwed)).toMatchObject({ status: "zrealizowana", refundOverdue: true });
    for (const gone of [paid, byHand, suggestion, refunded]) expect(ids(data)).not.toContain(gone);
    // Last year's item and this year's are exactly as before the old items existed.
    for (const id of [last, own]) expect(data.items.find(i => i.item.id === id)).toEqual(before.items.find(i => i.item.id === id));
    // No figure, baseline or month list moves; only ZALEGŁE gains the old items.
    expect(data.view).toEqual(before.view);
    expect(data.baseline).toEqual(before.baseline);
    expect(data.monthData).toEqual(before.monthData);
    const years = [{ year: Y, status: "approved" as const }, { year: Y - 1, status: "draft" as const }, { year: Y - 2, status: "draft" as const }];
    expect(overdueKeys(data, years)).toEqual([last, unpaid, inflow, partly, refundOwed].sort());
    const screen = buildBudgetScreen(data, years), was = buildBudgetScreen(before, years);
    expect({ ...screen, overdue: screen.overdue.filter(i => ![unpaid, inflow, partly, refundOwed].includes(i.key)) }).toEqual(was);
  });

  it("with only a 2026 plan (no 2027, no 2028) its overdue item is still listed; the month is no-plan", async () => {
    const c = await category(sql, "Invented 199 lonely");
    const p26 = await plan(sql, [c], Y - 2);
    const id = await item(sql, p26.id, c, { m: 11 });
    clock(TODAY);
    const data = await loadBudgetMonth("2028-01");
    expect(data.state).toBe("no-plan");
    expect(data.view).toBeNull();
    expect(ids(data)).toEqual([id]);
    expect(data.items[0]).toMatchObject({ planYear: 2026, status: "zalegla" });
  });

  it("a 2025 and a 2024 item are overdue too (every earlier plan year, not just Y−2); a deleted old plan takes its items with it", async () => {
    const c = await category(sql, "Invented 199 older");
    const p24 = await plan(sql, [c], Y - 4), p25 = await plan(sql, [c], Y - 3);
    const a = await item(sql, p24.id, c, { m: 1 }), b = await item(sql, p25.id, c, { m: 7 });
    clock(TODAY);
    expect(ids(await loadBudgetMonth("2028-01"))).toEqual([a, b].sort());
    await sql`delete from public.budget_plans where id = ${p24.id}`;
    expect(ids(await loadBudgetMonth("2028-01"))).toEqual([b]);
  });

  it("not the current month: neither 2027-06, 2028-03 nor 2027-12 lists 2026 overdue items, and none reads earlier items", async () => {
    const c = await category(sql, "Invented 199 history");
    const p26 = await plan(sql, [c], Y - 2), p27 = await plan(sql, [c], Y - 1), p28 = await plan(sql, [c], Y);
    const old = await item(sql, p26.id, c, { m: 12 });
    expect(old).toBeTruthy();
    clock(TODAY);
    for (const [month, current] of [["2027-06", p27.id], ["2028-03", p28.id], ["2027-12", p27.id]] as const) {
      const o = await observe(member); state.client = o.client;
      expect(ids(await loadBudgetMonth(month))).not.toContain(old);
      expect(earlierReads(o.calls, current), month).toEqual([]);
    }
  });

  it("paging: 1300 kept items across the 2025 and 2026 plans (plus suggestions) are read completely, in 1000-row pages, progress batched", async () => {
    const c = await category(sql, "Invented 199 bulk");
    const p25 = await plan(sql, [c], Y - 3), p26 = await plan(sql, [c], Y - 2), p28 = await plan(sql, [c], Y);
    const kept = await sql.begin(async tx => {
      const rows = await tx<{ id: string }[]>`insert into public.budget_items(plan_id,name,kind,category_id)
        select case when n <= 650 then ${p25.id}::uuid else ${p26.id}::uuid end, 'Invented 199 many ' || n, 'wydatek', ${c}
        from generate_series(1,1300) g(n) returning id`;
      // Suggestions interleaved by id: they must neither show nor eat a page slot that hides a kept item.
      await tx`insert into public.budget_items(plan_id,name,kind,category_id,suggestion)
        select ${p26.id}, 'Invented 199 suggestion ' || n, 'wydatek', ${c}, true from generate_series(1,400) g(n)`;
      await tx`insert into public.budget_item_payments(item_id,month,amount_minor)
        select id, 12, 101 from public.budget_items where plan_id in (${p25.id}, ${p26.id})`;
      return rows.map(r => r.id);
    });
    const o = await observe(member); state.client = o.client;
    clock(TODAY);
    const data = await loadBudgetMonth("2028-01");
    expect(ids(data)).toEqual([...kept].sort());
    expect(data.items.every(i => i.status === "zalegla" && i.progress.kind !== "mixed-currencies" && i.progress.plannedMinor === 101)).toBe(true);
    const reads = earlierReads(o.calls, p28.id);
    expect(reads.map(c => [c.url.searchParams.get("offset"), c.url.searchParams.get("limit")])).toEqual([["0", "1000"], ["1000", "1000"]]);
    for (const table of ["budget_pins", "budget_item_payments", "budget_item_refunds", "transactions"]) {
      const progress = o.calls.filter(c => c.table === table && (c.url.searchParams.has("item_id") || c.url.searchParams.has("budget_pins.item_id")));
      expect(progress, `${table}: 13 chunks of 100, not 1300 requests`).toHaveLength(13);
    }
  }, 60000);
});
