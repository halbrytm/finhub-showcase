import { describe, expect, it } from "vitest";
import { canGoBack, canGoForward, currentMonthKey, monthRange, resolveMonth } from "../supabase/functions/_shared/calendar.ts";
import { applyFilters, countUncategorised, NO_FILTERS, type ListRow } from "../supabase/functions/_shared/transactions/filter.ts";
import { computeTotals, dayNet } from "../supabase/functions/_shared/month/net.ts";
import { formatNet, formatTransactionAmount } from "../supabase/functions/_shared/money.ts";
import { pageAfter } from "../supabase/functions/_shared/transactions/keyset.ts";

const row = (id: string, patch: Partial<ListRow> = {}): ListRow => ({
  id, accountId: "account-a", resolvedDate: "2026-04-30", amountMinor: 10000,
  currency: "PLN", direction: "DBIT", categoryId: "shopping",
  categoryIsOwnTransfer: false, excludedFromTotals: false,
  merchantDisplay: id, descriptionRaw: null, ...patch,
});

describe("Transakcje acceptance rules", () => {
  it("AC8: Warsaw's first minute of a month is current, and both URL and arrows stay in range", () => {
    const now = new Date("2026-09-30T22:30:00Z"); // 00:30 on 1 October in Warsaw
    expect(currentMonthKey(now)).toBe("2026-10");
    expect(canGoForward("2026-10", now)).toBe(false);
    expect(canGoForward("2026-09", now)).toBe(true);
    expect(canGoBack("2026-01")).toBe(false);
    expect(resolveMonth("2025-12", now)).toBe("2026-01");
    expect(resolveMonth("2027-01", now)).toBe("2026-10");
  });

  it("AC9: the resolved-date month is half-open at both ends", () => {
    expect(monthRange("2026-04")).toEqual({ from: "2026-04-01", toExclusive: "2026-05-01" });
  });

  it("AC10: search matches merchant or bank description in either accent direction", () => {
    const rows = [row("merchant", { merchantDisplay: "Łódź", descriptionRaw: "other" }),
      row("description", { merchantDisplay: "Other", descriptionRaw: "lodz branch" }),
      row("miss", { merchantDisplay: "Warszawa", descriptionRaw: "other" })];
    expect(applyFilters(rows, { ...NO_FILTERS, query: "lodz" }).map(r => r.id)).toEqual(["merchant", "description"]);
    expect(applyFilters(rows, { ...NO_FILTERS, query: "ŁÓDŹ" }).map(r => r.id)).toEqual(["merchant", "description"]);
    expect(applyFilters([row("literal", { merchantDisplay: "100%_ 'quote'" }), ...rows],
      { ...NO_FILTERS, query: "%_ '" }).map(r => r.id)).toEqual(["literal"]);
    expect(applyFilters(rows, { ...NO_FILTERS, query: "x".repeat(10000) })).toEqual([]);
  });

  it("AC11: chip counts the whole month's non-excluded uncategorised rows, not the search or account", () => {
    const rows = [row("visible", { categoryId: null }), row("also", { categoryId: null, accountId: "b" }),
      row("ignored", { categoryId: null, excludedFromTotals: true }), row("named")];
    expect(countUncategorised(rows)).toBe(2);
    expect(applyFilters(rows, { ...NO_FILTERS, uncategorised: true }).map(r => r.id)).toEqual(["visible", "also"]);
    expect(countUncategorised(rows)).toBe(2);
    expect(applyFilters(rows, { ...NO_FILTERS, uncategorised: true, query: "visible", accountId: "account-a" }).map(r => r.id)).toEqual(["visible"]);
  });

  it("AC12: Własne includes both reasons for exclusion, but not normal rows", () => {
    const rows = [row("transfer", { categoryIsOwnTransfer: true }), row("ignored", { excludedFromTotals: true }), row("normal")];
    expect(applyFilters(rows, { ...NO_FILTERS, ownOnly: true }).map(r => r.id)).toEqual(["transfer", "ignored"]);
  });

  it("AC13: per-category refund reduces spending; exclusion and empty filters yield signed totals", () => {
    const rows = [row("purchase", { amountMinor: 10000 }), row("refund", { amountMinor: 3000, direction: "CRDT" }),
      row("salary", { categoryId: "salary", amountMinor: 20000, direction: "CRDT" }),
      row("own", { amountMinor: 50000, categoryIsOwnTransfer: true }),
      row("ignored", { amountMinor: 70000, excludedFromTotals: true })];
    expect(computeTotals(rows, "PLN")).toEqual({ incomeMinor: 20000, expensesMinor: -7000, remainderMinor: 13000 });
    expect(computeTotals(applyFilters(rows, { ...NO_FILTERS, query: "no match" }), "PLN"))
      .toEqual({ incomeMinor: 0, expensesMinor: 0, remainderMinor: 0 });
  });

  it("AC14: zero day net differs from a day containing only excluded rows", () => {
    expect(dayNet([row("out", { categoryIsOwnTransfer: true })], "PLN")).toEqual({ kind: "outside-settlements" });
    expect(dayNet([row("debit"), row("credit", { direction: "CRDT" })], "PLN"))
      .toEqual({ kind: "net", netMinor: 0 });
  });

  it("AC16: directions and computed signs use U+2212 and NBSP, at both magnitude boundaries", () => {
    expect(formatTransactionAmount("DBIT", 123456, "PLN")).toBe("−1\u00a0234,56 zł");
    expect(formatTransactionAmount("CRDT", 123456, "PLN")).toBe("+1\u00a0234,56 zł");
    expect(formatNet(-100000000, "PLN")).toBe("−1\u00a0000\u00a0000,00 zł");
    expect(formatNet(99999, "PLN")).toBe("+999,99 zł");
    expect(formatNet(0, "PLN")).toBe("0,00 zł");
  });

  it("AC17: two page turns preserve tied dates and an insertion above the cursor", () => {
    const initial = Array.from({ length: 113 }, (_, n) => row(String(n).padStart(3, "0"), { resolvedDate: "2026-04-17" }));
    const first = pageAfter(initial, null);
    expect(first.rows).toHaveLength(50);
    const inserted = row("999", { resolvedDate: "2026-04-18" });
    const second = pageAfter([...initial, inserted], first.next);
    const third = pageAfter([...initial, inserted], second.next);
    expect(second.rows).toHaveLength(50);
    expect(third.rows).toHaveLength(13);
    const all = [...first.rows, ...second.rows, ...third.rows].map(r => r.id);
    expect(new Set(all).size).toBe(113);
    expect(all).not.toContain("999");
    expect(all).toEqual([...initial].reverse().map(r => r.id));
  });
});
