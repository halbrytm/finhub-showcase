import { currentMonthKey, monthRange } from "@shared/calendar.ts";
import { orderCategories, type CategoryEntry } from "@shared/categories/kategorie.ts";
import { toColorGroup } from "@/components/category-drawer/colours";
import { createClient } from "@/lib/supabase/server";
import { visibleTransactions } from "@/lib/transakcje/visibility";

// What the Kategorie screen and the Więcej row read, through the signed-in member's own session
// (job 4 step 1.2, spec §4.1). Counts of transactions go through the visibility helper (§9), so
// a paired or expired hold never counts. Ordering and wording are `_shared/categories/`.

// PostgREST answers at most `max_rows` (1000) per request, so the year's rows are read in pages
// ordered by id, which is stable while the pages are taken.
const PAGE = 1000;

export interface CategoriesData {
  /** `YYYY-MM`, the Warsaw month of the server's now. */
  month: string;
  year: number;
  entries: CategoryEntry[];
}

interface CategoryRecord {
  id: string;
  name: string;
  active: boolean;
  is_own_transfer: boolean;
  counts_in_totals: boolean;
  color_group: string;
}

export async function loadCategories(now: Date = new Date()): Promise<CategoriesData> {
  const supabase = await createClient();
  const month = currentMonthKey(now);
  const year = Number(month.slice(0, 4));

  const categories = await supabase.from("categories").select("id, name, active, is_own_transfer, counts_in_totals, color_group");
  if (categories.error) throw new Error(`categories: ${categories.error.message}`);

  const pairCount = new Map<string, number>();
  for (let offset = 0; ; offset += PAGE) {
    const page = await supabase
      .from("merchant_categories")
      .select("category_id")
      .order("id")
      .range(offset, offset + PAGE - 1);
    if (page.error) throw new Error(`merchant_categories: ${page.error.message}`);
    const rows = page.data as { category_id: string }[];
    for (const pair of rows) pairCount.set(pair.category_id, (pairCount.get(pair.category_id) ?? 0) + 1);
    if (rows.length < PAGE) break;
  }

  const monthCount = new Map<string, number>();
  const yearCount = new Map<string, number>();
  // The month's own rows only: a row dated after it (a future cash entry, an upload) is in the year,
  // not the month (split #91 verifier, AC31).
  const { from: monthStart, toExclusive: monthEnd } = monthRange(month);
  for (let offset = 0; ; offset += PAGE) {
    // The extra split parts ride on the page of their transaction, so they are paged with it and
    // never cut by the 1000-row limit (known trap 4); ordered, so no figure rests on the embed's
    // own order (known trap 5).
    const page = await visibleTransactions(
      supabase
        .from("transactions")
        .select("category_id, transaction_date_resolved, transaction_split_parts(category_id)")
        .not("category_id", "is", null)
        .gte("transaction_date_resolved", `${year}-01-01`)
        .lt("transaction_date_resolved", `${year + 1}-01-01`)
        .order("id")
        .order("category_id", { referencedTable: "transaction_split_parts" })
        .range(offset, offset + PAGE - 1),
    );
    if (page.error) throw new Error(`transactions: ${page.error.message}`);
    const rows = page.data as unknown as {
      category_id: string;
      transaction_date_resolved: string;
      transaction_split_parts: { category_id: string }[];
    }[];
    for (const row of rows) {
      // A transaction counts once under every category it has a part in, the remainder
      // (`transactions.category_id`) included (spec 2026-10-08-split-transaction §4, AC31). The
      // database allows one part per category, the set keeps that true here too.
      const categoryIds = new Set([row.category_id, ...row.transaction_split_parts.map((part) => part.category_id)]);
      const inMonth = row.transaction_date_resolved >= monthStart && row.transaction_date_resolved < monthEnd;
      for (const categoryId of categoryIds) {
        yearCount.set(categoryId, (yearCount.get(categoryId) ?? 0) + 1);
        if (inMonth) monthCount.set(categoryId, (monthCount.get(categoryId) ?? 0) + 1);
      }
    }
    if (rows.length < PAGE) break;
  }

  const entries = (categories.data as CategoryRecord[]).map(
    (row): CategoryEntry => ({
      id: row.id,
      name: row.name,
      active: row.active,
      isOwnTransfer: row.is_own_transfer,
      countsInTotals: row.counts_in_totals,
      colorGroup: toColorGroup(row.color_group),
      monthCount: monthCount.get(row.id) ?? 0,
      yearCount: yearCount.get(row.id) ?? 0,
      pairCount: pairCount.get(row.id) ?? 0,
    }),
  );
  return { month, year, entries: orderCategories(entries) };
}

/** The two numbers of the Więcej row. */
export async function countCategories(): Promise<{ active: number; inactive: number }> {
  const supabase = await createClient();
  const result = await supabase.from("categories").select("active");
  if (result.error) throw new Error(`categories: ${result.error.message}`);
  const rows = result.data as { active: boolean }[];
  const active = rows.filter((row) => row.active).length;
  return { active, inactive: rows.length - active };
}
