import { foldForSearch } from "../transactions/filter.ts";
import { compareNames } from "../text/names.ts";

// The order of categories on the categorisation screen (#83, frames K1-K3). Pure, no I/O.
//
// Within a colour group: Polish collation by name, except a name ending in "- inne" (trimmed, case
// insensitive) goes last in its group; ties by id, so the order is total. Search results: the names
// whose folded form starts with the folded query first, then the rest, each part in the group order.

interface Orderable {
  id: string;
  name: string;
}

function isInne(name: string): boolean {
  return /-\s*inne$/i.test(name.trim());
}

function compareInGroup(a: Orderable, b: Orderable): number {
  const inne = Number(isInne(a.name)) - Number(isInne(b.name));
  if (inne !== 0) return inne;
  const byName = compareNames(a.name, b.name);
  if (byName !== 0) return byName;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The categories of one colour group in screen order; returns a new array. */
export function orderInGroup<T extends Orderable>(categories: readonly T[]): T[] {
  return [...categories].sort(compareInGroup);
}

/** The categories whose name contains `query` (folded with `foldForSearch`), prefix matches first,
 * each part in `orderInGroup` order. An empty query matches nothing. */
export function rankSearchResults<T extends Orderable>(categories: readonly T[], query: string): T[] {
  const folded = foldForSearch(query);
  if (folded.length === 0) return [];
  const matches = categories.filter((category) => foldForSearch(category.name).includes(folded));
  const starts = matches.filter((category) => foldForSearch(category.name).startsWith(folded));
  const rest = matches.filter((category) => !foldForSearch(category.name).startsWith(folded));
  return [...orderInGroup(starts), ...orderInGroup(rest)];
}
