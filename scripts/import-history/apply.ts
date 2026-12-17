/**
 * Applying categories to already-stored transactions — step 3.4 of
 * .ai/specs/2026-09-16-eb-sync-and-history-import.md (AC25, AC38), following
 * the decision recorded in docs/decisions.md, 2026-09-24 ("A joined
 * transaction takes its own spreadsheet row's category, not its merchant's
 * majority").
 *
 * Pure, I/O-free planning: decides which transaction gets which category
 * fold key and why, without ever touching a database.
 * scripts/import-history/index.ts resolves each fold key to `categories.id`
 * and performs the writes, only under --apply.
 *
 * Two passes, in this order, and both only ever act on a transaction whose
 * `category_id` is null:
 *  1. a transaction joined 1:1 to a spreadsheet row (step 3.2) takes that
 *     row's own category — not the merchant's majority pair, which would
 *     overwrite the owner's own explicit label wherever a merchant carries
 *     more than one category;
 *  2. everything still uncategorised, whose merchant key has an
 *     import-origin merchant -> category pair (step 3.3), takes that
 *     pair's category. Not scoped to joined transactions: this is the pass
 *     that categorises everything the spreadsheet never mentioned.
 * A transaction that already carries a category, from any source, is never
 * touched by either pass — AC14's "never overwrite a human" rule, carried
 * into the import (AC38 says "whose category is empty").
 */

export interface ApplyCandidateTransaction {
  id: string;
  merchantKey: string | null;
  categoryId: string | null;
}

export interface JoinedForApply {
  transactionId: string;
  categoryFoldKey: string;
}

export interface PairForApply {
  merchantKey: string;
  categoryFoldKey: string;
}

export type ApplySource = "own_row" | "merchant_pair";

export interface ApplyPlanItem {
  transactionId: string;
  categoryFoldKey: string;
  source: ApplySource;
}

export interface ApplyPlanResult {
  items: ApplyPlanItem[];
  ownRowCount: number;
  merchantPairCount: number;
  /** Transactions that were null-category on entry and remain so after both
   * passes. AC25's "how many stored transactions it categorised" is
   * `items.length`; this is its complement over the same starting set. */
  stillUncategorisedCount: number;
}

/**
 * `transactions` must be every stored transaction (not only joined ones):
 * pass 2 categorises by merchant key across the whole table, which is most
 * of the point of the merchant->category table at all.
 */
export function planCategoryApplication(
  transactions: readonly ApplyCandidateTransaction[],
  joinedRows: readonly JoinedForApply[],
  importOriginPairs: readonly PairForApply[],
): ApplyPlanResult {
  const uncategorisedById = new Map<string, ApplyCandidateTransaction>();
  let initialUncategorisedCount = 0;
  for (const transaction of transactions) {
    if (transaction.categoryId === null) {
      uncategorisedById.set(transaction.id, transaction);
      initialUncategorisedCount++;
    }
  }

  const items: ApplyPlanItem[] = [];
  const claimed = new Set<string>();

  // Pass 1: a joined transaction's own spreadsheet row — only while it is
  // still uncategorised. join.ts already guarantees at most one joined row
  // per transaction, so no transaction can be claimed twice here.
  for (const joined of joinedRows) {
    if (!uncategorisedById.has(joined.transactionId)) continue;
    items.push({ transactionId: joined.transactionId, categoryFoldKey: joined.categoryFoldKey, source: "own_row" });
    claimed.add(joined.transactionId);
  }

  // Pass 2: every remaining null-category transaction whose merchant key has
  // an import-origin pair.
  const pairByMerchantKey = new Map(importOriginPairs.map((pair) => [pair.merchantKey, pair.categoryFoldKey] as const));
  for (const transaction of transactions) {
    if (transaction.categoryId !== null) continue;
    if (claimed.has(transaction.id)) continue;
    if (transaction.merchantKey === null) continue;
    const categoryFoldKey = pairByMerchantKey.get(transaction.merchantKey);
    if (categoryFoldKey === undefined) continue;
    items.push({ transactionId: transaction.id, categoryFoldKey, source: "merchant_pair" });
    claimed.add(transaction.id);
  }

  const ownRowCount = items.filter((item) => item.source === "own_row").length;
  const merchantPairCount = items.length - ownRowCount;

  return {
    items,
    ownRowCount,
    merchantPairCount,
    stillUncategorisedCount: initialUncategorisedCount - items.length,
  };
}
