import { describe, expect, it } from "vitest";

import {
  FREQUENT_CATEGORY_COUNT,
  FREQUENT_WINDOW_DAYS,
  rankFrequentCategories,
  shiftIsoDate,
  type FrequencyCategory,
  type FrequencyTransaction,
} from "../../supabase/functions/_shared/categorise/frequent.ts";

const active = (id: string): FrequencyCategory => ({ id, active: true, isOwnTransfer: false });
const row = (categoryId: string | null, resolvedDate = "2026-04-01"): FrequencyTransaction => ({ categoryId, resolvedDate });

describe("§6.5 Najczęstsze ranking", () => {
  it("uses exactly the inclusive 90-day resolved-date window; neither an older nor future row counts", () => {
    expect(FREQUENT_WINDOW_DAYS).toBe(90);
    const result = rankFrequentCategories({
      today: "2026-04-01",
      categories: [active("edge"), active("outside")],
      transactions: [
        row("outside", "2026-01-01"),
        row("edge", "2026-01-02"),
        row("edge", "2026-04-01"),
        row("outside", "2026-04-02"),
      ],
    });
    expect(result).toEqual({ categories: [{ categoryId: "edge", count: 2, sharePercent: 100 }], categorisedRows: 2 });
  });

  it("ranks at most eight active, used categories by count, without padding; ties preserve caller order", () => {
    expect(FREQUENT_CATEGORY_COUNT).toBe(8);
    const categories = ["tie-b", "tie-a", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "unused"]
      .map(active);
    const transactions = [
      ...Array.from({ length: 7 }, () => row("third")),
      ...Array.from({ length: 6 }, () => row("fourth")),
      ...Array.from({ length: 5 }, () => row("fifth")),
      ...Array.from({ length: 4 }, () => row("sixth")),
      ...Array.from({ length: 3 }, () => row("seventh")),
      ...Array.from({ length: 8 }, () => row("eighth")),
      ...Array.from({ length: 9 }, () => row("ninth")),
      ...Array.from({ length: 10 }, () => row("tenth")),
      row("tie-a"), row("tie-b"),
    ];
    const result = rankFrequentCategories({ today: "2026-04-01", categories, transactions });
    expect(result.categories.map((entry) => entry.categoryId)).toEqual(["tenth", "ninth", "eighth", "third", "fourth", "fifth", "sixth", "seventh"]);
    expect(result.categories).toHaveLength(8);
    expect(rankFrequentCategories({ today: "2026-04-01", categories: [active("one"), active("two"), active("three")],
      transactions: [row("one"), row("two"), row("three")] }).categories).toHaveLength(3);
    expect(rankFrequentCategories({ today: "2026-04-01", categories: [active("only"), active("unused")], transactions: [row("only")] }).categories)
      .toEqual([{ categoryId: "only", count: 1, sharePercent: 100 }]);
  });

  it("never offers inactive or own-transfer categories, but inactive categorised rows remain in the share denominator", () => {
    const result = rankFrequentCategories({
      today: "2026-04-01",
      categories: [active("one"), active("three"), { id: "inactive", active: false, isOwnTransfer: false }, { id: "own", active: true, isOwnTransfer: true }],
      transactions: [
        row("one"),
        row("three"), row("three"), row("three"),
        row("inactive"), row("inactive"), row("inactive"), row("inactive"),
        row("own"), row("own"), row(null),
      ],
    });
    expect(result).toEqual({
      categories: [
        { categoryId: "three", count: 3, sharePercent: 38 },
        { categoryId: "one", count: 1, sharePercent: 13 },
      ],
      categorisedRows: 8,
    });
  });

  it("counts excluded-from-totals rows here: that switch excludes totals, day nets and list counts, not the frequency window", () => {
    const excluded: FrequencyTransaction & { excludedFromTotals: boolean } = { ...row("one"), excludedFromTotals: true };
    const result = rankFrequentCategories({ today: "2026-04-01", categories: [active("one"), active("two")], transactions: [excluded, row("two")] });
    expect(result.categorisedRows).toBe(2);
    expect(result.categories).toEqual([
      { categoryId: "one", count: 1, sharePercent: 50 },
      { categoryId: "two", count: 1, sharePercent: 50 },
    ]);
  });

  it("returns an empty grid and zero denominator when no categorised eligible row exists", () => {
    expect(rankFrequentCategories({ today: "2026-04-01", categories: [active("unused")], transactions: [row(null), row("unused", "2025-01-01")] }))
      .toEqual({ categories: [], categorisedRows: 0 });
  });
});

describe("calendar-day shifting for the 90-day window", () => {
  it("crosses month ends, leap day and the March DST weekend in whole dates", () => {
    expect(shiftIsoDate("2026-04-01", -1)).toBe("2026-03-31");
    expect(shiftIsoDate("2024-02-28", 1)).toBe("2024-02-29");
    expect(shiftIsoDate("2024-02-29", 1)).toBe("2024-03-01");
    expect(shiftIsoDate("2026-03-28", 1)).toBe("2026-03-29");
    expect(shiftIsoDate("2026-03-29", 1)).toBe("2026-03-30");
    expect(shiftIsoDate("2026-03-30", -1)).toBe("2026-03-29");
  });

  it("rejects a syntactically or calendrically invalid day", () => {
    expect(() => shiftIsoDate("2026-02-29", 1)).toThrow();
    expect(() => shiftIsoDate("2026-2-01", 1)).toThrow();
  });
});
