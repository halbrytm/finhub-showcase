/**
 * The seeding plan for step 3.5a of
 * .ai/specs/2026-09-16-eb-sync-and-history-import.md (AC64, AC65): which
 * merchants are **mixed** on the evidence of the categorised history, and
 * which title-keyed merchant->category pairs that implies. The owner's
 * decision is A3 in .ai/specs/product-log.md, 2026-09-29 (ninth turn): a
 * transfer at a mixed counterparty is keyed on counterparty + title, every
 * other transfer on the plain key, and "mixed" is *seeded from the import
 * (more than one category)*.
 *
 * Pure and I/O-free — rows in, a plan and its counts out. Reading the
 * database and writing the plan back is scripts/seed-mixed-merchants/index.ts's
 * job, so everything decided here is testable without a database.
 *
 * The title key is `deriveTitleKey` from `_shared` — the one definition step
 * 3.5b will use as well, imported rather than copied so the two can never
 * disagree about what makes two titles "the same".
 *
 * Nothing in this file ever holds, returns or prints more than keys, ids and
 * counts: the output types carry no amount, description or merchant display
 * name (a merchant *key* and a title *key* are the lookup values the two
 * tables are keyed on, and are written to the database, never to stdout).
 */
import { deriveTitleKey } from "../../supabase/functions/_shared/normalise/transaction.ts";

/** One stored transaction, reduced to what the plan needs. Dates are the
 * `YYYY-MM-DD` text of the `date` columns (the caller casts them in SQL), so
 * they compare correctly as plain strings and no timezone can move one. */
export interface SeedTransaction {
  id: string;
  merchantKey: string | null;
  merchantSource: "counterparty" | "description" | null;
  descriptionRaw: string | null;
  categoryId: string | null;
  transactionDateResolved: string;
  bookingDate: string;
}

/** One existing `public.merchant_settings` row. */
export interface ExistingSetting {
  merchantKey: string;
  isMixed: boolean;
  mixedSource: "import" | "automatic" | "user" | null;
  alwaysAsk: boolean;
}

/** One existing **title-keyed** `public.merchant_categories` row — a row
 * whose `title_key` is not null. The plain, merchant-level pairs are never
 * loaded, never planned and never touched. */
export interface ExistingTitlePair {
  merchantKey: string;
  titleKey: string;
  categoryId: string;
  origin: "import" | "user";
}

export interface TitlePairWrite {
  merchantKey: string;
  titleKey: string;
  categoryId: string;
}

export interface SeedPlan {
  /** Mixed merchants with no `merchant_settings` row yet — to insert
   * (`is_mixed = true`, `mixed_source = 'import'`). */
  settingInserts: string[];
  /** Mixed merchants whose row exists but is not mixed, and which no human
   * has touched (`always_ask` false) — to flip to mixed / `import`. */
  settingUpdates: string[];
  /** Mixed merchants already marked mixed (by a previous seeding, or
   * automatically) — nothing to do, and their `mixed_source` is not
   * overwritten. */
  settingsAlreadyMixed: number;
  /** Mixed merchants a human has set — `mixed_source = 'user'` or
   * `always_ask = true` — left exactly as they are. */
  settingsHumanSet: number;
  titlePairInserts: TitlePairWrite[];
  /** An `origin = 'import'` pair whose category is no longer that of its
   * key's most recent transaction. */
  titlePairUpdates: TitlePairWrite[];
  /** An `origin = 'import'` pair already holding the right category. */
  titlePairsAlreadyCurrent: number;
  /** An `origin = 'user'` pair: never overwritten. */
  titlePairsUserOwned: number;
}

/** Plain `<`/`>` on UTF-16 code units, never `localeCompare` — whose order
 * depends on the runtime's locale and would make the "still tied" case
 * non-deterministic across machines (the same rule as
 * scripts/import-history/pairs.ts). */
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Most recent first: `transaction_date_resolved`, then `booking_date`, then
 * `id` — all descending, so the last tie-break is total. */
function compareRecency(a: SeedTransaction, b: SeedTransaction): number {
  return (
    compareStrings(b.transactionDateResolved, a.transactionDateResolved) ||
    compareStrings(b.bookingDate, a.bookingDate) ||
    compareStrings(b.id, a.id)
  );
}

/** Sort key for a (merchant key, title key) pair. The `\u0000` separator
 * cannot occur in either half, so two different pairs never share a key. */
function pairKey(merchantKey: string, titleKey: string): string {
  return `${merchantKey}\u0000${titleKey}`;
}

/**
 * The merchant keys mixed on the evidence: every non-null `merchant_key`
 * whose transactions **that carry a category** carry more than one distinct
 * `category_id`. A transaction without a category says nothing about what
 * the merchant is, and does not count. Ascending, so the write order is
 * deterministic.
 */
export function findMixedMerchantKeys(transactions: readonly SeedTransaction[]): string[] {
  const categoriesByMerchant = new Map<string, Set<string>>();
  for (const transaction of transactions) {
    if (transaction.merchantKey === null || transaction.categoryId === null) continue;
    let categories = categoriesByMerchant.get(transaction.merchantKey);
    if (!categories) {
      categories = new Set();
      categoriesByMerchant.set(transaction.merchantKey, categories);
    }
    categories.add(transaction.categoryId);
  }
  return [...categoriesByMerchant.entries()]
    .filter(([, categories]) => categories.size > 1)
    .map(([merchantKey]) => merchantKey)
    .sort(compareStrings);
}

/**
 * The plan for one seeding run.
 *
 * Settings: each mixed merchant is inserted, flipped, left as already mixed,
 * or left as human-set. A row a human set (`mixed_source = 'user'`, or
 * `always_ask`) is tested first, whatever else is true of it, and left
 * exactly as it is; then an already-mixed row, which is left as it is too
 * (its `mixed_source` is not rewritten to `import`); only a row that exists
 * but is not mixed is flipped. `always_ask` is a person's decision and this
 * command never touches a row that holds it, even one that is not mixed.
 *
 * Title pairs: only for a mixed merchant, and only from a transaction whose
 * merchant came from the counterparty (a transfer — a card payment's
 * description is the merchant, so its "title" is not a title), that has a
 * title key, and that carries a category. One pair per (merchant key, title
 * key), holding the category of that key's most recent such transaction.
 */
export function planSeeding(
  transactions: readonly SeedTransaction[],
  existingSettings: readonly ExistingSetting[],
  existingTitlePairs: readonly ExistingTitlePair[],
): SeedPlan {
  const mixedKeys = findMixedMerchantKeys(transactions);
  const mixedKeySet = new Set(mixedKeys);

  const settingsByKey = new Map(existingSettings.map((setting) => [setting.merchantKey, setting] as const));
  const settingInserts: string[] = [];
  const settingUpdates: string[] = [];
  let settingsAlreadyMixed = 0;
  let settingsHumanSet = 0;
  for (const merchantKey of mixedKeys) {
    const existing = settingsByKey.get(merchantKey);
    if (!existing) {
      settingInserts.push(merchantKey);
    } else if (existing.mixedSource === "user" || existing.alwaysAsk) {
      settingsHumanSet += 1;
    } else if (existing.isMixed) {
      settingsAlreadyMixed += 1;
    } else {
      settingUpdates.push(merchantKey);
    }
  }

  // The most recent qualifying transaction per (merchant key, title key).
  const latestByPair = new Map<string, { merchantKey: string; titleKey: string; transaction: SeedTransaction }>();
  for (const transaction of transactions) {
    if (
      transaction.merchantKey === null ||
      !mixedKeySet.has(transaction.merchantKey) ||
      transaction.merchantSource !== "counterparty" ||
      transaction.categoryId === null
    ) {
      continue;
    }
    const titleKey = deriveTitleKey(transaction.descriptionRaw);
    if (titleKey === null) continue;
    const key = pairKey(transaction.merchantKey, titleKey);
    const current = latestByPair.get(key);
    if (!current || compareRecency(transaction, current.transaction) < 0) {
      latestByPair.set(key, { merchantKey: transaction.merchantKey, titleKey, transaction });
    }
  }

  const existingByPair = new Map(
    existingTitlePairs.map((pair) => [pairKey(pair.merchantKey, pair.titleKey), pair] as const),
  );
  const titlePairInserts: TitlePairWrite[] = [];
  const titlePairUpdates: TitlePairWrite[] = [];
  let titlePairsAlreadyCurrent = 0;
  let titlePairsUserOwned = 0;
  const latest = [...latestByPair.entries()].sort(([a], [b]) => compareStrings(a, b));
  for (const [key, { merchantKey, titleKey, transaction }] of latest) {
    const categoryId = transaction.categoryId as string; // non-null: filtered above
    const existing = existingByPair.get(key);
    if (!existing) {
      titlePairInserts.push({ merchantKey, titleKey, categoryId });
    } else if (existing.origin === "user") {
      titlePairsUserOwned += 1;
    } else if (existing.categoryId === categoryId) {
      titlePairsAlreadyCurrent += 1;
    } else {
      titlePairUpdates.push({ merchantKey, titleKey, categoryId });
    }
  }

  return {
    settingInserts,
    settingUpdates,
    settingsAlreadyMixed,
    settingsHumanSet,
    titlePairInserts,
    titlePairUpdates,
    titlePairsAlreadyCurrent,
    titlePairsUserOwned,
  };
}
