/**
 * Merchant -> category pairs from joined rows — step 3.3 of
 * .ai/specs/2026-09-16-eb-sync-and-history-import.md (AC23, AC24), plus the
 * re-run rule spec §8's edge-case table states ("the import is run twice ->
 * ... merchant pairs are upserted by key") as the coordinator's decision 5
 * spells it out.
 *
 * Pure, I/O-free. Everything here is keyed by category fold key
 * (categories.ts's `categoryFoldKey`), never by a database id — this module
 * never reads or writes anything, so it has no id to resolve against.
 * Resolving a fold key to `categories.id` and performing the actual write is
 * scripts/import-history/index.ts's job, and only happens under --apply.
 */

/** One joined row, reduced to what deciding a merchant's winning category
 * needs. `merchantKey` is guaranteed non-null here — see
 * `computeMerchantCategoryPairs`, which is what builds this from a joined
 * row and excludes the null case before it ever reaches here. */
interface PairInputRow {
  merchantKey: string;
  categoryFoldKey: string;
  transactionDateResolved: string;
}

/** One joined row as `computeMerchantCategoryPairs` receives it — the shape
 * a `JoinedRow` (join.ts) reduces to once its transaction's merchant key is
 * known to be non-null, or not: the null case is what this function counts
 * as `joinedWithoutMerchantCount` rather than passing through. */
export interface JoinedRowForPairs {
  merchantKey: string | null;
  categoryFoldKey: string;
  transactionDateResolved: string;
}

export interface ComputedPair {
  merchantKey: string;
  categoryFoldKey: string;
}

export interface ComputePairsResult {
  /** One entry per distinct merchant key among the input, in ascending
   * merchant-key order — deterministic report and write order, regardless
   * of which order the joined rows happen to arrive in. */
  pairs: ComputedPair[];
  /** Joined rows excluded because their transaction carries no merchant key
   * (AC10/AC11: `merchant_key` is nullable) — AC23 only ever records a pair
   * from a merchant key, so a null one produces none, and this is where it
   * is still counted rather than silently dropped. */
  joinedWithoutMerchantCount: number;
}

/** Plain `<`/`>` comparison on UTF-16 code units, matching categories.ts's
 * own tie-break rule — never `localeCompare`, whose ordering depends on the
 * runtime's configured locale and would make the "still tied" case
 * non-deterministic across machines. */
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * AC24: one merchant key resolving to more than one category is decided by
 * which category occurs on the most joined rows for that key; a tie goes to
 * the category among the tied ones with the latest `transaction_date_resolved`;
 * a further tie goes to the smallest category fold key — the coordinator's
 * decision 4, for determinism, declared rather than discovered.
 */
function pickWinningCategoryFoldKey(rows: readonly PairInputRow[]): string {
  const tally = new Map<string, { count: number; latestDate: string }>();
  for (const row of rows) {
    const existing = tally.get(row.categoryFoldKey);
    if (existing) {
      existing.count += 1;
      if (row.transactionDateResolved > existing.latestDate) existing.latestDate = row.transactionDateResolved;
    } else {
      tally.set(row.categoryFoldKey, { count: 1, latestDate: row.transactionDateResolved });
    }
  }

  const candidates = [...tally.entries()].map(([foldKey, tallyEntry]) => ({ foldKey, ...tallyEntry }));
  candidates.sort((a, b) => {
    if (a.count !== b.count) return b.count - a.count;
    if (a.latestDate !== b.latestDate) return a.latestDate < b.latestDate ? 1 : -1;
    return compareStrings(a.foldKey, b.foldKey);
  });

  const winner = candidates[0];
  if (!winner) throw new Error("pickWinningCategoryFoldKey: called with an empty group"); // unreachable
  return winner.foldKey;
}

/**
 * AC23: builds one pair per distinct merchant key found among the joined
 * rows handed to it (step 3.2's `JoinResult.joined`, reduced to what this
 * function needs). Rows whose transaction has a null merchant key never
 * form a pair — they are excluded here and only counted.
 */
export function computeMerchantCategoryPairs(rows: readonly JoinedRowForPairs[]): ComputePairsResult {
  const byMerchantKey = new Map<string, PairInputRow[]>();
  let joinedWithoutMerchantCount = 0;

  for (const row of rows) {
    if (row.merchantKey === null) {
      joinedWithoutMerchantCount++;
      continue;
    }
    const pairRow: PairInputRow = {
      merchantKey: row.merchantKey,
      categoryFoldKey: row.categoryFoldKey,
      transactionDateResolved: row.transactionDateResolved,
    };
    const bucket = byMerchantKey.get(row.merchantKey);
    if (bucket) bucket.push(pairRow);
    else byMerchantKey.set(row.merchantKey, [pairRow]);
  }

  const pairs = [...byMerchantKey.keys()].sort(compareStrings).map((merchantKey) => ({
    merchantKey,
    categoryFoldKey: pickWinningCategoryFoldKey(byMerchantKey.get(merchantKey)!),
  }));

  return { pairs, joinedWithoutMerchantCount };
}

// ---------------------------------------------------------------------------
// Re-run rule (decision 5 / spec §8): upserted by key, and a human's own
// pair is never touched.
// ---------------------------------------------------------------------------

export interface ExistingMerchantCategoryRow {
  merchantKey: string;
  origin: "import" | "user";
}

export interface MerchantCategoryUpsertPlanItem {
  merchantKey: string;
  categoryFoldKey: string;
  action: "insert" | "update";
}

export interface PlanMerchantCategoryUpsertsResult {
  /** Every row to insert or update. scripts/import-history/index.ts
   * executes these under --apply and only counts them (as "would insert" /
   * "would update") in a dry run. */
  items: MerchantCategoryUpsertPlanItem[];
  insertedCount: number;
  updatedCount: number;
  /** Existing `origin = 'user'` rows for a merchant key this run also
   * computed a pair for — left exactly as they are. Also excluded from
   * `items`, which is what keeps step 3.4 from ever treating a human-owned
   * merchant key as an "import-origin pair" it may apply. */
  leftUserOwnedCount: number;
}

/**
 * A new key is inserted; an existing `origin = 'import'` key is updated to
 * the recomputed category, unconditionally — an upsert, not a
 * change-detector, so it is counted as "updated" whether or not the value
 * happens to already match; an existing `origin = 'user'` key is left
 * untouched and excluded from the plan entirely.
 */
export function planMerchantCategoryUpserts(
  pairs: readonly ComputedPair[],
  existing: readonly ExistingMerchantCategoryRow[],
): PlanMerchantCategoryUpsertsResult {
  const originByMerchantKey = new Map(existing.map((row) => [row.merchantKey, row.origin] as const));
  const items: MerchantCategoryUpsertPlanItem[] = [];
  let insertedCount = 0;
  let updatedCount = 0;
  let leftUserOwnedCount = 0;

  for (const pair of pairs) {
    const origin = originByMerchantKey.get(pair.merchantKey);
    if (origin === "user") {
      leftUserOwnedCount++;
      continue;
    }
    if (origin === "import") {
      items.push({ merchantKey: pair.merchantKey, categoryFoldKey: pair.categoryFoldKey, action: "update" });
      updatedCount++;
    } else {
      items.push({ merchantKey: pair.merchantKey, categoryFoldKey: pair.categoryFoldKey, action: "insert" });
      insertedCount++;
    }
  }

  return { items, insertedCount, updatedCount, leftUserOwnedCount };
}
