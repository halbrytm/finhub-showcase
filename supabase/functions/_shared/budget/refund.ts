/**
 * A refunded line's refund row (.ai/specs/2026-10-19-budget-2027.md §4.4; task B4a; AC17, AC18,
 * AC19). The one copy of the formula (§11 „Decided by /cto”: refunds are stored resolved, every
 * month, and recomputed in the same transaction as any change they follow — B4b writes what these
 * functions return).
 *
 * refund(m) = p% × amount(m − n), in grosze, **rounded half up**: to the nearest grosz, a tie toward
 * +∞ — also for a negative amount (the spec's words; a prefilled amount can be below zero, B1's
 * `budget_line_months_amount_check`). Computed exactly with `bigint`: p × amount can pass 2^53
 * (amounts reach 15 digits, B1). When m − n falls before January, amount(m − n) is the previous
 * year's plan amount for that month if that plan has the line, else 0 (AC18). A month whose refund
 * is hand-edited (`refundEdited`) keeps its value; every other month is recomputed (AC19).
 *
 * Planned net(m) = amount(m) − refund(m) (AC21) is `month.ts`'s `LineView.plannedMinor`, read by
 * the month screen and the planning grid (`grid.ts`); it is not derived again here.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * Integer grosze throughout.
 */

import type { LineRefund, PlanLineMonth } from "./types.ts";

/** AC20's bounds; B1 checks them in the database too (`budget_lines_refund_percent_check`,
 * `budget_lines_refund_delay_check`). */
export const MAX_REFUND_PERCENT = 100;
export const MAX_REFUND_DELAY = 6;

/** Refuses p outside 0–100 or n outside 0–6, or either not a whole number (AC20). */
export function checkRefund(refund: LineRefund): void {
  if (!Number.isInteger(refund.percent) || refund.percent < 0 || refund.percent > MAX_REFUND_PERCENT) {
    throw new Error(`budget: a refund percentage is a whole number 0–100, got ${refund.percent}`);
  }
  if (!Number.isInteger(refund.delay) || refund.delay < 0 || refund.delay > MAX_REFUND_DELAY) {
    throw new Error(`budget: a refund delay is a whole number of months 0–6, got ${refund.delay}`);
  }
}

function checkAmount(value: number): void {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`budget: a line amount is an integer of grosze, got ${value}`);
  }
}

function checkTwelve(months: readonly unknown[], what: string): void {
  if (months.length !== 12) throw new Error(`budget: ${what} has 12 months, got ${months.length}`);
}

/** ⌊a / b⌋ for b > 0 (`bigint` division truncates toward zero). */
function floorDiv(a: bigint, b: bigint): bigint {
  const quotient = a / b;
  return a % b !== 0n && a < 0n ? quotient - 1n : quotient;
}

/**
 * p% × `amountMinor`, rounded half up: ⌊p × amount / 100 + ½⌋ = ⌊(2 × p × amount + 100) / 200⌋,
 * exact in `bigint`. A tie goes toward +∞ whatever the amount's sign (−0.5 grosza → 0, 0.5 → 1).
 * Its magnitude never exceeds the amount's, so the result is a safe integer.
 */
export function refundOf(percent: number, amountMinor: number): number {
  checkRefund({ percent, delay: 0 });
  checkAmount(amountMinor);
  const product = BigInt(percent) * BigInt(amountMinor);
  const rounded = floorDiv(2n * product + 100n, 200n);
  // `Number(0n)` is `0`, never `-0`.
  return Number(rounded);
}

/** What a refund row is computed from: one line of one year. */
export interface RefundRowsInput {
  /** The line's p and n. */
  refund: LineRefund;
  /** The line's 12 months as they stand (after the change the row follows): the amounts it reads,
   * and the refunds and flags it keeps where `refundEdited`. */
  months: readonly PlanLineMonth[];
  /** The previous year's 12 amounts of the same line (`amountMinor`, January first), or `null`
   * when there is no previous year's plan or that plan does not have the line (AC18: then 0). */
  previousAmounts: readonly number[] | null;
}

function resolveRows(input: RefundRowsInput, lastMonth: number): PlanLineMonth[] {
  const { refund, months, previousAmounts } = input;
  checkRefund(refund);
  checkTwelve(months, "a line");
  for (const month of months) {
    checkAmount(month.amountMinor);
    checkAmount(month.refundMinor);
  }
  if (previousAmounts !== null) {
    checkTwelve(previousAmounts, "the previous year's line");
    for (const amount of previousAmounts) checkAmount(amount);
  }
  return months.map((month, index) => {
    const m = index + 1;
    if (m > lastMonth || month.refundEdited) return { ...month };
    const source = m - refund.delay;
    const amount =
      source >= 1
        ? (months[source - 1] as PlanLineMonth).amountMinor
        : previousAmounts === null
          ? 0
          : (previousAmounts[12 + source - 1] as number);
    return { ...month, refundMinor: refundOf(refund.percent, amount) };
  });
}

/**
 * The line's 12 months with every refund that is not hand-edited recomputed (AC17, AC18, AC19);
 * amounts and both flags unchanged. Called after a change to the line's amounts, p or n.
 */
export function refundRows(input: RefundRowsInput): PlanLineMonth[] {
  return resolveRows(input, 12);
}

/**
 * The same line in **year Y+1** after a change in year Y (§11: an amount, p or n change also
 * recomputes year Y+1's first n months). `refund` and `months` are Y+1's line — its own p and n —
 * and `previousAmounts` is Y's 12 amounts as they now stand. Recomputes Y+1's months 1..n that are
 * not hand-edited (the only ones that read Y's amounts) and returns every other month unchanged.
 */
export function nextYearRefundRows(input: RefundRowsInput): PlanLineMonth[] {
  return resolveRows(input, input.refund.delay);
}
