/**
 * The planning grid's per-item rows, its row order and the Drobne members' reference totals
 * (.ai/specs/2026-10-19-budget-2027.md §4.9 amended 2026-10-27; task E4; AC57a, AC57d, AC57e; frames
 * W1 `s4IVF`, W1c `Ji1bV`). `grid.ts` gives the grid's sums; this gives what it does not: each
 * item's twelve cells, which item rows the grid shows, the order of every section, and the year
 * before's figure greyed beside an expanded Drobne's member.
 *
 *   - **Item cells** (AC57e): a month of an item holds its payments in that month and its refunds
 *     falling in that month of the grid's year (`refund-year.ts`). The cell shows their balance,
 *     payments − refunds, in the item's own orientation (positive is money out for a *wydatek*,
 *     money in for a *wpływ*); `shape` says whether it can be edited in place: only a month with no
 *     amount at all or exactly one payment and no refund is.
 *   - **Rows shown** (AC57d, §4.9 „Items”): every item of the plan, suggestions included (drawn
 *     greyed, in no sum, AC8), and every kept *wydatek* item of the previous year's plan with a
 *     refund falling in this year — with that refund only. A refund of this plan's item in the next
 *     year is in no cell; the row names its month (`nextYearRefundMonth`).
 *   - **Order** (AC57a, decision 12): in every section by the absolute planned year total, largest
 *     first; a row that counts in no planned figure (a suggestion) after every row that does, by
 *     the absolute total it would have. Ties by name, compared by the caller (the app's Polish
 *     collation is not this module's: no `Intl` here, as `money.ts` and `plural.ts` avoid it).
 *     The two item sections alone can be ordered otherwise (#214, `ItemOrder`): by the item's
 *     first or last payment month, the same suggestions-last rule and the same ties.
 *   - **Drobne members' reference** (§4.9 „Drobne expands”): a member's base net (§4.1) summed over
 *     the twelve months of the year before — the figure the prefill read when it gathered the
 *     category into Drobne (§4.7). In no sum.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * Integer grosze throughout.
 */

import { baseNetsOfYear, exactSum } from "./pieces.ts";
import { hasRefundIn, refundFallsIn, refundYear } from "./refund-year.ts";
import type { ItemKind, PieceInput, PlanItem } from "./types.ts";

/** How an item's month can be edited (W1 note, „Przegląd 2026-10-27”; AC57e). */
export type ItemCellShape =
  /** No payment and no refund: typing an amount creates a payment. */
  | "empty"
  /** Exactly one payment and no refund: edited in place, and draggable. */
  | "payment"
  /** Refunds only: shown with a plus, not edited in place. */
  | "refund"
  /** A payment and a refund: the balance with a refund dot; a click is the item form's (AC57e). */
  | "mixed"
  /** Two or more payments and no refund: their sum; a click is the item form's. */
  | "several";

/** One month of an item row. */
export interface ItemMonthCell {
  /** The item's payments in this month, as stored. */
  paymentsMinor: number[];
  /** The item's refunds falling in this month of the grid's year, as stored. */
  refundsMinor: number[];
  /** Σ payments − Σ refunds, in the item's orientation (AC57e: the balance). */
  balanceMinor: number;
  shape: ItemCellShape;
}

/** One item row of the grid. */
export interface ItemGridRow {
  itemId: string;
  /** The year of the plan the item belongs to: the grid's, or the year before's (AC57d). */
  planYear: number;
  kind: ItemKind;
  categoryId: string;
  /** A suggestion not yet kept: shown, in no sum (AC8). */
  suggestion: boolean;
  /** An item of the previous year's plan, shown for its refund falling in this year (AC57d). */
  fromPreviousYear: boolean;
  /** Twelve months, January first. */
  months: ItemMonthCell[];
  /** Σ of the twelve balances: payments − refunds within this year (W1 note: „Rok” = płatności
   * minus zwroty). */
  totalMinor: number;
  /** The earliest month of the next year in which a refund of this item falls (§4.9: „↪ zwrot w
   * {month year}”), or `null`. Always `null` for a previous year's item. */
  nextYearRefundMonth: number | null;
  /** The item's earliest payment, as `paymentMonthIndex` of its plan's year and the month, or
   * `null` with no payment (#214). Refunds never count. Read from the stored payments, so a
   * previous year's item (whose cells hold only its refunds here) has its own. */
  firstPaymentIndex: number | null;
  /** The item's latest payment, as `firstPaymentIndex`. */
  lastPaymentIndex: number | null;
}

/** A calendar month as one integer, so months of different years compare: `year × 12 + month − 1`
 * (`month` 1–12). */
export function paymentMonthIndex(year: number, month: number): number {
  return year * 12 + month - 1;
}

function shapeOf(payments: number, refunds: number): ItemCellShape {
  if (payments === 0) return refunds === 0 ? "empty" : "refund";
  if (refunds > 0) return "mixed";
  return payments === 1 ? "payment" : "several";
}

function checkMonth(month: number, what: string): void {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`budget: ${what} month is 1–12, got ${month}`);
  }
}

function rowOf(year: number, planYear: number, item: PlanItem, fromPreviousYear: boolean): ItemGridRow {
  const payments: number[][] = Array.from({ length: 12 }, () => []);
  const refunds: number[][] = Array.from({ length: 12 }, () => []);
  if (!fromPreviousYear) {
    for (const payment of item.payments) {
      checkMonth(payment.month, "a payment");
      (payments[payment.month - 1] as number[]).push(payment.amountMinor);
    }
  }
  let nextYearRefundMonth: number | null = null;
  // A *wpływ* saves no refunds (AC30c); none it may still carry counts anywhere (`refund-year.ts`).
  if (item.kind === "wydatek") {
    for (const refund of item.refunds) {
      checkMonth(refund.month, "a refund");
      if (refundFallsIn(planYear, refund, year, refund.month)) {
        (refunds[refund.month - 1] as number[]).push(refund.amountMinor);
      } else if (!fromPreviousYear && refundYear(planYear, refund) === year + 1) {
        nextYearRefundMonth = nextYearRefundMonth === null ? refund.month : Math.min(nextYearRefundMonth, refund.month);
      }
    }
  }
  let firstPaymentIndex: number | null = null;
  let lastPaymentIndex: number | null = null;
  for (const payment of item.payments) {
    const index = paymentMonthIndex(planYear, payment.month);
    firstPaymentIndex = firstPaymentIndex === null ? index : Math.min(firstPaymentIndex, index);
    lastPaymentIndex = lastPaymentIndex === null ? index : Math.max(lastPaymentIndex, index);
  }
  const months = payments.map((paid, index) => {
    const returned = refunds[index] as number[];
    return {
      paymentsMinor: paid,
      refundsMinor: returned,
      balanceMinor: exactSum([...paid, ...returned.map((amount) => 0 - amount)]),
      shape: shapeOf(paid.length, returned.length),
    };
  });
  return {
    itemId: item.id,
    planYear,
    kind: item.kind,
    categoryId: item.categoryId,
    suggestion: item.suggestion,
    fromPreviousYear,
    months,
    totalMinor: exactSum(months.map((month) => month.balanceMinor)),
    nextYearRefundMonth,
    firstPaymentIndex,
    lastPaymentIndex,
  };
}

/**
 * The item rows of the grid of `year`: every item of the plan (`items`, suggestions included), then
 * every kept *wydatek* of the previous year's plan (`previousItems`) with a refund falling in `year`
 * — the same items `itemRefundsIn` counts (AC30a, AC57d). Unordered: see `byPlannedYearTotal`.
 */
export function itemGridRows(
  year: number,
  items: readonly PlanItem[],
  previousItems: readonly PlanItem[],
): ItemGridRow[] {
  const rows = items.map((item) => rowOf(year, year, item, false));
  for (const item of previousItems) {
    if (item.suggestion || item.kind !== "wydatek" || !hasRefundIn(year - 1, item, year)) continue;
    rows.push(rowOf(year, year - 1, item, true));
  }
  return rows;
}

/** What `byPlannedYearTotal` reads of a row. */
export interface YearTotalKey<T> {
  /** The row's planned year total, any orientation (its absolute value orders). */
  total(row: T): number;
  /** Whether the row counts in the planned figures; one that does not (a suggestion) goes after
   * every one that does. */
  counts(row: T): boolean;
  /** The row's name, for ties. */
  name(row: T): string;
}

/**
 * `rows` in the grid's order (AC57a, decision 12): those that count first, then the rest; within
 * each, by the absolute year total, largest first; ties by `compareNames` on the names. A new
 * array; `rows` is not changed.
 */
export function byPlannedYearTotal<T>(
  rows: readonly T[],
  key: YearTotalKey<T>,
  compareNames: (a: string, b: string) => number,
): T[] {
  return [...rows].sort((a, b) => {
    const counts = Number(key.counts(b)) - Number(key.counts(a));
    if (counts !== 0) return counts;
    const size = Math.abs(key.total(b)) - Math.abs(key.total(a));
    if (size !== 0) return size;
    return compareNames(key.name(a), key.name(b));
  });
}

/** The item sections' orders (#214): „suma” is `byPlannedYearTotal` (AC57a), the default;
 * „pierwsza płatność” puts the earliest first payment on top; „ostatnia płatność” the latest last
 * payment. */
export type ItemOrder = "total" | "first" | "last";

/** What `byFirstPayment` and `byLastPayment` read of a row, besides the year total's key. */
export interface PaymentMonthKey<T> extends YearTotalKey<T> {
  /** The row's earliest payment month (`paymentMonthIndex`), or `null` with no payment. */
  firstPayment(row: T): number | null;
  /** The row's latest payment month, or `null` with no payment. */
  lastPayment(row: T): number | null;
}

/** `rows` by `month` of each, `earliest` or latest first; one with no payment after every one
 * with; the rest as `byPlannedYearTotal`: those that count first, then by the absolute year total,
 * largest first, then `compareNames`. */
function byPaymentMonth<T>(
  rows: readonly T[],
  key: PaymentMonthKey<T>,
  month: (row: T) => number | null,
  earliest: boolean,
  compareNames: (a: string, b: string) => number,
): T[] {
  return [...rows].sort((a, b) => {
    const counts = Number(key.counts(b)) - Number(key.counts(a));
    if (counts !== 0) return counts;
    const at = month(a);
    const bt = month(b);
    if (at !== bt) {
      if (at === null) return 1;
      if (bt === null) return -1;
      return earliest ? at - bt : bt - at;
    }
    const size = Math.abs(key.total(b)) - Math.abs(key.total(a));
    if (size !== 0) return size;
    return compareNames(key.name(a), key.name(b));
  });
}

/** `rows` with the earliest first payment on top (#214); see `byPaymentMonth`. A new array. */
export function byFirstPayment<T>(
  rows: readonly T[],
  key: PaymentMonthKey<T>,
  compareNames: (a: string, b: string) => number,
): T[] {
  return byPaymentMonth(rows, key, key.firstPayment, true, compareNames);
}

/** `rows` with the latest last payment on top (#214); see `byPaymentMonth`. A new array. */
export function byLastPayment<T>(
  rows: readonly T[],
  key: PaymentMonthKey<T>,
  compareNames: (a: string, b: string) => number,
): T[] {
  return byPaymentMonth(rows, key, key.lastPayment, false, compareNames);
}

/** `rows` in the item section's `order` (#214). */
export function byItemOrder<T>(
  order: ItemOrder,
  rows: readonly T[],
  key: PaymentMonthKey<T>,
  compareNames: (a: string, b: string) => number,
): T[] {
  if (order === "first") return byFirstPayment(rows, key, compareNames);
  if (order === "last") return byLastPayment(rows, key, compareNames);
  return byPlannedYearTotal(rows, key, compareNames);
}

/**
 * The base net (§4.1) of each of `categoryIds` summed over the twelve months of `year` (the year
 * before the plan's), in each category's side's orientation: the figure an expanded Drobne shows
 * greyed beside each member (§4.9). A category with no base piece that year has 0. `null` for every
 * category when any month of `year` has rows in another currency: that month has no figures (§8),
 * so neither has the year.
 */
export function yearBaseNets(
  input: PieceInput,
  year: number,
  categoryIds: readonly string[],
): Map<string, number | null> {
  const months = baseNetsOfYear(input, year);
  const result = new Map<string, number | null>();
  const mixed = months.some((month) => !(month instanceof Map));
  for (const categoryId of categoryIds) {
    if (mixed) {
      result.set(categoryId, null);
      continue;
    }
    result.set(categoryId, exactSum(months.map((month) =>
      (month as Map<string, { netMinor: number }>).get(categoryId)?.netMinor ?? 0)));
  }
  return result;
}
