import { describe, expect, it } from "vitest";
import { monthItems, type MonthItemsInput } from "../../supabase/functions/_shared/budget/items.ts";
import { entry, freezeDeep, input, pin, row } from "./fixtures.ts";

function month(changes: Partial<MonthItemsInput> = {}) {
  return monthItems({ ...input(), items: [], year: 2027, month: 6, ...changes });
}

describe("AC55 month item list (§4.8)", () => {
  it("empty items give an empty list", () => {
    expect(month()).toEqual([]);
  });

  it("payment-only, refund-only and pin-only membership is a union, never duplicates", () => {
    const items = [
      entry({ id: "payment" }),
      entry({ id: "refund", payments: [{ month: 12, amountMinor: 1000 }], refunds: [{ month: 6, amountMinor: 100 }] }),
      entry({ id: "pin", payments: [{ month: 12, amountMinor: 1000 }] }),
      entry({ id: "all", payments: [{ month: 6, amountMinor: 1000 }, { month: 6, amountMinor: 1000 }],
        refunds: [{ month: 6, amountMinor: 10 }, { month: 6, amountMinor: 20 }] }),
      entry({ id: "irrelevant", payments: [{ month: 12, amountMinor: 1000 }] }),
    ];
    const result = month({ items, rows: [row("pin", 100), row("all-a", 10), row("all-b", 20)],
      pins: [pin("pin", "pin"), pin("all-a", "all"), pin("all-b", "all")] });
    expect(result.map(v => [v.item.id, v.plannedInMonth, v.pinnedInMonth])).toEqual([
      ["payment", true, false], ["refund", true, false], ["pin", false, true], ["all", true, true],
    ]);
    expect(result.find(v => v.item.id === "all")?.pieces).toHaveLength(2);
  });

  it("same month number of another plan year is NOT a payment or refund in the shown year", () => {
    const items = [2026, 2027, 2028].map(planYear => entry({
      id: `plan-${planYear}`, payments: [{ month: 1, amountMinor: 1000 }], refunds: [{ month: 6, amountMinor: 10 }],
    }, planYear));
    // Historical, not today's month: do not include past items merely because they are overdue.
    expect(month({ items, today: "2027-10-01" }).map(v => v.item.id)).toEqual(["plan-2027"]);
    expect(month({ items, today: "2027-10-01", month: 1 }).map(v => v.item.id)).toEqual(["plan-2027"]);
  });

  it("AC55 cross-year pins use resolved calendar year/month, not the item's year", () => {
    const items = [entry({ id: "next-plan", payments: [{ month: 7, amountMinor: 1000 }] }, 2028),
      entry({ id: "old-plan", payments: [{ month: 1, amountMinor: 1000 }] }, 2026)];
    const data = {
      items, today: "2027-06-01",
      rows: [row("deposit", 300, "DBIT", { resolvedDate: "2027-12-31" }),
        row("late-payment", 1000, "DBIT", { resolvedDate: "2027-12-01" })],
      pins: [pin("deposit", "next-plan"), pin("late-payment", "old-plan")],
    };
    const december = month({ ...data, month: 12 });
    expect(december.map(v => [v.item.id, v.planYear, v.plannedInMonth, v.pinnedInMonth])).toEqual([
      ["next-plan", 2028, false, true], ["old-plan", 2026, false, true],
    ]);
    expect(month({ ...data, year: 2028, month: 12 })).toEqual([]);
    expect(month({ ...data, month: 11 })).toEqual([]);
    expect(december[0]?.progress).toMatchObject({ spentMinor: 300 });
  });

  it("today's list includes ALL overdue items and refunds across plan years, even completed expenses", () => {
    const items = [
      entry({ id: "old-unpaid", payments: [{ month: 12, amountMinor: 100 }] }, 2026),
      entry({ id: "income-unpaid", kind: "wplyw", payments: [{ month: 5, amountMinor: 100 }] }),
      entry({ id: "refund-unpaid", payments: [{ month: 12, amountMinor: 100 }], refunds: [{ month: 5, amountMinor: 20 }] }),
      entry({ id: "done-refund-unpaid", payments: [{ month: 4, amountMinor: 100 }], refunds: [{ month: 5, amountMinor: 20 }] }),
      entry({ id: "old-refund-unpaid", payments: [{ month: 12, amountMinor: 100 }], refunds: [{ month: 12, amountMinor: 20 }] }, 2026),
      entry({ id: "future-plan", payments: [{ month: 1, amountMinor: 100 }] }, 2028),
      entry({ id: "done", payments: [{ month: 1, amountMinor: 100 }] }),
    ];
    const rows = [row("paid", 100, "DBIT", { resolvedDate: "2027-04-01" }),
      row("done", 100, "DBIT", { resolvedDate: "2027-01-01" }),
      row("old-paid", 100, "DBIT", { resolvedDate: "2026-12-01" })];
    const pins = [pin("paid", "done-refund-unpaid"), pin("done", "done"), pin("old-paid", "old-refund-unpaid")];
    const result = month({ items, rows, pins });
    expect(result.map(v => [v.item.id, v.status, v.refundOverdue, v.plannedInMonth, v.pinnedInMonth])).toEqual([
      ["old-unpaid", "zalegla", false, false, false],
      ["income-unpaid", "zalegla", false, false, false],
      ["refund-unpaid", "planowana", true, false, false],
      ["done-refund-unpaid", "zrealizowana", true, false, false],
      ["old-refund-unpaid", "zrealizowana", true, false, false],
    ]);
    // Same month number, wrong year, is not today's month.
    expect(month({ items, rows, pins, year: 2029 })).toEqual([]);
    expect(month({ items, rows, pins, month: 7 })).toEqual([]);
  });

  it("a historical/future shown month never changes statuses evaluated as of today", () => {
    const item = entry({ payments: [{ month: 1, amountMinor: 100 }, { month: 12, amountMinor: 100 }],
      refunds: [{ month: 2, amountMinor: 50 }] });
    for (const shown of [1, 6, 12]) {
      expect(month({ items: [item], month: shown })).toMatchObject([
        { status: "zalegla", refundOverdue: true, progress: { plannedMinor: 200 } },
      ]);
    }
  });

  it("split part and remainder each bring their own item into the month list", () => {
    const items = [entry({ id: "a", payments: [{ month: 12, amountMinor: 900 }] }, 2028),
      entry({ id: "b", payments: [{ month: 12, amountMinor: 900 }] }, 2028)];
    const result = month({ items, rows: [row("split", 500, "CRDT", {
      extraParts: [{ categoryId: "extra", amountMinor: 200 }],
    })], pins: [pin("split", "a", "extra"), pin("split", "b")] });
    expect(result.map(v => [v.item.id, v.pinnedInMonth, v.progress])).toEqual([
      ["a", true, { kind: "wydatek", spentMinor: 0, refundedMinor: 200, plannedMinor: 900, refundsPlannedMinor: 0 }],
      ["b", true, { kind: "wydatek", spentMinor: 0, refundedMinor: 300, plannedMinor: 900, refundsPlannedMinor: 0 }],
    ]);
  });

  it("AC8 suggestions stay absent for every membership route, both kinds and other plan years", () => {
    const items = [entry({ id: "payment-suggestion", suggestion: true }),
      entry({ id: "refund-suggestion", suggestion: true, payments: [{ month: 12, amountMinor: 1 }],
        refunds: [{ month: 6, amountMinor: 1 }] }),
      entry({ id: "pin-suggestion", suggestion: true }, 2028),
      entry({ id: "overdue-suggestion", kind: "wplyw", suggestion: true, payments: [{ month: 1, amountMinor: 1 }] }),
      entry({ id: "refund-overdue-suggestion", suggestion: true, payments: [{ month: 12, amountMinor: 1 }],
        refunds: [{ month: 1, amountMinor: 1 }] })];
    expect(month({ items, rows: [row("pinned", 1)], pins: [pin("pinned", "pin-suggestion")] })).toEqual([]);
  });

  it("foreign pinned items remain listed but have null statuses and no false overdue membership", () => {
    const item = entry({ payments: [{ month: 1, amountMinor: 100 }] });
    const data = { items: [item], rows: [row("foreign", 50, "DBIT", { currency: "EUR" })], pins: [pin("foreign")] };
    expect(month(data)).toMatchObject([{ plannedInMonth: false, pinnedInMonth: true,
      progress: { kind: "mixed-currencies" }, status: null, refundOverdue: null }]);
    expect(month({ ...data, rows: data.rows.map(r => ({ ...r, resolvedDate: "2027-03-01" })) })).toEqual([]);
  });

  it("keeps caller item order and never mutates inputs", () => {
    const data = freezeDeep({ ...input(), year: 2027, month: 6,
      items: [entry({ id: "z-last-alphabetically" }), entry({ id: "a-first-alphabetically" })],
      rows: [row("z", 2), row("a", 1)], pins: [pin("z", "z-last-alphabetically"), pin("a", "a-first-alphabetically")],
    });
    const before = structuredClone(data);
    expect(monthItems(data).map(v => v.item.id)).toEqual(["z-last-alphabetically", "a-first-alphabetically"]);
    expect(data).toEqual(before);
  });
});
