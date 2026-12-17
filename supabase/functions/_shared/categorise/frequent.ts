/**
 * The "Najczęstsze" grid of the category drawer (step 2.3 of
 * .ai/specs/2026-09-29-job1-close-the-month.md, §6.5 last bullet): "the 6
 * active categories used most often over the last 90 days by resolved date,
 * excluding own transfers, with their share of the categorised rows in that
 * window".
 *
 * Dependency-free with no I/O, per AGENTS.md's "Domain logic goes in
 * supabase/functions/_shared/": no database call and no clock — `today` is
 * an input, and it is the caller's `Europe/Warsaw` date (spec §4, "Time
 * zone"), so that at 00:30 Warsaw on 1 October the window already ends on
 * 1 October.
 *
 * Where the spec's sentence does not say, the reading applied is written
 * next to the code that applies it and repeated in the step's report, so
 * that each can be changed in one place.
 */

/** How many categories the grid holds (§4.4, "Najczęstsze — 8, not 6", from #83). */
export const FREQUENT_CATEGORY_COUNT = 8;

/** The window's length in calendar days, ending on and including `today`. */
export const FREQUENT_WINDOW_DAYS = 90;

/** A transaction, as far as the ranking reads it. */
export interface FrequencyTransaction {
  /** `transactions.category_id`; `null` for an uncategorised row, which is
   * not "used" and is not in the denominator. */
  categoryId: string | null;
  /** `transactions.transaction_date_resolved`, `YYYY-MM-DD` — the app's own
   * date for every month and date filter (AC9), never a bank field. */
  resolvedDate: string;
}

/** A category, as far as the ranking reads it. */
export interface FrequencyCategory {
  id: string;
  /** `categories.active`: an inactive category is never offered (§8) though
   * its rows keep it. */
  active: boolean;
  /** `categories.is_own_transfer`: rows in it are left out. */
  isOwnTransfer: boolean;
}

export interface FrequencyInput {
  /** `YYYY-MM-DD`, Warsaw. The last day of the window. */
  today: string;
  transactions: readonly FrequencyTransaction[];
  /**
   * Every category, in the order that breaks a tie: two categories used
   * equally often keep this order. The spec gives no tie-break, so none is
   * invented here — the caller's order decides (by name, say).
   */
  categories: readonly FrequencyCategory[];
  /** How many categories to return; `FREQUENT_CATEGORY_COUNT` when absent. Podziel asks for the
   * whole ranking, so that it can offer eight tiles after dropping the categories a split already
   * uses (split spec AC6). The ranking itself is the same whatever the limit. */
  limit?: number;
}

export interface FrequentCategory {
  categoryId: string;
  /** Rows in the window carrying this category. */
  count: number;
  /** `count` as a whole-number percentage of `FrequentResult.categorisedRows`
   * (§6.5 "Rounding": percentages are rounded to whole numbers, halves up).
   * The shares of the six need not add up to 100. */
  sharePercent: number;
}

export interface FrequentResult {
  /** At most `FREQUENT_CATEGORY_COUNT`, most used first. Fewer when fewer
   * active categories were used in the window; never padded. */
  categories: FrequentCategory[];
  /** The denominator: categorised rows in the window, own transfers left
   * out. */
  categorisedRows: number;
}

/** `YYYY-MM-DD` shifted by a whole number of days, by calendar arithmetic in
 * UTC (no time zone, no daylight saving). Throws on anything that is not a
 * real calendar date: a caller's bug, not a runtime condition. */
export function shiftIsoDate(isoDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (match === null) throw new Error("shiftIsoDate: not a YYYY-MM-DD date");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const start = new Date(Date.UTC(year, month - 1, day));
  if (start.getUTCFullYear() !== year || start.getUTCMonth() !== month - 1 || start.getUTCDate() !== day) {
    throw new Error("shiftIsoDate: not a real calendar date");
  }
  start.setUTCDate(start.getUTCDate() + days);
  return start.toISOString().slice(0, 10);
}

/**
 * Ranks the categories for the drawer's Najczęstsze grid.
 *
 * The window is the `FREQUENT_WINDOW_DAYS` calendar days ending on and
 * including `today` — `today - 89` through `today` — compared on the
 * resolved date as text (ISO dates sort as text). A row dated after `today`
 * is outside it.
 *
 * Readings applied where §6.5's sentence is silent:
 *   - "excluding own transfers" leaves out rows whose category is flagged
 *     `is_own_transfer`, from the ranking and from the denominator alike.
 *     A row with `excluded_from_totals` (job 2's switch) is *not* left out:
 *     §6.5 applies that exclusion to "every total, day net and list count",
 *     and this is neither.
 *   - "the categorised rows in that window" is every row with a category in
 *     the window, own transfers apart — including rows in inactive
 *     categories, which keep their category (§8), and rows whose category
 *     is not among `categories`.
 *   - "used" is a row carrying the category, whoever or whatever set it.
 *   - a category not used in the window is not "used most often" and is not
 *     listed, so the result may hold fewer than six.
 */
export function rankFrequentCategories(input: FrequencyInput): FrequentResult {
  const windowStart = shiftIsoDate(input.today, -(FREQUENT_WINDOW_DAYS - 1));
  const ownTransfer = new Set<string>();
  for (const category of input.categories) {
    if (category.isOwnTransfer) ownTransfer.add(category.id);
  }

  const counts = new Map<string, number>();
  let categorisedRows = 0;
  for (const transaction of input.transactions) {
    const categoryId = transaction.categoryId;
    if (categoryId === null || ownTransfer.has(categoryId)) continue;
    if (transaction.resolvedDate < windowStart || transaction.resolvedDate > input.today) continue;
    categorisedRows += 1;
    counts.set(categoryId, (counts.get(categoryId) ?? 0) + 1);
  }

  const ranked: FrequentCategory[] = [];
  const seen = new Set<string>();
  for (const category of input.categories) {
    if (seen.has(category.id)) continue;
    seen.add(category.id);
    const count = counts.get(category.id) ?? 0;
    if (!category.active || category.isOwnTransfer || count === 0) continue;
    // Integer arithmetic for round-half-up of count * 100 / categorisedRows;
    // categorisedRows >= count > 0 here.
    const sharePercent = Math.floor((count * 200 + categorisedRows) / (categorisedRows * 2));
    ranked.push({ categoryId: category.id, count, sharePercent });
  }
  // Array.prototype.sort is stable (ES2019), so equal counts keep the
  // caller's category order.
  ranked.sort((a, b) => b.count - a.count);

  return { categories: ranked.slice(0, input.limit ?? FREQUENT_CATEGORY_COUNT), categorisedRows };
}
