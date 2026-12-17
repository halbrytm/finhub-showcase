/**
 * The savings chart's 12-month window over a longer history (.ai/specs/2026-10-24-savings-detail.md §4.2
 * „More history”, „Year boundary”, §7, §8; AC12a, AC12c, AC12d; task S4, #163).
 *
 * THE HISTORY. The loader reads every position's whole history, and `buildSavings` computes every month
 * from the oldest month in which any position has data up to today's month — never fewer than the 12 the
 * chart always shows (`SAVINGS_MONTH_COUNT`): with a shorter history the oldest months simply have no data
 * („gaps on the left”, §8). Those months are `SavingsView.months`; this module never computes a figure.
 *
 * THE WINDOW. The chart shows 12 consecutive months of that history, named by the month it ends at. It ends
 * at the current month by default and can be panned back by whole months, never past the current month and
 * never so far that it starts before the history's first month (AC12a). With 12 months of history or fewer
 * there is exactly one window, so panning does nothing (§8). Every window is therefore a 12-month slice of
 * `SavingsView.months`, and „the window ends at the current month” is the address without a window.
 *
 * Dependency-free with no I/O and no clock (`today` is an input).
 */

import { shiftMonth } from "../calendar.ts";
import { countedEntries, requireDay } from "./month-end.ts";
import { savingsManualItems, savingsStatementAccounts } from "./positions.ts";
import { SAVINGS_MONTH_COUNT, savingsMonths } from "./series.ts";
import type { ManualItemInput, StatementAccountInput } from "./types.ts";

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

function requireMonth(value: string): string {
  if (!MONTH_PATTERN.test(value)) throw new Error(`savings: not a month key: ${value}`);
  return value;
}

/** `to − from` in whole months (negative when `to` is before `from`). */
export function monthsBetween(from: string, to: string): number {
  requireMonth(from);
  requireMonth(to);
  return (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + (Number(to.slice(5, 7)) - Number(from.slice(5, 7)));
}

/**
 * The earliest month in which any position has data (§4.1 „No data”): a manual item's first counted
 * entry (an archived item counts only its entries before its archive month, `countedEntries`), a statement
 * account's oldest booked row — only for an account with an upload, the only kind that is a position and
 * has a balance. `null` when no position has any.
 */
export function oldestDataMonth(
  manualItems: readonly ManualItemInput[],
  statementAccounts: readonly StatementAccountInput[],
): string | null {
  let oldest: string | null = null;
  const consider = (month: string) => {
    if (oldest === null || month < oldest) oldest = month;
  };
  for (const item of savingsManualItems(manualItems)) {
    for (const entry of countedEntries(item)) consider(entry.asOf.slice(0, 7));
  }
  for (const account of savingsStatementAccounts(statementAccounts)) {
    if (account.oldestBookingDate !== null) consider(requireDay(account.oldestBookingDate, "an account's oldest booking_date").slice(0, 7));
  }
  return oldest;
}

/**
 * The months `buildSavings` computes (§7): from the oldest month with any position's data, or from 11
 * months before today's month when that is earlier, through today's month, oldest first. Data dated after
 * today's month moves nothing.
 */
export function savingsHistoryMonths(
  today: string,
  manualItems: readonly ManualItemInput[],
  statementAccounts: readonly StatementAccountInput[],
): string[] {
  requireDay(today, "today");
  const current = today.slice(0, 7);
  const oldest = oldestDataMonth(manualItems, statementAccounts);
  const count = oldest === null ? SAVINGS_MONTH_COUNT : Math.max(SAVINGS_MONTH_COUNT, monthsBetween(oldest, current) + 1);
  return savingsMonths(today, count);
}

function requireHistory(months: readonly string[]): void {
  if (months.length === 0) throw new Error("savings: no months");
}

/** Whether the window can move at all: more than 12 months of history (§8). */
export function canPan(months: readonly string[]): boolean {
  return months.length > SAVINGS_MONTH_COUNT;
}

/** The months a window can end at, oldest first: the 12th month of the history through the current one. */
export function windowEnds(months: readonly string[]): string[] {
  requireHistory(months);
  return months.slice(Math.min(SAVINGS_MONTH_COUNT, months.length) - 1);
}

/** The current month: the history's last. */
export function currentMonthOf(months: readonly string[]): string {
  requireHistory(months);
  return months[months.length - 1] as string;
}

/**
 * The window's end month for an address or a gesture: `end` when a window can end there; the current month
 * for `null` (the default) — and for anything else, so that a stray value shows the default window, as a
 * stray selected month selects nothing (`parseSelected`).
 */
export function resolveWindowEnd(months: readonly string[], end: string | null | undefined): string {
  const ends = windowEnds(months);
  return typeof end === "string" && ends.includes(end) ? end : currentMonthOf(months);
}

/** The window ending at `end` moved by `delta` months (negative is back in time), stopped at both bounds. */
export function shiftWindowEnd(months: readonly string[], end: string | null, delta: number): string {
  if (!Number.isSafeInteger(delta)) throw new Error(`savings: a window moves by whole months, got ${delta}`);
  const ends = windowEnds(months);
  const at = ends.indexOf(resolveWindowEnd(months, end));
  return ends[Math.min(ends.length - 1, Math.max(0, at + delta))] as string;
}

/** The 12 months of the window ending at `end` (the current month for `null`), oldest first; the whole
 * history when it is shorter (never, from `savingsHistoryMonths`). */
export function windowMonths(months: readonly string[], end: string | null = null): string[] {
  const last = months.indexOf(resolveWindowEnd(months, end));
  return months.slice(Math.max(0, last - (SAVINGS_MONTH_COUNT - 1)), last + 1);
}

/** Whether the window ending at `end` ends at the current month (the default window). */
export function isCurrentWindow(months: readonly string[], end: string | null): boolean {
  return resolveWindowEnd(months, end) === currentMonthOf(months);
}

/** How many months `month` lies before the current month (0 for the current month). */
export function monthsBack(months: readonly string[], month: string): number {
  return monthsBetween(month, currentMonthOf(months));
}

/** AC12d: where a window's December meets the following January. */
export interface YearBoundary {
  /** Index of the January within the window (≥ 1): the line runs between bars `index − 1` and `index`. */
  index: number;
  /** The year on the left of the line, `2025`. */
  before: string;
  /** The year on the right of the line, `2026`. */
  after: string;
}

/**
 * AC12d: the December → January boundary inside `window` (consecutive months, oldest first), or `null` when
 * the window spans none — a window starting in January, or one shorter than a year that does not reach a
 * January. Twelve consecutive months hold at most one such boundary.
 */
export function yearBoundary(window: readonly string[]): YearBoundary | null {
  for (let index = 1; index < window.length; index += 1) {
    const month = requireMonth(window[index] as string);
    const previous = requireMonth(window[index - 1] as string);
    if (month.endsWith("-01") && previous === shiftMonth(month, -1)) {
      return { index, before: previous.slice(0, 4), after: month.slice(0, 4) };
    }
  }
  return null;
}

/** Every December → January boundary in `months` (the history), as indices of the January. */
export function yearBoundaries(months: readonly string[]): YearBoundary[] {
  const found: YearBoundary[] = [];
  for (let index = 1; index < months.length; index += 1) {
    const month = months[index] as string;
    if (month.endsWith("-01")) found.push({ index, before: (months[index - 1] as string).slice(0, 4), after: month.slice(0, 4) });
  }
  return found;
}
