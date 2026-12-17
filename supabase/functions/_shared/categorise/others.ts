/**
 * What a pick's toast says about the merchant's other rows it categorised (job 1 AC21a, amended
 * 2026-10-27; brief D-5): remembering a merchant also gives the remembered category to that
 * merchant's uncategorised, unsplit, counted rows — which ones is `pick_category`'s
 * (supabase/migrations/20261027120000_merchant_retro.sql) — and the toast says how many.
 *
 * Dependency-free with no I/O, per AGENTS.md's "Domain logic goes in supabase/functions/_shared/":
 * the words are the spec's, so the one place they are written is one place a test can read.
 */

import { polishPlural, type PolishForms } from "../plural.ts";

/** The rows of one merchant a pick categorised besides the picked ones. */
export interface MerchantOthers {
  /** The merchant's name as the drawer shows it: the picked row's `merchant_display`, trimmed (the
   * row's title, `src/lib/transakcje/view.ts`, for a row that has a merchant key). */
  merchant: string;
  count: number;
}

/** „Też {n} {inna|inne|innych} od …”: the word after the count. */
const OTHERS_FORMS: PolishForms = { one: "inna", few: "inne", many: "innych" };

/**
 * AC21a: `base` (the toast of what the pick wrote) followed by „Też {n} {inna|inne|innych} od {sprzedawca}” for
 * each merchant with at least one such row (D-5), joined by " · " as the toast's other remarks are
 * (`withSplitSkipped`, ./bulk.ts). With none it is `base` unchanged: the toast is as before.
 *
 * Two readings, stated so each can be changed here and nowhere else:
 *   - the count inflects (`polishPlural`; owner, audit F16, /pm-cpo 2026-10-29): „Też 1 inna”,
 *     „Też 2 inne”, „Też 5 innych”, „Też 22 inne”;
 *   - a bulk pick that remembered several merchants names each one, in the order given.
 */
export function withMerchantOthers(base: string, others: readonly MerchantOthers[]): string {
  const remarks = others
    .filter((entry) => entry.count >= 1)
    .map((entry) => `Też ${entry.count} ${polishPlural(entry.count, OTHERS_FORMS)} od ${entry.merchant}`);
  return remarks.length === 0 ? base : [base, ...remarks].join(" · ");
}
