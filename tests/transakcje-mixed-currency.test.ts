import { describe, expect, it } from "vitest";
import { computeTotals, dayNet, netByCategory, type NetRow } from "../supabase/functions/_shared/month/net.ts";

// Invented rows only. These assertions follow AC9, AC13, AC14 and §6.5: a
// currency without a conversion rule cannot silently contribute to a PLN sum.
const row = (patch: Partial<NetRow> = {}): NetRow => ({
  amountMinor: 1000,
  currency: "PLN",
  direction: "DBIT",
  categoryId: "invented-shopping",
  categoryIsOwnTransfer: false,
  excludedFromTotals: false,
  ...patch,
});

describe("Transakcje foreign-currency figures", () => {
  it("does not add or silently discard a counted EUR amount in a PLN total or day net", () => {
    const rows = [
      row({ amountMinor: 1000 }),
      row({ amountMinor: 1234, currency: "EUR", direction: "CRDT" }),
    ];
    expect(computeTotals(rows, "PLN")).toEqual({ kind: "mixed-currencies" });
    expect(netByCategory(rows, "PLN")).toEqual({ kind: "mixed-currencies" });
    expect(dayNet(rows, "PLN")).toEqual({ kind: "mixed-currencies" });
    // No implicit currency rule even when there is just one counted foreign row.
    expect(computeTotals([rows[1]!], "PLN")).toEqual({ kind: "mixed-currencies" });
    expect(dayNet([rows[1]!], "PLN")).toEqual({ kind: "mixed-currencies" });
  });

  it("ignores foreign own transfers and manually excluded rows for figures", () => {
    const counted = row({ amountMinor: 2700 });
    const own = row({ amountMinor: 50000, currency: "EUR", categoryIsOwnTransfer: true });
    const ignored = row({ amountMinor: 70000, currency: "EUR", excludedFromTotals: true });
    expect(computeTotals([counted, own, ignored], "PLN")).toEqual({
      incomeMinor: 0, expensesMinor: -2700, remainderMinor: -2700,
    });
    expect(dayNet([counted, own, ignored], "PLN")).toEqual({ kind: "net", netMinor: -2700 });
    expect(dayNet([own, ignored], "PLN")).toEqual({ kind: "outside-settlements" });
  });

  it("keeps a PLN-only day's net although another day makes the month mixed", () => {
    const plnDay = [row({ amountMinor: 3000 }), row({ amountMinor: 500, direction: "CRDT" })];
    const foreignDay = [row({ amountMinor: 600, currency: "EUR" })];
    expect(computeTotals([...plnDay, ...foreignDay], "PLN")).toEqual({ kind: "mixed-currencies" });
    expect(dayNet(plnDay, "PLN")).toEqual({ kind: "net", netMinor: -2500 });
    expect(dayNet(foreignDay, "PLN")).toEqual({ kind: "mixed-currencies" });
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "throws for a counted invalid amount (%s), even in a mixed-currency input",
    (amountMinor) => {
      const rows = [row({ currency: "EUR" }), row({ amountMinor })];
      expect(() => netByCategory(rows, "PLN")).toThrow(/amount/i);
      expect(() => computeTotals(rows, "PLN")).toThrow(/amount/i);
      expect(() => dayNet(rows, "PLN")).toThrow(/amount/i);
    },
  );
});
