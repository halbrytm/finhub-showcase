import { createClient } from "@/lib/supabase/server";
import { drawerToggle, type DrawerToggle } from "@shared/categorise/toggle.ts";
import { deriveTitleKey } from "@shared/normalise/transaction.ts";
import { readCategoryChoices, type DrawerCategory } from "./category-choices";
import { readMerchant, readTransaction } from "./merchant-state";

// Everything the category drawer needs that the list row does not already carry (spec §4.4): the
// row's current category, the active categories with their colour groups, the eight most used over
// the last 90 days, and the state of the "Zapamiętaj sprzedawcę" toggle. Read when the drawer
// opens, through the signed-in user's own session, by `GET /transakcje/kategorie`; the client
// draws it and decides nothing. The categories and the six are `category-choices.ts`, shared with
// the bulk drawer.

export type { DrawerCategory };

export interface DrawerData {
  transactionId: string;
  /** The row's category now, for the drawer's header and the tick on its tile. `null` when the
   * row has none; a retired category is still reported, it just has no tile. */
  currentCategoryId: string | null;
  currentCategorySource?: "merchant" | "import" | "manual" | null;
  /** Every active category, by name: the "Wszystkie N kategorii" list and the search's domain. */
  categories: DrawerCategory[];
  /** The Najczęstsze grid: at most eight ids of `categories`, most used first. */
  frequent: string[];
  /** The six's combined share of the categorised rows of the window, in whole percent; `null`
   * when there is no such row. */
  frequentSharePercent: number | null;
  toggle: DrawerToggle;
}

/** `null` when the transaction does not exist or is not visible to the caller. */
export async function loadDrawer(transactionId: string, now: Date): Promise<DrawerData | null> {
  const supabase = await createClient();

  const transaction = await readTransaction(supabase, transactionId);
  if (transaction === null) return null;

  const choices = await readCategoryChoices(supabase, now);

  // The toggle (§4.4): a row with no merchant key has no merchant to read.
  let toggle: DrawerToggle = { visible: false };
  if (transaction.merchantKey !== null && transaction.merchantKey.length > 0) {
    const merchant = await readMerchant(supabase, transaction.merchantKey);
    const titleKey = deriveTitleKey(transaction.descriptionRaw);
    const plain = merchant.pairs.find((pair) => pair.titleKey === null);
    toggle = drawerToggle({
      origin: transaction.origin,
      merchantKey: transaction.merchantKey,
      merchantSource: transaction.merchantSource,
      descriptionRaw: transaction.descriptionRaw,
      plainPairCategoryName: plain === undefined ? null : (choices.nameOf.get(plain.categoryId) ?? null),
      isMixed: merchant.settings?.isMixed === true,
      titlePairExists:
        titleKey !== null && merchant.pairs.some((pair) => pair.titleKey === titleKey),
    });
  }

  return {
    transactionId,
    currentCategoryId: transaction.categoryId,
    currentCategorySource: transaction.categorySource,
    categories: choices.categories,
    frequent: choices.frequent,
    frequentSharePercent: choices.frequentSharePercent,
    toggle,
  };
}
