import { describe, expect, it } from "vitest";
import { NO_FILTERS } from "../../supabase/functions/_shared/transactions/filter.ts";
import { withSplit } from "../../src/lib/transakcje/split-view.ts";
import { buildMonthPage } from "../../src/lib/transakcje/view.ts";
import type { MonthData } from "../../src/lib/transakcje/data.ts";

// #176 (code review T5), written by /cto from S1–S2 of `.ai/review/split-filter-176-impl.md`: under a filter of two
// or more categories, a split row matched by several parts shows their sum before and after the client recomputes
// its amount; matched by one part it shows that part; listed under none, the whole. Every value is invented.
const data = (): MonthData => ({
  rows: [{ id: "t", accountId: null, amountMinor: 24850, currency: "PLN", direction: "DBIT", resolvedDate: "2026-10-04",
    merchantDisplay: "Invented basket", descriptionRaw: null, categoryId: "food", categoryIsOwnTransfer: false,
    excludedFromTotals: false, extraParts: [{ categoryId: "gift", amountMinor: 6000 }, { categoryId: "health", amountMinor: 3000 }] }],
  pendingIds: [], newIds: [], accounts: [], categories: ["food", "gift", "health"].map((id) => ({
    id, name: `Invented ${id}`, active: true, isOwnTransfer: false, countsInTotals: true, colorGroup: "neutral" as const })),
});
const page = (categories: string[]) =>
  buildMonthPage(data(), { ...NO_FILTERS, categories }, { kind: "opening" }, "chronologicznie").rows;

describe("#176 a split row under a multi-category filter", () => {
  it("two matched parts: the sum, and the same after withSplit recomputes it from the row's split", () => {
    const [row] = page(["gift", "health"]);
    expect(row!.amount).toBe("−90,00 zł");
    expect(withSplit(row!, row!.split).amount).toBe("−90,00 zł");
  });
  it("three matched parts: the whole sum of them", () => {
    const [row] = page(["food", "gift", "health"]);
    expect(withSplit(row!, row!.split).amount).toBe(row!.amount);
    expect(row!.amount).toBe("−248,50 zł");
  });
  it("one matched part: that part, as before (AC19)", () => {
    const [row] = page(["gift"]);
    expect(row!.amount).toBe("−60,00 zł");
    expect(withSplit(row!, row!.split).amount).toBe("−60,00 zł");
    expect(row!.matchedUnder).toBeUndefined();
  });
  it("no category filter: the whole", () => {
    const [row] = page([]);
    expect(withSplit(row!, row!.split).amount).toBe("−248,50 zł");
  });
});
