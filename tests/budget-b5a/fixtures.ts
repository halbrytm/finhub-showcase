import type { ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";
import { budgetMonthView, type MonthFigures, type MonthViewInput } from "../../supabase/functions/_shared/budget/month.ts";
import type { ItemKind, Plan, PlanItem, PlanLine, Side } from "../../supabase/functions/_shared/budget/types.ts";

// All identifiers, dates and amounts below are invented. No loader, DB or bank is involved.
export function row(id: string, categoryId: string | null, amountMinor: number,
  direction: ListRow["direction"] = "DBIT", changes: Partial<ListRow> = {}): ListRow {
  return { id, categoryId, amountMinor, direction, currency: "PLN", accountId: "test-account",
    resolvedDate: "2027-06-15", merchantDisplay: "Invented merchant", descriptionRaw: null,
    categoryIsOwnTransfer: false, excludedFromTotals: false, ...changes };
}

export function line(categoryId: string | null, amountMinor = 1000, refundMinor = 0,
  overrides: Record<number, { amountMinor: number; refundMinor: number }> = {}): PlanLine {
  return { kind: categoryId === null ? "drobne" : "category", categoryId,
    months: Array.from({ length: 12 }, (_, i) => overrides[i + 1] ?? { amountMinor, refundMinor }) };
}

export function plan(sides: Record<string, Side> = { expense: "wydatki", income: "przychody" },
  changes: Partial<Plan> = {}): Plan {
  return { year: 2027, sides: new Map(Object.entries(sides)),
    categories: Object.keys(sides).map(id => ({ id, active: true })),
    lines: Object.keys(sides).filter(id => sides[id] !== "poza_planem").map(id => line(id)),
    items: [], drobneMembers: [], ...changes };
}

export function item(id: string, kind: ItemKind, suggestion = false): PlanItem {
  return { id, kind, suggestion, categoryId: "expense",
    payments: [{ month: 6, amountMinor: 700 }, { month: 6, amountMinor: 31 }, { month: 7, amountMinor: 999 }],
    refunds: kind === "wydatek" ? [{ month: 6, amountMinor: 90 }, { month: 7, amountMinor: 888 }] : [] };
}

export function figures(input: Partial<MonthViewInput> = {}): MonthFigures {
  const value = budgetMonthView({ plan: plan(), month: 6, rows: [], pins: [], flags: [], ...input }).figures;
  if (value.kind === "mixed-currencies") throw new Error("Expected PLN figures, got mixed-currencies");
  return value;
}
