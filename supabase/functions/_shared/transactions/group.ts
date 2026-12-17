/**
 * The "Wg kategorii" grouping of Transakcje (step 1.5 of
 * .ai/specs/2026-09-29-job1-close-the-month.md, §4.3 and AC15): one group per category, "Bez
 * kategorii" first, then the rest by absolute net descending; each group carries its net and its
 * row count.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * It writes no netting and no filtering rule of its own: a group's net is `netByCategory` over
 * the group's rows, and a row that does not count is `isExcludedFromSettlements`. What this file
 * decides is only which group a row sits in, in what order the groups come, and the order of the
 * rows inside one: newest day first, and rows of one day in the order they were given. The page
 * gives them in the chronological list's own order (resolved date, then id, both descending: the
 * query's `order`), so inside a group the rows come as they do under a day header.
 *
 * Which rows are in a group. Every row given, in the group of its own category: the by-category
 * view lists exactly the rows the chronological one does (AC9, AC13), rows excluded from
 * settlements included, so an own transfer sits in its own category's group. Excluded rows are not
 * *summed or counted* (§6.5: "the same exclusion applies to every total, day net and list count"),
 * exactly as a day header does not sum them:
 *   - `net` and `count` cover the group's counted rows only;
 *   - a group with no counted row has no net (`outside-settlements`, "poza wydatkami", as on a day
 *     header) and a `count` of 0, which its header still shows ("0 transakcji", §4.3: every group
 *     header shows its row count).
 * So a group can list more rows than its `count`, when some of them are excluded from the
 * settlements: an own transfer, or a row switched out by hand (`excluded_from_totals`, job 2).
 *
 * A split transaction (.ai/specs/2026-10-08-split-transaction.md §4, AC19, AC22) sits in the group of
 * each of its parts, as that part (`expandSplit`): the part's amount is what the group nets and what
 * the row shows. A transaction has at most one part per category, so a group's `count` still counts
 * transactions. A part always has a category, so a split transaction is never in "Bez kategorii".
 *
 * Rows with no category form one group, "Bez kategorii" (§6.5: "Uncategorised rows form one
 * pseudo-category"), whether or not they are excluded. Its `count` is over its counted rows like
 * every other group's, so it equals the "Bez kategorii" chip's number (`isUncategorised`, AC11):
 * an uncategorised row switched out of the settlements is listed there and, as everywhere, not
 * counted.
 *
 * The order of the groups, in tiers (a tier comes before the next whatever the figures):
 *   0. "Bez kategorii" — the rows that still need a category;
 *   1. groups with a net, by absolute net descending;
 *   2. groups whose counted rows are not all in `currency`: they have no net to rank by, and the
 *      spec has no rule for totalling across currencies, so none is invented;
 *   3. groups with no counted row: a category of own transfers, say.
 * Ties — equal absolute nets, and the whole of tier 2 and 3 — are broken by name, then by id, so
 * the order is the same on every load. The name is compared folded (`foldForSearch`: lower case,
 * no Polish diacritics, `ł` as `l`), which puts "Żywność" among the Z's, and with no ICU.
 */

import {
  isOutsideTotals,
  isMixedCurrencies,
  netByCategory,
  type DayNet,
} from "../month/net.ts";
import { foldForSearch, type ListRow } from "./filter.ts";
import { expandSplits, type PartRow } from "./split.ts";

/** What stands for the `null` category. */
export const UNCATEGORISED_NAME = "Bez kategorii";

/** A row whose category id matches no category the caller knows. The foreign key makes it
 * impossible today; it is named rather than drawn as "Bez kategorii", which would be a lie. */
export const UNKNOWN_CATEGORY_NAME = "Nieznana kategoria";

/** What a group is: a category, or the pseudo-category "Bez kategorii". */
export type CategoryGroupKind = "category" | "uncategorised";

export interface CategoryGroup {
  kind: CategoryGroupKind;
  /** The category's id for `category`; `null` for "Bez kategorii". */
  categoryId: string | null;
  name: string;
  /** The group's net over its counted rows: the same three outcomes as a day header's. */
  net: DayNet;
  /** How many of the group's rows count (are not excluded from settlements). Not the length of
   * `rows` when some are excluded. */
  count: number;
  /** Every row of the group, newest day first; rows of one day keep the order they were given
   * in. A split transaction's row is its part in this group (`split` set). */
  rows: PartRow[];
}

/**
 * Groups `rows` by category and orders the groups. `currency` is the one every net is drawn in;
 * `categoryName` names a category id, or returns `undefined` for one it does not know.
 */
export function groupByCategory(
  rows: readonly ListRow[],
  currency: string,
  categoryName: (categoryId: string) => string | undefined,
): CategoryGroup[] {
  // The key of a group: a category id, or a word that cannot be a uuid.
  const keyOf = (row: ListRow): string => row.categoryId ?? "uncategorised";
  const members = new Map<string, PartRow[]>();
  for (const row of expandSplits(rows)) {
    const key = keyOf(row);
    const held = members.get(key);
    if (held) held.push(row);
    else members.set(key, [row]);
  }

  const groups: CategoryGroup[] = [];
  for (const [key, groupRows] of members) {
    const kind: CategoryGroupKind = key === "uncategorised" ? "uncategorised" : "category";
    const categoryId = kind === "category" ? key : null;
    const figures = netByCategory(groupRows, currency);
    const only = isMixedCurrencies(figures) ? undefined : figures[0];
    const net: DayNet = isMixedCurrencies(figures)
      ? figures
      : only
        ? { kind: "net", netMinor: only.netMinor }
        : { kind: "outside-settlements" };
    groups.push({
      kind,
      categoryId,
      name:
        categoryId !== null
          ? (categoryName(categoryId) ?? UNKNOWN_CATEGORY_NAME)
          : UNCATEGORISED_NAME,
      net,
      count: groupRows.filter((row) => !isOutsideTotals(row)).length,
      // `Array.prototype.sort` is stable, so a tie on the date keeps the order given.
      rows: [...groupRows].sort((a, b) => compareText(b.resolvedDate, a.resolvedDate)),
    });
  }
  return groups.sort(compareGroups);
}

function tier(group: CategoryGroup): number {
  if (group.kind === "uncategorised") return 0;
  switch (group.net.kind) {
    case "net":
      return 1;
    case "mixed-currencies":
      return 2;
    case "outside-settlements":
      return 3;
  }
}

function compareText(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

function compareGroups(a: CategoryGroup, b: CategoryGroup): number {
  const tierDifference = tier(a) - tier(b);
  if (tierDifference !== 0) return tierDifference;
  if (a.net.kind === "net" && b.net.kind === "net") {
    const magnitude = Math.abs(b.net.netMinor) - Math.abs(a.net.netMinor);
    if (magnitude !== 0) return magnitude;
  }
  return (
    compareText(foldForSearch(a.name), foldForSearch(b.name)) ||
    compareText(a.name, b.name) ||
    compareText(a.categoryId ?? "", b.categoryId ?? "")
  );
}
