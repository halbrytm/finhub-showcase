/**
 * The "{n}×" of a Sprzedawcy row (step 2.2 of
 * .ai/specs/2026-09-29-job4-teach-the-app.md, §4.2; decision S5) — the
 * counting only.
 *
 * §4.2: "'{n}×' counts the merchant's transactions for a plain pair, or those
 * whose derived title key equals the pair's for a title pair. The route
 * handler derives title keys with `deriveTitleKey`
 * (`_shared/normalise/transaction.ts`) over that merchant's transfers." S5:
 * title counts are derived at read time, with no stored `title_key` column
 * and no second copy of the title transform — so the key here is
 * `deriveTitleKey`, the one definition the lookup (./lookup.ts), the memory
 * rules (./memory.ts) and the seeding command share.
 *
 * Dependency-free with no I/O, per AGENTS.md's "Domain logic goes in
 * supabase/functions/_shared/": the route handler reads the transactions and
 * passes them; this reads nothing and has no clock. Which transactions are
 * counted (all of them, a year, a month) is the set the caller passes: §4.2
 * names no window, so none is applied here.
 */
import { deriveTitleKey } from "../normalise/transaction.ts";
import type { MerchantSource } from "../normalise/transaction.ts";

/** A transaction, as far as the counting reads it. */
export interface CountedTransaction {
  /** `transactions.merchant_key`; `null` (or empty) for a row with no
   * merchant, which belongs to no row of the screen and is not counted. */
  merchantKey: string | null;
  /** `transactions.merchant_source` (AC63). Only `counterparty` — a
   * transfer — has its title key derived (§4.2, "over that merchant's
   * transfers"); a card payment or a `null` source counts towards the
   * merchant's plain pair only. */
  merchantSource: MerchantSource | null;
  /** `transactions.description_raw`, the input of the title key (AC63). */
  descriptionRaw: string | null;
}

/** One title seen at a merchant: a title key and how many of the
 * merchant's transfers yield it. */
export interface TitleCount {
  titleKey: string;
  count: number;
}

/** What the counting found for one merchant key. */
export interface MerchantTitleCounts {
  merchantKey: string;
  /** Every counted transaction with this merchant key, transfers and card
   * payments alike: the "{n}×" of the plain pair. */
  transactions: number;
  /** Each title key derived from this merchant's transfers, with its count,
   * in the order each key was first met in the input — no order is
   * invented here. A transfer whose description yields no title key
   * (`deriveTitleKey` returns `null`) counts in `transactions` and in no
   * title. */
  titles: TitleCount[];
}

/**
 * Counts, per merchant key, its transactions and the titles of its
 * transfers. Merchants appear in the order their key was first met in
 * `transactions`; a merchant with no counted transaction does not appear
 * (its count is 0, see `pairTransactionCount`).
 */
export function countMerchantTitles(transactions: readonly CountedTransaction[]): MerchantTitleCounts[] {
  const byMerchant = new Map<string, { transactions: number; titles: Map<string, number> }>();
  for (const transaction of transactions) {
    const merchantKey = transaction.merchantKey;
    // An empty key identifies nothing, as in ./memory.ts (AC23).
    if (merchantKey === null || merchantKey.length === 0) continue;
    let merchant = byMerchant.get(merchantKey);
    if (merchant === undefined) {
      merchant = { transactions: 0, titles: new Map() };
      byMerchant.set(merchantKey, merchant);
    }
    merchant.transactions += 1;
    if (transaction.merchantSource !== "counterparty") continue;
    const titleKey = deriveTitleKey(transaction.descriptionRaw);
    if (titleKey === null) continue;
    merchant.titles.set(titleKey, (merchant.titles.get(titleKey) ?? 0) + 1);
  }

  return [...byMerchant].map(([merchantKey, merchant]) => ({
    merchantKey,
    transactions: merchant.transactions,
    titles: [...merchant.titles].map(([titleKey, count]) => ({ titleKey, count })),
  }));
}

/** Looks up the "{n}×" of one pair. */
export type PairCountFinder = (merchantKey: string, titleKey: string | null) => number;

/**
 * A finder over already-counted merchants, for one pair (plain or
 * title-keyed) at a time: a `null` title key is the plain pair and reads the
 * merchant's `transactions`; a title key reads that title's count. A merchant
 * or a title that was not counted reads 0. Nested maps, as in ./lookup.ts
 * `indexPairs`, so no separator character can make two pairs collide.
 */
export function indexTitleCounts(counts: readonly MerchantTitleCounts[]): PairCountFinder {
  const byMerchant = new Map<string, { transactions: number; titles: Map<string, number> }>();
  for (const merchant of counts) {
    byMerchant.set(merchant.merchantKey, {
      transactions: merchant.transactions,
      titles: new Map(merchant.titles.map((title) => [title.titleKey, title.count])),
    });
  }
  return (merchantKey, titleKey) => {
    const merchant = byMerchant.get(merchantKey);
    if (merchant === undefined) return 0;
    if (titleKey === null) return merchant.transactions;
    return merchant.titles.get(titleKey) ?? 0;
  };
}
