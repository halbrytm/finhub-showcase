/**
 * Which year an item's refund counts in (.ai/specs/2026-10-19-budget-2027.md §4.5 amended
 * 2026-10-27, AC30, AC30a–b; task B7). A *wydatek*'s refund falls in a month of its plan's year or
 * of the next one; a refund in the next year counts in no figure of its own plan and in the next
 * year's planned expenses as a refund of that item, whether or not that year has a plan (§4.8).
 *
 * The rule, whole: a refund's year = its item's plan year + `yearOffset` (0 or 1; absent = 0,
 * the default of `budget_item_refunds.year_offset`). This is its one TypeScript copy: the month
 * screen, the grid, item progress, the month loader and the pin picker ask here. The one SQL copy
 * is the baseline insert in `supabase/migrations/20261027130000_budget_refunds_next_year.sql`
 * (`p.year + r.year_offset = v_plan.year`), the same sum.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

import type { ItemRefund, PlanItem } from "./types.ts";

/** A refund's `yearOffset` as stored: 0 when absent. Refuses anything but 0 or 1, as the
 * database's `budget_item_refunds_year_offset_check` does (AC30). */
export function refundYearOffset(refund: ItemRefund): 0 | 1 {
  const offset = refund.yearOffset ?? 0;
  if (offset !== 0 && offset !== 1) {
    throw new Error(`budget: a refund's yearOffset is 0 or 1, got ${String(offset)}`);
  }
  return offset;
}

/** The calendar year `refund` of an item of the plan of `planYear` counts in. */
export function refundYear(planYear: number, refund: ItemRefund): number {
  return planYear + refundYearOffset(refund);
}

/** `refund` of an item of the plan of `planYear` falls in `month` of `year`. */
export function refundFallsIn(
  planYear: number,
  refund: ItemRefund,
  year: number,
  month: number,
): boolean {
  return refundYear(planYear, refund) === year && refund.month === month;
}

/** An item has a refund falling somewhere in `year`. */
export function hasRefundIn(planYear: number, item: PlanItem, year: number): boolean {
  return item.refunds.some((refund) => refundYear(planYear, refund) === year);
}

/**
 * The planned item refunds of month `month` of the plan of `year` (§4.8: refunds in m of *wydatek*
 * items of this plan and of the previous year's plan): every refund falling in (year, month) of a
 * kept *wydatek* among `items` (this plan's) and `previousItems` (the plan of `year − 1`'s).
 * Suggestions count in no planned figure (AC8). Amounts as stored, unsigned.
 */
export function itemRefundsIn(
  year: number,
  month: number,
  items: readonly PlanItem[],
  previousItems: readonly PlanItem[],
): number[] {
  const amounts: number[] = [];
  const add = (planYear: number, list: readonly PlanItem[]) => {
    for (const item of list) {
      if (item.suggestion || item.kind !== "wydatek") continue;
      for (const refund of item.refunds) {
        if (refundFallsIn(planYear, refund, year, month)) amounts.push(refund.amountMinor);
      }
    }
  };
  add(year, items);
  add(year - 1, previousItems);
  return amounts;
}
