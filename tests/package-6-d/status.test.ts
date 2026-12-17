/** Package 6 D, AC13/AC14 on §4.5's pure status (`_shared/budget/items.ts`). Invented values, no I/O. */
import { describe, expect, it } from "vitest";
import { itemView, monthItems, type YearItem } from "../../supabase/functions/_shared/budget/items.ts";
import type { Pin } from "../../supabase/functions/_shared/budget/types.ts";
import type { PlanItem } from "../../supabase/functions/_shared/budget/types.ts";
import { row } from "../budget-b5a/fixtures.ts";

const TODAY = "2027-09-10";
// Three payments: March (due before today), September (this month), November (later).
function planItem(id: string, refunds: PlanItem["refunds"] = []): PlanItem {
  return { id, kind: "wydatek", suggestion: false, categoryId: "expense",
    payments: [{ month: 3, amountMinor: 1000 }, { month: 9, amountMinor: 2000 }, { month: 11, amountMinor: 3000 }], refunds };
}
const entry = (id: string, realisedByHand?: boolean, refunds: PlanItem["refunds"] = []): YearItem =>
  ({ planYear: 2027, item: planItem(id, refunds), ...(realisedByHand === undefined ? {} : { realisedByHand }) });
const pinOf = (transactionId: string, itemId: string): Pin => ({ transactionId, part: null, itemId, itemKind: "wydatek" });

// Each base case: the computed status §4.5 gives with no mark.
const cases = {
  zalegla: { rows: [], pins: [] },                                               // 0 spent < 1000 due
  w_trakcie: { rows: [row("t1", "expense", 1500, "DBIT", { resolvedDate: "2027-03-02" })], pins: [pinOf("t1", "i")] },
  planowana: null, // needs no payment due: built below with a future-only item
} as const;

describe("AC13 a mark makes the item zrealizowana whatever its figures", () => {
  it.each(["zalegla", "w_trakcie"] as const)("computed %s -> zrealizowana when marked", (base) => {
    const input = { ...cases[base], today: TODAY };
    expect(itemView(entry("i"), input)!.status).toBe(base);
    expect(itemView(entry("i", true), input)!.status).toBe("zrealizowana");
  });
  it("computed planowana -> zrealizowana when marked", () => {
    const future: YearItem = { planYear: 2028, item: planItem("i") };
    expect(itemView(future, { rows: [], pins: [], today: TODAY })!.status).toBe("planowana");
    expect(itemView({ ...future, realisedByHand: true }, { rows: [], pins: [], today: TODAY })!.status).toBe("zrealizowana");
  });
  it("an item with pieces in two currencies (no computed status) is zrealizowana when marked", () => {
    const input = { rows: [row("t1", "expense", 100, "DBIT", { currency: "EUR", resolvedDate: "2027-03-02" })], pins: [pinOf("t1", "i")], today: TODAY };
    expect(itemView(entry("i"), input)!.status).toBeNull();
    expect(itemView(entry("i", true), input)!.status).toBe("zrealizowana");
  });
  it("its payments, refunds, plan total and progress are the same marked or not", () => {
    const input = { ...cases.w_trakcie, today: TODAY };
    const plain = itemView(entry("i", false, [{ month: 10, amountMinor: 400 }]), input)!;
    const marked = itemView(entry("i", true, [{ month: 10, amountMinor: 400 }]), input)!;
    expect(marked.item).toEqual(plain.item);
    expect(marked.progress).toEqual(plain.progress);
    expect(marked.pieces).toEqual(plain.pieces);
  });
  it("month screen, today's month: a zaległa item listed only for being overdue is not listed once marked (ZALEGŁE)", () => {
    // ZALEGŁE exists only on the current month and lists items neither planned nor pinned in it, so
    // the item here has no September payment.
    const only: PlanItem = { ...planItem("z"), payments: [{ month: 3, amountMinor: 1000 }, { month: 11, amountMinor: 3000 }] };
    const base = { year: 2027, month: 9, today: TODAY, rows: [], pins: [] };
    const plain = monthItems({ ...base, items: [{ planYear: 2027, item: only }] });
    expect(plain.map((v) => [v.item.id, v.status])).toEqual([["z", "zalegla"]]);
    expect(monthItems({ ...base, items: [{ planYear: 2027, item: only, realisedByHand: true }] })).toEqual([]);
  });
  it("month screen POZYCJE: an item planned in the month shows zrealizowana when marked, never zaległa", () => {
    const base = { year: 2027, month: 9, today: TODAY, rows: [], pins: [] };
    expect(monthItems({ ...base, items: [entry("i")] })[0]!.status).toBe("zalegla");
    expect(monthItems({ ...base, items: [entry("i", true)] })[0]!.status).toBe("zrealizowana");
  });
});

describe("AC14 removing the mark returns the computed status (§4.5 unchanged)", () => {
  it.each(["zalegla", "w_trakcie"] as const)("%s: absent and false are the same view as before the mark", (base) => {
    const input = { ...cases[base], today: TODAY };
    expect(itemView(entry("i", false), input)).toEqual(itemView(entry("i"), input));
    expect(itemView(entry("i", false), input)!.status).toBe(base);
  });
  it("§4.5's automatic rule still realises an unmarked item at spent >= sum of payments", () => {
    const input = { rows: [row("t1", "expense", 6000, "DBIT", { resolvedDate: "2027-03-02" })], pins: [pinOf("t1", "i")], today: TODAY };
    expect(itemView(entry("i"), input)!.status).toBe("zrealizowana");
    const short = { rows: [row("t1", "expense", 5999, "DBIT", { resolvedDate: "2027-03-02" })], pins: [pinOf("t1", "i")], today: TODAY };
    expect(itemView(entry("i"), short)!.status).toBe("w_trakcie");
  });
});

describe("AC13 refund status (observation the brief asks for)", () => {
  it("a marked item keeps zwrot zaległy: its refund status is computed as before the mark", () => {
    // Refund planned in May, nothing refunded: overdue on 2027-09-10.
    const refunds = [{ month: 5, amountMinor: 400 }];
    const input = { ...cases.w_trakcie, today: TODAY };
    expect(itemView(entry("i", false, refunds), input)!.refundOverdue).toBe(true);
    expect(itemView(entry("i", true, refunds), input)!.refundOverdue).toBe(true);
    // And so the month screen's current month still lists it (it would land in ZALEGŁE) with status zrealizowana.
    const only: PlanItem = { ...planItem("r", refunds), payments: [{ month: 3, amountMinor: 1000 }] };
    const listed = monthItems({ year: 2027, month: 9, today: TODAY, rows: [], pins: [], items: [{ planYear: 2027, item: only, realisedByHand: true }] });
    expect(listed.map((v) => [v.item.id, v.status, v.refundOverdue, v.plannedInMonth, v.pinnedInMonth]))
      .toEqual([["r", "zrealizowana", true, false, false]]);
  });
});
