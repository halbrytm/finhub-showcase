/**
 * Ordering, keyset paging and day grouping of Transakcje (step 1.4 of
 * .ai/specs/2026-09-29-job1-close-the-month.md, AC14, AC17;
 * docs/decisions/2026-09-29-transaction-list-loads-by-keyset-pages-of-50.md).
 *
 * The list is ordered by `transaction_date_resolved desc, id desc`. A page is
 * asked for "after" the last row the client holds — `(date, id) < (last_date,
 * last_id)` — never by page number or offset, so a row that appears above the
 * cursor while the user scrolls shifts nothing and no row is shown twice or
 * skipped (AC17).
 *
 * This is the same order and the same comparison as the database index of
 * step 1.3, run over the rows the server fetched for the month. One comparator
 * serves the sort and the cursor, so they cannot disagree.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in
 * supabase/functions/_shared/").
 */

/** How many rows a page holds (decision 2026-09-29). */
export const PAGE_SIZE = 50;

/** The ordering key of a row; also what a cursor is. */
export interface Cursor {
  /** `YYYY-MM-DD`. */
  date: string;
  id: string;
}

const CURSOR_PATTERN = /^(\d{4}-\d{2}-\d{2})_(.+)$/;

/**
 * Order by resolved date, newest first, then by id, highest first. A negative
 * result means `a` comes before `b`. Ids are compared as text: for the canonical
 * lower-case form of a uuid that is the byte order Postgres uses.
 */
export function compareRows(a: Cursor, b: Cursor): number {
  if (a.date !== b.date) return a.date > b.date ? -1 : 1;
  if (a.id !== b.id) return a.id > b.id ? -1 : 1;
  return 0;
}

/** `2026-09-15_<id>`: one opaque-looking string for a query parameter. */
export function encodeCursor(cursor: Cursor): string {
  return `${cursor.date}_${cursor.id}`;
}

/** The inverse of `encodeCursor`; `null` for anything that is not one. */
export function decodeCursor(value: string | null | undefined): Cursor | null {
  if (!value) return null;
  const match = CURSOR_PATTERN.exec(value);
  if (!match) return null;
  return { date: match[1]!, id: match[2]! };
}

export interface Page<T> {
  rows: T[];
  /** The cursor to ask for the next page with, or `null` when this page
   * reached the end — so no client asks for an empty page. */
  next: Cursor | null;
}

/**
 * The next page: the rows that come strictly after `after` in list order (all
 * of them from the top when `after` is `null`), at most `limit`. Sorts a copy;
 * the input keeps its order.
 */
export function pageAfter<T extends { id: string; resolvedDate: string }>(
  rows: readonly T[],
  after: Cursor | null,
  limit: number = PAGE_SIZE,
): Page<T> {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`keyset: a page holds at least one row, got ${limit}`);
  }
  const key = (row: T): Cursor => ({ date: row.resolvedDate, id: row.id });
  const ordered = [...rows].sort((a, b) => compareRows(key(a), key(b)));
  const remaining = after ? ordered.filter((row) => compareRows(key(row), after) > 0) : ordered;
  const page = remaining.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: page,
    next: last && remaining.length > page.length ? key(last) : null,
  };
}

/**
 * Consecutive rows of one resolved date, in the order given. Made on the client
 * from every page loaded so far, so a day that a page boundary cuts in two is
 * still one group.
 */
export function groupByDay<T extends { resolvedDate: string }>(
  rows: readonly T[],
): { date: string; rows: T[] }[] {
  const groups: { date: string; rows: T[] }[] = [];
  for (const row of rows) {
    const current = groups.at(-1);
    if (current && current.date === row.resolvedDate) current.rows.push(row);
    else groups.push({ date: row.resolvedDate, rows: [row] });
  }
  return groups;
}
