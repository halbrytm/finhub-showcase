import { describe, expect, it } from "vitest";
import {
  computeMonthSummary,
  EXPENSE_SHOWN_SHARE,
  type MonthRow,
  type MonthSummary,
} from "../../supabase/functions/_shared/month/summary.ts";

// All values and category names are invented. Expectations below are derived from AC32 and §6.5.
const names: Record<string, string> = {
  a: "Alfa", b: "Brama", c: "Cedr", d: "Dom", e: "Echo", f: "Fala", g: "Góra",
  flip: "Zmienna", zero: "Zero", own: "Własne",
};
const row = (categoryId: string | null, amountMinor: number, direction: "DBIT" | "CRDT", patch: Partial<MonthRow> = {}): MonthRow => ({
  categoryId, amountMinor, direction, currency: "PLN", categoryIsOwnTransfer: false,
  excludedFromTotals: false, colorGroup: categoryId === null ? null : "invented-group", ...patch,
});
const summary = (rows: MonthRow[], previousRows: MonthRow[] = []): MonthSummary => {
  const result = computeMonthSummary({ rows, previousRows, currency: "PLN", categoryName: id => names[id] });
  if (result.kind === "mixed-currencies") throw new Error("Unexpected mixed currencies in PLN fixture");
  return result;
};

describe("AC32 / §6.5 month computation", () => {
  it("shows zeros for an empty month, and excludes own transfers and switched-out rows in both months from every figure", () => {
    const empty = summary([]);
    expect(empty.balance).toEqual({ incomeMinor: 0, expensesMinor: 0, remainderMinor: 0 });
    expect(empty.income).toEqual({ totalMinor: 0, previousTotalMinor: 0, changeMinor: 0, lines: [] });
    expect(empty.expenses).toEqual({ totalMinor: 0, previousTotalMinor: 0, changeMinor: 0, changePercent: null, lines: [], rest: null, topCategory: null });
    expect(empty.hasPrevious).toBe(false);

    const excluded = [
      row("own", 999999, "DBIT", { categoryIsOwnTransfer: true }),
      row("a", 888888, "CRDT", { excludedFromTotals: true }),
      row(null, 777777, "DBIT", { excludedFromTotals: true }),
    ];
    const onlyExcluded = summary(excluded, excluded);
    expect(onlyExcluded).toEqual(empty);

    const counted = row("a", 100, "DBIT");
    const mixed = summary([counted, ...excluded], [row("a", 80, "DBIT"), ...excluded]);
    expect(mixed.balance).toEqual({ incomeMinor: 0, expensesMinor: -100, remainderMinor: -100 });
    expect(mixed.expenses.lines[0]).toMatchObject({ categoryId: "a", netMinor: -100, previousNetMinor: -80, changeMinor: 20, changePercent: 25 });
    expect(mixed.expenses.topCategory).toEqual({ categoryId: "a", grossMinor: 100, returnsMinor: 0 });
    expect(mixed.income.lines).toEqual([]);
    expect(mixed.expenses.rest).toBeNull();
  });

  it("nets CRDT minus DBIT per category, merges uncategorised rows, omits zero nets, and changes sides month by month", () => {
    const result = summary([
      row("a", 500, "CRDT"), row("a", 150, "DBIT"),
      row("b", 800, "DBIT"), row("b", 200, "CRDT"),
      row(null, 70, "DBIT"), row(null, 20, "CRDT"),
      row("zero", 44, "DBIT"), row("zero", 44, "CRDT"),
      // #203: flip at 200 (was 90) keeps all three as lines under the 80% rule (600/850, then 800/850, one left).
      row("flip", 200, "DBIT"),
    ], [row("flip", 120, "CRDT"), row("a", 100, "DBIT")]);
    expect(result.balance).toEqual({ incomeMinor: 350, expensesMinor: -850, remainderMinor: -500 });
    expect(result.income.lines.map(({ categoryId, netMinor, count }) => ({ categoryId, netMinor, count })))
      .toEqual([{ categoryId: "a", netMinor: 350, count: 2 }]);
    expect(result.expenses.lines.map(({ categoryId, netMinor }) => ({ categoryId, netMinor })))
      .toEqual([{ categoryId: "b", netMinor: -600 }, { categoryId: "flip", netMinor: -200 }, { categoryId: null, netMinor: -50 }]);
    expect(result.expenses.lines.find(line => line.categoryId === "flip"))
      .toMatchObject({ previousNetMinor: 120, changeMinor: 320, changePercent: null });
    expect([...result.income.lines, ...result.expenses.lines].some(line => line.categoryId === "zero")).toBe(false);
    expect(result.expenses.topCategory).toEqual({ categoryId: "b", grossMinor: 800, returnsMinor: 200 });
  });

  it("lists every positive-net category in descending order with its whole share and Polish transaction count", () => {
    const counts = [1, 2, 4, 5, 12, 14, 22, 24];
    const ids = ["a", "b", "c", "d", "e", "f", "g", "flip"];
    const amounts = [800, 700, 600, 500, 400, 300, 200, 100];
    const rows = ids.flatMap((id, index) => [
      row(id, amounts[index]! - counts[index]! + 1, "CRDT"),
      ...Array.from({ length: counts[index]! - 1 }, () => row(id, 1, "CRDT")),
    ]);
    const result = summary(rows, [row("a", 200, "CRDT")]);
    expect(result.balance.incomeMinor).toBe(3600);
    expect(result.income.lines.map(line => line.categoryId)).toEqual(ids);
    expect(result.income.lines.map(line => line.netMinor)).toEqual(amounts);
    expect(result.income.lines.map(line => line.countLabel)).toEqual([
      "1 transakcja", "2 transakcje", "4 transakcje", "5 transakcji",
      "12 transakcji", "14 transakcji", "22 transakcje", "24 transakcje",
    ]);
    expect(result.income.lines.map(line => line.count)).toEqual(counts);
    expect(result.income.lines.map(line => line.sharePercent)).toEqual([22, 19, 17, 14, 11, 8, 6, 3]);
    expect(result.income).toMatchObject({ previousTotalMinor: 200, changeMinor: 3400 });
  });

  // #203 (owner, 2026-10-29; was a fixed top 5): the lines run to 80% of Wydatki, the crossing one included, and a
  // single category left over is a line of its own, never "Pozostałe (1)".
  it("names categories up to 80% of Wydatki; one left over is a line; two or more fold into Pozostałe", () => {
    expect(EXPENSE_SHOWN_SHARE).toEqual({ numerator: 4, denominator: 5 });
    const five = [800, 700, 600, 500, 400].map((amount, i) => row(["a", "b", "c", "d", "e"][i]!, amount, "DBIT"));
    const atFive = summary(five);
    // 2600 of 3000 crosses 80% at d; e alone is left, so it is a line.
    expect(atFive.expenses.lines.map(line => line.categoryId)).toEqual(["a", "b", "c", "d", "e"]);
    expect(atFive.expenses.rest).toBeNull();
    const atSix = summary([...five, row("f", 300, "DBIT")]);
    // 3000 of 3300 crosses at e; f alone is left.
    expect(atSix.expenses.lines.map(line => line.categoryId)).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(atSix.expenses.rest).toBeNull();
    const atSeven = summary([...five, row("f", 300, "DBIT"), row("g", 300, "DBIT")], [row("f", 200, "DBIT")]);
    // 3000 of 3600 crosses at e; f and g fold.
    expect(atSeven.expenses.lines.map(line => line.categoryId)).toEqual(["a", "b", "c", "d", "e"]);
    expect(atSeven.expenses.rest).toEqual({ categoryCount: 2, netMinor: -600, sharePercent: 17, previousNetMinor: -200, changeMinor: 400, changePercent: 200,
      // #95 (spec §4.3): the rest carries its member categories, with no month-on-month fields.
      members: [
        { categoryId: "f", colorGroup: expect.anything(), netMinor: -300, sharePercent: 8 },
        { categoryId: "g", colorGroup: expect.anything(), netMinor: -300, sharePercent: 8 },
      ] });
    expect(atSeven.expenses.totalMinor).toBe(-3600);
    expect(atSeven.expenses.topCategory).toEqual({ categoryId: "a", grossMinor: 800, returnsMinor: 0 });
  });

  it("combines multiple remaining categories into one rest line, with k, a share and previous-month change", () => {
    const current = [1000, 900, 800, 700, 600, 200, 100]
      .map((amount, i) => row(["a", "b", "c", "d", "e", "f", "g"][i]!, amount, "DBIT"));
    const result = summary(current, [row("f", 100, "DBIT"), row("g", 100, "DBIT")]);
    expect(result.expenses.lines.map(line => line.categoryId)).toEqual(["a", "b", "c", "d", "e"]);
    expect(result.expenses.rest).toEqual({
      categoryCount: 2, netMinor: -300, sharePercent: 7,
      previousNetMinor: -200, changeMinor: 100, changePercent: 50,
      // #95: members in list order, each its own share of Wydatki (200/4300 → 5%, 100/4300 → 2%).
      members: [
        { categoryId: "f", colorGroup: expect.anything(), netMinor: -200, sharePercent: 5 },
        { categoryId: "g", colorGroup: expect.anything(), netMinor: -100, sharePercent: 2 },
      ],
    });
    expect(result.expenses.totalMinor).toBe(-4300);
  });

  it("compares each named expense and the total with the full previous month, omitting percent for zero or opposite-sign prior net", () => {
    const result = summary([
      // #203: c 40 and d 45 (were 20 and 30) keep all four as lines under the 80% rule.
      row("a", 150, "DBIT"), row("b", 75, "DBIT"), row("c", 40, "DBIT"), row("d", 45, "DBIT"),
    ], [
      row("a", 100, "DBIT"), row("b", 100, "DBIT"),
      row("c", 40, "CRDT"), row("g", 400, "DBIT"),
    ]);
    expect(result.expenses.lines.find(line => line.categoryId === "a"))
      .toMatchObject({ previousNetMinor: -100, changeMinor: 50, changePercent: 50 });
    expect(result.expenses.lines.find(line => line.categoryId === "b"))
      .toMatchObject({ previousNetMinor: -100, changeMinor: -25, changePercent: -25 });
    expect(result.expenses.lines.find(line => line.categoryId === "c"))
      .toMatchObject({ previousNetMinor: 40, changeMinor: 80, changePercent: null });
    expect(result.expenses.lines.find(line => line.categoryId === "d"))
      .toMatchObject({ previousNetMinor: 0, changeMinor: 45, changePercent: null });
    expect(result.expenses).toMatchObject({ totalMinor: -310, previousTotalMinor: -600, changeMinor: -290, changePercent: -48 });
    expect(result.income).toMatchObject({ totalMinor: 0, previousTotalMinor: 40, changeMinor: -40 });
    expect(result.hasPrevious).toBe(true);
  });

  it("rounds half-percent shares independently, and a tiny negative change becomes numeric zero rather than -0", () => {
    const result = summary([row("a", 1, "DBIT"), row("b", 7, "DBIT"), row("c", 10000, "DBIT")], [
      row("a", 1, "DBIT"), row("b", 7, "DBIT"), row("c", 10001, "DBIT"),
    ]);
    // The small categories' shares are not 12.5% of the total here; test those separately.
    const halves = summary([row("a", 1, "DBIT"), row("b", 7, "DBIT")]);
    expect(halves.expenses.lines.map(line => [line.categoryId, line.sharePercent])).toEqual([["b", 88], ["a", 13]]);
    expect(halves.expenses.lines.reduce((sum, line) => sum + line.sharePercent, 0)).toBe(101);
    expect(result.expenses.lines.find(line => line.categoryId === "c")?.changePercent).toBe(0);
    expect(Object.is(result.expenses.lines.find(line => line.categoryId === "c")?.changePercent, -0)).toBe(false);
    expect(result.expenses.changePercent).toBe(0);
    expect(Object.is(result.expenses.changePercent, -0)).toBe(false);
  });

  it("rounds a share just below an exact half down, even when amounts are large safe integers", () => {
    // 8 × part = whole − 1, so this share is strictly below 12.5%, not at the tie.
    const part = 1_125_899_906_842_623;
    const whole = 9_007_199_254_740_985;
    expect(part * 8).toBe(whole - 1);
    const result = summary([row("a", part, "DBIT"), row("b", whole - part, "DBIT")]);
    expect(result.expenses.lines.find(line => line.categoryId === "a")?.sharePercent).toBe(12);
  });

  it("returns no percentage against an empty previous month, and ignores excluded foreign rows but not counted foreign rows", () => {
    const counted = row("a", 150, "DBIT");
    const excludedForeign = row("own", 9999, "CRDT", { currency: "EUR", categoryIsOwnTransfer: true });
    const ignoredForeign = row("a", 9999, "DBIT", { currency: "EUR", excludedFromTotals: true });
    const result = summary([counted, excludedForeign, ignoredForeign], [excludedForeign, ignoredForeign]);
    expect(result.balance).toEqual({ incomeMinor: 0, expensesMinor: -150, remainderMinor: -150 });
    expect(result.hasPrevious).toBe(false);
    expect(result.expenses.lines[0]).toMatchObject({ previousNetMinor: 0, changeMinor: 150, changePercent: null });
    expect(result.expenses).toMatchObject({ previousTotalMinor: 0, changeMinor: 150, changePercent: null });
    expect(computeMonthSummary({ rows: [counted, row("b", 20, "DBIT", { currency: "EUR" })], previousRows: [], currency: "PLN", categoryName: id => names[id] }))
      .toEqual({ kind: "mixed-currencies" });
    expect(computeMonthSummary({ rows: [counted], previousRows: [row("b", 20, "DBIT", { currency: "EUR" })], currency: "PLN", categoryName: id => names[id] }))
      .toEqual({ kind: "mixed-currencies" });
  });

  it("does not mutate either month's rows and is deterministic", () => {
    const rows = Object.freeze([Object.freeze(row("a", 100, "DBIT")), Object.freeze(row("a", 20, "CRDT"))]);
    const previousRows = Object.freeze([Object.freeze(row("a", 50, "DBIT"))]);
    const input = { rows, previousRows, currency: "PLN", categoryName: (id: string) => names[id] };
    const first = computeMonthSummary(input);
    expect(computeMonthSummary(input)).toEqual(first);
    expect(rows.map(item => item.amountMinor)).toEqual([100, 20]);
    expect(previousRows.map(item => item.amountMinor)).toEqual([50]);
  });
});
