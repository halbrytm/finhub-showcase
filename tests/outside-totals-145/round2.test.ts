import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { applyFilters, NO_FILTERS, type ListFilters, type ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";
import { planOwnTransferPairs, type PairCandidate } from "../../supabase/functions/_shared/pairs/match.ts";
import { findGaps } from "../../supabase/functions/_shared/pairs/gaps.ts";
import { findLinkCandidates, looksLikeOwnTransfer } from "../../supabase/functions/_shared/pairs/candidates.ts";
import { toCandidates, type TransactionRow as PairRow } from "../../supabase/functions/_shared/pairs/run.ts";
import {
  buildCategoryGroups,
  buildDayNets,
  buildMonthPage,
  buildRows,
  buildSearchSummary,
  buildSummary,
  dayNetOf,
  type RowView,
} from "../../src/lib/transakcje/view.ts";
import { buildMiesiac } from "../../src/lib/miesiac/view.ts";
import { buildLists } from "../../src/lib/home/view.ts";
import type { HomeData } from "../../src/lib/home/data.ts";
import { categoryFlagsMap, toListRow, type MonthData } from "../../src/lib/transakcje/data.ts";

vi.mock("@/components/category-drawer/provider", () => ({ useCategoryDrawer: () => ({
  apply: (row: unknown) => row, isSelected: () => false, selecting: false,
}) }));
vi.mock("@/components/navigation-provider", () => ({ useNavigate: () => vi.fn() }));
import { TransactionRow } from "../../src/app/(app)/transakcje/transaction-row.tsx";

// Round 2 of #145, written from W1, W2, W6 and W7 (issue #145 and its comment). Every value and id is
// invented. The rows go through the real loader mapping (`toListRow` + `categoryFlagsMap`) so the
// split parts' flags are the ones a real read would carry.

const DAY = "2026-06-15";
const categories: MonthData["categories"] = [
  { id: "withdrawal", name: "Wypłata gotówki", active: true, isOwnTransfer: false, countsInTotals: false, colorGroup: "neutral" },
  { id: "other-outside", name: "Invented second outside", active: true, isOwnTransfer: false, countsInTotals: false, colorGroup: "neutral" },
  { id: "food", name: "Invented food", active: true, isOwnTransfer: false, countsInTotals: true, colorGroup: "neutral" },
  { id: "fuel", name: "Invented fuel", active: true, isOwnTransfer: false, countsInTotals: true, colorGroup: "neutral" },
];
const flags = categoryFlagsMap(categories);

function load(
  id: string,
  categoryId: string | null,
  amountMinor: number,
  parts: { category_id: string; amount_minor: number }[] = [],
  changes: { direction?: "DBIT" | "CRDT"; date?: string; account?: string | null; merchant?: string } = {},
): ListRow {
  return toListRow({
    id, account_id: changes.account === undefined ? "account-a" : changes.account,
    transaction_date_resolved: changes.date ?? DAY, amount_minor: amountMinor, currency: "PLN",
    direction: changes.direction ?? "DBIT", category_id: categoryId, excluded_from_totals: false,
    description_raw: null, merchant_display: changes.merchant ?? `Invented ${id}`,
    transaction_split_parts: parts,
  }, flags);
}
function data(rows: ListRow[]): MonthData {
  return { rows, categories, accounts: [], pendingIds: [], newIds: [] };
}
const filtered = (changes: Partial<ListFilters>): ListFilters => ({ ...NO_FILTERS, ...changes });
const render = (view: RowView) => renderToStaticMarkup(createElement(TransactionRow, { row: view }));
const MARKER = "nie liczy się do sum";

// 100,00 zł split: an 80,00 zł remainder and a 20,00 zł extra part, one food and one withdrawal.
const withdrawalExtra = () => load("split-a", "food", 10000, [{ category_id: "withdrawal", amount_minor: 2000 }]);
const withdrawalRemainder = () => load("split-b", "withdrawal", 10000, [{ category_id: "food", amount_minor: 2000 }]);
const cases = [
  { name: "withdrawal extra part", row: withdrawalExtra, counted: "−80,00 zł" },
  { name: "withdrawal remainder", row: withdrawalRemainder, counted: "−20,00 zł" },
] as const;

describe("#145 W1 round 2: a split counts only its parts outside „Wypłata gotówki”", () => {
  it.each(cases)("$name: month totals, day header, Home day, search sum and Miesiąc all count the food part only", ({ row, counted }) => {
    const rows = [row()];
    expect(buildSummary(data(rows), NO_FILTERS)).toMatchObject({ expenses: counted, income: "0,00 zł" });
    expect(buildDayNets(data(rows), NO_FILTERS)[DAY]).toEqual({ text: counted, outside: false });
    expect(dayNetOf(rows)).toEqual({ text: counted, outside: false });
    const page = buildMonthPage(data(rows), NO_FILTERS, { kind: "opening" });
    expect(page.dayNets[DAY]).toEqual({ text: counted, outside: false });
    const searched = applyFilters(rows, filtered({ query: "invented" }));
    expect(buildSearchSummary(searched).total).toMatchObject({ count: 1, text: counted });
    const home: HomeData = { now: new Date(`${DAY}T12:00:00Z`), today: DAY, yesterday: "2026-06-14",
      data: data(rows), recent: rows, earlierNew: [], connections: [], accounts: [], manualItems: [] };
    expect(buildLists(home).today.net).toEqual({ text: counted, outside: false });
    const view = buildMiesiac({ month: data(rows), previous: data([]), closed: false, connections: [], manualItems: [],
      uploadedAccounts: [], gapCount: 0 }, "2026-06", new Date("2026-10-25T12:00:00Z"));
    expect(view.figures).toMatchObject({ available: true, balance: { expenses: counted } });
  });

  it.each(cases)("$name: under a one-category filter the food part counts and the withdrawal part does not", ({ row }) => {
    const rows = [row()];
    expect(buildSummary(data(rows), filtered({ categories: ["food"] })).expenses).toBe(
      row().categoryId === "food" ? "−80,00 zł" : "−20,00 zł");
    expect(buildSummary(data(rows), filtered({ categories: ["withdrawal"] })).expenses).toBe("0,00 zł");
    expect(buildDayNets(data(rows), filtered({ categories: ["withdrawal"] }))[DAY]).toMatchObject({ outside: true });
  });

  it.each(cases)("$name: under a filter naming BOTH categories the sums still count the food part only", ({ row, counted }) => {
    // „Kategoria” takes several categories (transaction list spec §4.7); the withdrawal part must
    // still count in no total, and the food part must still count.
    const rows = [row()];
    const both = filtered({ categories: ["food", "withdrawal"] });
    expect.soft(buildSummary(data(rows), both).expenses).toBe(counted);
    expect.soft(buildDayNets(data(rows), both)[DAY]).toEqual({ text: counted, outside: false });
    expect.soft(buildSearchSummary(applyFilters(rows, { ...both, query: "invented" })).total).toMatchObject({ text: counted });
  });

  it("a split whose every part counts in no total leaves the day „poza wydatkami” and every total at zero", () => {
    const rows = [load("split-c", "withdrawal", 10000, [{ category_id: "other-outside", amount_minor: 2000 }])];
    expect(buildSummary(data(rows), NO_FILTERS)).toMatchObject({ expenses: "0,00 zł", income: "0,00 zł" });
    expect(buildDayNets(data(rows), NO_FILTERS)[DAY]).toMatchObject({ outside: true });
  });

  it("unchanged meaning: a split with no withdrawal part nets its whole amount in the day header; search counts transactions", () => {
    const split = load("split-d", "food", 10000, [{ category_id: "fuel", amount_minor: 3000 }]);
    const plain = load("plain", "food", 1234);
    expect(dayNetOf([split, plain])).toEqual({ text: "−112,34 zł", outside: false });
    expect(buildDayNets(data([split, plain]), NO_FILTERS)[DAY]).toEqual({ text: "−112,34 zł", outside: false });
    expect(buildSearchSummary(applyFilters([split, plain], filtered({ query: "invented" }))).total)
      .toMatchObject({ count: 2, text: "−112,34 zł" });
    // A withdrawal row matched by the search is still one of the transactions counted, at 0 zł.
    const atm = load("atm", "withdrawal", 70000);
    expect(buildSearchSummary(applyFilters([atm, plain], filtered({ query: "invented" }))).total)
      .toMatchObject({ count: 2, text: "−12,34 zł" });
  });

  it("group counts: the withdrawal part is in no group count, the food part is", () => {
    const groups = buildCategoryGroups(data([withdrawalExtra()]), NO_FILTERS);
    expect(groups.find((g) => g.key === "withdrawal")?.count ?? "0 transakcji").toBe("0 transakcji");
    expect(groups.find((g) => g.key === "food")?.count).toBe("1 transakcja");
  });
});

describe("#145 W2 round 2: the list marks a row that counts in no total, and only such a row", () => {
  it("a plain withdrawal (debit or credit) says „nie liczy się do sum”; a food row and a cash food row do not", () => {
    const rows = [load("atm", "withdrawal", 70000), load("atm-back", "withdrawal", 5000, [], { direction: "CRDT" }),
      load("food", "food", 1234), load("cash", "food", 999, [], { account: null })];
    const views = buildRows(data(rows), rows);
    expect(render(views[0]!)).toContain(MARKER);
    expect(render(views[1]!)).toContain(MARKER);
    expect(render(views[2]!)).not.toContain(MARKER);
    expect(render(views[3]!)).not.toContain(MARKER);
  });

  it.each(cases)("$name drawn whole: no marker, because its food part counts", ({ row }) => {
    const views = buildRows(data([row()]), [row()]);
    expect(render(views[0]!)).not.toContain(MARKER);
  });

  it.each(cases)("$name under a category filter: the withdrawal part is marked, the food part is not", ({ row }) => {
    const rows = [row()];
    const asWithdrawal = buildMonthPage(data(rows), filtered({ categories: ["withdrawal"] }), { kind: "opening" }).rows;
    const asFood = buildMonthPage(data(rows), filtered({ categories: ["food"] }), { kind: "opening" }).rows;
    expect(asWithdrawal).toHaveLength(1);
    expect(asFood).toHaveLength(1);
    expect(render(asWithdrawal[0]!)).toContain(MARKER);
    expect(render(asFood[0]!)).not.toContain(MARKER);
  });

  it("a split whose every part counts in no total is marked drawn whole", () => {
    const rows = [load("split-c", "withdrawal", 10000, [{ category_id: "other-outside", amount_minor: 2000 }])];
    expect(render(buildRows(data(rows), rows)[0]!)).toContain(MARKER);
  });

  it("Home draws the same marker on the withdrawal row of today", () => {
    const rows = [load("atm", "withdrawal", 70000), load("food", "food", 1234)];
    const home: HomeData = { now: new Date(`${DAY}T12:00:00Z`), today: DAY, yesterday: "2026-06-14",
      data: data(rows), recent: rows, earlierNew: [], connections: [], accounts: [], manualItems: [] };
    const today = buildLists(home).today.rows;
    expect(today.map((v) => render(v).includes(MARKER))).toEqual([true, false]);
  });
});

// Pairing (W6) and gaps (W7) through the readers' own conversion (`toCandidates`), with controls that
// show the same rows DO pair / ARE a gap when the category counts — so a pass is caused by the flag.
const A = { id: "account-a", ownNumber: "PL11111111111111111111111111", coverage: { from: "2026-01-01", to: "2026-12-31" } };
const B = { id: "account-b", ownNumber: "PL22222222222222222222222222", coverage: { from: "2026-01-01", to: "2026-12-31" } };
const accounts = [A, B];
function pairRow(id: string, account: string, direction: "DBIT" | "CRDT", category: string | null, cp: string | null): PairRow {
  return { id, account_id: account, status: "BOOK", hold_state: null, direction, amount_minor: 70000, currency: "PLN",
    transaction_date_resolved: DAY, category_id: category, counterparty_number: cp };
}
const OUTSIDE = new Set(["withdrawal"]);
const NONE = new Set<string>();
const plan = (rows: PairRow[], outside: ReadonlySet<string>, own: ReadonlySet<string> = NONE) =>
  planOwnTransferPairs({ candidates: toCandidates(rows, NONE, NONE, outside), accounts, ownTransferCategoryIds: own, windowDays: 4 });

describe("#145 W6 round 2: a withdrawal never pairs and is never evidence", () => {
  it("toCandidates marks a row by its category alone; an uncategorised row is never marked", () => {
    const marked = toCandidates([pairRow("w", A.id, "DBIT", "withdrawal", null), pairRow("u", A.id, "DBIT", null, null),
      pairRow("f", A.id, "DBIT", "food", null)], NONE, NONE, OUTSIDE).map((c) => c.categoryOutsideTotals === true);
    expect(marked).toEqual([true, false, false]);
  });

  it("number evidence on the debit side: control pairs, withdrawal does not", () => {
    const rows = [pairRow("w", A.id, "DBIT", "withdrawal", B.ownNumber), pairRow("c", B.id, "CRDT", "food", null)];
    expect(plan(rows, NONE)).toHaveLength(1);
    expect(plan(rows, OUTSIDE)).toEqual([]);
  });

  it("the withdrawal on the CREDIT side, with the debit naming its account: control pairs, withdrawal does not", () => {
    const rows = [pairRow("d", B.id, "DBIT", "food", A.ownNumber), pairRow("w", A.id, "CRDT", "withdrawal", null)];
    expect(plan(rows, NONE)).toHaveLength(1);
    expect(plan(rows, OUTSIDE)).toEqual([]);
  });

  it("category evidence from an own-transfer partner cannot pull a withdrawal into a pair", () => {
    const own = new Set(["own"]);
    const rows = [pairRow("w", A.id, "DBIT", "withdrawal", B.ownNumber), pairRow("c", B.id, "CRDT", "own", null)];
    expect(plan(rows, NONE, own)).toHaveLength(1);
    expect(plan(rows, OUTSIDE, own)).toEqual([]);
  });

  it("a withdrawal is not a competing candidate: it neither blocks nor joins a real transfer's pair", () => {
    // Without the rule the ATM row would make the component 2 debits vs 1 credit, and nothing would pair.
    const rows = [pairRow("w", A.id, "DBIT", "withdrawal", B.ownNumber), pairRow("t", A.id, "DBIT", "food", B.ownNumber),
      pairRow("c", B.id, "CRDT", "food", null)];
    expect(plan(rows, NONE)).toEqual([]);
    expect(plan(rows, OUTSIDE)).toEqual([{ debitId: "t", creditId: "c", evidence: "number" }]);
  });

  it("„Połącz”: the withdrawal has no candidates, and is no candidate of another row; controls find one", () => {
    const [w, c] = toCandidates([pairRow("w", A.id, "DBIT", "withdrawal", null), pairRow("c", B.id, "CRDT", "food", null)],
      NONE, NONE, OUTSIDE) as [PairCandidate, PairCandidate];
    const [w0, c0] = toCandidates([pairRow("w", A.id, "DBIT", "withdrawal", null), pairRow("c", B.id, "CRDT", "food", null)],
      NONE, NONE, NONE) as [PairCandidate, PairCandidate];
    expect(findLinkCandidates({ row: w0, others: [c0], windowDays: 4 }).map((x) => x.id)).toEqual(["c"]);
    expect(findLinkCandidates({ row: c0, others: [w0], windowDays: 4 }).map((x) => x.id)).toEqual(["w"]);
    expect(findLinkCandidates({ row: w, others: [c], windowDays: 4 })).toEqual([]);
    expect(findLinkCandidates({ row: c, others: [w], windowDays: 4 })).toEqual([]);
    expect(looksLikeOwnTransfer({ row: { ...w, counterpartyNumber: B.ownNumber }, accounts, ownTransferCategoryIds: NONE })).toBe(false);
  });
});

describe("#145 W7 round 2: a withdrawal is never a missing-side gap", () => {
  it.each(["DBIT", "CRDT"] as const)("%s withdrawal naming the other covered account: control is a gap, withdrawal is not", (direction) => {
    const rows = [pairRow("w", A.id, direction, "withdrawal", B.ownNumber)];
    expect(findGaps({ candidates: toCandidates(rows, NONE, NONE, NONE), accounts, windowDays: 4 })).toEqual(["w"]);
    expect(findGaps({ candidates: toCandidates(rows, NONE, NONE, OUTSIDE), accounts, windowDays: 4 })).toEqual([]);
  });
});
