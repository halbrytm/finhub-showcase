/**
 * The planning screen's figures (.ai/specs/2026-10-19-budget-2027.md §4.7 „Totals”, §4.9; task
 * B4a; AC57, AC58): the whole year of one plan, 12 months side by side.
 *
 *   - per line: its 12 amounts, its refund row and its planned net (amount − refund, AC21), each
 *     with a calendar-year total (AC57);
 *   - the items' monthly sums: *wydatek* payments, *wydatek* refunds, *wpływ* payments — kept items
 *     only, **suggestions excluded** (§4.2, AC8); the refunds are those falling in this year — of
 *     this plan's items and of the previous year's plan's (`Plan.previousPlanItems`, AC30a) — and
 *     a refund of this plan's item in the next year is in none of them (`refund-year.ts`);
 *   - planned expenses and inflows per month;
 *   - the month's net = inflows − expenses, and the cumulative net = its running sum January → m,
 *     which has **no year total** (§4.7, AC58).
 *
 * Built on `month.ts`: the lines shown, their planned net and the month's planned expenses and
 * inflows are `budgetMonthView`'s, asked for each month with no transactions — the planned side of
 * the month screen does not read them — so the grid and the month screen cannot disagree. Figures
 * are in the side's orientation, as there: an expense or an item's payment is positive money out.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * Integer grosze throughout.
 */

import { budgetMonthView, type LineView, type MonthFigures } from "./month.ts";
import { exactSum } from "./pieces.ts";
import { itemRefundsIn } from "./refund-year.ts";
import type { CountedSide, Plan } from "./types.ts";

/** Twelve months and their calendar-year total. */
export interface GridRow {
  /** Index m − 1 for month m. */
  months: number[];
  /** Σ of the twelve. */
  totalMinor: number;
}

/** A Drobne member as the grid names it. */
export interface GridMember {
  categoryId: string;
  /** Retired, and kept in Drobne (§4.4, AC25). */
  retired: boolean;
}

/** One line of the grid. */
export interface GridLine {
  /** The category id, or `DROBNE_LINE_KEY`. */
  key: string;
  kind: "category" | "drobne";
  /** `null` for Drobne. */
  categoryId: string | null;
  side: CountedSide;
  /** A retired category's line kept to the year's end (AC27). */
  retired: boolean;
  /** amount(m), as stored. */
  amount: GridRow;
  /** refund(m), as stored (resolved, §11); zeros on a line that is not refunded. */
  refund: GridRow;
  /** Planned net(m) = amount(m) − refund(m) (AC21). */
  planned: GridRow;
  /** Drobne's members, in `Plan.drobneMembers` order; `null` for a category line. */
  members: GridMember[] | null;
}

export interface PlanGrid {
  year: number;
  /** The *Wydatki* lines, Drobne among them, as the month screen lists them. */
  expenseLines: GridLine[];
  /** The *Przychody* lines, likewise. */
  inflowLines: GridLine[];
  /** Σ kept *wydatek* items' payments per month. */
  itemExpensePayments: GridRow;
  /** Σ refunds per month of kept *wydatek* items, of this plan and of the previous year's, falling
   * in this year (AC30a). */
  itemExpenseRefunds: GridRow;
  /** Σ kept *wpływ* items' payments per month. */
  itemInflowPayments: GridRow;
  /** §4.8's planned expenses(m): Σ *Wydatki* lines' planned net + *wydatek* payments − refunds. */
  plannedExpenses: GridRow;
  /** §4.8's planned inflows(m): Σ *Przychody* lines + *wpływ* payments. */
  plannedInflows: GridRow;
  /** The month's net: planned inflows(m) − planned expenses(m). */
  net: GridRow;
  /** Σ of `net` from January to m. No year total (AC58). */
  cumulativeNet: number[];
}

function rowOf(months: number[]): GridRow {
  return { months, totalMinor: exactSum(months) };
}

function figuresOf(plan: Plan, month: number): MonthFigures {
  const figures = budgetMonthView({ plan, month, rows: [], pins: [], flags: [] }).figures;
  // With no rows there is no currency to mix; this cannot happen.
  if (figures.kind === "mixed-currencies") throw new Error("budget: planned figures have no currency");
  return figures;
}

function gridLines(perMonth: LineView[][]): GridLine[] {
  const first = perMonth[0] as LineView[];
  return first.map((line, index) => {
    const months = perMonth.map((views) => {
      const view = views[index];
      // The lines shown do not depend on the month (`month.ts`, placement by side and retirement).
      if (view === undefined || view.key !== line.key) {
        throw new Error("budget: the plan's lines differ between months");
      }
      return view;
    });
    return {
      key: line.key,
      kind: line.kind,
      categoryId: line.categoryId,
      side: line.side,
      retired: line.retired,
      amount: rowOf(months.map((view) => view.amountMinor)),
      refund: rowOf(months.map((view) => view.refundMinor)),
      planned: rowOf(months.map((view) => view.plannedMinor)),
      members:
        line.members === null
          ? null
          : line.members.map(({ categoryId, retired }) => ({ categoryId, retired })),
    };
  });
}

/** The planning grid of `plan` (the current plan, §4.2). */
export function planGrid(plan: Plan): PlanGrid {
  const figures = Array.from({ length: 12 }, (_, i) => figuresOf(plan, i + 1));

  const expensePayments: number[][] = Array.from({ length: 12 }, () => []);
  const expenseRefunds: number[][] = Array.from({ length: 12 }, () => []);
  const inflowPayments: number[][] = Array.from({ length: 12 }, () => []);
  for (const item of plan.items) {
    if (item.suggestion) continue;
    // `budgetMonthView` above has refused an amount that is not > 0; a month outside 1–12 has no
    // cell.
    for (const payment of item.payments) {
      const cell = (item.kind === "wydatek" ? expensePayments : inflowPayments)[payment.month - 1];
      if (cell === undefined) throw new Error(`budget: a payment month is 1–12, got ${payment.month}`);
      cell.push(payment.amountMinor);
    }
    if (item.kind !== "wydatek") continue;
    for (const refund of item.refunds) {
      if (expenseRefunds[refund.month - 1] === undefined) {
        throw new Error(`budget: a refund month is 1–12, got ${refund.month}`);
      }
    }
  }
  // The refunds falling in each month of this year, of this plan's items and of the previous
  // year's (AC30a, `refund-year.ts`), as `budgetMonthView` subtracts them.
  for (let month = 1; month <= 12; month++) {
    (expenseRefunds[month - 1] as number[]).push(
      ...itemRefundsIn(plan.year, month, plan.items, plan.previousPlanItems ?? []),
    );
  }

  const plannedExpenses = figures.map((month) => month.plannedExpensesMinor);
  const plannedInflows = figures.map((month) => month.plannedInflowsMinor);
  const net = plannedInflows.map((inflows, i) => exactSum([inflows, -(plannedExpenses[i] as number)]));
  const cumulativeNet: number[] = [];
  for (const value of net) {
    cumulativeNet.push(exactSum([cumulativeNet[cumulativeNet.length - 1] ?? 0, value]));
  }

  return {
    year: plan.year,
    expenseLines: gridLines(figures.map((month) => month.expenseLines)),
    inflowLines: gridLines(figures.map((month) => month.inflowLines)),
    itemExpensePayments: rowOf(expensePayments.map((cell) => exactSum(cell))),
    itemExpenseRefunds: rowOf(expenseRefunds.map((cell) => exactSum(cell))),
    itemInflowPayments: rowOf(inflowPayments.map((cell) => exactSum(cell))),
    plannedExpenses: rowOf(plannedExpenses),
    plannedInflows: rowOf(plannedInflows),
    net: rowOf(net),
    cumulativeNet,
  };
}
