import { COLOR_GROUP_LABELS } from "@shared/categories/kategorie.ts";
import { FREQUENT_CATEGORY_COUNT } from "@shared/categorise/frequent.ts";
import { orderInGroup } from "@shared/categorise/order.ts";
import type { CategoryChoices, DrawerCategory } from "./category-choices";

// The Kategoria filter's picker (transaction list spec §4.7, frame L3b): the split's part picker
// (P2b) without its exclusions. Pure: no I/O, no React. It never writes anything — a pick is only
// a change of the pending address (§4.5).
//
// The groups are the category screen's own (`CategorySheet` in
// `src/components/category-drawer/sheet.tsx`, which P2b renders): the colour groups in
// `COLOR_GROUP_LABELS` order, each ordered by `orderInGroup`, empty groups left out. That screen
// composes the same two `_shared` pieces inline, so this composes them the same way rather than
// importing a client component into a pure module.

/** One category as the picker lists it, ticked or not. */
export interface PickerItem extends DrawerCategory {
  selected: boolean;
}

/** A category in the address that is not active (an old link, §4.7): listed first, selected, so it
 * can be unselected. `name` is its name from `nameOf`, or `null` for an id no category carries (a
 * hand-edited address); `colorGroup` is unknown, since `CategoryChoices` holds active ones only. */
export interface InactivePick {
  id: string;
  name: string | null;
  selected: true;
}

export interface PickerGroup {
  /** `categories.color_group`. */
  slug: string;
  /** Its Polish label (`COLOR_GROUP_LABELS`). */
  label: string;
  categories: PickerItem[];
}

export interface PickerModel {
  /** Selected ids that are not active, in the order given; shown above everything else. */
  inactive: InactivePick[];
  /** Najczęstsze: at most eight tiles, K1's ranking, nothing excluded. */
  frequent: PickerItem[];
  /** Every active category, own-transfer ones included, grouped as P2b groups them. */
  groups: PickerGroup[];
  /** How many active categories there are: N of „Szukaj wśród N kategorii". */
  categoryCount: number;
}

/** The picker's list for `choices` with `selectedIds` ticked. */
export function pickerModel(choices: CategoryChoices, selectedIds: readonly string[]): PickerModel {
  const selected = new Set(selectedIds);
  const item = (category: DrawerCategory): PickerItem => ({ ...category, selected: selected.has(category.id) });
  const byId = new Map(choices.categories.map((category) => [category.id, category]));

  const inactive: InactivePick[] = [];
  for (const id of selected) {
    if (!byId.has(id)) inactive.push({ id, name: choices.nameOf.get(id) ?? null, selected: true });
  }

  const frequent = choices.frequent
    .flatMap((id) => byId.get(id) ?? [])
    .slice(0, FREQUENT_CATEGORY_COUNT)
    .map(item);

  const groups = COLOR_GROUP_LABELS.map(([slug, label]) => ({
    slug,
    label,
    categories: orderInGroup(choices.categories.filter((category) => category.colorGroup === slug)).map(item),
  })).filter((group) => group.categories.length > 0);

  return { inactive, frequent, groups, categoryCount: choices.categories.length };
}

/** The selected ids in the order the picker lists them: inactive ones first, then the groups in
 * order. Najczęstsze repeats categories of the groups, so it adds no order of its own. */
export function picksInListOrder(model: PickerModel): string[] {
  return [
    ...model.inactive.map((pick) => pick.id),
    ...model.groups.flatMap((group) => group.categories.filter((c) => c.selected).map((c) => c.id)),
  ];
}

/** A tap: an unselected id is added at the end, a selected one removed. Returns a new array. */
export function togglePick(selectedIds: readonly string[], id: string): string[] {
  return selectedIds.includes(id) ? selectedIds.filter((entry) => entry !== id) : [...selectedIds, id];
}

/** „Wyczyść": nothing selected, which is Wszystkie kategorie. */
export function clearPicks(): string[] {
  return [];
}

/** The footer: „Gotowe · n", or „Gotowe" when nothing is selected. */
export function doneLabel(selectedIds: readonly string[]): string {
  const count = new Set(selectedIds).size;
  return count === 0 ? "Gotowe" : `Gotowe · ${count}`;
}
