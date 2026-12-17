import { describe, expect, it } from "vitest";
import {
  computeTotals, dayNet, netByCategory, type NetRow,
} from "../../supabase/functions/_shared/month/net.ts";
import { computeMonthSummary, type MonthRow } from "../../supabase/functions/_shared/month/summary.ts";
import { groupByCategory } from "../../supabase/functions/_shared/transactions/group.ts";
import { applyFilters, countUncategorised, NO_FILTERS, type ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";

const row = (id: string, change: Partial<ListRow> = {}): ListRow => ({
  id, accountId: `invented-${id}`, resolvedDate: "2026-01-10", amountMinor: 1000,
  currency: "PLN", direction: "DBIT", categoryId: null,
  categoryIsOwnTransfer: false, excludedFromTotals: false,
  merchantDisplay: id, descriptionRaw: null, ...change,
});
const totals = (rows: readonly NetRow[]) => computeTotals(rows, "PLN");

describe("Sosna AC28: a pair is outside every total independently of category and switch", () => {
  it.each([
    ["both uncategorised", null, null, false, false],
    ["one ordinary category", "invented-food", null, false, false],
    ["both own-transfer", "invented-own", "invented-own", true, true],
  ] as const)("%s", (_label, debitCategory, creditCategory, debitOwn, creditOwn) => {
    const debit = row("debit", { categoryId: debitCategory, categoryIsOwnTransfer: debitOwn });
    const credit = row("credit", { categoryId: creditCategory, categoryIsOwnTransfer: creditOwn, direction: "CRDT" });
    const control = row("control", { amountMinor: 300, categoryId: "invented-food" });
    const paired = [{ ...debit, paired: true }, { ...credit, paired: true }, control];
    expect(totals(paired)).toEqual(totals([control]));
    expect(dayNet(paired, "PLN")).toEqual(dayNet([control], "PLN"));
    expect(netByCategory(paired, "PLN")).toEqual(netByCategory([control], "PLN"));
    const groups = groupByCategory(paired, "PLN", () => "Invented category");
    expect(groups.flatMap(g => g.rows).map(r => r.id).sort()).toEqual(["control", "credit", "debit"]);
    for (const group of groups) {
      const eligible = group.rows.filter(r => r.id === "control");
      expect(group.count).toBe(eligible.length);
      expect(group.net).toEqual(eligible.length ? { kind: "net", netMinor: -300 } : { kind: "outside-settlements" });
    }
    const monthRows: MonthRow[] = paired.map(r => ({ ...r, colorGroup: null }));
    const controlRows: MonthRow[] = [{ ...control, colorGroup: null }];
    expect(computeMonthSummary({ currency: "PLN", rows: monthRows, previousRows: [], categoryName: () => "Invented category" }))
      .toEqual(computeMonthSummary({ currency: "PLN", rows: controlRows, previousRows: [], categoryName: () => "Invented category" }));
  });

  it("keeps each switch untouched, persists its independent effect after unlink, and handles missing paired", () => {
    const debit = row("debit", { categoryId: "invented-food" });
    const credit = row("credit", { direction: "CRDT", categoryId: "invented-income", excludedFromTotals: true });
    const paired = [{ ...debit, paired: true }, { ...credit, paired: true }];
    expect(paired.map(r => r.excludedFromTotals)).toEqual([false, true]);
    expect(totals(paired)).toEqual({ incomeMinor: 0, expensesMinor: 0, remainderMinor: 0 });
    expect(totals([{ ...paired[0]!, excludedFromTotals: true }, paired[1]!])).toEqual(totals(paired));
    expect(totals([debit, credit])).toEqual(totals([debit]));
    expect(totals([{ ...debit, excludedFromTotals: true }, credit])).toEqual(totals([]));
    expect(totals([row("ordinary")])).toEqual({ incomeMinor: 0, expensesMinor: -1000, remainderMinor: -1000 });
  });

  it("excludes each side in its own month/day and does not let paired foreign currency spoil PLN totals", () => {
    const debit = row("debit", { paired: true, currency: "EUR", resolvedDate: "2026-01-31" });
    const credit = row("credit", { paired: true, direction: "CRDT", resolvedDate: "2026-02-01" });
    expect(totals([debit])).toEqual(totals([]));
    expect(totals([credit])).toEqual(totals([]));
    expect(dayNet([debit], "PLN")).toEqual({ kind: "outside-settlements" });
    expect(dayNet([credit], "PLN")).toEqual({ kind: "outside-settlements" });
  });

  it("keeps paired rows listed but not in money totals; Własne is a filter, not a total", () => {
    const paired = row("paired", { paired: true });
    expect(applyFilters([paired], NO_FILTERS)).toEqual([paired]);
    // /cto, round 2: the "Bez kategorii" filter must list exactly what its chip counts (job 1 AC11), and
    // this file's next test requires the chip to exclude a paired row, so the filter excludes it too.
    expect(applyFilters([paired], { ...NO_FILTERS, uncategorised: true })).toEqual([]);
    expect(applyFilters([paired], { ...NO_FILTERS, ownOnly: true })).toEqual([]);
    expect(totals([paired])).toEqual(totals([]));
  });

  it("excludes a paired uncategorised row from the chip's month-wide count, as from the category group count", () => {
    const paired = row("paired", { paired: true });
    expect(groupByCategory([paired], "PLN", () => "Invented category")[0]?.count).toBe(0);
    expect(countUncategorised([paired])).toBe(0);
  });
});
