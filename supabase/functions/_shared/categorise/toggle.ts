/**
 * The "Zapamiętaj sprzedawcę" toggle of the category drawer (step 2.4 of
 * .ai/specs/2026-09-29-job1-close-the-month.md, §4.4): whether it is shown,
 * which way it starts, and what its subline says.
 *
 * Step 2.3's `planPick` is handed the member's final choice and decides
 * nothing about the toggle's state ("decide which toggle state the drawer
 * starts in, or whether it is shown" is listed there as not its job); this
 * is that decision. Dependency-free with no I/O, per AGENTS.md's "Domain
 * logic goes in supabase/functions/_shared/": the caller reads the pairs and
 * the settings, this reads nothing.
 *
 * The rules are §4.4's, in its words:
 *   - hidden when the transaction has no merchant key, is a cash entry, or
 *     is a transfer with no title key;
 *   - the subline is "nowy sprzedawca" when the merchant has no pair yet,
 *     "teraz: {kategoria}" when it has one, and "sprzedawca mieszany ·
 *     zapamięta z tytułem" for a transfer at a mixed merchant;
 *   - on by default for a new merchant, off when a pair exists; for a
 *     transfer at a mixed merchant whose title has no pair yet, on ("a new
 *     title is a new merchant").
 *
 * Two readings where the sentence could be read two ways, stated so each can
 * be changed here and nowhere else:
 *   - "a pair exists" is the merchant's plain pair for a card payment and for
 *     a transfer at a merchant that is not mixed, and the pair keyed on this
 *     row's title for a transfer at a mixed merchant: at a mixed merchant the
 *     plain pair is not what a transfer's category comes from (AC12).
 *   - a transfer at a mixed merchant whose title already has a pair still
 *     gets the mixed subline, not "teraz: …": the third subline is worded
 *     for "a transfer at a mixed merchant", and the toggle there is off.
 */
import { deriveTitleKey } from "../normalise/transaction.ts";
import type { MerchantSource } from "../normalise/transaction.ts";

export interface DrawerToggleInput {
  /** `transactions.origin`: a cash entry is `manual` (§6.1); `upload` behaves as `bank`. */
  origin: "bank" | "manual" | "upload";
  /** `transactions.merchant_key`; `null` when the transaction has none. */
  merchantKey: string | null;
  /** `transactions.merchant_source`; `counterparty` is a transfer. `null`
   * is read as a card payment, as in `planPick`. */
  merchantSource: MerchantSource | null;
  /** `transactions.description_raw`, the input of the title key. */
  descriptionRaw: string | null;
  /** The name of the category of this merchant's plain pair; `null` when it
   * has no plain pair. */
  plainPairCategoryName: string | null;
  /** `merchant_settings.is_mixed` for this merchant; false when it has no
   * settings row. */
  isMixed: boolean;
  /** Whether a pair keyed on (merchant key, this row's title key) exists. */
  titlePairExists: boolean;
}

export type DrawerToggle =
  | { visible: false }
  | { visible: true; defaultOn: boolean; subline: string };

export const SUBLINE_NEW_MERCHANT = "nowy sprzedawca";
export const SUBLINE_MIXED_MERCHANT = "sprzedawca mieszany · zapamięta z tytułem";

export function drawerToggle(input: DrawerToggleInput): DrawerToggle {
  const { merchantKey } = input;
  if (input.origin === "manual" || merchantKey === null || merchantKey.length === 0) {
    return { visible: false };
  }

  const transfer = input.merchantSource === "counterparty";
  if (transfer && deriveTitleKey(input.descriptionRaw) === null) return { visible: false };

  if (transfer && input.isMixed) {
    return { visible: true, defaultOn: !input.titlePairExists, subline: SUBLINE_MIXED_MERCHANT };
  }

  if (input.plainPairCategoryName === null) {
    return { visible: true, defaultOn: true, subline: SUBLINE_NEW_MERCHANT };
  }
  return { visible: true, defaultOn: false, subline: `teraz: ${input.plainPairCategoryName}` };
}
