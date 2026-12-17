import type { createClient } from "@/lib/supabase/server";
import { chunk, postgrestInList } from "@shared/categorise/postgrest.ts";
import type {
  CategorySource,
  MixedSource,
  PairOrigin,
  StoredPair,
  StoredSettings,
} from "@shared/categorise/memory.ts";
import { visibleTransactions } from "./visibility";
import { drawerToggle } from "@shared/categorise/toggle.ts";
import type { MerchantSource } from "@shared/normalise/transaction.ts";

// What the category drawer and a pick both read about one transaction and its merchant, through
// the signed-in user's own session (RLS decides what comes back; no service role in `src/`). Two
// reads of one shape, so the drawer's toggle and the pick's rules look at the same facts. Nothing
// here decides anything: the rules are `@shared/categorise/memory.ts` and `toggle.ts`. The single
// reads serve the drawer and a single pick; `readTransactions` and `readMerchants` are the same
// facts for many rows at once, for the bulk pick of step 2.5, read in chunks.

export type Supabase = Awaited<ReturnType<typeof createClient>>;

export interface TransactionFacts {
  id: string;
  /** `transactions.origin`: a cash entry is `manual` (§6.1); `upload` is remembered like `bank`. */
  origin: "bank" | "manual" | "upload";
  merchantKey: string | null;
  merchantSource: MerchantSource | null;
  descriptionRaw: string | null;
  /** `transactions.merchant_display`: the merchant's name as the row and the drawer show it. */
  merchantDisplay: string | null;
  categoryId: string | null;
  /** What the drawer, the bulk sheet and the usage events know about a row's source: a `pair` source
   * is read as `null` (as it always was), so no `previous_source` outside the usage catalogue's enum
   * is ever sent. The prior state a pick records for Cofnij is read in the database, not here. */
  categorySource: Exclude<CategorySource, "pair"> | null;
}

interface TransactionRecord {
  id: string;
  origin: string;
  merchant_key: string | null;
  merchant_source: string | null;
  description_raw: string | null;
  merchant_display: string | null;
  category_id: string | null;
  category_source: string | null;
}

/** Whether the single drawer would show its "Zapamiętaj sprzedawcę" toggle for this row (§4.4): it
 * has a merchant key and is not a transfer with no title key. The one rule, `drawerToggle`'s, so a
 * bulk pick remembers for exactly the rows the single drawer would let a member remember for.
 * Visibility reads nothing about the merchant's pairs or flag, so none is passed. A cash entry is
 * never remembered (AC23): `drawerToggle` hides the toggle for `origin: "manual"`. */
export function canRemember(facts: TransactionFacts): boolean {
  return drawerToggle({
    origin: facts.origin,
    merchantKey: facts.merchantKey,
    merchantSource: facts.merchantSource,
    descriptionRaw: facts.descriptionRaw,
    plainPairCategoryName: null,
    isMixed: false,
    titlePairExists: false,
  }).visible;
}

function toFacts(record: TransactionRecord): TransactionFacts {
  return {
    id: record.id,
    origin: record.origin === "manual" ? "manual" : record.origin === "upload" ? "upload" : "bank",
    merchantKey: record.merchant_key,
    merchantSource:
      record.merchant_source === "counterparty" || record.merchant_source === "description"
        ? record.merchant_source
        : null,
    descriptionRaw: record.description_raw,
    merchantDisplay: record.merchant_display,
    categoryId: record.category_id,
    categorySource:
      record.category_source === "merchant" ||
      record.category_source === "import" ||
      record.category_source === "manual"
        ? record.category_source
        : null,
  };
}

/** `null` when the row does not exist or is not visible to the caller. */
export async function readTransaction(
  supabase: Supabase,
  transactionId: string,
): Promise<TransactionFacts | null> {
  const { data, error } = await visibleTransactions(
    supabase
      .from("transactions")
      .select("id, origin, merchant_key, merchant_source, description_raw, merchant_display, category_id, category_source")
      .eq("id", transactionId),
  ).maybeSingle();
  if (error) throw new Error(`transaction: ${error.message}`);
  if (data === null) return null;
  return toFacts(data as TransactionRecord);
}

// A filter travels in the request URL, and an id is 36 characters: a hundred of them is a URL no
// proxy refuses. The sync's merchant-key chunk is 20 (free bank text, percent-encoded); the same
// number here, for the same reason.
const IDS_PER_QUERY = 100;
const MERCHANT_KEYS_PER_QUERY = 20;

// PostgREST answers at most `max_rows` (1000) per request and says nothing when it cuts. A chunk
// of merchant keys holds a few pairs each, so reaching the bound means something is wrong, and a
// pick that planned from a silently cut read would write against a merchant state it did not see.
const MAX_ROWS = 1000;

/**
 * Many transactions at once, newest first (the order the list shows: resolved date, then id, both
 * descending), for a bulk pick (spec §4.5). A bulk pick applies the rules "row by row" and a later
 * row sees what an earlier one left, so the order is part of what the pick means and must not
 * depend on the order the client happened to send the ids in.
 *
 * Rows that do not exist, or are not visible to the caller, are simply absent: the caller compares
 * counts.
 */
export async function readTransactions(
  supabase: Supabase,
  transactionIds: readonly string[],
): Promise<TransactionFacts[]> {
  const found: (TransactionRecord & { transaction_date_resolved: string })[] = [];
  for (const ids of chunk([...new Set(transactionIds)], IDS_PER_QUERY)) {
    const { data, error } = await visibleTransactions(
      supabase
        .from("transactions")
        .select(
          "id, origin, merchant_key, merchant_source, description_raw, merchant_display, category_id, category_source, transaction_date_resolved",
        ),
    )
      .in("id", ids);
    if (error) throw new Error(`transactions: ${error.message}`);
    found.push(...(data as (TransactionRecord & { transaction_date_resolved: string })[]));
  }
  // Both keys descending, as the list sorts them; ISO dates and uuids compare as strings.
  found.sort((a, b) => {
    if (a.transaction_date_resolved !== b.transaction_date_resolved) {
      return a.transaction_date_resolved < b.transaction_date_resolved ? 1 : -1;
    }
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
  return found.map(toFacts);
}

export interface MerchantFacts {
  /** Every stored pair of the merchant key, the plain one and the title-keyed ones. */
  pairs: StoredPair[];
  settings: StoredSettings | null;
}

interface PairRecord {
  merchant_key: string;
  title_key: string | null;
  category_id: string;
  origin: PairOrigin;
}

interface SettingsRecord {
  merchant_key: string;
  is_mixed: boolean;
  always_ask: boolean;
  mixed_source: MixedSource | null;
}

export async function readMerchant(supabase: Supabase, merchantKey: string): Promise<MerchantFacts> {
  const [pairsResult, settingsResult] = await Promise.all([
    supabase
      .from("merchant_categories")
      .select("merchant_key, title_key, category_id, origin")
      .eq("merchant_key", merchantKey),
    supabase
      .from("merchant_settings")
      .select("merchant_key, is_mixed, always_ask, mixed_source")
      .eq("merchant_key", merchantKey)
      .maybeSingle(),
  ]);
  if (pairsResult.error) throw new Error(`merchant_categories: ${pairsResult.error.message}`);
  if (settingsResult.error) throw new Error(`merchant_settings: ${settingsResult.error.message}`);

  if ((pairsResult.data as PairRecord[]).length >= MAX_ROWS) {
    throw new Error("merchant state: the pairs of one merchant filled PostgREST's row limit");
  }

  const settings = settingsResult.data as SettingsRecord | null;
  return {
    pairs: (pairsResult.data as PairRecord[]).map((row) => ({
      merchantKey: row.merchant_key,
      titleKey: row.title_key,
      categoryId: row.category_id,
      origin: row.origin,
    })),
    settings:
      settings === null
        ? null
        : {
            merchantKey: settings.merchant_key,
            isMixed: settings.is_mixed,
            alwaysAsk: settings.always_ask,
            mixedSource: settings.mixed_source,
          },
  };
}

/**
 * The pairs and settings of many merchants at once, by merchant key: a key with neither is simply
 * present with no pairs and no settings (a new merchant). The keys are free bank text, so the
 * `in` filter is the sync's own quoting (`postgrestInList`), not supabase-js's `.in()`, which
 * would read a key with a `"` in it as a different list.
 */
export async function readMerchants(
  supabase: Supabase,
  merchantKeys: readonly string[],
): Promise<Map<string, MerchantFacts>> {
  const byKey = new Map<string, MerchantFacts>(
    merchantKeys.map((key) => [key, { pairs: [], settings: null }]),
  );
  for (const keys of chunk([...byKey.keys()], MERCHANT_KEYS_PER_QUERY)) {
    const inList = postgrestInList(keys);
    const [pairsResult, settingsResult] = await Promise.all([
      supabase
        .from("merchant_categories")
        .select("merchant_key, title_key, category_id, origin")
        .filter("merchant_key", "in", inList),
      supabase
        .from("merchant_settings")
        .select("merchant_key, is_mixed, always_ask, mixed_source")
        .filter("merchant_key", "in", inList),
    ]);
    if (pairsResult.error) throw new Error(`merchant_categories: ${pairsResult.error.message}`);
    if (settingsResult.error) throw new Error(`merchant_settings: ${settingsResult.error.message}`);
    const pairs = pairsResult.data as PairRecord[];
    const settings = settingsResult.data as SettingsRecord[];
    if (pairs.length >= MAX_ROWS || settings.length >= MAX_ROWS) {
      throw new Error("merchant state: a chunk filled PostgREST's row limit");
    }

    for (const row of pairs) {
      byKey.get(row.merchant_key)?.pairs.push({
        merchantKey: row.merchant_key,
        titleKey: row.title_key,
        categoryId: row.category_id,
        origin: row.origin,
      });
    }
    for (const row of settings) {
      const facts = byKey.get(row.merchant_key);
      if (facts !== undefined) {
        facts.settings = {
          merchantKey: row.merchant_key,
          isMixed: row.is_mixed,
          alwaysAsk: row.always_ask,
          mixedSource: row.mixed_source,
        };
      }
    }
  }
  return byKey;
}
