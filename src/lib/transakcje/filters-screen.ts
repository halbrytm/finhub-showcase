import { NO_FILTERS, selectedAccounts, selectedCategories } from "@shared/transactions/filter.ts";
import type { CategoryChoices } from "./category-choices";
import { pickerModel, picksInListOrder } from "./category-picker";
import type { ListQuery, ListSort } from "./query";

// The filters screen's model (transaction list spec §4.3–§4.6, frame L3): what the counter counts,
// what „Wyczyść" leaves, what applying the screen hands the list, the sort sheet's options and the
// Kategoria field's text. Pure: no I/O, no clock, no React. The screen itself is drawn elsewhere.

/**
 * The counter on the filter button (§4.4, AC10): Kierunek other than Wszystkie, any account
 * selection (one however many accounts), any category selection, an amount range (od, do or both),
 * each switch that is on (Z komentarzem, Bez kategorii, Przelewy własne), `zmienione` only on a
 * closed month (`closed`: `query.month` is closed; an open month ignores it, §4.3) and `bez-pary` —
 * one each. Sort, search and `zakres` never count. 0 when none is active.
 */
export function activeFilterCount(query: ListQuery, closed: boolean): number {
  const { filters } = query;
  return [
    filters.direction !== "all",
    selectedAccounts(filters).size > 0,
    selectedCategories(filters).size > 0,
    filters.fromMinor !== null || filters.toMinor !== null,
    filters.withComment,
    filters.uncategorised,
    filters.ownOnly,
    query.changed === true && closed,
    query.gaps === true,
  ].filter(Boolean).length;
}

/**
 * „Wyczyść" (§4.5, AC18): every filter of the screen reset at once, `zmienione` and `bez-pary`
 * among them; one-month mode left (§4.3). The sort, the search text and the month stay. A new query.
 */
export function clearFilters(query: ListQuery): ListQuery {
  return {
    month: query.month,
    filters: { ...NO_FILTERS, query: query.filters.query },
    sort: query.sort,
    oneMonth: false,
    changed: false,
    gaps: false,
  };
}

/**
 * What „Pokaż wyniki" and Back hand the list (§4.3): with no filter active after the screen's
 * changes, `zakres=miesiac` is dropped, and the stream returns unless the sort keeps one month
 * (`isOneMonth` reads the sort; nothing here touches it). While a filter is active, `oneMonth`
 * stays as it was. A new query.
 */
export function applyFromScreen(query: ListQuery, closed: boolean): ListQuery {
  if (activeFilterCount(query, closed) > 0) return { ...query };
  return { ...query, oneMonth: false };
}

export interface SortOption {
  sort: ListSort;
  title: string;
  subtitle: string;
}

/** The sort sheet's four options (§4.6, AC20), in order, with the spec's text. */
export const SORT_OPTIONS: readonly SortOption[] = [
  { sort: "chronologicznie", title: "Chronologicznie", subtitle: "cała historia, od najnowszych" },
  { sort: "kategorie", title: "Po kategoriach", subtitle: "wybrany miesiąc" },
  { sort: "kwota-malejaco", title: "Po kwocie — od największej", subtitle: "wybrany miesiąc" },
  { sort: "kwota-rosnaco", title: "Po kwocie — od najmniejszej", subtitle: "wybrany miesiąc" },
];

/**
 * The Kategoria field (§4.5): „Wszystkie kategorie" when nothing is selected, otherwise the selected
 * names joined by „, " in the order the picker lists them (§4.7; the „…" truncation is CSS). The
 * order needs the picker's groups, so this takes the `CategoryChoices` the picker is built from
 * (whose `nameOf` holds retired categories' names too). An id no category carries has no name and
 * adds nothing to the text.
 */
export function categoryFieldLabel(selectedIds: readonly string[], choices: CategoryChoices): string {
  if (selectedIds.length === 0) return "Wszystkie kategorie";
  return picksInListOrder(pickerModel(choices, selectedIds))
    .flatMap((id) => choices.nameOf.get(id) ?? [])
    .join(", ");
}
