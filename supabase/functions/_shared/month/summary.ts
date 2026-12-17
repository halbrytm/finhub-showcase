/**
 * The month computation of the Miesiąc screen (step 4.1 of
 * .ai/specs/2026-09-29-job1-close-the-month.md, §6.5 and AC32, "as computation"): Bilans miesiąca,
 * "Skąd przychodzą pieniądze" and "Gdzie idą pieniądze", from a month's rows and the previous
 * month's.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * Integer grosze throughout, never a float (R06); the only division is the rounding of a
 * percentage, done in integers. It returns data, not Polish sentences: the screen (step 4.2) draws
 * "−1 842,60 zł", "+20%" and the rest from these figures. The one string the spec fixes the form
 * of and that is a count with a noun, "{n} transakcji" in Polish plural forms, is here
 * (`IncomeLine.countLabel`, from `transactionCount` in `../plural.ts`). "Pozostałe {k} kategorii"
 * is not: the spec writes one form, which is wrong in Polish for k = 1 to 4 ("kategoria",
 * "kategorie"), so `ExpenseRest` carries k and the wording is left to the screen and its owner.
 *
 * It writes no netting and no exclusion rule of its own. Which rows count (§6.5: not excluded from
 * settlements), a category's net, and Przychody / Wydatki / Zostaje are `net.ts` (`categoryFlows`,
 * `computeTotals`), the same functions Transakcje's totals card uses, so the two screens cannot
 * disagree about what a month holds (AC13 against AC32). What this file adds is the ordering, the
 * top five, the shares and the comparison with the previous month.
 *
 * Signs. A figure of a category or a total is a signed net, as in `net.ts`: a category in "Gdzie"
 * has `netMinor < 0`, Wydatki is `<= 0`. A *change* is the other way round, as frame 12 draws it
 * ("−1 842,60 zł" with "+312,40 zł · +20%" beneath it): `changeMinor` is how much *more* the month
 * holds of that figure than the previous one did, in magnitude, so a positive change in "Gdzie" is
 * more spent. For "Gdzie" that is `previousNetMinor − netMinor`; for "Skąd", `total − previous
 * total`.
 *
 * Readings applied where §6.5 is silent. Each is repeated in the step's report so that it can be
 * changed in one place:
 *   - Ties. Two categories with equal nets have no order in the spec. They are broken as
 *     `transactions/group.ts` breaks them in the by-category view — by name folded for search
 *     (`foldForSearch`), then by name, then by id — so a category sits in the same place on both
 *     screens. The names come from the caller (`categoryName`); they are read for this alone.
 *     Where the tie falls on the cut-off between the top five and "Pozostałe", it decides which
 *     category is shown by name.
 *   - Rounding. "Percentages are rounded to whole numbers": to the nearest, a half rounding up in
 *     magnitude (as `categorise/frequent.ts` rounds its shares). For a negative change that means
 *     away from zero, so that a fall of 17,5% reads −18% as a rise of 17,5% reads +18%.
 *   - "Pozostałe {k} kategorii". Its net is the sum of the nets of its k categories, and its
 *     "same category's net in the previous month" is the sum of *those* categories' previous nets
 *     (a category with no counted row in the previous month has a net of 0). So the change rows
 *     of "Gdzie" need not add up to the total's change: a category that was spent on last month
 *     and is not spent on this month belongs to no row, but is in the previous Wydatki.
 *   - A category with no counted row in the previous month has a previous net of 0 (§6.5 names
 *     "the previous net was 0" as a case of its own), so its change is its whole figure and its
 *     percent is omitted. The same arithmetic holds for a previous month with no counted row at
 *     all; `hasPrevious` says so, so that whether the screen then draws a comparison is the
 *     screen's decision to take, not this function's.
 *   - "Bez kategorii" is a category like any other here (§6.5: "one pseudo-category"): it is ranked
 *     by its net, may be in the top five, and has `categoryId: null`.
 *   - "Skąd" lists every category with a positive net; §6.5 gives it no cut-off. Its total's
 *     change is an amount only; §6.5 asks for an amount and a percent of "Gdzie" alone.
 *
 * Currencies: one, the `currency` argument, as in `net.ts`. When a row that counts, in either
 * month, is not in it, the result is `{ kind: "mixed-currencies" }` for the whole summary — the
 * spec has no rule for a figure over several currencies (an open product question), so none is
 * invented. An amount that is not a non-negative integer throws, as in `net.ts`.
 */

import {
  categoryFlows,
  computeTotals,
  isMixedCurrencies,
  type CategoryFlow,
  type MixedCurrencies,
  type NetRow,
  type Totals,
} from "./net.ts";
import { transactionCount } from "../plural.ts";
import { foldForSearch } from "../transactions/filter.ts";
import { UNCATEGORISED_NAME, UNKNOWN_CATEGORY_NAME } from "../transactions/group.ts";

/** "Gdzie idą pieniądze" names the largest categories until their running share of Wydatki reaches
 * this fraction, the crossing one included, and folds the rest into "Pozostałe" (§6.5; owner,
 * 2026-10-29, was a fixed top 5). A ratio of integers, so the comparison is exact in grosze. */
export const EXPENSE_SHOWN_SHARE = { numerator: 4, denominator: 5 } as const;

/** How many of `spends` (unsigned, largest first, summing to `total`) are named lines: the shortest
 * prefix whose sum reaches `EXPENSE_SHOWN_SHARE` of `total`, plus the one left over when exactly one
 * would be — "Pozostałe" stands for at least two categories (/pm-cpo, 2026-10-29). BigInt: a sum
 * times the denominator can pass 2^53 for amounts that are still safe integers. */
export function shownExpenseCount(spends: readonly number[], total: number): number {
  const target = BigInt(total) * BigInt(EXPENSE_SHOWN_SHARE.numerator);
  const denominator = BigInt(EXPENSE_SHOWN_SHARE.denominator);
  let count = 0;
  let sum = 0n;
  while (count < spends.length && sum * denominator < target) {
    sum += BigInt(spends[count]!);
    count++;
  }
  return spends.length - count === 1 ? spends.length : count;
}

/** A transaction, as far as the month summary reads it: what netting reads, plus its category's
 * colour group, which §6.5 lists among the inputs and AC46 draws every segment and dot in. */
export interface MonthRow extends NetRow {
  /** `categories.color_group`, the slug (§6.4), of the row's category; `null` for a row with no
   * category. Rows of one category carry the same slug; the first row seen is the one read. */
  colorGroup: string | null;
}

export interface MonthSummaryInput {
  /** The one currency every figure is in. */
  currency: string;
  /** The selected month's rows — all of them, excluded ones too; which count is `net.ts`'s rule. */
  rows: readonly MonthRow[];
  /** The previous month's rows, the whole month ("the current month (to date) is compared with
   * the full previous month, as drawn", §6.5). Empty for the first month the app holds. */
  previousRows: readonly MonthRow[];
  /** A category's name, or `undefined` for an id the caller does not know. Used only to order
   * categories of equal net. */
  categoryName: (categoryId: string) => string | undefined;
}

/** One line of "Skąd przychodzą pieniądze". */
export interface IncomeLine {
  /** `null` is "Bez kategorii". */
  categoryId: string | null;
  colorGroup: string | null;
  /** The category's net, in grosze; always greater than 0 here. */
  netMinor: number;
  /** Its share of Przychody, a whole percent. Shares need not add up to 100 (§6.5). */
  sharePercent: number;
  /** How many counted rows the net covers, in both directions. */
  count: number;
  /** `count` with its noun in the Polish plural form: "1 transakcja", "2 transakcje", "5 transakcji". */
  countLabel: string;
}

/** One line of "Gdzie idą pieniądze" that stands for one category. */
export interface ExpenseLine {
  /** `null` is "Bez kategorii". */
  categoryId: string | null;
  colorGroup: string | null;
  /** The category's net, in grosze; always less than 0 here. */
  netMinor: number;
  /** Its share of Wydatki, a whole percent. */
  sharePercent: number;
  /** The same category's net in the previous month; 0 when it had no counted row. May be positive. */
  previousNetMinor: number;
  /** `previousNetMinor − netMinor`: positive when more was spent than in the previous month. */
  changeMinor: number;
  /** `changeMinor` as a whole percent of the previous spending; `null` ("omitted") when the
   * previous net was 0 or of the opposite sign, that is, not negative. */
  changePercent: number | null;
}

/** One of the k categories "Pozostałe" stands for, as an expanded line draws it (#95): the same
 * order as the list (largest spending first, the ties of the header), no month-on-month change. */
export interface ExpenseRestMember {
  /** `null` is "Bez kategorii". */
  categoryId: string | null;
  colorGroup: string | null;
  /** The category's net, in grosze; always less than 0 here. */
  netMinor: number;
  /** Its share of Wydatki, a whole percent, rounded as an `ExpenseLine`'s is. */
  sharePercent: number;
}

/** The last line of "Gdzie": "Pozostałe {k} kategorii". Present only when at least two
 * negative-net categories fall outside `EXPENSE_SHOWN_SHARE` (`shownExpenseCount`). */
export interface ExpenseRest {
  /** k: how many categories it stands for. The screen words it ("Pozostałe 51 kategorii"). */
  categoryCount: number;
  /** The sum of the k nets. Less than 0. */
  netMinor: number;
  /** Its share of Wydatki, a whole percent. */
  sharePercent: number;
  /** The sum of the same k categories' previous nets. */
  previousNetMinor: number;
  /** `previousNetMinor − netMinor`. */
  changeMinor: number;
  /** As for an `ExpenseLine`, with the summed previous net. */
  changePercent: number | null;
  /** The k categories themselves, in list order (`members.length === categoryCount`). They are
   * outside `ExpenseSection.lines`, so the bar keeps its one "Pozostałe" segment (#95). */
  members: ExpenseRestMember[];
}

/** What the footnote of "Gdzie" shows for the top category: "brutto … , zwroty …". */
export interface TopCategoryFlows {
  /** `null` is "Bez kategorii". */
  categoryId: string | null;
  /** Σ DBIT of its counted rows ("brutto"), unsigned. */
  grossMinor: number;
  /** Σ CRDT of its counted rows ("zwroty"), unsigned. The net is `returnsMinor − grossMinor`. */
  returnsMinor: number;
}

export interface IncomeSection {
  /** Przychody: the same figure as `MonthSummary.balance.incomeMinor`. */
  totalMinor: number;
  /** The previous month's Przychody. */
  previousTotalMinor: number;
  /** `totalMinor − previousTotalMinor`: positive when more came in than in the previous month. */
  changeMinor: number;
  /** Positive-net categories, largest first. */
  lines: IncomeLine[];
}

export interface ExpenseSection {
  /** Wydatki, signed: the same figure as `MonthSummary.balance.expensesMinor`. Zero or less. */
  totalMinor: number;
  /** The previous month's Wydatki, signed. */
  previousTotalMinor: number;
  /** `previousTotalMinor − totalMinor`: positive when more was spent than in the previous month. */
  changeMinor: number;
  /** `changeMinor` as a whole percent of the previous Wydatki; `null` when that was 0. */
  changePercent: number | null;
  /** The negative-net categories that make up `EXPENSE_SHOWN_SHARE` of Wydatki
   * (`shownExpenseCount`), the largest spending first. */
  lines: ExpenseLine[];
  rest: ExpenseRest | null;
  /** The first of `lines`, with its gross and returns; `null` when there are no lines. */
  topCategory: TopCategoryFlows | null;
}

export interface MonthSummary {
  /** Absent: the other member of the result, `MixedCurrencies`, is told apart by having one. */
  kind?: undefined;
  currency: string;
  /** Bilans miesiąca: Przychody, Wydatki, Zostaje. */
  balance: Totals;
  /** Whether the previous month had at least one row that counts. When it had none, every change
   * above is the whole figure against 0 and no percent is given. */
  hasPrevious: boolean;
  income: IncomeSection;
  expenses: ExpenseSection;
}

/** `part` as a whole percent of `whole`, to the nearest with a half rounding up. Both are
 * non-negative safe integers, `whole` greater than 0. Exact for every such pair: the arithmetic is
 * BigInt, because `part * 200` passes 2^53 for amounts that are still safe integers, and a double
 * would then round a share just under a half (8 × part = whole − 1) up to it. The result goes
 * back to a number; it is exact up to 2^53, which a percent of a real month never approaches (a
 * change of more than 9 × 10^13 times the previous figure would). */
function roundedPercent(part: number, whole: number): number {
  const denominator = BigInt(whole) * 2n;
  return Number((BigInt(part) * 200n + BigInt(whole)) / denominator);
}

/** As `roundedPercent`, for a signed part: a half rounds away from zero, and a result of zero has
 * no sign. `whole` is greater than 0. */
function roundedSignedPercent(part: number, whole: number): number {
  const magnitude = roundedPercent(Math.abs(part), whole);
  return part < 0 && magnitude !== 0 ? -magnitude : magnitude;
}

function compareText(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

interface Entry {
  flow: CategoryFlow;
  netMinor: number;
  name: string;
}

/** The order of equal nets: see "Ties" in the header. */
function compareTies(a: Entry, b: Entry): number {
  return (
    compareText(foldForSearch(a.name), foldForSearch(b.name)) ||
    compareText(a.name, b.name) ||
    compareText(a.flow.categoryId ?? "", b.flow.categoryId ?? "")
  );
}

/**
 * Bilans, "Skąd" and "Gdzie" for one month, compared with the previous one. See the header for
 * the readings applied where §6.5 is silent.
 */
export function computeMonthSummary(input: MonthSummaryInput): MonthSummary | MixedCurrencies {
  const { currency, rows, previousRows, categoryName } = input;

  const flows = categoryFlows(rows, currency);
  const previousFlows = categoryFlows(previousRows, currency);
  const balance = computeTotals(rows, currency);
  const previousBalance = computeTotals(previousRows, currency);
  if (
    isMixedCurrencies(flows) ||
    isMixedCurrencies(previousFlows) ||
    isMixedCurrencies(balance) ||
    isMixedCurrencies(previousBalance)
  ) {
    return { kind: "mixed-currencies" };
  }

  const previousNets = new Map<string | null, number>();
  for (const flow of previousFlows) {
    previousNets.set(flow.categoryId, flow.creditMinor - flow.debitMinor);
  }
  const previousNetOf = (categoryId: string | null): number => previousNets.get(categoryId) ?? 0;

  const colorGroups = new Map<string | null, string | null>();
  for (const row of rows) {
    if (!colorGroups.has(row.categoryId)) colorGroups.set(row.categoryId, row.colorGroup);
  }
  const colorGroupOf = (categoryId: string | null): string | null =>
    colorGroups.get(categoryId) ?? null;

  const entries: Entry[] = flows.map((flow) => ({
    flow,
    netMinor: flow.creditMinor - flow.debitMinor,
    name:
      flow.categoryId === null
        ? UNCATEGORISED_NAME
        : (categoryName(flow.categoryId) ?? UNKNOWN_CATEGORY_NAME),
  }));

  // Skąd: positive nets, largest first.
  const incomeTotal = balance.incomeMinor;
  const incomeEntries = entries
    .filter((entry) => entry.netMinor > 0)
    .sort((a, b) => b.netMinor - a.netMinor || compareTies(a, b));
  const incomeLines: IncomeLine[] = incomeEntries.map(({ flow, netMinor }) => ({
    categoryId: flow.categoryId,
    colorGroup: colorGroupOf(flow.categoryId),
    netMinor,
    sharePercent: roundedPercent(netMinor, incomeTotal),
    count: flow.count,
    countLabel: transactionCount(flow.count),
  }));

  // Gdzie: negative nets, the largest spending (the most negative net) first.
  const expenseTotal = balance.expensesMinor;
  const expenseEntries = entries
    .filter((entry) => entry.netMinor < 0)
    .sort((a, b) => a.netMinor - b.netMinor || compareTies(a, b));
  const changePercentOf = (changeMinor: number, previousNetMinor: number): number | null =>
    previousNetMinor < 0 ? roundedSignedPercent(changeMinor, -previousNetMinor) : null;

  const shownCount = shownExpenseCount(expenseEntries.map((entry) => -entry.netMinor), -expenseTotal);
  const expenseLines: ExpenseLine[] = expenseEntries
    .slice(0, shownCount)
    .map(({ flow, netMinor }) => {
      const previousNetMinor = previousNetOf(flow.categoryId);
      const changeMinor = previousNetMinor - netMinor;
      return {
        categoryId: flow.categoryId,
        colorGroup: colorGroupOf(flow.categoryId),
        netMinor,
        sharePercent: roundedPercent(-netMinor, -expenseTotal),
        previousNetMinor,
        changeMinor,
        changePercent: changePercentOf(changeMinor, previousNetMinor),
      };
    });

  const restEntries = expenseEntries.slice(shownCount);
  let rest: ExpenseRest | null = null;
  if (restEntries.length > 0) {
    let netMinor = 0;
    let previousNetMinor = 0;
    for (const entry of restEntries) {
      netMinor += entry.netMinor;
      previousNetMinor += previousNetOf(entry.flow.categoryId);
    }
    const changeMinor = previousNetMinor - netMinor;
    rest = {
      categoryCount: restEntries.length,
      netMinor,
      sharePercent: roundedPercent(-netMinor, -expenseTotal),
      previousNetMinor,
      changeMinor,
      changePercent: changePercentOf(changeMinor, previousNetMinor),
      members: restEntries.map(({ flow, netMinor: memberNet }) => ({
        categoryId: flow.categoryId,
        colorGroup: colorGroupOf(flow.categoryId),
        netMinor: memberNet,
        sharePercent: roundedPercent(-memberNet, -expenseTotal),
      })),
    };
  }

  const top = expenseEntries[0];
  const expenseChange = previousBalance.expensesMinor - expenseTotal;

  return {
    currency,
    balance,
    hasPrevious: previousFlows.length > 0,
    income: {
      totalMinor: incomeTotal,
      previousTotalMinor: previousBalance.incomeMinor,
      changeMinor: incomeTotal - previousBalance.incomeMinor,
      lines: incomeLines,
    },
    expenses: {
      totalMinor: expenseTotal,
      previousTotalMinor: previousBalance.expensesMinor,
      changeMinor: expenseChange,
      changePercent: changePercentOf(expenseChange, previousBalance.expensesMinor),
      lines: expenseLines,
      rest,
      topCategory:
        top === undefined
          ? null
          : {
              categoryId: top.flow.categoryId,
              grossMinor: top.flow.debitMinor,
              returnsMinor: top.flow.creditMinor,
            },
    },
  };
}
