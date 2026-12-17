import { compareRows, type Cursor } from "@shared/transactions/keyset.ts";
import type { ListSort } from "./query";

// The order of a one-month list (transaction list spec §4.6, AC21): chronological and by-category
// lists run newest first by resolved date, then id (`compareRows`); the two amount sorts run by the
// row's unsigned amount — largest first, or smallest first — and break a tie in the usual date-then-id
// order. Pure: no I/O. A row's amount is the one the list draws (`MatchedRow.amountMinor`, the sum of
// the matching parts under a category filter), in minor units of its own currency.

/** What the order reads of a row. */
export interface OrderedRow {
  amountMinor: number;
  resolvedDate: string;
  id: string;
}

/** The ordering of `sort`: a negative result means `a` comes before `b`. */
export function rowComparator(sort: ListSort): (a: OrderedRow, b: OrderedRow) => number {
  const byDate = (a: OrderedRow, b: OrderedRow) =>
    compareRows({ date: a.resolvedDate, id: a.id }, { date: b.resolvedDate, id: b.id });
  if (sort === "kwota-malejaco") return (a, b) => b.amountMinor - a.amountMinor || byDate(a, b);
  if (sort === "kwota-rosnaco") return (a, b) => a.amountMinor - b.amountMinor || byDate(a, b);
  return byDate;
}

/** Whether `sort` orders by amount, which a bare (date, id) cursor cannot place. */
export function ordersByAmount(sort: ListSort): boolean {
  return sort === "kwota-malejaco" || sort === "kwota-rosnaco";
}

/** A cursor that may also carry the amount of the row it names. A re-read in an amount sort sends the
 * amount with the cursors of the held range, so a row the server no longer has (a deleted cash entry)
 * still stands where it stood. Absent in the date sorts and on every cursor a page hands out. */
export type AmountCursor = Cursor & { amountMinor?: number };

/** `<cursor>~<amount in minor units>`: how an amount travels after the cursor string of a re-read. */
const AMOUNT_MARK = "~";
const WITH_AMOUNT = /^(.*)~(\d{1,15})$/;

/** `cursor` with `amountMinor` after it; `cursor` as it is when there is no amount to carry. */
export function cursorWithAmount(cursor: string, amountMinor: number | undefined): string {
  if (amountMinor === undefined || !Number.isSafeInteger(amountMinor) || amountMinor < 0) return cursor;
  return `${cursor}${AMOUNT_MARK}${amountMinor}`;
}

/** The inverse of `cursorWithAmount`: the bare cursor string and the amount after it, if any. */
export function splitCursorAmount(value: string): { cursor: string; amountMinor?: number } {
  const match = WITH_AMOUNT.exec(value);
  if (match === null) return { cursor: value };
  return { cursor: match[1]!, amountMinor: Number(match[2]) };
}

/** A key above every row the database can hold, and one below it, as cursors: the ends of the list.
 * A re-read (`kursor-od` / `kursor-do`) uses them for an end of the held run that is the end of the
 * list, so the answer also carries rows that appeared beyond it. Both are accepted by `parseCursor`.
 * `cursorRow` places them at the top and the bottom of the order of whichever sort is active. */
export const TOP_CURSOR = "9999-12-31_ffffffff-ffff-ffff-ffff-ffffffffffff";
export const BOTTOM_CURSOR = "0001-01-01_00000000-0000-0000-0000-000000000000";

/** An amount beyond any row's, whose differences are still ordinary numbers. */
const BEYOND = Number.MAX_SAFE_INTEGER;

/**
 * The row a cursor stands for, to compare other rows with. In the date order the cursor says it all.
 * In an amount order the cursor names a row by id, and the row's amount is read from `known`; a row
 * `known` no longer holds (deleted since) stands at the amount the cursor carries (`AmountCursor`), else
 * at 0, so the page still answers. The two end cursors (`TOP_CURSOR`, `BOTTOM_CURSOR`) name no row:
 * they stand beyond the first and the last row of the order, whatever the sort.
 */
export function cursorRow(
  sort: ListSort,
  cursor: AmountCursor,
  known: readonly OrderedRow[],
): OrderedRow {
  if (ordersByAmount(sort)) {
    const top = cursor.date === TOP_CURSOR.slice(0, 10) && cursor.id === TOP_CURSOR.slice(11);
    const bottom = cursor.date === BOTTOM_CURSOR.slice(0, 10) && cursor.id === BOTTOM_CURSOR.slice(11);
    if (top || bottom) {
      // The first row of "largest first" has the largest amount; of "smallest first", the smallest.
      const largestFirst = sort === "kwota-malejaco";
      const amountMinor = top === largestFirst ? BEYOND : -BEYOND;
      return { amountMinor, resolvedDate: cursor.date, id: cursor.id };
    }
  }
  const amountMinor = ordersByAmount(sort)
    ? (known.find((row) => row.id === cursor.id)?.amountMinor ?? cursor.amountMinor ?? 0)
    : 0;
  return { amountMinor, resolvedDate: cursor.date, id: cursor.id };
}
