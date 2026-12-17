import { warsawDate } from "@shared/calendar.ts";
import { compareNames } from "@shared/text/names.ts";
import {
  FREQUENT_CATEGORY_COUNT,
  FREQUENT_WINDOW_DAYS,
  rankFrequentCategories,
  shiftIsoDate,
  type FrequencyTransaction,
} from "@shared/categorise/frequent.ts";
import { toColorGroup, type ColorGroup } from "@/components/category-drawer/colours";
import { early } from "@/lib/early";
import type { Supabase } from "./merchant-state";
import { visibleTransactions } from "./visibility";

// What both category drawers offer to pick from (spec §4.4, §4.5), read through the signed-in
// user's own session: the active categories with their colour groups, and the eight most used over
// the last 90 days with their combined share (§6.5). The single drawer (`drawer.ts`) and the bulk
// one (`bulk-drawer.ts`) read it the same way, from here, so they cannot disagree about what the
// Najczęstsze grid is.
//
// The screens that open a category drawer or the cash form read it with their own render
// (`readPickerChoices`, #119) and hand it to the client, so the sheet opens with its list at once and
// no request stands between the tap and the list. A pick, a cash save and every change in Więcej →
// Kategorie end in `refresh()`, which renders the screen again and so reads the list again.

export interface DrawerCategory {
  id: string;
  name: string;
  colorGroup: ColorGroup;
}

export interface CategoryChoices {
  /** Every active category, by name: the "Wszystkie N kategorii" list and the search's domain. */
  categories: DrawerCategory[];
  /** The Najczęstsze grid: at most eight ids of `categories`, most used first. */
  frequent: string[];
  /** The six's combined share of the categorised rows of the window, in whole percent; `null`
   * when there is no such row. */
  frequentSharePercent: number | null;
  /** Every category, retired ones too, by id: a row may still carry one. */
  nameOf: ReadonlyMap<string, string>;
}

interface CategoryRecord {
  id: string;
  name: string;
  active: boolean;
  is_own_transfer: boolean;
  color_group: string;
}

// PostgREST answers at most `max_rows` (1000) per request; see `loadMonth`.
const WINDOW = 1000;

/** `frequentLimit` is how many ranked categories `frequent` holds: eight, the grid, unless the
 * caller drops some of them itself (Podziel, which asks for the whole ranking). The share is always
 * the eight's. */
export async function readCategoryChoices(
  supabase: Supabase,
  now: Date,
  frequentLimit: number = FREQUENT_CATEGORY_COUNT,
): Promise<CategoryChoices> {
  // The categories and the window do not depend on each other: they are asked for together (#119).
  const categoriesRead = early(
    (async () => {
      const result = await supabase.from("categories").select("id, name, active, is_own_transfer, color_group");
      if (result.error) throw new Error(`categories: ${result.error.message}`);
      return result.data as CategoryRecord[];
    })(),
  );

  // Najczęstsze (§6.5): the window ends on today's Warsaw date and starts 89 days before it.
  const today = warsawDate(now);
  const windowStart = shiftIsoDate(today, -(FREQUENT_WINDOW_DAYS - 1));
  const window: FrequencyTransaction[] = [];
  for (let offset = 0; ; offset += WINDOW) {
    const { data, error } = await visibleTransactions(
      supabase.from("transactions").select("category_id, transaction_date_resolved"),
    )
      .not("category_id", "is", null)
      .gte("transaction_date_resolved", windowStart)
      .lte("transaction_date_resolved", today)
      // A total order, so a window boundary cannot fall between two rows that tie on the date.
      .order("transaction_date_resolved", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + WINDOW - 1);
    if (error) throw new Error(`transactions: ${error.message}`);
    const records = data as { category_id: string | null; transaction_date_resolved: string }[];
    for (const record of records) {
      window.push({ categoryId: record.category_id, resolvedDate: record.transaction_date_resolved });
    }
    if (records.length < WINDOW) break;
  }

  const all = (await categoriesRead)
    .map((row) => ({
      id: row.id,
      name: row.name,
      active: row.active,
      isOwnTransfer: row.is_own_transfer,
      colorGroup: toColorGroup(row.color_group),
    }))
    .sort((a, b) => compareNames(a.name, b.name));
  const active = all.filter((category) => category.active);

  const ranked = rankFrequentCategories({
    today,
    transactions: window,
    categories: all.map(({ id, active: isActive, isOwnTransfer }) => ({
      id,
      active: isActive,
      isOwnTransfer,
    })),
    limit: frequentLimit,
  });
  const frequentRows = ranked.categories
    .slice(0, FREQUENT_CATEGORY_COUNT)
    .reduce((sum, category) => sum + category.count, 0);

  return {
    categories: active.map(({ id, name, colorGroup }) => ({ id, name, colorGroup })),
    frequent: ranked.categories.map((category) => category.categoryId),
    frequentSharePercent:
      ranked.categorisedRows === 0
        ? null
        : Math.floor((frequentRows * 200 + ranked.categorisedRows) / (ranked.categorisedRows * 2)),
    nameOf: new Map(all.map((category) => [category.id, category.name])),
  };
}

/** What a category screen offers, as a screen's render hands it to the client (#119): `CategoryChoices`
 * without `nameOf`, which only the server reads. */
export interface PickerChoices {
  categories: DrawerCategory[];
  frequent: string[];
  frequentSharePercent: number | null;
}

/** The list and the eight for the category drawers and the cash form, read with the screen that
 * opens them. The same reader as the drawers' own requests, so they cannot disagree. */
export async function readPickerChoices(supabase: Supabase, now: Date): Promise<PickerChoices> {
  const { categories, frequent, frequentSharePercent } = await readCategoryChoices(supabase, now);
  return { categories, frequent, frequentSharePercent };
}
