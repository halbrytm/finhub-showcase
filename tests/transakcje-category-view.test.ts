import { describe, expect, it } from "vitest";
import { groupByCategory } from "../supabase/functions/_shared/transactions/group.ts";
import { transactionCount } from "../supabase/functions/_shared/plural.ts";
import { applyFilters, NO_FILTERS, type ListRow } from "../supabase/functions/_shared/transactions/filter.ts";
import { pageAfter } from "../supabase/functions/_shared/transactions/keyset.ts";

// Entirely invented rows. Expectations come from AC9, AC15, AC16 and §§4.3, 6.5–6.6.
const names: Record<string, string> = {
  alpha: "Alfa", zeta: "Żywność", bravo: "Brama", zero: "Zero",
  transfer: "Przelew własny", mixed: "Mieszana",
};
const row = (id: string, patch: Partial<ListRow> = {}): ListRow => ({
  id, accountId: "invented-account", resolvedDate: "2026-04-15",
  amountMinor: 1000, currency: "PLN", direction: "DBIT", categoryId: "alpha",
  categoryIsOwnTransfer: false, excludedFromTotals: false,
  merchantDisplay: id, descriptionRaw: null, ...patch,
});
const groups = (rows: ListRow[]) => groupByCategory(rows, "PLN", id => names[id]);

describe("AC15 by-category view", () => {
  it("puts uncategorised first, then descending absolute net; a zero net remains a numeric net", () => {
    const result = groups([
      row("positive", { categoryId: "alpha", direction: "CRDT", amountMinor: 5000 }),
      row("negative", { categoryId: "bravo", amountMinor: 6000 }),
      row("zero-debit", { categoryId: "zero", amountMinor: 900 }),
      row("zero-credit", { categoryId: "zero", direction: "CRDT", amountMinor: 900 }),
      row("uncategorised", { categoryId: null, amountMinor: 300 }),
    ]);
    expect(result.map(g => g.name)).toEqual(["Bez kategorii", "Brama", "Alfa", "Zero"]);
    expect(result.map(g => g.net)).toEqual([
      { kind: "net", netMinor: -300 }, { kind: "net", netMinor: -6000 },
      { kind: "net", netMinor: 5000 }, { kind: "net", netMinor: 0 },
    ]);
    expect(result.map(g => g.count)).toEqual([1, 1, 1, 2]);
  });

  it("ranks equal absolute nets ahead of a lower magnitude regardless of sign", () => {
    const result = groups([
      row("z", { categoryId: "zeta", direction: "CRDT", amountMinor: 5000 }),
      row("a", { categoryId: "alpha", amountMinor: 5000 }),
      row("b", { categoryId: "bravo", amountMinor: 4000 }),
    ]);
    expect(new Set(result.slice(0, 2).map(g => g.name))).toEqual(new Set(["Alfa", "Żywność"]));
    expect(result[2]?.name).toBe("Brama");
  });

  it("keeps every filtered row, without a page boundary at 50, and has list parity", () => {
    const rows = Array.from({ length: 113 }, (_, i) => row(`invented-${i}`, {
      categoryId: i % 2 ? "alpha" : "bravo", amountMinor: 100,
    }));
    rows.push(row("elsewhere", { merchantDisplay: "Other" }));
    const listed = applyFilters(rows, { ...NO_FILTERS, query: "invented-" });
    const grouped = groups(listed).flatMap(g => g.rows.map(r => r.id));
    expect(grouped).toHaveLength(113);
    expect(new Set(grouped)).toEqual(new Set(listed.map(r => r.id)));
    expect(pageAfter(listed, null).rows).toHaveLength(50);
  });

  it("uses Polish 1 / 2–4 / 5+ forms, including teens and 22", () => {
    expect([0, 1, 2, 4, 5, 12, 13, 14, 21, 22, 23, 24, 25, 112].map(transactionCount))
      .toEqual(["0 transakcji", "1 transakcja", "2 transakcje", "4 transakcje",
        "5 transakcji", "12 transakcji", "13 transakcji", "14 transakcji",
        "21 transakcji", "22 transakcje", "23 transakcje", "24 transakcje",
        "25 transakcji", "112 transakcji"]);
  });

  it("excludes own transfers and switched-out rows from nets, but lists them", () => {
    const result = groups([
      row("paid", { amountMinor: 5000 }),
      row("ignored", { amountMinor: 9000, excludedFromTotals: true }),
      row("own", { categoryId: "transfer", categoryIsOwnTransfer: true, amountMinor: 20000 }),
    ]);
    expect(result.find(g => g.name === "Alfa")).toMatchObject({
      net: { kind: "net", netMinor: -5000 }, count: 1,
    });
    expect(result.find(g => g.name === "Alfa")?.rows.map(r => r.id)).toEqual(["paid", "ignored"]);
    expect(result.find(g => g.name === "Przelew własny")).toMatchObject({
      net: { kind: "outside-settlements" }, count: 0,
    });
  });

  it("leaves a mixed-currency group without a fabricated PLN net", () => {
    const result = groups([
      row("zloty", { categoryId: "alpha", amountMinor: 1000 }),
      row("euro", { categoryId: "mixed", currency: "EUR", amountMinor: 5000 }),
    ]);
    expect(result.find(g => g.name === "Mieszana")?.net).toEqual({ kind: "mixed-currencies" });
  });

  it("puts every uncategorised row in the one Bez kategorii pseudo-category, even if excluded", () => {
    const result = groups([
      row("normal", { categoryId: null }),
      row("switched-out", { categoryId: null, excludedFromTotals: true }),
    ]);
    expect(result.map(g => g.name)).toEqual(["Bez kategorii"]);
    expect(result[0]?.rows.map(r => r.id)).toEqual(["normal", "switched-out"]);
    expect(result[0]?.net).toEqual({ kind: "net", netMinor: -1000 });
    expect(result[0]?.count).toBe(1); // §6.5 excludes it from list counts, not from its group.
  });

  it("keeps an excluded-only uncategorised group, but gives its header a zero count", () => {
    const result = groups([
      row("ignored-1", { categoryId: null, excludedFromTotals: true }),
      row("ignored-2", { categoryId: null, excludedFromTotals: true }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      kind: "uncategorised", name: "Bez kategorii", count: 0,
      net: { kind: "outside-settlements" },
    });
    expect(new Set(result[0]?.rows.map(r => r.id))).toEqual(new Set(["ignored-1", "ignored-2"]));
  });

  it("keeps the real loader's date-and-id order within a category, matching the day list", () => {
    // The loader orders by resolved date desc, id desc. This is its shape, not insertion order.
    const loaded = [
      row("ffff", { resolvedDate: "2026-04-17" }),
      row("bbbb", { resolvedDate: "2026-04-17", excludedFromTotals: true }),
      row("aaaa", { resolvedDate: "2026-04-17" }),
      row("zzzz", { resolvedDate: "2026-04-16" }),
    ];
    const chronological = pageAfter(loaded, null).rows.map(r => r.id);
    const category = groups(loaded)[0]?.rows.map(r => r.id);
    expect(category).toEqual(["ffff", "bbbb", "aaaa", "zzzz"]);
    expect(category).toEqual(chronological);
    expect(groups(loaded)[0]?.rows.map(r => r.id)).toEqual(category);
  });
});
