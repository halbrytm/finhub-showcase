/** #91: expected figures are worked from §5 AC18–22, not the implementation. Invented data only. */
import { expect, it } from "vitest";
import { NO_FILTERS, applyFilters, countUncategorised, type ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";
import { expandSplit, expandSplits } from "../../supabase/functions/_shared/transactions/split.ts";
import { categoryFlows, computeTotals, netByCategory } from "../../supabase/functions/_shared/month/net.ts";
import { groupByCategory } from "../../supabase/functions/_shared/transactions/group.ts";
import { buildCategoryGroups, buildDayNets, buildPage, buildSummary } from "../../src/lib/transakcje/view.ts";
import { buildMiesiac } from "../../src/lib/miesiac/view.ts";
import type { MonthData } from "../../src/lib/transakcje/data.ts";

const names = { food: "Żywność", gifts: "Prezenty i wsparcie", health: "Zdrowie i uroda" };
const row = (id: string, patch: Partial<ListRow> = {}): ListRow => ({
  id, accountId: "invented-account", resolvedDate: "2026-09-15", amountMinor: 24850,
  currency: "PLN", direction: "DBIT", categoryId: "food", categoryIsOwnTransfer: false,
  excludedFromTotals: false, paired: false, merchantDisplay: "Invented basket", descriptionRaw: null,
  extraParts: [{ categoryId: "health", amountMinor: 3000 }, { categoryId: "gifts", amountMinor: 6000 }], ...patch,
});
function data(rows: ListRow[]): MonthData {
  return { rows, pendingIds: [], newIds: [], accounts: [], categories: Object.entries(names).map(([id, name]) => ({
    id, name, active: true, isOwnTransfer: false, colorGroup: "neutral",
  })) };
}
function month(rows: ListRow[], previous: ListRow[] = []) {
  return buildMiesiac({ month: data(rows), previous: data(previous), connections: [], closed: false,
    manualItems: [], uploadedAccounts: [], gapCount: 0 }, "2026-09", new Date("2026-10-09T10:00:00Z"));
}
const signed = (minor: number) => `${minor < 0 ? "−" : minor > 0 ? "+" : ""}${(Math.abs(minor) / 100).toFixed(2).replace(".", ",")} zł`;

for (const direction of ["DBIT", "CRDT"] as const) {
  it(`AC18 exact 248,50 example, ${direction}, reaches Miesiąc and totals`, () => {
    const r = row("example", { direction });
    const sign = direction === "DBIT" ? -1 : 1;
    expect(netByCategory(expandSplits([r]), "PLN")).toEqual([
      { categoryId: "food", netMinor: sign * 15850, count: 1 },
      { categoryId: "gifts", netMinor: sign * 6000, count: 1 },
      { categoryId: "health", netMinor: sign * 3000, count: 1 },
    ]);
    const figures = month([r]).figures;
    expect(figures.available).toBe(true);
    if (!figures.available) throw Error("Missing figures");
    expect((direction === "DBIT" ? figures.expenses : figures.income).lines.map(l => [l.key, l.amount]))
      .toEqual([["food", signed(sign * 15850)], ["gifts", signed(sign * 6000)], ["health", signed(sign * 3000)]]);
    expect(figures.balance).toMatchObject({ income: direction === "CRDT" ? "+248,50 zł" : "0,00 zł",
      expenses: direction === "DBIT" ? "−248,50 zł" : "0,00 zł", remainder: signed(sign * 24850) });
    expect(buildSummary(data([r]), NO_FILTERS)).toMatchObject({
      income: direction === "CRDT" ? "+248,50 zł" : "0,00 zł", expenses: direction === "DBIT" ? "−248,50 zł" : "0,00 zł",
    });
  });
}

it("AC18 both months expand; plain refunds net per category before totals, not by raw direction", () => {
  const current = [row("basket"), row("food-return", { extraParts: [], amountMinor: 16000, direction: "CRDT" }),
    row("gift-return", { extraParts: [], categoryId: "gifts", amountMinor: 2000, direction: "CRDT" }),
    row("health-buy", { extraParts: [], categoryId: "health", amountMinor: 1000 })];
  const previous = [row("old", { amountMinor: 20000, extraParts: [
    { categoryId: "gifts", amountMinor: 5000 }, { categoryId: "health", amountMinor: 1000 }], resolvedDate: "2026-08-31" })];
  const figures = month(current, previous).figures;
  if (!figures.available) throw Error("Missing figures");
  expect(figures.balance).toMatchObject({ income: "+1,50 zł", expenses: "−80,00 zł", remainder: "−78,50 zł" });
  expect(figures.income.lines.map(l => [l.key, l.amount, l.detail])).toEqual([["food", "+1,50 zł", "2 transakcje"]]);
  expect(figures.expenses.lines.map(l => [l.key, l.amount, l.aside])).toEqual([
    ["gifts", "−40,00 zł", "−10,00 zł · −20%"], ["health", "−40,00 zł", "+30,00 zł · +300%"],
  ]);
  expect(figures.expenses.caption).toContain("−120,00 zł (−60%)");
  expect(buildSummary(data(current), NO_FILTERS)).toMatchObject({ income: "+1,50 zł", expenses: "−80,00 zł" });
});

for (const [categoryId, amount] of [["food", 15850], ["gifts", 6000], ["health", 3000]] as const) {
  it(`AC19 category ${categoryId}: one part row, matching totals, day, and group`, () => {
    const d = data([row("basket")]);
    const filters = { ...NO_FILTERS, categoryId };
    const shown = applyFilters(d.rows, filters);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ id: "basket", categoryId, amountMinor: amount });
    expect(buildSummary(d, filters)).toMatchObject({ expenses: signed(-amount), income: "0,00 zł", monthRowCount: 1, listedRowCount: 1 });
    expect(buildDayNets(d, filters)).toEqual({ "2026-09-15": { text: signed(-amount), outside: false } });
    const page = buildPage(d, filters, null);
    expect(page.rows.map(r => [r.id, r.amount])).toEqual([["basket", signed(-amount)]]);
    expect(page.dayNets).toEqual(buildDayNets(d, filters));
    const groups = buildCategoryGroups(d, filters);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ key: categoryId, count: "1 transakcja", net: { text: signed(-amount), outside: false } });
  });
}

it("AC19 untouched category hides split; category + account + search compose with AND", () => {
  const r = row("basket");
  for (const filters of [{ ...NO_FILTERS, categoryId: "absent" },
    { ...NO_FILTERS, categoryId: "gifts", accountId: "other" }, { ...NO_FILTERS, categoryId: "gifts", query: "missing" }]) {
    expect(applyFilters([r], filters)).toEqual([]);
    expect(buildSummary(data([r]), filters).listedRowCount).toBe(0);
    expect(buildCategoryGroups(data([r]), filters)).toEqual([]);
  }
});

it("AC19/22 by-category rows and nets count each transaction once in each category, remainder included", () => {
  const d = data([row("basket"), row("plain", { extraParts: [], amountMinor: 100, categoryId: "gifts" })]);
  expect(groupByCategory(d.rows, "PLN", id => id).map(g => [g.categoryId, g.net, g.count, g.rows.map(r => [r.id, r.amountMinor])]))
    .toEqual([["food", { kind: "net", netMinor: -15850 }, 1, [["basket", 15850]]],
      ["gifts", { kind: "net", netMinor: -6100 }, 2, [["basket", 6000], ["plain", 100]]],
      ["health", { kind: "net", netMinor: -3000 }, 1, [["basket", 3000]]]]);
  expect(buildCategoryGroups(d, NO_FILTERS).map(g => [g.key, g.count, g.net.text]))
    .toEqual([["food", "1 transakcja", "−158,50 zł"], ["gifts", "2 transakcje", "−61,00 zł"], ["health", "1 transakcja", "−30,00 zł"]]);
});

it("AC20 split never contributes to chip, uncategorised filter, Miesiąc preview or checklist", () => {
  const split = row("basket");
  const unknown = row("unknown", { categoryId: null, extraParts: [], amountMinor: 10 });
  expect(countUncategorised([split])).toBe(0);
  expect(month([split]).checklist?.find(i => i.key === "uncategorised")?.complete).toBe(true);
  const rows = [split, unknown];
  expect(buildSummary(data(rows), NO_FILTERS).uncategorisedCount).toBe(1);
  expect(applyFilters(rows, { ...NO_FILTERS, uncategorised: true }).map(r => r.id)).toEqual(["unknown"]);
  const view = month(rows);
  expect(view.uncategorised).toMatchObject({ count: 1, preview: [{ id: "unknown" }] });
  expect(view.checklist?.find(i => i.key === "uncategorised")).toMatchObject({ complete: false, title: "1 transakcja bez kategorii" });
});

it("AC21 Ignoruj propagates to every part and every figure; paired split is unreachable by AC2/3", () => {
  const ignored = row("ignored", { excludedFromTotals: true, currency: "EUR" });
  for (const filters of [NO_FILTERS, { ...NO_FILTERS, categoryId: "gifts" }]) {
    expect(buildSummary(data([ignored]), filters)).toMatchObject({ expenses: "0,00 zł", income: "0,00 zł", totalsAvailable: true });
    expect(buildDayNets(data([ignored]), filters)[ignored.resolvedDate]).toEqual({ text: "poza wydatkami", outside: true });
    for (const g of buildCategoryGroups(data([ignored]), filters)) expect(g).toMatchObject({ count: "0 transakcji", net: { text: "poza wydatkami", outside: true } });
  }
  expect(categoryFlows(expandSplits([ignored]), "PLN")).toEqual([]);
  const figures = month([ignored]).figures;
  if (!figures.available) throw Error("Excluded EUR split must not disable figures");
  expect(figures.balance).toMatchObject({ income: "0,00 zł", expenses: "0,00 zł", remainder: "0,00 zł" });
  expect(figures.income.lines).toEqual([]); expect(figures.expenses.lines).toEqual([]);
});

it("AC22 unfiltered day and row counts are whole transactions, including pagination", () => {
  const rows = Array.from({ length: 51 }, (_, i) => row(`basket-${String(99 - i).padStart(2, "0")}`, { amountMinor: 3,
    extraParts: [{ categoryId: "gifts", amountMinor: 1 }, { categoryId: "health", amountMinor: 1 }] }));
  const d = data(rows);
  expect(buildSummary(d, NO_FILTERS)).toMatchObject({ monthRowCount: 51, listedRowCount: 51, expenses: "−1,53 zł" });
  expect(buildPage(d, NO_FILTERS, null).rows).toHaveLength(50);
  expect(buildPage(d, NO_FILTERS, null).dayNets).toEqual({ "2026-09-15": { text: "−1,53 zł", outside: false } });
  expect(buildDayNets(d, NO_FILTERS)).toEqual(buildPage(d, NO_FILTERS, null).dayNets);
  expect(buildCategoryGroups(d, NO_FILTERS).map(g => g.count)).toEqual(["51 transakcji", "51 transakcji", "51 transakcji"]);
});

it("unordered equal parts, one grosz, twenty parts: exact conservation, stable figures, idempotent expansion", () => {
  const extras = Array.from({ length: 20 }, (_, i) => ({ categoryId: `part-${i}`, amountMinor: 1 }));
  const original = row("many", { amountMinor: 21, extraParts: extras });
  const reversed = { ...original, extraParts: [...extras].reverse() };
  const expanded = expandSplit(original);
  expect(expanded).toHaveLength(21);
  expect(new Set(expanded.map(r => r.categoryId)).size).toBe(21);
  expect(expanded.every(r => r.amountMinor === 1 && r.id === original.id)).toBe(true);
  // Every field of every part row, the parts' order (`split.parts`) included, is the same whatever
  // order the embed delivered the extra parts in. The raw `extraParts` a part row carries over from
  // its transaction is the embed as delivered, which §7 does not order (/cto, 2026-10-09, fixing the
  // verifier's self-reported over-broad oracle; no claim dropped).
  const withoutRaw = (rows: ReturnType<typeof expandSplit>) => rows.map(({ extraParts: _raw, ...rest }) => rest);
  expect(withoutRaw(expandSplit(reversed))).toEqual(withoutRaw(expanded));
  expect(expandSplits(expanded)).toEqual(expanded);
  expect(computeTotals(expanded, "PLN")).toEqual({ incomeMinor: 0, expensesMinor: -21, remainderMinor: -21 });
  expect(buildSummary(data([original]), NO_FILTERS).listedRowCount).toBe(1);
  expect(buildDayNets(data([original]), NO_FILTERS)[original.resolvedDate]!.text).toBe("−0,21 zł");
});

it("non-PLN split follows mixed-currency rule in month, totals, groups and filtered days, never throws", () => {
  const d = data([row("euro", { currency: "EUR" })]);
  expect(month(d.rows).figures).toEqual({ available: false });
  for (const filters of [NO_FILTERS, { ...NO_FILTERS, categoryId: "health" }]) {
    expect(buildSummary(d, filters)).toMatchObject({ totalsAvailable: false, expenses: "—", income: "—" });
    expect(buildDayNets(d, filters)[d.rows[0]!.resolvedDate]).toEqual({ text: "—", outside: false });
    for (const g of buildCategoryGroups(d, filters)) expect(g.net.text).toBe("—");
  }
});

it("plain row regression digest: all figures identical whether parts absent or empty", () => {
  const plain = [row("buy", { extraParts: [], amountMinor: 700 }), row("refund", { extraParts: [], amountMinor: 100, direction: "CRDT" }),
    row("gift", { extraParts: [], categoryId: "gifts", amountMinor: 1000, direction: "CRDT" })];
  const without = plain.map(r => { const copy = { ...r }; delete copy.extraParts; return copy; });
  const digest = (rows: ListRow[]) => [buildSummary(data(rows), NO_FILTERS), buildPage(data(rows), NO_FILTERS, null),
    buildDayNets(data(rows), NO_FILTERS), buildCategoryGroups(data(rows), NO_FILTERS), month(rows)];
  expect(JSON.stringify(digest(plain))).toBe(JSON.stringify(digest(without)));
  expect(buildSummary(data(plain), NO_FILTERS)).toEqual({ income: "+10,00 zł", expenses: "−6,00 zł", totalsAvailable: true,
    uncategorisedCount: 0, monthRowCount: 3, listedRowCount: 3 });
});

it("unordered equal embed changes neither part figures nor grouped figures", () => {
  const extras = Array.from({ length: 20 }, (_, i) => ({ categoryId: `part-${i}`, amountMinor: 1 }));
  const a = row("many", { amountMinor: 21, extraParts: extras });
  const b = { ...a, extraParts: [...extras].reverse() };
  const projected = (r: ListRow) => expandSplit(r).map(p => [p.id, p.categoryId, p.amountMinor, p.split]);
  expect(projected(a)).toEqual(projected(b));
  expect(buildSummary(data([a]), NO_FILTERS)).toEqual(buildSummary(data([b]), NO_FILTERS));
  expect(buildCategoryGroups(data([a]), NO_FILTERS)).toEqual(buildCategoryGroups(data([b]), NO_FILTERS));
});

it("expansion is idempotent and twenty one-grosz parts conserve the exact total", () => {
  const extras = Array.from({ length: 20 }, (_, i) => ({ categoryId: `part-${i}`, amountMinor: 1 }));
  const r = row("many", { amountMinor: 21, extraParts: extras });
  const expanded = expandSplit(r);
  expect(expandSplits(expanded)).toEqual(expanded);
  expect(computeTotals(expanded, "PLN")).toEqual({ incomeMinor: 0, expensesMinor: -21, remainderMinor: -21 });
  expect(buildSummary(data([r]), NO_FILTERS).listedRowCount).toBe(1);
  expect(buildDayNets(data([r]), NO_FILTERS)[r.resolvedDate]!.text).toBe("−0,21 zł");
});
