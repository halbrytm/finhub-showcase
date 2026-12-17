import { describe, expect, it } from "vitest";
import { budgetMarksOf } from "../../src/lib/transakcje/budget-marks.ts";

// #204, written by /cto from the card (owner via /pm-cpo, 2026-10-29): a pinned row names its item; a split with
// pieces pinned to several items says „{n} pozycje” (Polish plural); a one-off is a flag; a plain row has no marks.
// Every name is invented.
const pin = (item: string, name: string, part: string | null = null) => ({ part, item_id: item, budget_items: { name } });

describe("#204 budgetMarksOf", () => {
  it("one pinned piece names its item", () => {
    expect(budgetMarksOf([{ id: "t", budget_pins: [pin("i1", "Invented holiday")], budget_one_offs: [] }]))
      .toEqual({ t: { pinLabel: "Invented holiday", oneOff: false } });
  });
  it("split pieces pinned to the same item name it once", () => {
    expect(budgetMarksOf([{ id: "t", budget_pins: [pin("i1", "Invented holiday", "a"), pin("i1", "Invented holiday", "b")] }]).t)
      .toEqual({ pinLabel: "Invented holiday", oneOff: false });
  });
  it("pieces pinned to several items give a count with the Polish plural", () => {
    expect(budgetMarksOf([{ id: "t", budget_pins: [pin("i1", "A", "a"), pin("i2", "B", "b")] }]).t?.pinLabel).toBe("2 pozycje");
    const five = ["1", "2", "3", "4", "5"].map((n) => pin(`i${n}`, n, n));
    expect(budgetMarksOf([{ id: "t", budget_pins: five }]).t?.pinLabel).toBe("5 pozycji");
  });
  it("a one-off piece is a flag without a pin line; a split counts if any piece is flagged", () => {
    expect(budgetMarksOf([{ id: "t", budget_pins: [], budget_one_offs: [{ part: "a" }] }]).t).toEqual({ pinLabel: null, oneOff: true });
  });
  it("both on one row", () => {
    expect(budgetMarksOf([{ id: "t", budget_pins: [pin("i1", "A")], budget_one_offs: [{ part: null }] }]).t)
      .toEqual({ pinLabel: "A", oneOff: true });
  });
  it("a plain row has no entry; the embed as an array is read too", () => {
    expect(budgetMarksOf([{ id: "t", budget_pins: [], budget_one_offs: [] }, { id: "u" }])).toEqual({});
    expect(budgetMarksOf([{ id: "t", budget_pins: [{ part: null, item_id: "i", budget_items: [{ name: "A" }] }] }]).t?.pinLabel).toBe("A");
  });
});
