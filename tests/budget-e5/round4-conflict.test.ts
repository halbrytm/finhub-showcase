/** E5 round 4 (/pm-cpo, light tier, written by /cto): W5 decides a conflict at „Zapisz”. A month counts only if W5
 * changed it and the item's saved amounts for it now differ from what W5 loaded; a grid change undone before
 * „Zapisz” is no conflict, and W5 saves what was typed. */
import { expect, it } from "vitest";
import { followSaved, mergeConflicts, reloadConflicts, type SavedAmounts } from "../../src/lib/budget/item-follow.ts";

let n = 0;
const key = () => `k${++n}`;
const saved = (lut: number): SavedAmounts => ({
  payments: [{ month: 1, yearOffset: 0, amountMinor: 80000 }, { month: 2, yearOffset: 0, amountMinor: lut }],
  refunds: [],
});
// W5 opened on Sty 800, Lut 800 and the member retyped Lut to 950.
const typed = {
  payments: [
    { key: "a", month: 1, yearOffset: 0 as const, text: "800,00" },
    { key: "b", month: 2, yearOffset: 0 as const, text: "950,00" },
  ],
  refunds: [],
};

it("the grid changed Lut and then undid it before „Zapisz”: no conflict, the typed 950 is saved", () => {
  const changed = followSaved(saved(80000), saved(90000), typed, key);
  expect(changed.conflicts.map((c) => c.key)).toEqual(["payments:0-2"]);
  const undone = followSaved(saved(90000), saved(80000), changed, key);
  const conflicts = mergeConflicts(changed.conflicts, undone.conflicts);
  const atSave = reloadConflicts(saved(80000), undone, conflicts, key);
  expect(atSave.stale).toEqual([]);
  expect(atSave.payments.map((row) => row.text)).toEqual(["800,00", "950,00"]);
});

it("the grid's change of Lut still stands at „Zapisz”: the save is refused and Lut reloads with 900", () => {
  const changed = followSaved(saved(80000), saved(90000), typed, key);
  const atSave = reloadConflicts(saved(90000), changed, changed.conflicts, key);
  expect(atSave.stale).toEqual(["payments:0-2"]);
  expect(atSave.payments.find((row) => row.month === 2)?.text).toBe("900,00");
});
