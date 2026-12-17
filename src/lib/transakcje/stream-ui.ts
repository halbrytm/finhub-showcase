import { isMonthKey } from "@shared/calendar.ts";
import {
  foldForSearch,
  selectedAccounts,
  selectedCategories,
  type ListFilters,
} from "@shared/transactions/filter.ts";
import { MONTH_PARAM } from "@/lib/selected-month";
import { CHANGED_PARAM } from "@/lib/transakcje/query";

// The pure rules of the stream on screen (transaction list spec §4.2, §4.3, §4.9, task 4): which
// month the switcher names, how the address follows it, how a jump is written, and what an empty
// list says. No DOM, no router — `transaction-list.tsx`, `month-follow.tsx` and `page.tsx` call
// these and do the I/O.

/** The address parameter of a jump of the month switcher in the stream. A jump re-opens the list at
 * another month, and `miesiac` is not part of the stream's identity (it follows the scroll, so a
 * refresh must not restart the list), so the jump says it in a counter that is: the list's key
 * carries it. It is `miesiac`'s companion in the address and nothing reads it but the key. */
export const JUMP_PARAM = "skok";

/** The pinned bar's height in CSS pixels (frame L2: padding 6 top and 10 bottom around the 28 px
 * switcher buttons, and the 1 px rule under it), below the top band (`--top-band`). The bar is given
 * this height, and the follow offset below is this height: one number. */
export const PINNED_BAR_HEIGHT_PX = 45;

/** How far below the top of the viewport a month's header counts as having "passed under" it: the
 * pinned bar covers that much (task 5; the safe area above the bar is added where it is measured,
 * `followOffsetPx` in `pinned-bar.ts`). The one place the offset is set. */
export const FOLLOW_OFFSET_PX = PINNED_BAR_HEIGHT_PX;

/** The window has scrolled this far from the top: the full header has collapsed into the bar
 * (spec §4.4). A few pixels, not zero, so that the bounce of iOS's overscroll does not flicker it. */
export const PIN_AFTER_PX = 16;

/** Whether the pinned bar shows at this scroll position (AC9). */
export function isPinned(scrollY: number): boolean {
  return scrollY > PIN_AFTER_PX;
}

/** A header that is this close to the offset, or closer, has reached it: layout rounds to
 * fractions of a pixel, and a header scrolled exactly to the offset must count as passed. */
const FOLLOW_TOLERANCE_PX = 1;

/** A month header as the list has it on screen. */
export interface HeaderPosition {
  month: string;
  /** `getBoundingClientRect().top`. */
  top: number;
}

/**
 * The month the switcher names (AC3): that of the last header, in document order, whose top has
 * reached `offset` (to within a pixel) or gone above it; before any header has, the first header's
 * month — the list starts there. `null` when the list has no header (nothing is held).
 */
export function followedMonth(headers: readonly HeaderPosition[], offset: number): string | null {
  let named: string | null = null;
  for (const header of headers) {
    if (header.top <= offset + FOLLOW_TOLERANCE_PX) named = header.month;
    else break;
  }
  return named ?? headers[0]?.month ?? null;
}

/**
 * The address's search with `miesiac` set to `month` (AC36), or `null` when it already names that
 * month — an address with no `miesiac`, or one that is not a month key, names `currentMonth`, as the
 * page reads it. A month change drops the changed-after-close filter; every other parameter stays.
 */
export function addressWithMonth(search: string, month: string, currentMonth: string): string | null {
  const params = new URLSearchParams(search);
  const named = params.get(MONTH_PARAM);
  if ((isMonthKey(named) ? named : currentMonth) === month) return null;
  params.set(MONTH_PARAM, month);
  params.delete(CHANGED_PARAM);
  return `?${params.toString()}`;
}

/** The jump counter an address carries (`0` for none or anything that is not a count). */
export function jumpOf(value: string | string[] | null | undefined): number {
  const text = Array.isArray(value) ? value[0] : value;
  if (text === undefined || text === null || !/^\d{1,9}$/.test(text)) return 0;
  return Number(text);
}

/** The address of a jump to `month`: the stream's own parameters (`query`, without `miesiac`), the
 * month, and the counter one above the one `currentSearch` carries, without the changed-after-close
 * filter. */
export function jumpSearch(query: string, month: string, currentSearch: string): string {
  const params = new URLSearchParams(query);
  params.set(MONTH_PARAM, month);
  params.delete(CHANGED_PARAM);
  params.set(JUMP_PARAM, String(jumpOf(new URLSearchParams(currentSearch).get(JUMP_PARAM)) + 1));
  return params.toString();
}

/** The address with `miesiac` taken out: the stream's identity (spec §4.1). */
export function withoutMonth(search: URLSearchParams): string {
  const params = new URLSearchParams(search);
  params.delete(MONTH_PARAM);
  return params.toString();
}

/** Days (newest first) grouped into the months they are in, in order: a month that the days of two
 * pages share is one group. */
export function monthsOfDays<T extends { date: string }>(days: readonly T[]): { month: string; days: T[] }[] {
  const months: { month: string; days: T[] }[] = [];
  for (const day of days) {
    const month = day.date.slice(0, 7);
    const current = months.at(-1);
    if (current !== undefined && current.month === month) current.days.push(day);
    else months.push({ month, days: [day] });
  }
  return months;
}

/** Whether the search or any filter narrows the list. */
export function isNarrowed(filters: ListFilters): boolean {
  return (
    foldForSearch(filters.query) !== "" ||
    filters.uncategorised ||
    selectedAccounts(filters).size > 0 ||
    selectedCategories(filters).size > 0 ||
    filters.ownOnly ||
    filters.direction !== "all" ||
    filters.fromMinor !== null ||
    filters.toMinor !== null ||
    filters.withComment
  );
}

/**
 * What an empty list says (spec §4.2, §4.3, §8). In one-month mode a month that holds no
 * transaction at all says so; in the stream, no transaction at all is „Brak transakcji". Whenever the
 * search or a filter is on and nothing matches, the way out is to change them.
 */
export function emptyMessageOf(
  oneMonth: boolean,
  narrowed: boolean,
  monthRowCount: number,
): { title: string; hint: string | null } {
  const nothing = oneMonth ? monthRowCount === 0 : !narrowed;
  if (nothing) return { title: oneMonth ? "Brak transakcji w tym miesiącu" : "Brak transakcji", hint: null };
  return { title: "Nic nie pasuje", hint: "Zmień wyszukiwanie lub filtry." };
}
