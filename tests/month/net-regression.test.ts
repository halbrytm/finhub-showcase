import { describe, expect, it } from "vitest";
import {
  computeTotals, dayNet, netByCategory, type NetRow,
} from "../../supabase/functions/_shared/month/net.ts";

// An independent §6.5 / AC13 / AC14 oracle, not a call back into the implementation.
const oracle = (rows: NetRow[]) => {
  const counted = rows.filter(r => !r.categoryIsOwnTransfer && !r.excludedFromTotals);
  if (counted.some(r => r.currency !== "PLN")) {
    return { nets: { kind: "mixed-currencies" }, totals: { kind: "mixed-currencies" }, day: { kind: "mixed-currencies" } };
  }
  const groups = new Map<string | null, { categoryId: string | null; netMinor: number; count: number }>();
  for (const r of counted) {
    const entry = groups.get(r.categoryId) ?? { categoryId: r.categoryId, netMinor: 0, count: 0 };
    entry.netMinor += r.direction === "CRDT" ? r.amountMinor : -r.amountMinor;
    entry.count += 1;
    groups.set(r.categoryId, entry);
  }
  const nets = [...groups.values()];
  const incomeMinor = nets.filter(n => n.netMinor > 0).reduce((sum, n) => sum + n.netMinor, 0);
  const expensesMinor = nets.filter(n => n.netMinor < 0).reduce((sum, n) => sum + n.netMinor, 0);
  return {
    nets,
    totals: { incomeMinor, expensesMinor, remainderMinor: incomeMinor + expensesMinor },
    day: counted.length === 0 ? { kind: "outside-settlements" } : {
      kind: "net", netMinor: counted.reduce((sum, r) => sum + (r.direction === "CRDT" ? r.amountMinor : -r.amountMinor), 0),
    },
  };
};

const row = (patch: Partial<NetRow> = {}): NetRow => ({
  amountMinor: 100, currency: "PLN", direction: "DBIT", categoryId: "invented-a",
  categoryIsOwnTransfer: false, excludedFromTotals: false, ...patch,
});

describe("month/net.ts refactor regression", () => {
  it("keeps first-seen category order, uncategorised counts and a zero net, and separates totals from the day's signed net", () => {
    const rows = [
      row({ categoryId: null, amountMinor: 30 }),
      row({ categoryId: "invented-a", amountMinor: 500 }),
      row({ categoryId: "invented-b", amountMinor: 700, direction: "CRDT" }),
      row({ categoryId: "invented-a", amountMinor: 100, direction: "CRDT" }),
      row({ categoryId: null, amountMinor: 30, direction: "CRDT" }),
      row({ categoryId: "invented-own", amountMinor: 10000, categoryIsOwnTransfer: true }),
      row({ categoryId: "invented-a", amountMinor: 10000, excludedFromTotals: true }),
    ];
    expect(netByCategory(rows, "PLN")).toEqual([
      { categoryId: null, netMinor: 0, count: 2 },
      { categoryId: "invented-a", netMinor: -400, count: 2 },
      { categoryId: "invented-b", netMinor: 700, count: 1 },
    ]);
    expect(computeTotals(rows, "PLN")).toEqual({ incomeMinor: 700, expensesMinor: -400, remainderMinor: 300 });
    expect(dayNet(rows, "PLN")).toEqual({ kind: "net", netMinor: 300 });
  });

  it("agrees with an independent oracle across deterministic combinations of signs, categories, exclusions and currency", () => {
    let state = 0x12345678;
    const next = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state;
    };
    for (let caseIndex = 0; caseIndex < 20_000; caseIndex++) {
      const rows = Array.from({ length: next() % 13 }, () => {
        const n = next();
        return row({
          amountMinor: n % 10001,
          direction: next() % 2 === 0 ? "CRDT" : "DBIT",
          categoryId: ([null, "invented-a", "invented-b", "invented-c"] as const)[next() % 4]!,
          categoryIsOwnTransfer: next() % 11 === 0,
          excludedFromTotals: next() % 13 === 0,
          currency: next() % 17 === 0 ? "EUR" : "PLN",
        });
      });
      const expected = oracle(rows);
      expect(netByCategory(rows, "PLN"), `case ${caseIndex} nets`).toEqual(expected.nets);
      expect(computeTotals(rows, "PLN"), `case ${caseIndex} totals`).toEqual(expected.totals);
      expect(dayNet(rows, "PLN"), `case ${caseIndex} day`).toEqual(expected.day);
    }
  });

  it("preserves invalid-input rejection for counted rows but ignores excluded invalid rows", () => {
    for (const amountMinor of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      const invalid = row({ amountMinor });
      expect(() => netByCategory([invalid], "PLN")).toThrow(/amount/i);
      expect(() => computeTotals([invalid], "PLN")).toThrow(/amount/i);
      expect(() => dayNet([invalid], "PLN")).toThrow(/amount/i);
      const excluded = row({ amountMinor, excludedFromTotals: true });
      expect(netByCategory([excluded], "PLN")).toEqual([]);
      expect(computeTotals([excluded], "PLN")).toEqual({ incomeMinor: 0, expensesMinor: 0, remainderMinor: 0 });
      expect(dayNet([excluded], "PLN")).toEqual({ kind: "outside-settlements" });
    }
  });
});
