/**
 * The count and the net of a result set (transaction list spec §4.8, AC26, AC34): the line above a
 * search ("N transakcji w całej historii · <sum>"), a month header while searching, and a day sum
 * are all this one function over the rows they cover.
 *
 * It writes no netting rule. The net is `computeTotals`' (`net.ts`; job 1 §6.5): rows excluded from
 * settlements and rows outside totals do not count and never make the figure mixed, expenses are
 * negative and income positive, and a counted row that is not in `currency` makes the whole figure
 * `mixed-currencies` (shown as „—”). The count is not netted: every row listed counts once,
 * excluded ones included.
 *
 * The rows are `applyFilters`' output — one row per transaction, a split one carrying the amount of
 * the parts the filters selected (`filter.ts`) — so the count is the number of transactions and the
 * net is over what the list shows. Sums are additive: for any partition of a set of rows, the
 * counts add up and the nets add up (when no part is mixed), which is what lets a page's sum be
 * one term of the whole.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * Integer grosze throughout.
 */

import { computeTotals, isMixedCurrencies, type MixedCurrencies, type NetRow } from "../month/net.ts";

/** The net of a result set: a signed figure in grosze, or `mixed-currencies`. */
export type ResultNet = { kind: "net"; netMinor: number } | MixedCurrencies;

export interface ResultSum {
  /** The transactions listed: one per row, excluded ones included. */
  count: number;
  net: ResultNet;
}

/**
 * `{count, net}` of `rows`, the net drawn in `currency`. No rows, or none that counts: `count` of
 * the rows and a net of 0 (the caller decides whether a day of only excluded rows says „poza
 * wydatkami”, as `dayNet` does).
 */
export function sumOfResult(rows: readonly NetRow[], currency: string): ResultSum {
  const totals = computeTotals(rows, currency);
  if (isMixedCurrencies(totals)) return { count: rows.length, net: totals };
  return { count: rows.length, net: { kind: "net", netMinor: totals.remainderMinor } };
}
