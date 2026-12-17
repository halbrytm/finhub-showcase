/**
 * Which category "Oznacz jako przelew własny" sets (step 2.5 of
 * .ai/specs/2026-09-29-job1-close-the-month.md, §4.5, AC28): "the category flagged `is_own_transfer`
 * (Przelew własny)". No new mechanism: the flag is `categories.is_own_transfer`, the one the
 * settlement netting already reads (`_shared/month/net.ts`).
 *
 * The data flags four categories (Przelew własny, Spłata karty kredytowej, Regularne oszczędzanie,
 * Lokaty i konto oszcz.; `scripts/import-history/categories.ts`), all own-transfer for the totals,
 * but the button means one of them (#180 S2): choose the only active flagged category, even after
 * a rename. With several candidates, the name "Przelew własny" breaks the tie (compared without
 * regard to case or edge spacing). An ambiguous choice or no candidate leaves the action refused.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

export const OWN_TRANSFER_CATEGORY_NAME = "Przelew własny";

export interface OwnTransferCandidate {
  id: string;
  name: string;
  active: boolean;
  /** `categories.is_own_transfer`. */
  isOwnTransfer: boolean;
}

/** Whether `name` is the action's own name, compared without regard to case or edge spacing. */
export function hasOwnTransferName(name: string): boolean {
  return (
    name.normalize("NFC").trim().toLocaleLowerCase("pl") ===
    OWN_TRANSFER_CATEGORY_NAME.toLocaleLowerCase("pl")
  );
}

/**
 * Whether this is the category "Oznacz jako przelew własny" looks for by name: active, flagged
 * `is_own_transfer` and named „Przelew własny”. Its name cannot be changed (#215 T8), because
 * `chooseOwnTransferCategory` falls back on the name when several categories are flagged. The one
 * predicate: the rename action and the Kategorie sheet use it, not a copy of the name rule.
 */
export function isOwnTransferActionCategory(
  category: Pick<OwnTransferCandidate, "name" | "active" | "isOwnTransfer">,
): boolean {
  return category.active && category.isOwnTransfer && hasOwnTransferName(category.name);
}

/** The id of the category the action sets, or `null` when the rule above finds none (or two). */
export function chooseOwnTransferCategory(
  categories: readonly OwnTransferCandidate[],
): string | null {
  const candidates = categories.filter((category) => category.active && category.isOwnTransfer);
  if (candidates.length === 1) return candidates[0]!.id;
  const named = candidates.filter((category) => hasOwnTransferName(category.name));
  return named.length === 1 ? (named[0]?.id ?? null) : null;
}
