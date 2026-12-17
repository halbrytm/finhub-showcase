import { itemView, type ItemInput, type YearItem } from "../../supabase/functions/_shared/budget/items.ts";
import type { Pin, PlanItem } from "../../supabase/functions/_shared/budget/types.ts";
import type { ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";

// Invented fixtures only. Today is explicit: these tests never read a clock or database.
export function entry(changes: Partial<PlanItem> = {}, planYear = 2027): YearItem {
  return {
    planYear,
    item: {
      id: "item", kind: "wydatek", categoryId: "item-category", suggestion: false,
      payments: [{ month: 6, amountMinor: 1000 }], refunds: [], ...changes,
    },
  };
}

export function row(id: string, amountMinor: number, direction: ListRow["direction"] = "DBIT",
  changes: Partial<ListRow> = {}): ListRow {
  return {
    id, amountMinor, direction, currency: "PLN", categoryId: "piece-category",
    categoryIsOwnTransfer: false, excludedFromTotals: false, accountId: "invented-account",
    resolvedDate: "2027-06-15", merchantDisplay: "Invented shop", descriptionRaw: null,
    ...changes,
  };
}

export function pin(transactionId: string, itemId = "item", part: string | null = null,
  itemKind: Pin["itemKind"] = "wydatek"): Pin {
  return { transactionId, itemId, part, itemKind };
}

export function input(changes: Partial<ItemInput> = {}): ItemInput {
  return { rows: [], pins: [], today: "2027-06-01", ...changes };
}

export function view(item = entry(), changes: Partial<ItemInput> = {}) {
  const result = itemView(item, input(changes));
  if (result === null) throw new Error("Fixture expected a non-suggestion item");
  return result;
}

export function freezeDeep<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeDeep(child);
  }
  return value;
}
