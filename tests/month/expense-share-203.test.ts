import { describe, expect, it } from "vitest";
import { computeMonthSummary, shownExpenseCount, type MonthRow, type MonthSummary } from "../../supabase/functions/_shared/month/summary.ts";
import type { ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";
import { buildMiesiac } from "../../src/lib/miesiac/view.ts";

// #203, written by /cto from the rule's own words (owner and /pm-cpo, 2026-10-29): "Gdzie idą pieniądze" names the
// categories, largest first, until their running share of Wydatki reaches 80% (the crossing one included); then
// "Pozostałe kategorie (k)" when k ≥ 2, else that one category as a line. Every amount and name is invented.

const ids = "abcdefghijklmnop".split("");
const row = (categoryId: string | null, amountMinor: number): MonthRow => ({
  categoryId, amountMinor, direction: "DBIT", currency: "PLN", categoryIsOwnTransfer: false,
  excludedFromTotals: false, colorGroup: categoryId === null ? null : "dom",
});
const spend = (amounts: number[]) => amounts.map((amount, i) => row(ids[i]!, amount));
const summary = (rows: MonthRow[]): MonthSummary => {
  const result = computeMonthSummary({ rows, previousRows: [], currency: "PLN", categoryName: id => `Invented ${id}` });
  if (result.kind) throw new Error("Unexpected mixed currencies");
  return result;
};
const shape = (s: MonthSummary) => ({ lines: s.expenses.lines.map(l => l.categoryId), rest: s.expenses.rest?.categoryCount ?? null });

describe("#203: the categories that make up 80% of the month's spending", () => {
  it("50/20/15/10/5 → three lines plus Pozostałe (2)", () => {
    expect(shape(summary(spend([5000, 2000, 1500, 1000, 500])))).toEqual({ lines: ["a", "b", "c"], rest: 2 });
  });

  it("85/10/5 → one line plus Pozostałe (2): no minimum", () => {
    expect(shape(summary(spend([8500, 1000, 500])))).toEqual({ lines: ["a"], rest: 2 });
  });

  it("50/31/19 → the one category left over is a normal line, no Pozostałe (1)", () => {
    expect(shape(summary(spend([5000, 3100, 1900])))).toEqual({ lines: ["a", "b", "c"], rest: null });
  });

  it("exactly 80% cumulative stops the list there", () => {
    expect(shape(summary(spend([6000, 2000, 1000, 1000])))).toEqual({ lines: ["a", "b"], rest: 2 });
    expect(shape(summary(spend([8000, 1000, 1000])))).toEqual({ lines: ["a"], rest: 2 });
  });

  it("is exact in grosze: 79.9% does not reach 80%, the next category is taken whole", () => {
    expect(shape(summary(spend([7990, 670, 670, 670])))).toEqual({ lines: ["a", "b"], rest: 2 });
    expect(shape(summary(spend([7999, 1001, 500, 500])))).toEqual({ lines: ["a", "b"], rest: 2 });
  });

  it("the crossing category is included whole: eleven at 77%, the twelfth crosses to 84% → twelve lines, no cap", () => {
    const amounts = [...Array(12).fill(700), 400, 400, 400, 400];
    expect(shape(summary(spend(amounts)))).toEqual({ lines: ids.slice(0, 12), rest: 4 });
  });

  it("the uncategorised line counts as a category", () => {
    expect(shape(summary([row(null, 5000), row("a", 3000), row("b", 1000), row("c", 1000)])))
      .toEqual({ lines: [null, "a"], rest: 2 });
  });

  it("lines plus the rest always add up to Wydatki", () => {
    for (const amounts of [[5000, 2000, 1500, 1000, 500], [8500, 1000, 500], [5000, 3100, 1900], [...Array(12).fill(700), 400, 400, 400, 400], [100]]) {
      const s = summary(spend(amounts));
      const shown = s.expenses.lines.reduce((sum, l) => sum + l.netMinor, 0) + (s.expenses.rest?.netMinor ?? 0);
      expect(shown).toBe(s.expenses.totalMinor);
    }
  });

  it("shownExpenseCount: none for no spending, safe for amounts whose sum times five passes 2^53", () => {
    expect(shownExpenseCount([], 0)).toBe(0);
    const big = Number.MAX_SAFE_INTEGER - 1;
    expect(shownExpenseCount([big / 2, big / 2], big)).toBe(2);
  });
});

describe("#203: the bar reads the lines plus the rest, however many lines there are", () => {
  it("ten lines and a rest: one bar segment per line, the rest as one, weights summing to Wydatki", () => {
    const amounts = Array(12).fill(1000);
    const rows = spend(amounts);
    const data = (rs: MonthRow[]) => ({ rows: rs.map((r, i): ListRow => ({ ...r, id: `invented-${i}`, accountId: "invented",
      resolvedDate: "2025-04-15", merchantDisplay: "Invented", descriptionRaw: null })), pendingIds: [], newIds: [], accounts: [],
      categories: ids.map(id => ({ id, name: `Invented ${id}`, active: true, isOwnTransfer: false, colorGroup: "dom" as const })) });
    const view = buildMiesiac({ month: data(rows), previous: data([]), closed: false, connections: [], manualItems: [], uploadedAccounts: [], gapCount: 0 },
      "2025-04", new Date("2026-10-09T12:00:00Z"));
    if (!view.figures.available) throw new Error("Missing figures");
    const lines = view.figures.expenses.lines;
    expect(lines.map(l => l.key)).toEqual([...ids.slice(0, 10), "rest"]);
    expect(lines.at(-1)?.name).toBe("Pozostałe kategorie (2)");
    expect(lines.reduce((sum, l) => sum + l.weight, 0)).toBe(12000);
  });
});
