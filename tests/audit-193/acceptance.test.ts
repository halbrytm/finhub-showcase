import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";
import { categoryRowText } from "../../supabase/functions/_shared/categories/kategorie.ts";
import { overwriteWarning } from "../../supabase/functions/_shared/categorise/bulk.ts";
import { withMerchantOthers } from "../../supabase/functions/_shared/categorise/others.ts";
import { buildRows } from "../../src/lib/transakcje/view.ts";
import { categoryFlagsMap, toListRow, type MonthData } from "../../src/lib/transakcje/data.ts";
import { describeOutcome } from "../../src/app/(app)/wiecej/polaczenia/outcome.ts";
import { clearedOneOffs, oneOffClearedNote, type BulkBudgetData, type BulkRowState } from "../../src/lib/budget/bulk-preview.ts";
import { shortMagnitude, type PickerItem } from "../../src/lib/budget/pin-outcome.ts";
import { ItemList } from "../../src/components/category-drawer/item-list.tsx";
import { MonthSheet } from "../../src/components/budget-item/month-sheet.tsx";
import { buildChecklist } from "@/lib/miesiac/view";

// #193 (audit F8, F15, F16, F17, F25, F26, F29, F14), light tier: /cto's tests, written from the report's recommended
// answers as /pm-cpo decided them (product log 2026-10-29) and the brief's criteria. Invented values only.

const MARKER = "nie liczy się do sum";
const categories: MonthData["categories"] = [
  { id: "food", name: "Invented food", active: true, isOwnTransfer: false, countsInTotals: true, colorGroup: "neutral" },
];
const flags = categoryFlagsMap(categories);
function load(id: string, excluded: boolean, parts: { category_id: string; amount_minor: number }[] = []): ListRow {
  return toListRow({
    id, account_id: "account-a", transaction_date_resolved: "2026-06-15", amount_minor: 10000, currency: "PLN",
    direction: "DBIT", category_id: "food", excluded_from_totals: excluded, description_raw: null,
    merchant_display: `Invented ${id}`, transaction_split_parts: parts,
  }, flags);
}
const data = (rows: ListRow[]): MonthData => ({ rows, categories, accounts: [], pendingIds: [], newIds: [] });
// The row component draws „· nie liczy się do sum” exactly when `outsideTotals` is set (#145 W2, its own tests).
const views = (rows: ListRow[]) => buildRows(data(rows), rows);

describe("A1 (F8): a row switched to „Ignoruj w rozliczeniach” says so in lists", () => {
  it("an ignored row carries the marker, a counted one does not", () => {
    const [ignored, counted] = views([load("ignored", true), load("counted", false)]);
    expect(ignored!.outsideTotals).toBe(true);
    expect(counted!.outsideTotals ?? false).toBe(false);
  });
});

describe("A3 (F15): Kategorie uses one phrase for every category outside totals", () => {
  const base = { active: true, monthCount: 3, yearCount: 9 };
  it("own transfer and a category that counts in no total read „nie liczy się do sum”", () => {
    expect(categoryRowText({ ...base, isOwnTransfer: true }, "2026-10", 2026)).toBe(MARKER);
    expect(categoryRowText({ ...base, isOwnTransfer: false, countsInTotals: false }, "2026-10", 2026)).toBe(MARKER);
  });
  it("a counting category keeps its count", () => {
    expect(categoryRowText({ ...base, isOwnTransfer: false, countsInTotals: true }, "2026-10", 2026)).toBe("3 transakcje w październiku");
  });
});

describe("A4 (F16): the three counts inflect", () => {
  it("remember toast: inna / inne / innych", () => {
    const toast = (count: number) => withMerchantOthers("Zapisano", [{ merchant: "Sklep", count }]);
    expect(toast(1)).toBe("Zapisano · Też 1 inna od Sklep");
    expect(toast(2)).toBe("Zapisano · Też 2 inne od Sklep");
    expect(toast(5)).toBe("Zapisano · Też 5 innych od Sklep");
    expect(toast(12)).toBe("Zapisano · Też 12 innych od Sklep");
    expect(toast(22)).toBe("Zapisano · Też 22 inne od Sklep");
  });
  it("Sosna upload: nową / nowe / nowych · była / były / było", () => {
    const body = (rowsAdded: number, rowsPresent: number) => describeOutcome({
      kind: "added", accountName: "Sosna Fikcyjna", rowsAdded, rowsPresent, balanceMinor: 100, balanceAsOf: "2026-04-10",
    } as never).body;
    expect(body(1, 1)).toContain("Dodano 1 nową · 1 już była ·");
    expect(body(2, 3)).toContain("Dodano 2 nowe · 3 już były ·");
    expect(body(5, 0)).toContain("Dodano 5 nowych · 0 już było ·");
  });
  it("bulk overwrite: ma / mają / ma", () => {
    expect(overwriteWarning(1, 3)).toBe("1 z 3 ma już kategorię — zostaną nadpisane wybraną.");
    expect(overwriteWarning(2, 3)).toBe("2 z 3 mają już kategorię — zostaną nadpisane wybraną.");
    expect(overwriteWarning(5, 7)).toBe("5 z 7 ma już kategorię — zostaną nadpisane wybraną.");
    expect(overwriteWarning(22, 30)).toBe("22 z 30 mają już kategorię — zostaną nadpisane wybraną.");
  });
});

describe("A5 (F17): the bulk pin says how many lose their one-off flag", () => {
  const item: PickerItem = { id: "item", name: "Invented item", kind: "wydatek", categoryId: "food", categoryName: "Invented food",
    planYear: 2026, suggestion: false, status: null, meta: "", refundOnly: false };
  const row = (id: string, over: Partial<BulkRowState> = {}): BulkRowState => ({ id, amountMinor: 100, direction: "DBIT",
    currency: "PLN", split: false, categoryId: "food", outside: false, year: 2026, pinnedItemId: null, flagged: false, ...over });
  const bulk = (rows: BulkRowState[]): BulkBudgetData => ({ rows, sides: { "2026": { food: "wydatki" } }, items: [item] } as never);
  it("counts flagged rows the pin writes, not skipped ones, and only once an item is chosen", () => {
    const d = bulk([row("a", { flagged: true }), row("b", { flagged: true }), row("c"), row("d", { flagged: true, split: true })]);
    expect(clearedOneOffs(d, item)).toBe(2);
    expect(clearedOneOffs(d, null)).toBe(0);
  });
  it("the line appears from one, with the same verb", () => {
    expect(oneOffClearedNote(0)).toBeNull();
    expect(oneOffClearedNote(1)).toBe("1 straci oznaczenie Jednorazowy");
    expect(oneOffClearedNote(5)).toBe("5 straci oznaczenie Jednorazowy");
  });
});

describe("B3 (F25): a year with no plan says so", () => {
  const list = (hasPlan: boolean) => renderToStaticMarkup(createElement(ItemList, {
    items: [], years: new Set([2027]), categories: new Set<string>(), query: "", onQuery: () => {}, chosenId: null,
    onChoose: () => {}, hasPlan, year: 2027,
  } as never));
  it("„Na {Y} nie ma planu” without a plan, „Brak pozycji w planie {Y}” with one", () => {
    expect(list(false)).toContain("Na 2027 nie ma planu");
    expect(list(false)).not.toContain("Brak pozycji");
    expect(list(true)).toContain("Brak pozycji w planie");
  });
});

describe("B4 (F26): the picker shows whole złoty, as the item screen does", () => {
  it("grosze are rounded away, half up", () => {
    const plain = (minor: number) => shortMagnitude(minor).replace(/\s/g, " ");
    expect(plain(104050)).toBe("1 041");
    expect(plain(104049)).toBe("1 040");
    expect(plain(104000)).toBe("1 040");
  });
});

describe("B6 (F29): next year's refund chip names the plan it counts in", () => {
  it("„następny rok · liczy się w planie {Y+1}”, never „poza planem”", () => {
    const html = renderToStaticMarkup(createElement(MonthSheet, {
      title: "Miesiąc zwrotu", planYear: 2026, withNextYear: true, selected: null, onPick: () => {}, onClose: () => {},
    }));
    expect(html).toContain("następny rok · liczy się w planie 2027");
    expect(html).not.toContain("poza planem");
  });
});

describe("B2 (F14): the Sosna checklist item links to its card", () => {
  it("an open upload item links to /wiecej/polaczenia#sosna", () => {
    const items = buildChecklist({ connections: [], uncategorisedCount: 0, pendingHoldCount: 0, manualItems: [], month: "2026-09",
      now: new Date("2026-10-04T10:00:00Z"), uploadedAccounts: [{ name: "Sosna A", dataThrough: "2026-09-03" }] } as never)
      .filter((entry) => entry.key === "upload-data");
    expect(items).toHaveLength(1);
    expect(items[0]!.href).toBe("/wiecej/polaczenia#sosna");
  });
});
