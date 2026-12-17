/**
 * Categorisation on arrival (step 3.5b of
 * .ai/specs/2026-09-16-eb-sync-and-history-import.md; AC12, AC13, AC14) —
 * the computation only. Given what the sync just stored and the two lookup
 * tables it reads, decide which category, if any, each transaction gets.
 *
 * Dependency-free with no I/O, per AGENTS.md's "Domain logic goes in
 * supabase/functions/_shared/": no fetch, no database call, no clock. The
 * sync (`supabase/functions/sync/index.ts`) loads the rows, calls
 * `planMerchantCategories`, and writes what it returns — nothing else.
 *
 * This module never decides that a transaction *may* be written to. AC14 —
 * a category a human set is never changed — is not enforced here, and could
 * not be: it depends on the row's state at the moment of the write, which
 * only the statement doing the write can see. The caller's `UPDATE` is
 * guarded by `category_id is null` in the same statement (see sync/index.ts).
 * What this module guarantees is narrower: it is only ever asked about
 * transactions the caller read as uncategorised, and it returns a category
 * only where AC12 says a pair applies.
 */
import { deriveTitleKey } from "../normalise/transaction.ts";
import type { MerchantSource } from "../normalise/transaction.ts";

/** The two flags of `public.merchant_settings` (AC64) that categorisation
 * reads. `mixed_source` — who marked the merchant mixed — and `updated_by`
 * do not affect a lookup, so they are not carried. */
export interface MerchantSettingsFlags {
  isMixed: boolean;
  alwaysAsk: boolean;
}

/** Finds the category of the pair `(merchantKey, titleKey)`, where a `null`
 * `titleKey` is the ordinary merchant-level pair (`merchant_categories.
 * title_key is null`, migration 20260929180000). Returns `null` when there
 * is no such pair. Never falls back from one to the other. */
export type PairFinder = (merchantKey: string, titleKey: string | null) => string | null | undefined;

export interface LookupInput {
  /** `transactions.merchant_key` — `null` when the transaction has no
   * merchant (AC11). */
  merchantKey: string | null;
  /** `transactions.merchant_source` (AC63) — `null` when there is no
   * merchant, and for a stored row whose source could not be derived. */
  merchantSource: MerchantSource | null;
  /** `transactions.description_raw`, the input of the title key (AC63). */
  descriptionRaw: string | null;
  /** This merchant's `merchant_settings` row; `null` or `undefined` when it
   * has none, which reads as both flags false (AC64). */
  settings: MerchantSettingsFlags | null | undefined;
  findPair: PairFinder;
}

/**
 * AC12/AC13: the category id to set on a transaction whose category is
 * empty, or `null` when none applies. `null` is "ask", never "guess".
 *
 *   - no merchant key                                   -> null (AC11/AC13);
 *   - the merchant is marked "always ask" (AC64)        -> null, whatever
 *     pair exists;
 *   - a transfer (counterparty source, AC63) at a mixed merchant (AC64)
 *     -> the pair (merchant key, title key). No pair, or a title that
 *     yields no key, is `null` — **never the merchant-level pair**: at a
 *     mixed merchant an unseen title must be asked about, because the
 *     merchant's own category is exactly what is not reliable there (the
 *     owner's A3 decision, product-log.md 2026-09-29, ninth round: order-
 *     numbered titles never match, so the app asks);
 *   - everything else, including a card payment at a mixed merchant and a
 *     transaction whose source is unknown -> the merchant-level pair.
 */
export function lookupCategoryId(input: LookupInput): string | null {
  const { merchantKey, merchantSource, descriptionRaw, settings, findPair } = input;

  if (merchantKey === null) return null;
  if (settings?.alwaysAsk === true) return null;

  if (merchantSource === "counterparty" && settings?.isMixed === true) {
    const titleKey = deriveTitleKey(descriptionRaw);
    if (titleKey === null) return null;
    return findPair(merchantKey, titleKey) ?? null;
  }

  return findPair(merchantKey, null) ?? null;
}

/** One `public.merchant_categories` row, as far as a lookup reads it. */
export interface MerchantPairRow {
  merchantKey: string;
  titleKey: string | null;
  categoryId: string;
}

/**
 * A `PairFinder` over already-loaded rows. Nested maps rather than one
 * concatenated key, so no separator character can make two different pairs
 * collide; a `null` title key is an ordinary map key, mirroring the table's
 * own `unique nulls not distinct (merchant_key, title_key)`.
 */
export function indexPairs(rows: readonly MerchantPairRow[]): PairFinder {
  const byMerchant = new Map<string, Map<string | null, string>>();
  for (const row of rows) {
    let byTitle = byMerchant.get(row.merchantKey);
    if (byTitle === undefined) {
      byTitle = new Map();
      byMerchant.set(row.merchantKey, byTitle);
    }
    byTitle.set(row.titleKey, row.categoryId);
  }
  return (merchantKey, titleKey) => byMerchant.get(merchantKey)?.get(titleKey) ?? null;
}

/** One `public.merchant_settings` row, as far as a lookup reads it. */
export interface MerchantSettingsRow extends MerchantSettingsFlags {
  merchantKey: string;
}

/** A stored, still-uncategorised transaction, as far as a lookup reads it. */
export interface ArrivedTransaction {
  id: string;
  merchantKey: string | null;
  merchantSource: MerchantSource | null;
  descriptionRaw: string | null;
}

/** The transactions that one category is to be set on. */
export interface CategoryAssignment {
  categoryId: string;
  transactionIds: string[];
}

/**
 * Runs `lookupCategoryId` over every transaction and groups the hits by
 * category, so the caller can write one guarded statement per category
 * rather than one per transaction. A transaction with no hit appears in no
 * assignment. Groups, and the ids inside each, keep the order in which the
 * transactions were given.
 */
export function planMerchantCategories(
  transactions: readonly ArrivedTransaction[],
  settingsRows: readonly MerchantSettingsRow[],
  pairRows: readonly MerchantPairRow[],
): CategoryAssignment[] {
  const settingsByKey = new Map<string, MerchantSettingsFlags>();
  for (const row of settingsRows) {
    settingsByKey.set(row.merchantKey, { isMixed: row.isMixed, alwaysAsk: row.alwaysAsk });
  }
  const findPair = indexPairs(pairRows);

  const byCategory = new Map<string, string[]>();
  for (const transaction of transactions) {
    const categoryId = lookupCategoryId({
      merchantKey: transaction.merchantKey,
      merchantSource: transaction.merchantSource,
      descriptionRaw: transaction.descriptionRaw,
      settings: transaction.merchantKey === null ? null : settingsByKey.get(transaction.merchantKey),
      findPair,
    });
    if (categoryId === null) continue;
    const ids = byCategory.get(categoryId);
    if (ids === undefined) byCategory.set(categoryId, [transaction.id]);
    else ids.push(transaction.id);
  }

  return [...byCategory].map(([categoryId, transactionIds]) => ({ categoryId, transactionIds }));
}
