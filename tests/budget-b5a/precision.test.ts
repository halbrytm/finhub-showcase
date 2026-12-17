import { expect, it } from "vitest";
import { baseNets, countedPieces } from "../../supabase/functions/_shared/budget/pieces.ts";
import { figures, line, plan, row } from "./fixtures.ts";

// B1 permits ±999999999999999 for line amounts/refunds. Each input below is
// an exactly representable safe integer in that range. Eleven cancelling pairs
// plus one grosz must net to one grosz, independent of ordering. The final sum
// itself is safe, so this does not ask the number-valued API to return a bigint.
const large = 999999999999999;

it("AC16/AC49 integer net stays exact after large DBIT/CRDT cancellation with a safe final result", () => {
  const rows = [
    ...Array.from({ length: 11 }, (_, i) => row(`debit-${i}`, "expense", large)),
    ...Array.from({ length: 11 }, (_, i) => row(`credit-${i}`, "expense", large, "CRDT")),
    row("one-grosz", "expense", 1),
  ];
  const p = plan();
  const pieces = countedPieces({ rows, pins: [], flags: [], sides: p.sides }, 2027, 6);
  const nets = baseNets(pieces);
  if (!(nets instanceof Map)) throw new Error("PLN inputs must have base nets");
  // Independent exact oracle: 11 equal DBIT/CRDT pairs cancel, leaving DBIT 1.
  expect.soft(nets.get("expense")?.netMinor).toBe(1);
  const f = figures({ rows });
  expect.soft(f.expenseLines[0]?.actualMinor).toBe(1);
  expect.soft(f.actualExpensesMinor).toBe(1);
  expect.soft(figures({ rows: [...rows].reverse() }).actualExpensesMinor).toBe(1);
});

it("AC49 signed planned lines cancel exactly, irrespective of addition order", () => {
  const amounts = [...Array<number>(11).fill(large), ...Array<number>(11).fill(-large), 1];
  const categories = Object.fromEntries(amounts.map((_, i) => [`c-${i}`, "wydatki" as const]));
  const lines = amounts.map((amount, i) => line(`c-${i}`, amount));
  // Eleven +large/-large pairs and +1: planned expenses must be 1, not -1.
  expect.soft(figures({ plan: plan(categories, { lines }) }).plannedExpensesMinor).toBe(1);
  expect.soft(figures({ plan: plan(categories, { lines: [...lines].reverse() }) }).plannedExpensesMinor).toBe(1);
});

it("AC22 Drobne sums cancelling members exactly, with a safe one-grosz final actual", () => {
  const amounts = [...Array<number>(11).fill(large), ...Array<number>(11).fill(-large), 1];
  const categories = Object.fromEntries(amounts.map((_, i) => [`c-${i}`, "wydatki" as const]));
  const p = plan(categories, { lines: [line(null, 1)], drobneMembers: Object.keys(categories) });
  const rows = amounts.map((amount, i) => row(`t-${i}`, `c-${i}`, Math.abs(amount), amount < 0 ? "CRDT" : "DBIT"));
  const f = figures({ plan: p, rows });
  // Each member is exact on its own; cancellation of 11 pairs leaves one grosz.
  expect(f.expenseLines[0]?.members?.map(m => m.actualMinor)).toEqual(amounts);
  expect(f.expenseLines[0]?.actualMinor).toBe(1);
});
