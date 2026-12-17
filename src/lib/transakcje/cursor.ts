import type { Cursor } from "@shared/transactions/keyset.ts";
import { splitCursorAmount, type AmountCursor } from "./row-order";

// The cursor a request names, read strictly, before anything reaches SQL. The list's keyset
// becomes a PostgREST filter string (`stream.ts`), so a cursor is accepted only in the one form
// `encodeCursor` writes: a real calendar date, `_`, and a lower-case uuid. `decodeCursor`
// (`_shared/transactions/keyset.ts`) takes anything after the date as the id, which is fine for
// comparing rows in memory and not for building a filter: `po=2026-02-01_x),id.gt.(0` must be a 400,
// not a query.

const CURSOR = /^(\d{4})-(\d{2})-(\d{2})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** True for `YYYY-MM-DD` that names a day of the (proleptic Gregorian) calendar, year 1 or later:
 * `2026-02-30` and `2026-13-01` are not. Postgres would refuse them, and so does this. */
export function isCalendarDay(year: number, month: number, day: number): boolean {
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const last = month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1]!;
  return day <= last;
}

/** The cursor `value` names, or `null` when it is not exactly `YYYY-MM-DD_<lower-case uuid>` with a
 * real calendar date. */
export function parseCursor(value: string | null | undefined): Cursor | null {
  if (typeof value !== "string") return null;
  const match = CURSOR.exec(value);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (!isCalendarDay(year, month, day)) return null;
  return { date: `${match[1]}-${match[2]}-${match[3]}`, id: match[4]! };
}

/** A cursor of a re-read's range: `parseCursor`'s form, optionally followed by `~<amount>` (the held
 * row's amount in an amount sort, `cursorWithAmount`). The amount is only ever read by the order
 * (`cursorRow`); the date and id are what reach SQL, and they are checked as above. A cursor without
 * an amount parses exactly as before. */
export function parseRangeCursor(value: string | null | undefined): AmountCursor | null {
  if (typeof value !== "string") return null;
  const { cursor, amountMinor } = splitCursorAmount(value);
  const parsed = parseCursor(cursor);
  if (parsed === null) return null;
  return amountMinor === undefined ? parsed : { ...parsed, amountMinor };
}

/** What a request for rows of the list asks for (`GET /transakcje/wiersze`, transaction list spec
 * §4.2, task 3a):
 *  - `opening`: the page the list opens on (the page render; no cursor);
 *  - `older`: the rows strictly older than `cursor` (`po`);
 *  - `newer`: the rows strictly newer than `cursor` (`przed`);
 *  - `range`: every row from `from` to `to`, both inclusive, in either order (`kursor-od` and
 *    `kursor-do`; not `od`/`do`, which are the Kwota filter's bounds in the same address). Each end
 *    may carry the amount of its row (`parseRangeCursor`). */
export type PageRequest =
  | { kind: "opening" }
  | { kind: "older"; cursor: Cursor }
  | { kind: "newer"; cursor: Cursor }
  | { kind: "range"; from: AmountCursor; to: AmountCursor };

/** The address parameters of the three forms. */
export const OLDER_PARAM = "po";
export const NEWER_PARAM = "przed";
export const RANGE_FROM_PARAM = "kursor-od";
export const RANGE_TO_PARAM = "kursor-do";

/**
 * The one request form `search` names, or `null` — answered with a 400 — when it names none, more
 * than one, a form twice (`po=a&po=b`), half a range, or a malformed cursor.
 */
export function pageRequestOf(search: URLSearchParams): PageRequest | null {
  const older = search.getAll(OLDER_PARAM);
  const newer = search.getAll(NEWER_PARAM);
  const from = search.getAll(RANGE_FROM_PARAM);
  const to = search.getAll(RANGE_TO_PARAM);
  const forms = [older.length > 0, newer.length > 0, from.length > 0 || to.length > 0].filter(Boolean);
  if (forms.length !== 1) return null;

  if (older.length > 0) {
    const cursor = older.length === 1 ? parseCursor(older[0]) : null;
    return cursor === null ? null : { kind: "older", cursor };
  }
  if (newer.length > 0) {
    const cursor = newer.length === 1 ? parseCursor(newer[0]) : null;
    return cursor === null ? null : { kind: "newer", cursor };
  }
  if (from.length !== 1 || to.length !== 1) return null;
  const first = parseRangeCursor(from[0]);
  const second = parseRangeCursor(to[0]);
  return first === null || second === null ? null : { kind: "range", from: first, to: second };
}
