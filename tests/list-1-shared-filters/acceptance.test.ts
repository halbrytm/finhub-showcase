import { describe, expect, it } from "vitest";
import {
  applyFilters, CASH_ACCOUNT, foldForSearch, hasComment, isUncategorised,
  NO_FILTERS, type ListFilters, type ListRow,
} from "../../supabase/functions/_shared/transactions/filter.ts";
import { isExcludedFromSettlements } from "../../supabase/functions/_shared/month/net.ts";
import { partIn } from "../../supabase/functions/_shared/transactions/split.ts";
import { sumOfResult } from "../../supabase/functions/_shared/transactions/sums.ts";

// Invented fixtures. Expectations come from transaction-list §4.5/4.7/4.8 and §8,
// job 1 §6.5, and the split spec's strictly positive remainder, not the new code.
const row = (id: string, patch: Partial<ListRow> = {}): ListRow => ({
  id, accountId: "account-a", resolvedDate: "2026-06-12", amountMinor: 10000,
  currency: "PLN", direction: "DBIT", categoryId: "food", categoryIsOwnTransfer: false,
  excludedFromTotals: false, merchantDisplay: "Invented shop", descriptionRaw: null, ...patch,
});
const split = (id = "split", patch: Partial<ListRow> = {}): ListRow => row(id, {
  amountMinor: 15000, categoryId: "food",
  extraParts: [{ categoryId: "health", amountMinor: 3000 }, { categoryId: "gifts", amountMinor: 7000 }],
  ...patch,
}); // remainder food = 5000
const filtered = (rows: readonly ListRow[], patch: Partial<ListFilters> = {}) =>
  applyFilters(rows, { ...NO_FILTERS, ...patch });
const ids = (rows: readonly ListRow[]) => rows.map(r => r.id);

describe("list-1-shared-filters AC13–AC17", () => {
  it("AC13 direction uses DBIT/CRDT, including equal positive and zero amounts", () => {
    const rows = [row("debit"), row("credit", { direction: "CRDT" }),
      row("zero-debit", { amountMinor: 0 }), row("zero-credit", { amountMinor: 0, direction: "CRDT" })];
    expect(ids(filtered(rows, { direction: "debit" }))).toEqual(["debit", "zero-debit"]);
    expect(ids(filtered(rows, { direction: "credit" }))).toEqual(["credit", "zero-credit"]);
    expect(filtered(rows, { direction: "all" })).toEqual(rows);
  });

  it("AC14 unions two accounts without including a third or cash; empty means all", () => {
    const rows = [row("a"), row("b", { accountId: "account-b" }),
      row("c", { accountId: "account-c" }), row("cash", { accountId: null })];
    expect(ids(filtered(rows, { accounts: ["account-a", "account-b"] }))).toEqual(["a", "b"]);
    expect(filtered(rows, { accounts: [] })).toEqual(rows);
    expect(ids(filtered(rows, { accounts: [CASH_ACCOUNT, "account-b"] }))).toEqual(["b", "cash"]);
    expect(ids(filtered(rows, { accounts: [CASH_ACCOUNT] }))).toEqual(["cash"]);
  });

  it.each(["account-a", "account-b", CASH_ACCOUNT, "missing"])(
    "AC14 one-account set equals legacy single account %s", accountId => {
      const rows = [row("a"), row("b", { accountId: "account-b" }), row("cash", { accountId: null })];
      const expected = accountId === "account-a" ? ["a"] : accountId === "account-b" ? ["b"]
        : accountId === CASH_ACCOUNT ? ["cash"] : [];
      expect(ids(filtered(rows, { accountId }))).toEqual(expected);
      expect(filtered(rows, { accounts: [accountId] })).toEqual(filtered(rows, { accountId }));
    },
  );

  it("AC15 lower bound 10000 includes equality in either direction and currency", () => {
    const rows = [row("below", { amountMinor: 9999 }), row("equal"),
      row("credit", { direction: "CRDT" }), row("eur", { amountMinor: 10001, currency: "EUR" })];
    expect(ids(filtered(rows, { fromMinor: 10000 }))).toEqual(["equal", "credit", "eur"]);
  });

  it("AC15 upper and lower ends are inclusive; one-sided bounds and zero work", () => {
    const rows = [row("zero", { amountMinor: 0 }), row("one", { amountMinor: 1 }),
      row("lower"), row("upper", { amountMinor: 12000 }), row("over", { amountMinor: 12001 })];
    expect(ids(filtered(rows, { fromMinor: 10000, toMinor: 12000 }))).toEqual(["lower", "upper"]);
    expect(ids(filtered(rows, { toMinor: 0 }))).toEqual(["zero"]);
    expect(filtered(rows, { fromMinor: 0 })).toEqual(rows);
    expect(ids(filtered(rows, { fromMinor: 10000, toMinor: 10000 }))).toEqual(["lower"]);
    expect(filtered(rows, { fromMinor: 12000, toMinor: 10000 })).toEqual([]);
  });

  it("AC15 split range reads whole 15000, not selected 3000", () => {
    const rows = [split()];
    expect(filtered(rows, { categories: ["health"], fromMinor: 10000 }))
      .toMatchObject([{ id: "split", amountMinor: 3000 }]);
    expect(filtered(rows, { categories: ["health"], toMinor: 10000 })).toEqual([]);
    expect(filtered(rows, { categories: ["health"], fromMinor: 15000, toMinor: 15000 }))
      .toMatchObject([{ id: "split", amountMinor: 3000 }]);
  });

  it("AC16 nonblank comments only: null, missing, empty and whitespace are not comments", () => {
    const rows = [row("missing"), row("null", { comment: null }), row("empty", { comment: "" }),
      row("blank", { comment: " \t\n\u00a0" }), row("text", { comment: "  x  " }), row("tag", { comment: "#" })];
    expect(rows.map(hasComment)).toEqual([false, false, false, false, true, true]);
    expect(ids(filtered(rows, { withComment: true }))).toEqual(["text", "tag"]);
    expect(filtered(rows, { withComment: false })).toEqual(rows);
  });

  it("AC17 keeps today's uncategorised and own rules, not paired-only rows", () => {
    const rows = [row("unknown", { categoryId: null }), row("normal"),
      row("ignored-unknown", { categoryId: null, excludedFromTotals: true }),
      row("transfer", { categoryIsOwnTransfer: true }),
      row("ignored", { excludedFromTotals: true }), row("paired", { paired: true }),
      row("paired-unknown", { categoryId: null, paired: true })];
    expect(ids(rows.filter(isUncategorised))).toEqual(["unknown"]);
    expect(ids(rows.filter(isExcludedFromSettlements))).toEqual(["ignored-unknown", "transfer", "ignored"]);
    expect(ids(filtered(rows, { uncategorised: true }))).toEqual(["unknown"]);
    expect(ids(filtered(rows, { ownOnly: true }))).toEqual(["ignored-unknown", "transfer", "ignored"]);
    expect(filtered(rows, { uncategorised: true, ownOnly: true })).toEqual([]);
  });
});

describe("list-1-shared-filters AC23 split categories and compatibility", () => {
  it("AC23 two categories list each transaction once with selected extra parts only", () => {
    const rows = [split(), row("health", { categoryId: "health", amountMinor: 400 }),
      row("food"), row("none", { categoryId: null })];
    const result = filtered(rows, { categories: ["health", "gifts"] });
    expect(ids(result)).toEqual(["split", "health"]);
    expect(result.map(r => r.amountMinor)).toEqual([10000, 400]);
    expect(result[0]!.matchedParts).toEqual([
      { categoryId: "gifts", amountMinor: 7000 }, { categoryId: "health", amountMinor: 3000 },
    ]);
    expect(result[0]!.split?.wholeAmountMinor).toBe(15000);
    expect(sumOfResult(result, "PLN")).toEqual({ count: 2, net: { kind: "net", netMinor: -10400 } });
  });

  it("AC23 remainder counts only if selected, alone or with extras", () => {
    expect(filtered([split()], { categories: ["food"] })).toMatchObject([{ amountMinor: 5000, categoryId: "food" }]);
    expect(filtered([split()], { categories: ["food", "health"] })).toMatchObject([{
      amountMinor: 8000, matchedParts: [{ categoryId: "food", amountMinor: 5000 }, { categoryId: "health", amountMinor: 3000 }],
    }]);
    expect(filtered([split()], { categories: ["food", "health", "gifts"] })).toMatchObject([{ amountMinor: 15000 }]);
    expect(filtered([split()], { categories: [] })).toEqual([split()]);
    expect(filtered([split()], { categories: ["missing"] })).toEqual([]);
  });

  it("AC23 repeated selections cannot double-count; inactive ids still match stored parts", () => {
    const rows = [split(), row("inactive", { categoryId: "inactive-category" })];
    const selection = ["health", "health", "gifts", "missing", "inactive-category"];
    const result = filtered(rows, { categories: selection });
    expect(ids(result)).toEqual(["split", "inactive"]);
    expect(result.map(r => r.amountMinor)).toEqual([10000, 10000]);
    expect(filtered(rows, { categories: selection, categoryId: "health" })).toEqual(result);
  });

  it.each(["food", "health", "gifts", "missing"])(
    "AC19 precondition: single category %s has the previous partIn result", categoryId => {
      const rows = [split(), row("plain", { categoryId: "health", amountMinor: 123 }), row("none", { categoryId: null })];
      const expectedAmounts: Record<string, number[]> = { food: [5000], health: [3000, 123], gifts: [7000], missing: [] };
      const legacy = filtered(rows, { categoryId });
      expect(legacy.map(r => r.amountMinor)).toEqual(expectedAmounts[categoryId]);
      expect(legacy).toEqual(rows.flatMap(r => partIn(r, categoryId) ?? []));
      expect(filtered(rows, { categories: [categoryId] })).toEqual(legacy);
    },
  );

  it("AC13 + AC23 split parts inherit direction; every filter ANDs before part amounts", () => {
    const good = split("good", { comment: "#chrzciny" });
    const rows = [good, split("credit", { direction: "CRDT", comment: "#chrzciny" }),
      split("account", { accountId: "account-b", comment: "#chrzciny" }),
      split("comment", { comment: null }), split("text", { comment: "unrelated" }),
      split("amount", { amountMinor: 16000, comment: "#chrzciny" }),
      split("category", { categoryId: "other", extraParts: [{ categoryId: "else", amountMinor: 1000 }], comment: "#chrzciny" })];
    const result = filtered(rows, { direction: "debit", accounts: ["account-a"], categories: ["health", "gifts"],
      fromMinor: 10000, toMinor: 15000, withComment: true, query: "#chrzciny" });
    expect(result).toMatchObject([{ id: "good", amountMinor: 10000, direction: "DBIT" }]);
    expect(result).toHaveLength(1);
    const credit = filtered(rows, { direction: "credit", categories: ["health", "gifts"] });
    expect(credit).toMatchObject([{ id: "credit", amountMinor: 10000, direction: "CRDT" }]);
    expect(credit).toHaveLength(1);
    expect(sumOfResult(credit, "PLN").net).toEqual({ kind: "net", netMinor: 10000 });
  });

  it("invalid zero remainder is refused, not silently totalled (split spec §4)", () => {
    const invalid = split("zero-remainder", { amountMinor: 10000 });
    expect(() => filtered([invalid], { categories: ["food", "health"] })).toThrow();
  });

  it("pure: deeply frozen rows and selections remain untouched", () => {
    const source = split();
    source.extraParts?.forEach(Object.freeze);
    Object.freeze(source.extraParts);
    Object.freeze(source);
    const rows = Object.freeze([source]);
    const categories = Object.freeze(["health", "gifts", "health"]);
    const result = filtered(rows, { categories });
    expect(result[0]!.amountMinor).toBe(10000);
    expect(source.amountMinor).toBe(15000);
    expect(source.extraParts).toEqual([{ categoryId: "health", amountMinor: 3000 }, { categoryId: "gifts", amountMinor: 7000 }]);
    expect(categories).toEqual(["health", "gifts", "health"]);
    expect(sumOfResult(Object.freeze(result), "PLN").count).toBe(1);
  });
});

describe("list-1-shared-filters AC25 search", () => {
  it("AC25 literal #chrzciny searches comments, never hashtag-free merchant/description", () => {
    const rows = [row("comment", { comment: "Plan: #CHRZCINY — zakupy" }),
      row("merchant", { merchantDisplay: "chrzciny" }), row("description", { descriptionRaw: "chrzciny" }),
      row("tagged-merchant", { merchantDisplay: "#chrzciny" }), row("tagged-description", { descriptionRaw: "#chrzciny" })];
    expect(ids(filtered(rows, { query: " #chrzciny " }))).toEqual(["comment", "tagged-merchant", "tagged-description"]);
    expect(foldForSearch(" #CHRZCINY ŁÓDŹ ")).toBe("#chrzciny lodz");
  });

  it.each(["lodz", "ŁÓDŹ"])("AC25 %s folds case/diacritics in all three fields", query => {
    const rows = [row("merchant", { merchantDisplay: "Łódź" }), row("description", { descriptionRaw: "lodz branch" }),
      row("comment", { comment: "do ŁODZI, Łódź" }), row("miss")];
    expect(ids(filtered(rows, { query }))).toEqual(["merchant", "description", "comment"]);
  });

  it("§8 blank query is no search, including rows with all searchable fields absent", () => {
    const rows = [row("empty", { merchantDisplay: null, descriptionRaw: null }), split()];
    expect(filtered(rows, { query: " \n\t\u00a0 " })).toEqual(rows);
    expect(filtered(rows, { query: "a-query-nobody-has" })).toEqual([]);
    expect(filtered([], { query: "#chrzciny", withComment: true })).toEqual([]);
  });
});

describe("list-1-shared-filters AC26 and AC34 sums", () => {
  it("AC26 counts excluded rows but nets expenses, refunds and income only", () => {
    const rows = [row("expense"), row("refund", { amountMinor: 3000, direction: "CRDT" }),
      row("income", { amountMinor: 20000, direction: "CRDT", categoryId: "income" }),
      row("own", { amountMinor: 60000, categoryIsOwnTransfer: true }),
      row("ignored", { amountMinor: 70000, excludedFromTotals: true }),
      row("paired", { amountMinor: 80000, paired: true }), row("unknown", { amountMinor: 125, categoryId: null })];
    expect(sumOfResult(rows, "PLN")).toEqual({ count: 7, net: { kind: "net", netMinor: 12875 } });
    expect(sumOfResult([], "PLN")).toEqual({ count: 0, net: { kind: "net", netMinor: 0 } });
    expect(sumOfResult(rows.slice(3, 6), "PLN")).toEqual({ count: 3, net: { kind: "net", netMinor: 0 } });
  });

  it.each(["own", "ignored", "paired"])("AC26 excluded non-PLN %s never makes a sum mixed", reason => {
    const flags = { categoryIsOwnTransfer: reason === "own", excludedFromTotals: reason === "ignored", paired: reason === "paired" };
    const rows = [row("normal", { amountMinor: 321 }), row("foreign", { currency: "EUR", ...flags })];
    expect(sumOfResult(rows, "PLN")).toEqual({ count: 2, net: { kind: "net", netMinor: -321 } });
    expect(sumOfResult(rows.slice(1), "PLN")).toEqual({ count: 1, net: { kind: "net", netMinor: 0 } });
  });

  it("AC26 any counted non-PLN is mixed, even zero, cancellation or all-foreign", () => {
    for (const rows of [[row("eur", { currency: "EUR" })], [row("zero", { currency: "EUR", amountMinor: 0 })],
      [row("out", { currency: "EUR" }), row("in", { currency: "EUR", direction: "CRDT" })]]) {
      expect(sumOfResult(rows, "PLN")).toEqual({ count: rows.length, net: { kind: "mixed-currencies" } });
    }
  });

  it("AC26 ignored split keeps one count and its transaction-wide exclusion flag", () => {
    const result = filtered([split("ignored", { currency: "EUR", excludedFromTotals: true })], { categories: ["health", "gifts"] });
    expect(result).toMatchObject([{ amountMinor: 10000, excludedFromTotals: true, categoryIsOwnTransfer: false }]);
    expect(sumOfResult(result, "PLN")).toEqual({ count: 1, net: { kind: "net", netMinor: 0 } });
  });

  it("pending hold has no separate net exclusion: the same money counts (split amendment §4)", () => {
    // ListRow intentionally has no status/holdState: pending metadata is separate in MonthData.
    const pendingHold = { ...split("pending-hold"), status: "HOLD", holdState: "pending" };
    const result = filtered([pendingHold], { categories: ["health", "gifts"] });
    expect(sumOfResult(result, "PLN")).toEqual({ count: 1, net: { kind: "net", netMinor: -10000 } });
  });

  it("AC34 whole day/month equals random page partitions over every matching row", () => {
    // Reproducible pseudo-random partition; no dependency and no flaky seed.
    let seed = 0x104;
    const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
    const rows = Array.from({ length: 137 }, (_, i) => split(`random-${i}`, {
      amountMinor: 10001 + (next() % 10000), direction: i % 3 === 0 ? "CRDT" : "DBIT",
      excludedFromTotals: i % 11 === 0, currency: i % 11 === 0 ? "EUR" : "PLN",
      resolvedDate: `2026-${i % 2 ? "07" : "06"}-${i % 3 ? "12" : "13"}`, comment: i % 5 ? "#chrzciny" : "else",
    }));
    const result = filtered(rows, { query: "#chrzciny", categories: ["food", "health"] });
    expect(result.length).toBeGreaterThan(50);
    const expectedNet = result.reduce((total, r) => total + (r.excludedFromTotals ? 0
      : (r.direction === "CRDT" ? 1 : -1) * (rows.find(source => source.id === r.id)!.amountMinor - 7000)), 0);
    expect(sumOfResult(result, "PLN")).toEqual({ count: result.length, net: { kind: "net", netMinor: expectedNet } });
    for (const keyOf of [() => "all", (r: ListRow) => r.resolvedDate.slice(0, 7), (r: ListRow) => r.resolvedDate]) {
      const groups = new Map<string, ListRow[]>();
      for (const r of result) groups.set(keyOf(r), [...(groups.get(keyOf(r)) ?? []), r]);
      for (const group of groups.values()) {
        const pages: ListRow[][] = Array.from({ length: 9 }, () => []);
        for (const r of group) pages[next() % pages.length]!.push(r);
        const sums = pages.map(page => sumOfResult(page, "PLN"));
        const net = sums.reduce((total, sum) => {
          if (sum.net.kind !== "net") throw new Error("Only excluded foreign rows in this fixture");
          return total + sum.net.netMinor;
        }, 0);
        expect(sumOfResult(group, "PLN")).toEqual({ count: sums.reduce((n, sum) => n + sum.count, 0), net: { kind: "net", netMinor: net } });
      }
    }
  });

  it("AC34 mixed is absorbing across a page partition; counts still add", () => {
    const pages = [[row("pln")], [], [row("eur", { currency: "EUR" })], [row("paired", { currency: "USD", paired: true })]];
    const sums = pages.map(page => sumOfResult(page, "PLN"));
    expect(sums.map(sum => sum.net.kind)).toEqual(["net", "net", "mixed-currencies", "net"]);
    expect(sumOfResult(pages.flat(), "PLN")).toEqual({ count: sums.reduce((n, sum) => n + sum.count, 0), net: { kind: "mixed-currencies" } });
  });
});
