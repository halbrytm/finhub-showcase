import { describe, expect, it } from "vitest";
import { gridView } from "../../src/lib/budget/grid-screen";
import { data, item } from "../budget-e4/fixtures";

// #214 (owner + /pm-cpo, product log 2026-10-30), light tier: /cto's tests from the card's "Decided" list (P1–P5).
// Plan 2027; invented items.

function plan() {
  const d = data();
  d.items = [
    item("Wakacje", { payments: [{ month: 7, amountMinor: 500000 }] }),
    item("Ubezpieczenie", { payments: [{ month: 3, amountMinor: 120000 }, { month: 9, amountMinor: 120000 }] }),
    item("Szkoła", { payments: [{ month: 1, amountMinor: 80000 }, { month: 11, amountMinor: 80000 }] }),
    item("Remis A", { payments: [{ month: 5, amountMinor: 10000 }] }),
    item("Remis B", { payments: [{ month: 5, amountMinor: 20000 }] }),
    item("Propozycja", { suggestion: true, payments: [{ month: 1, amountMinor: 999999 }] }),
    item("Premia", { kind: "wplyw", categoryId: "salary", payments: [{ month: 12, amountMinor: 300000 }] }),
    item("Zwrot podatku", { kind: "wplyw", categoryId: "salary", payments: [{ month: 4, amountMinor: 50000 }] }),
  ];
  // Carried from the 2026 plan: its own payments are in 2026, its refund lands in 2027.
  d.previousItems = [item("Stara", { payments: [{ month: 10, amountMinor: 70000 }], refunds: [{ month: 2, amountMinor: 5000, yearOffset: 1 }] })];
  return d;
}
const names = (rows: { name: string }[]) => rows.map((r) => r.name);

describe("#214 the item sections' orders", () => {
  it("„suma” (default) is the AC57a order, unchanged by the new argument", () => {
    const d = plan();
    expect(names(gridView(d, d, "total").expenseItems)).toEqual(names(gridView(d, d).expenseItems));
  });

  it("„pierwsza płatność”: earliest first payment on top; a 2026 carried row before 2027; ties by size then name; suggestion last", () => {
    const d = plan();
    expect(names(gridView(d, d, "first").expenseItems)).toEqual([
      "Stara · z planu 2026", "Szkoła", "Ubezpieczenie", "Remis B", "Remis A", "Wakacje", "Propozycja",
    ]);
  });

  it("„ostatnia płatność”: latest last payment on top; the carried row last among kept items; suggestion last", () => {
    const d = plan();
    expect(names(gridView(d, d, "last").expenseItems)).toEqual([
      "Szkoła", "Ubezpieczenie", "Wakacje", "Remis B", "Remis A", "Stara · z planu 2026", "Propozycja",
    ]);
  });

  it("refunds never count: a refund in December does not make an item the latest", () => {
    const d = plan();
    d.items.push(item("Z refundacją", { payments: [{ month: 2, amountMinor: 1000 }], refunds: [{ month: 12, amountMinor: 500 }] }));
    const last = names(gridView(d, d, "last").expenseItems);
    expect(last.indexOf("Z refundacją")).toBeGreaterThan(last.indexOf("Remis A"));
  });

  it("the inflow section follows the same choice", () => {
    const d = plan();
    expect(names(gridView(d, d, "first").inflowItems)).toEqual(["Zwrot podatku", "Premia"]);
    expect(names(gridView(d, d, "last").inflowItems)).toEqual(["Premia", "Zwrot podatku"]);
  });

  it("lines keep AC57a whatever the item order", () => {
    const d = plan();
    const lines = names(gridView(d, d).expenseLines);
    expect(names(gridView(d, d, "first").expenseLines)).toEqual(lines);
    expect(names(gridView(d, d, "last").expenseLines)).toEqual(lines);
  });
});
