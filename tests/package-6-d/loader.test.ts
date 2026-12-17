/** Package 6 D through a real local member's HTTP (B3, B1, B7/B8 loaders and the write path).
 * Invented data; snapshotPublic restores every committed table, dropUsers removes the users. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { approve, bankRow, category, connect, dropUsers, item, pin, plan, realUser, seedBank, snapshotPublic, year,
  type RealUser } from "../budget-b5b2/support.ts";
const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadItemScreen } from "../../src/lib/budget/item-data.ts";
import { loadBudgetMonth } from "../../src/lib/budget/month.ts";
import { loadPickerItems } from "../../src/lib/budget/pin-picker.ts";
import { performSetItemRealised } from "../../src/lib/budget/items.ts";

const sql = connect();
let restore: () => Promise<void>, member: RealUser, weak: RealUser;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  weak = await realUser(sql, { member: true, totp: false });
}, 60000);
beforeEach(async () => { await restore(); state.client = member.client; });
afterAll(async () => {
  try { await restore?.(); } finally { await dropUsers(sql, [member, weak].filter(Boolean).map((u) => u.id)); await sql.end(); }
});

const now = new Date();
const warsaw = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", ...o }).format(now);
const currentMonth = Number(warsaw({ month: "2-digit" }));
const currentKey = warsaw({ year: "numeric", month: "2-digit" });
const client = () => member.client as never;
const mark = (id: string, realised: boolean) => performSetItemRealised(client(), { itemId: id, realised });

/** An item of this year's plan with one payment in `month`; `month` before today's month makes it zaległa. */
async function setup(month: number) {
  const c = await category(sql, "Invented P6D category");
  const p = await plan(sql, [c]);
  const id = await item(sql, p.id, c, { m: month, amount: 5000 });
  return { c, p, id };
}
const payments = (id: string) => sql`select month, amount_minor from public.budget_item_payments where item_id=${id} order by id`;

describe("B3 item screen (AC12, AC13, AC14)", () => {
  it.skipIf(currentMonth === 1)("zaległa -> open; mark -> hand, chip zrealizowana only; reopen -> open, zaległa again", async () => {
    const f = await setup(currentMonth - 1);
    const before = await payments(f.id);
    const open = (await loadItemScreen(client(), f.id, now))!;
    expect(open.realisation).toBe("open");
    expect(open.screen.chips.map((c) => c.text)).toEqual(["zaległa"]);
    expect(await mark(f.id, true)).toEqual({ ok: true });
    const hand = (await loadItemScreen(client(), f.id, now))!;
    expect(hand.realisation).toBe("hand");
    expect(hand.screen.chips.map((c) => c.text)).toEqual(["zrealizowana"]);
    expect(hand.screen.payments).toEqual(open.screen.payments);
    expect(hand.screen.progress?.planned).toBe(open.screen.progress?.planned);
    expect(await payments(f.id)).toEqual(before);
    expect(await mark(f.id, false)).toEqual({ ok: true });
    const back = (await loadItemScreen(client(), f.id, now))!;
    expect(back.realisation).toBe("open");
    expect(back.screen.chips.map((c) => c.text)).toEqual(["zaległa"]);
    expect(back.screen).toEqual(open.screen);
  });
  it("an item realised by its figures offers neither (auto); marking it too offers the reopen (hand)", async () => {
    const f = await setup(currentMonth);
    const bank = await seedBank(sql);
    const paid = await bankRow(sql, bank, "Invented P6D paid", { date: `${year}-${String(currentMonth).padStart(2, "0")}-01`, categoryId: f.c, amount: 5000 });
    await pin(sql, paid, f.id);
    expect((await loadItemScreen(client(), f.id, now))!.realisation).toBe("auto");
    await mark(f.id, true);
    expect((await loadItemScreen(client(), f.id, now))!.realisation).toBe("hand");
    await mark(f.id, false);
    expect((await loadItemScreen(client(), f.id, now))!.realisation).toBe("auto");
  });
  it("a planowana item (nothing due yet) is open", async () => {
    const f = await setup(12);
    const data = (await loadItemScreen(client(), f.id, now))!;
    // A December payment is never before today's month in this year: planowana all year.
    expect(data.realisation).toBe("open");
    expect(data.screen.chips.map((c) => c.text)).toEqual(["planowana"]);
  });
});

describe("B1 month screen (AC13: never zaległa, ZALEGŁE included)", () => {
  it.skipIf(currentMonth === 1)("a zaległa item listed on today's month for being overdue is not listed once marked; back once reopened", async () => {
    const f = await setup(currentMonth - 1);
    const listed = await loadBudgetMonth(currentKey);
    expect(listed.items.filter((v) => v.item.id === f.id).map((v) => [v.status, v.plannedInMonth, v.pinnedInMonth]))
      .toEqual([["zalegla", false, false]]);
    await mark(f.id, true);
    expect((await loadBudgetMonth(currentKey)).items.filter((v) => v.item.id === f.id)).toEqual([]);
    await mark(f.id, false);
    expect((await loadBudgetMonth(currentKey)).items.filter((v) => v.item.id === f.id).map((v) => v.status)).toEqual(["zalegla"]);
  });
  it.skipIf(currentMonth === 1)("POZYCJE of the month it is planned in: status zrealizowana when marked", async () => {
    const f = await setup(currentMonth - 1);
    const key = `${year}-${String(currentMonth - 1).padStart(2, "0")}`;
    expect((await loadBudgetMonth(key)).items.find((v) => v.item.id === f.id)!.status).toBe("zalegla");
    await mark(f.id, true);
    const marked = (await loadBudgetMonth(key)).items.find((v) => v.item.id === f.id)!;
    expect(marked.status).toBe("zrealizowana");
    expect(marked.plannedInMonth).toBe(true);
  });
  it.skipIf(currentMonth === 1)("an approved plan: marking leaves the baseline and the plan's figures unchanged", async () => {
    const f = await setup(currentMonth - 1);
    await approve(sql, f.p.id, member.id);
    const key = `${year}-${String(currentMonth - 1).padStart(2, "0")}`;
    const baseline = await sql`select * from public.budget_baseline where plan_id=${f.p.id} order by id`;
    const before = await loadBudgetMonth(key);
    await mark(f.id, true);
    const after = await loadBudgetMonth(key);
    expect(await sql`select * from public.budget_baseline where plan_id=${f.p.id} order by id`).toEqual(baseline);
    expect(baseline.length).toBeGreaterThan(0);
    expect(after.monthData).toEqual(before.monthData);
    // Everything but the items (whose status the mark changes) is the same.
    expect({ ...after, items: [] }).toEqual({ ...before, items: [] });
  });
});

describe("B7/B8 picker items (AC11, AC13)", () => {
  it("a marked item's status is zrealizowana; an unmarked one keeps its computed status; suggestions stay null", async () => {
    const f = await setup(currentMonth === 1 ? 12 : currentMonth - 1);
    const other = await item(sql, f.p.id, f.c, { m: 12, amount: 7000 });
    const suggestion = await item(sql, f.p.id, f.c, { suggestion: true });
    await mark(f.id, true);
    const items = await loadPickerItems(client(), [year], now);
    const byId = new Map(items.map((i) => [i.id, i]));
    expect(byId.get(f.id)!.status).toBe("zrealizowana");
    expect(byId.get(other)!.status).toBe("planowana");
    expect(byId.get(suggestion)).toMatchObject({ suggestion: true, status: null });
    await mark(f.id, false);
    const back = new Map((await loadPickerItems(client(), [year], now)).map((i) => [i.id, i]));
    expect(back.get(f.id)!.status).toBe(currentMonth === 1 ? "planowana" : "zalegla");
  });
});

describe("the write path's refusals", () => {
  it("a suggestion -> invalid; a missing item -> not-found; bad input -> invalid; nothing stored", async () => {
    const f = await setup(6);
    const suggestion = await item(sql, f.p.id, f.c, { suggestion: true });
    expect(await mark(suggestion, true)).toEqual({ ok: false, reason: "invalid" });
    expect(await mark(crypto.randomUUID(), true)).toEqual({ ok: false, reason: "not-found" });
    for (const input of [{ itemId: "not-a-uuid", realised: true }, { itemId: f.id, realised: "yes" }, { itemId: f.id }, null]) {
      expect(await performSetItemRealised(client(), input)).toEqual({ ok: false, reason: "invalid" });
    }
    expect(await sql`select * from public.budget_item_realised`).toHaveLength(0);
  });
  it("a member without a TOTP session (aal1) is refused and nothing is stored", async () => {
    const f = await setup(6);
    const outcome = await performSetItemRealised(weak.client as never, { itemId: f.id, realised: true });
    expect(outcome.ok).toBe(false);
    expect(await sql`select * from public.budget_item_realised`).toHaveLength(0);
    await mark(f.id, true);
    const reopen = await performSetItemRealised(weak.client as never, { itemId: f.id, realised: false });
    expect(reopen.ok).toBe(false);
    expect(await sql`select item_id from public.budget_item_realised`).toEqual([{ item_id: f.id }]);
  });
});
