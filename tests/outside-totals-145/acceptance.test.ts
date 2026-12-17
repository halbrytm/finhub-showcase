import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { computeTotals, dayNet, isExcludedFromSettlements } from "../../supabase/functions/_shared/month/net.ts";
import { applyFilters, countUncategorised, NO_FILTERS, type ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";
import { planOwnTransferPairs, type PairCandidate } from "../../supabase/functions/_shared/pairs/match.ts";
import { findGaps } from "../../supabase/functions/_shared/pairs/gaps.ts";
import { findLinkCandidates, looksLikeOwnTransfer } from "../../supabase/functions/_shared/pairs/candidates.ts";
import { seedSides } from "../../supabase/functions/_shared/budget/sides.ts";
import { budgetMonthView } from "../../supabase/functions/_shared/budget/month.ts";
import { isLargeSpendExcluded } from "../../supabase/functions/_shared/notify/decide.ts";
import { buildSummary, buildDayNets, buildRows, buildCategoryGroups } from "../../src/lib/transakcje/view.ts";
import { buildMiesiac } from "../../src/lib/miesiac/view.ts";
import { buildLists } from "../../src/lib/home/view.ts";
import type { HomeData } from "../../src/lib/home/data.ts";
import type { MonthData } from "../../src/lib/transakcje/data.ts";
import { categoryFlagsMap, toListRow } from "../../src/lib/transakcje/data.ts";

vi.mock("@/components/category-drawer/provider", () => ({ useCategoryDrawer: () => ({
  apply: (row: unknown) => row, isSelected: () => false, selecting: false,
}) }));
vi.mock("@/components/navigation-provider", () => ({ useNavigate: () => vi.fn() }));
import { TransactionRow } from "../../src/app/(app)/transakcje/transaction-row.tsx";

// Expectations below come from W1–W7. All values and identifiers are invented.
const categories: MonthData["categories"] = [
  { id: "withdrawal", name: "Wypłata gotówki", active: true, isOwnTransfer: false, countsInTotals: false, colorGroup: "neutral" },
  { id: "food", name: "Invented food", active: true, isOwnTransfer: false, countsInTotals: true, colorGroup: "neutral" },
];
function row(changes: Partial<ListRow> = {}): ListRow {
  return { id: "withdrawal-row", accountId: "account-a", resolvedDate: "2026-06-15", amountMinor: 70000,
    currency: "PLN", direction: "DBIT", categoryId: "withdrawal", categoryIsOwnTransfer: false,
    categoryOutsideTotals: true, excludedFromTotals: false, paired: false,
    merchantDisplay: "Invented ATM", descriptionRaw: null, ...changes };
}
function data(rows: ListRow[]): MonthData {
  return { rows, categories, accounts: [], pendingIds: [], newIds: [] };
}
const cash = () => row({ id: "manual-food", accountId: null, amountMinor: 1234, categoryId: "food", categoryOutsideTotals: false });

describe("#145 W1–W5 independent money and presentation checks", () => {
  it("W1 loader mapping: the category property survives as categoryOutsideTotals without becoming own-transfer evidence", () => {
    const listed = toListRow({ id: "mapped", account_id: "account-a", transaction_date_resolved: "2026-06-15",
      amount_minor: 70000, currency: "PLN", direction: "DBIT", category_id: "withdrawal", excluded_from_totals: false,
      description_raw: null, merchant_display: "Invented ATM" }, categoryFlagsMap(categories));
    expect(listed).toMatchObject({ categoryOutsideTotals: true, categoryIsOwnTransfer: false });
    expect(computeTotals([listed], "PLN")).toMatchObject({ expensesMinor: 0 });
  });
  it("W1/W3: debit and credit withdrawals affect no total; actual manual cash spending still counts", () => {
    const rows = [row(), row({ id: "credit", direction: "CRDT", amountMinor: 91000 }), cash()];
    expect(computeTotals(rows, "PLN")).toMatchObject({ expensesMinor: -1234, incomeMinor: 0, remainderMinor: -1234 });
    expect(buildSummary(data(rows), NO_FILTERS)).toMatchObject({ expenses: "−12,34 zł", income: "0,00 zł" });
    expect(buildDayNets(data(rows), NO_FILTERS)["2026-06-15"]).toEqual({ text: "−12,34 zł", outside: false });
    expect(buildCategoryGroups(data(rows), NO_FILTERS).find(g => g.key === "withdrawal")).toMatchObject({ count: "0 transakcji" });
  });

  it("W1: an excluded foreign withdrawal cannot make sums unavailable; an all-withdrawal day is outside spending", () => {
    expect(computeTotals([row({ currency: "EUR" }), cash()], "PLN")).toMatchObject({ expensesMinor: -1234 });
    expect(dayNet([row()], "PLN")).toEqual({ kind: "outside-settlements" });
    expect(computeTotals([], "PLN")).toMatchObject({ expensesMinor: 0, incomeMinor: 0 });
  });

  it.each([false, true])("W4: past month, closed=%s, recomputes all displayed figures without withdrawals", closed => {
    const selected = data([row(), cash()]);
    const previous = data([row({ resolvedDate: "2026-05-15" })]);
    const view = buildMiesiac({ month: selected, previous, closed, connections: [], manualItems: [], uploadedAccounts: [], gapCount: 0 },
      "2026-06", new Date("2026-10-25T12:00:00Z"));
    expect(view.figures).toMatchObject({ available: true, balance: { expenses: "−12,34 zł", remainder: "−12,34 zł" },
      expenses: { total: "12,34 zł" } });
  });

  it("W1/W3: Home day sum excludes the ATM row and retains manually entered cash spending", () => {
    const rows = [row(), cash()];
    const home: HomeData = { now: new Date("2026-06-15T12:00:00Z"), today: "2026-06-15", yesterday: "2026-06-14",
      data: data(rows), recent: rows, earlierNew: [], connections: [], accounts: [], manualItems: [] };
    expect(buildLists(home).today.net).toEqual({ text: "−12,34 zł", outside: false });
    expect(buildLists(home).today.rows).toHaveLength(2);
  });

  it("W2: the rendered withdrawal row explicitly says nie liczy się do sum", () => {
    const shown = buildRows(data([row()]), [row()])[0]!;
    const html = renderToStaticMarkup(createElement(TransactionRow, { row: shown }));
    expect(html).toContain("Wypłata gotówki");
    expect(html).toContain("nie liczy się do sum");
  });

  it("the Własne filter and Bez kategorii count retain their existing meanings", () => {
    const own = row({ id: "own", categoryIsOwnTransfer: true, categoryOutsideTotals: false });
    const unknown = row({ id: "unknown", categoryId: null, categoryOutsideTotals: false });
    const rows = [row(), cash(), own, unknown, { ...unknown, id: "ignored", excludedFromTotals: true }];
    expect(isExcludedFromSettlements(row())).toBe(false);
    expect(applyFilters(rows, { ...NO_FILTERS, ownOnly: true }).map(r => r.id)).toEqual(["own", "ignored"]);
    expect(countUncategorised(rows)).toBe(1);
  });

  it("W5: the seeded outside-plan category changes no budget figure", () => {
    const sides = seedSides(categories).sides;
    expect(sides.get("withdrawal")).toBe("poza_planem");
    const plan = { year: 2026, sides, categories: categories.map(c => ({ id: c.id, active: c.active })),
      lines: [{ kind: "category" as const, categoryId: "food", months: Array.from({ length: 12 }, () => ({ amountMinor: 2000, refundMinor: 0 })) }],
      items: [], drobneMembers: [] };
    const base = { plan, month: 6, rows: [cash()], pins: [], flags: [] };
    expect(budgetMonthView({ ...base, rows: [row(), ...base.rows] }).figures).toEqual(budgetMonthView(base).figures);
  });

  it("W5 with split AC18: a food part keeps its budget actual when its withdrawal remainder leaves totals", () => {
    const plan = { year: 2026, sides: seedSides(categories).sides,
      categories: categories.map(c => ({ id: c.id, active: c.active })),
      lines: [{ kind: "category" as const, categoryId: "food", months: Array.from({ length: 12 }, () => ({ amountMinor: 2000, refundMinor: 0 })) }],
      items: [], drobneMembers: [] };
    const split = row({ amountMinor: 10000, extraParts: [{ categoryId: "food", amountMinor: 2000 }] });
    const args = { plan, month: 6, pins: [], flags: [] };
    const before = budgetMonthView({ ...args, rows: [{ ...split, categoryOutsideTotals: false }, cash()] }).figures;
    expect(before).toMatchObject({ actualExpensesMinor: 3234, plannedExpensesMinor: 2000 });
    expect(budgetMonthView({ ...args, rows: [split, cash()] }).figures).toEqual(before);
  });

  it("push exclusion accepts the same category flag carried by a list row", () => {
    const spend = { ...row(), categoryOutsideTotals: true, status: "BOOK" as const, merchant: "Invented ATM", counterpartyNumber: null };
    expect(isLargeSpendExcluded(spend, [])).toBe(true);
  });
});

const accounts = [
  { id: "account-a", ownNumber: "11111111111111111111111111", coverage: { from: "2026-01-01", to: "2026-12-31" } },
  { id: "account-b", ownNumber: "22222222222222222222222222", coverage: { from: "2026-01-01", to: "2026-12-31" } },
];
function candidate(changes: Partial<PairCandidate> = {}): PairCandidate & { categoryOutsideTotals: boolean } {
  return { id: "withdrawal-row", accountId: "account-a", status: "BOOK", direction: "DBIT", amountMinor: 70000,
    currency: "PLN", resolvedDate: "2026-06-15", categoryId: "withdrawal", counterpartyNumber: accounts[1]!.ownNumber,
    paired: false, brokenByMember: false, categoryOutsideTotals: true, ...changes };
}
describe("#145 W6/W7: a withdrawal carrying a household counterparty number", () => {
  it("W6: cannot be automatically paired through number evidence", () => {
    const other = candidate({ id: "credit", accountId: "account-b", direction: "CRDT", counterpartyNumber: null, categoryId: "food" });
    other.categoryOutsideTotals = false;
    expect(planOwnTransferPairs({ candidates: [candidate(), other], accounts, ownTransferCategoryIds: new Set(), windowDays: 4 })).toEqual([]);
  });
  it("W6: cannot be manual pair candidate or pair evidence", () => {
    const other = candidate({ id: "credit", accountId: "account-b", direction: "CRDT", counterpartyNumber: null });
    expect(findLinkCandidates({ row: candidate(), others: [other], windowDays: 4 })).toEqual([]);
  });
  it("W6: the household number cannot classify this category as an own transfer", () => {
    expect(looksLikeOwnTransfer({ row: candidate(), accounts, ownTransferCategoryIds: new Set() })).toBe(false);
  });
  it("W7: it never becomes a missing-side gap after the other account covers the window", () => {
    expect(findGaps({ candidates: [candidate()], accounts, windowDays: 4 })).toEqual([]);
  });
});
