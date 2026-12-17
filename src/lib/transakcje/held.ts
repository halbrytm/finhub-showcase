import { encodeCursor, type Cursor } from "@shared/transactions/keyset.ts";
import type { ListSort } from "./query";
import {
  BOTTOM_CURSOR,
  TOP_CURSOR,
  cursorRow,
  cursorWithAmount,
  rowComparator,
  splitCursorAmount,
  type AmountCursor,
  type OrderedRow,
} from "./row-order";
import type { DayNetView, PageView, RowView } from "./view";

// What the transaction list holds in the browser, and how a page the server sent changes it (task 3b,
// transaction list spec §4.1, §4.2). Pure functions over plain data, so the rules are testable
// without a DOM: `transaction-list.tsx` only calls them and draws the result.
//
// The held run is in the order of the list's sort (`rowComparator`: newest first by date, or by amount
// in the two amount sorts) and is contiguous: its two cursors say whether more rows lie
// above (`previous`) and below (`next`). Pages are merged by id and by key, never by position, so
// two answers that arrive in either order leave the same run.

/** The run of rows the list holds. */
export interface HeldList {
  rows: RowView[];
  /** The net of every matching row of each date held (the whole day's, not the held part's). */
  dayNets: Record<string, DayNetView>;
  /** The cursor to ask for older rows with (`po`), or `null` at the end. */
  next: string | null;
  /** The cursor to ask for newer rows with (`przed`), or `null` at the top. */
  previous: string | null;
}

/** The start of a list from the page the server rendered. */
export function heldOf(page: Pick<PageView, "rows" | "dayNets" | "next" | "previous">): HeldList {
  return { rows: page.rows, dayNets: page.dayNets, next: page.next, previous: page.previous };
}

/** The ordering key of a row, which is also its cursor. */
export function keyOf(row: Pick<RowView, "resolvedDate" | "id">): Cursor {
  return { date: row.resolvedDate, id: row.id };
}

export { BOTTOM_CURSOR, TOP_CURSOR };

/** What the order of the list reads of a held row. The two amount sorts read the amount the server
 * sent with each row (`RowView.amountMinor`); in the date order it is not read. */
function orderOf(row: RowView): OrderedRow {
  return { amountMinor: row.amountMinor ?? 0, resolvedDate: row.resolvedDate, id: row.id };
}

/** A held row's cursor for a re-read. In the two amount sorts the row's amount goes with it
 * (`RowView.amountMinor`, set only on those pages): the server places a cursor by the amount of the
 * row it names, and a row deleted since (a cash entry) is no longer there to ask — without the amount
 * the range would end at amount 0. In the date sorts the row has no `amountMinor`, and the cursor is
 * the bare (date, id) as before. */
function rangeCursorOf(row: RowView): string {
  return cursorWithAmount(encodeCursor(keyOf(row)), row.amountMinor);
}

/** The range a re-read asks for: from the first held row to the last, with an end that is the list's
 * end left open (the end cursors mean the ends of the list under any `sort`). `null` when nothing is
 * held. */
export function rangeOf(held: HeldList): { from: string; to: string } | null {
  const first = held.rows[0];
  const last = held.rows.at(-1);
  if (first === undefined || last === undefined) return null;
  return {
    from: held.previous === null ? TOP_CURSOR : rangeCursorOf(first),
    to: held.next === null ? BOTTOM_CURSOR : rangeCursorOf(last),
  };
}

/** The rows of `fresh` that `held` does not already have. */
function unseen(rows: readonly RowView[], held: readonly RowView[]): RowView[] {
  const ids = new Set(held.map((row) => row.id));
  return rows.filter((row) => !ids.has(row.id));
}

/** An older page (`po`) put below the held rows. Rows already held are not repeated. */
export function withOlder(held: HeldList, page: PageView): HeldList {
  return {
    rows: [...held.rows, ...unseen(page.rows, held.rows)],
    dayNets: { ...held.dayNets, ...page.dayNets },
    next: page.next,
    previous: held.previous,
  };
}

/** A newer page (`przed`) put above the held rows. Rows already held are not repeated. */
export function withNewer(held: HeldList, page: PageView): HeldList {
  return {
    rows: [...unseen(page.rows, held.rows), ...held.rows],
    dayNets: { ...held.dayNets, ...page.dayNets },
    next: held.next,
    previous: page.previous,
  };
}

/**
 * The answer of a re-read (`kursor-od` … `kursor-do`, both inclusive) in place of what the list held
 * between those two cursors: the rows, their day nets. A row the answer does not have is gone from
 * the run; one it has that the run did not is in it, in order. Rows the run holds outside the range
 * — a newer page put above, or an older one below, while the request was on its way — stay where
 * they are, and a row that moved into the range is not kept twice. The run's two cursors stay: they
 * name the same edges, and an end that was open (`null`) was asked for open, so the answer holds
 * everything beyond it.
 */
export function withRange(
  held: HeldList,
  answer: PageView,
  from: string,
  to: string,
  sort: ListSort = "chronologicznie",
): HeldList {
  // Where the two cursors stand in this sort's order, as the server placed them: a row's amount is
  // the answer's when it has the row, else the run's.
  const compare = rowComparator(sort);
  const known = [...answer.rows, ...held.rows].map(orderOf);
  const first = cursorRow(sort, cursorOf(from), known);
  const second = cursorRow(sort, cursorOf(to), known);
  const [top, bottom] = compare(first, second) <= 0 ? [first, second] : [second, first];
  const inAnswer = new Set(answer.rows.map((row) => row.id));
  const above = held.rows.filter((row) => !inAnswer.has(row.id) && compare(orderOf(row), top) < 0);
  const below = held.rows.filter((row) => !inAnswer.has(row.id) && compare(orderOf(row), bottom) > 0);
  return {
    rows: [...above, ...answer.rows, ...below],
    dayNets: { ...held.dayNets, ...answer.dayNets },
    next: held.next,
    previous: held.previous,
  };
}

/** A range cursor as `rangeOf` wrote it, with the amount it may carry. */
function cursorOf(value: string): AmountCursor {
  const { cursor: bare, amountMinor } = splitCursorAmount(value);
  const split = bare.indexOf("_");
  const cursor: AmountCursor = { date: bare.slice(0, split), id: bare.slice(split + 1) };
  return amountMinor === undefined ? cursor : { ...cursor, amountMinor };
}
