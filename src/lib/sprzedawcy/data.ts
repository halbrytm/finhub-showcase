import {
  buildRows,
  countRows,
  type CategoryInfo,
  type MerchantFacts,
  type PairInput,
  type SettingsInput,
  type SprzedawcaRow,
} from "@shared/categories/sprzedawcy.ts";
import { countMerchantTitles, type CountedTransaction } from "@shared/categorise/title-counts.ts";
import { compareNames } from "@shared/text/names.ts";
import { toColorGroup } from "@/components/category-drawer/colours";
import { createClient } from "@/lib/supabase/server";
import type { DrawerCategory } from "@/lib/transakcje/category-choices";
import { visibleTransactions } from "@/lib/transakcje/visibility";

// What the Sprzedawcy screen and the Więcej row read, through the signed-in member's own session
// (job 4 step 2.2, spec §4.2). Every `transactions` read goes through the visibility helper (§9).
// Which rows exist, the kind, the counts and the words are `_shared/categories/sprzedawcy.ts`
// and `_shared/categorise/title-counts.ts`; this file only reads and passes on.

// PostgREST answers at most `max_rows` (1000) per request, so transactions are read in pages
// ordered by id, which is stable while the pages are taken.
const PAGE = 1000;

export interface SprzedawcyData {
  rows: SprzedawcaRow[];
  /** The active categories, for "Zmień kategorię". */
  choices: DrawerCategory[];
}

interface PairRecord {
  id: string;
  merchant_key: string;
  title_key: string | null;
  category_id: string;
  origin: "import" | "user";
  updated_by: string | null;
}

interface SettingsRecord {
  merchant_key: string;
  is_mixed: boolean;
  always_ask: boolean;
  mixed_source: "import" | "automatic" | "user" | null;
  updated_by: string | null;
}

interface TransactionRecord {
  id: string;
  merchant_key: string;
  merchant_display: string | null;
  merchant_source: string | null;
  description_raw: string | null;
  transaction_date_resolved: string;
}

function toSource(value: string | null): "counterparty" | "description" | null {
  return value === "counterparty" || value === "description" ? value : null;
}

type Client = Awaited<ReturnType<typeof createClient>>;

// PostgREST cuts a read at 1000 rows without saying so, so the two memory tables are read in pages
// ordered by a unique column until a short page. Answers like a single query: `{ data, error }`.
async function readAll<T>(
  supabase: Client,
  table: "merchant_categories" | "merchant_settings",
  columns: string,
  orderBy: string,
): Promise<{ data: T[]; error: null } | { data: null; error: { message: string } }> {
  const all: T[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await supabase
      .from(table)
      .select(columns)
      .order(orderBy)
      .range(offset, offset + PAGE - 1);
    if (page.error) return { data: null, error: page.error };
    const rows = page.data as unknown as T[];
    all.push(...rows);
    if (rows.length < PAGE) return { data: all, error: null };
  }
}

export async function loadSprzedawcy(): Promise<SprzedawcyData> {
  const supabase = await createClient();

  const [pairs, settings, categories, profiles, user] = await Promise.all([
    readAll<PairRecord>(
      supabase,
      "merchant_categories",
      "id, merchant_key, title_key, category_id, origin, updated_by",
      "id",
    ),
    readAll<SettingsRecord>(
      supabase,
      "merchant_settings",
      "merchant_key, is_mixed, always_ask, mixed_source, updated_by",
      "merchant_key",
    ),
    supabase.from("categories").select("id, name, active, color_group"),
    supabase.from("member_profiles").select("user_id, display_name"),
    supabase.auth.getUser(),
  ]);
  if (pairs.error) throw new Error(`merchant_categories: ${pairs.error.message}`);
  if (settings.error) throw new Error(`merchant_settings: ${settings.error.message}`);
  if (categories.error) throw new Error(`categories: ${categories.error.message}`);
  if (profiles.error) throw new Error(`member_profiles: ${profiles.error.message}`);

  const transactions: TransactionRecord[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await visibleTransactions(
      supabase
        .from("transactions")
        .select("id, merchant_key, merchant_display, merchant_source, description_raw, transaction_date_resolved")
        .not("merchant_key", "is", null)
        .order("id")
        .range(offset, offset + PAGE - 1),
    );
    if (page.error) throw new Error(`transactions: ${page.error.message}`);
    const records = page.data as TransactionRecord[];
    transactions.push(...records);
    if (records.length < PAGE) break;
  }

  // A merchant's name and kind come from its latest transaction (§4.2): resolved date, then id.
  const latest = new Map<string, TransactionRecord>();
  for (const record of transactions) {
    const seen = latest.get(record.merchant_key);
    if (
      seen === undefined ||
      record.transaction_date_resolved > seen.transaction_date_resolved ||
      (record.transaction_date_resolved === seen.transaction_date_resolved && record.id > seen.id)
    ) {
      latest.set(record.merchant_key, record);
    }
  }
  const merchants: MerchantFacts[] = [...latest.values()].map((record) => ({
    merchantKey: record.merchant_key,
    displayName: record.merchant_display,
    merchantSource: toSource(record.merchant_source),
  }));
  const counted: CountedTransaction[] = transactions.map((record) => ({
    merchantKey: record.merchant_key,
    merchantSource: toSource(record.merchant_source),
    descriptionRaw: record.description_raw,
  }));

  const categoryRecords = categories.data as { id: string; name: string; active: boolean; color_group: string }[];
  const categoryInfo: CategoryInfo[] = categoryRecords.map((row) => ({
    id: row.id,
    name: row.name,
    colorGroup: toColorGroup(row.color_group),
  }));

  const rows = buildRows({
    pairs: (pairs.data as PairRecord[]).map(
      (row): PairInput => ({
        id: row.id,
        merchantKey: row.merchant_key,
        titleKey: row.title_key,
        categoryId: row.category_id,
        origin: row.origin,
        updatedBy: row.updated_by,
      }),
    ),
    settings: (settings.data as SettingsRecord[]).map(
      (row): SettingsInput => ({
        merchantKey: row.merchant_key,
        isMixed: row.is_mixed,
        alwaysAsk: row.always_ask,
        mixedSource: row.mixed_source,
        updatedBy: row.updated_by,
      }),
    ),
    merchants,
    counts: countMerchantTitles(counted),
    categories: categoryInfo,
    profiles: new Map(
      (profiles.data as { user_id: string; display_name: string }[]).map((p) => [p.user_id, p.display_name]),
    ),
    currentUserId: user.data.user?.id ?? null,
  });

  const choices: DrawerCategory[] = categoryRecords
    .filter((row) => row.active)
    .map((row) => ({ id: row.id, name: row.name, colorGroup: toColorGroup(row.color_group) }))
    .sort((a, b) => compareNames(a.name, b.name));

  return { rows, choices };
}

/** The number of Więcej's Sprzedawcy row: the rows the screen lists under "Wszyscy". */
export async function countSprzedawcy(): Promise<number> {
  const supabase = await createClient();
  const [pairs, settings] = await Promise.all([
    readAll<{ merchant_key: string }>(supabase, "merchant_categories", "merchant_key", "id"),
    readAll<{ merchant_key: string; is_mixed: boolean; always_ask: boolean }>(
      supabase,
      "merchant_settings",
      "merchant_key, is_mixed, always_ask",
      "merchant_key",
    ),
  ]);
  if (pairs.error) throw new Error(`merchant_categories: ${pairs.error.message}`);
  if (settings.error) throw new Error(`merchant_settings: ${settings.error.message}`);
  return countRows(
    (pairs.data as { merchant_key: string }[]).map((row) => ({ merchantKey: row.merchant_key })),
    (settings.data as { merchant_key: string; is_mixed: boolean; always_ask: boolean }[]).map((row) => ({
      merchantKey: row.merchant_key,
      isMixed: row.is_mixed,
      alwaysAsk: row.always_ask,
    })),
  );
}
