/**
 * Which category badges a split transaction's row draws (.ai/specs/2026-10-08-split-transaction.md
 * §4 "Lists (P7)", AC16, AC19; frame P7): the order of the parts for display, and the choice of
 * badges out of them.
 *
 * `split.ts` orders parts for the figures, ties by category id, and is not changed. A row orders
 * them for the eye: largest amount first, ties by category name (AC16), in Polish alphabetical
 * order as every other name sort of the app (`compareNames`, `../text/names.ts`).
 * A last tie, two categories of one name, falls to the id so the order never rests on the order the
 * database returned the parts in (known trap 5).
 *
 * Two shapes of row:
 *   - listed without a category (a chronological list with no category filter, Home): the two
 *     largest parts' badges, larger first, and `more` = the number of further parts, drawn „+n";
 *   - listed under a category (a category filter, or a „po kategorii” group): that category's badge
 *     alone, and `more` = every other part (AC19: "that category's badge first, then „+n” for the
 *     rest").
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

import { compareNames } from "../text/names.ts";

/** What ordering reads of a part: its amount in grosze, > 0, and its category's name (`null` for a
 * category the reader does not know). */
export interface OrderablePart {
  categoryId: string;
  amountMinor: number;
  name: string | null;
}

/** Largest amount first, ties by category name, then by id. A new array; the input is untouched. */
export function orderPartsForDisplay<T extends OrderablePart>(parts: readonly T[]): T[] {
  return [...parts].sort(
    (a, b) =>
      b.amountMinor - a.amountMinor ||
      compareNames(a.name ?? "", b.name ?? "") ||
      (a.categoryId === b.categoryId ? 0 : a.categoryId < b.categoryId ? -1 : 1),
  );
}

/** How many badges a row listed without a category draws before its „+n". */
export const BADGES_UNFILTERED = 2;

export interface Badges<T> {
  /** The parts that get a badge, in the order drawn. */
  shown: T[];
  /** The parts that are left, drawn as one „+n" chip; 0 for none. */
  more: number;
}

/**
 * The badges of a split row. `ordered` is every part, remainder included, as
 * `orderPartsForDisplay` returns them. `listedUnder` is the category the row is listed under, or
 * `null` when it is listed under none; a category that is none of the parts is the same as `null`.
 */
export function badgesOf<T extends { categoryId: string }>(
  ordered: readonly T[],
  listedUnder: string | null,
): Badges<T> {
  const focus = listedUnder === null ? undefined : ordered.find((part) => part.categoryId === listedUnder);
  if (focus !== undefined) return { shown: [focus], more: ordered.length - 1 };
  return {
    shown: ordered.slice(0, BADGES_UNFILTERED),
    more: Math.max(0, ordered.length - BADGES_UNFILTERED),
  };
}
