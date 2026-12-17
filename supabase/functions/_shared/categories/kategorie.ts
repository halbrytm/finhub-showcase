/**
 * The words and the order of the Kategorie screen (job 4 step 1.2, spec §4.1, §8, §9). Pure and
 * dependency-free with no I/O (AGENTS.md: domain logic lives in `_shared/`); the page reads rows,
 * the actions call the step-1.1 RPCs, and both only lay out what is decided here.
 */

import { inMonth } from "../month/labels.ts";
import { polishPlural, transactionCount } from "../plural.ts";
import { compareNames } from "../text/names.ts";

/** One category as the screen draws it. */
export interface CategoryEntry {
  id: string;
  name: string;
  active: boolean;
  isOwnTransfer: boolean;
  /** `categories.counts_in_totals` (#145): `false` for a category whose rows count in no total
   * („Wypłata gotówki”). Absent reads as counting, as in the transaction loaders. */
  countsInTotals?: boolean;
  colorGroup: string;
  /** Visible transactions in the current Warsaw calendar month. */
  monthCount: number;
  /** Visible transactions in the current year. */
  yearCount: number;
  /** Merchant-memory pairs pointing at this category. */
  pairCount: number;
}

/**
 * Active categories first, by this month's count (most first) and then by name (Polish
 * collation); inactive ones after them, by name. Returns a new array.
 */
export function orderCategories<T extends Pick<CategoryEntry, "name" | "active" | "monthCount">>(
  entries: readonly T[],
): T[] {
  return [...entries].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (a.active && a.monthCount !== b.monthCount) return b.monthCount - a.monthCount;
    return compareNames(a.name, b.name);
  });
}

/** The line under a category's name. `month` is `YYYY-MM`, `year` the current year. */
export function categoryRowText(
  entry: Pick<CategoryEntry, "active" | "isOwnTransfer" | "countsInTotals" | "monthCount" | "yearCount">,
  month: string,
  year: number,
): string {
  if (!entry.active) return `nieaktywna · ${transactionCount(entry.yearCount)} w ${year}`;
  // One phrase for every category outside totals — an own transfer and „Wypłata gotówki” alike
  // (audit F15), the words lists, pairs and refusals use.
  if (entry.isOwnTransfer || entry.countsInTotals === false) return "nie liczy się do sum";
  return `${transactionCount(entry.monthCount)} ${inMonth(month)}`;
}

/**
 * The Więcej row's summary (§9): "{a} aktywnych · {i} nieaktywne", with both words inflected by count
 * ("1 aktywna · 2 nieaktywne", "5 aktywnych · 1 nieaktywna"; /cto, 2026-10-03 — the spec's template
 * read literally gives "1 nieaktywne").
 */
export function categoriesSummary(active: number, inactive: number): string {
  const a = polishPlural(active, { one: "aktywna", few: "aktywne", many: "aktywnych" });
  const i = polishPlural(inactive, { one: "nieaktywna", few: "nieaktywne", many: "nieaktywnych" });
  return `${active} ${a} · ${inactive} ${i}`;
}

/** The Dezaktywuj sheet's title when pairs point at the category (§4.1). */
export function pairsRememberLine(pairs: number): string {
  const verb = polishPlural(pairs, {
    one: "sprzedawca pamięta",
    few: "sprzedawcy pamiętają",
    many: "sprzedawców pamięta",
  });
  return `${pairs} ${verb} tę kategorię`;
}

/** The Dezaktywuj sheet's title when no pair points at it. */
export function deactivateQuestion(name: string): string {
  return `Dezaktywować ${name}?`;
}

/** The colour groups' Polish names: the 13 swatches of the Dodaj sheet, in the order shown. */
export const COLOR_GROUP_LABELS: ReadonlyArray<readonly [slug: string, label: string]> = [
  ["codzienne", "Codzienne"],
  ["dom", "Dom"],
  ["auto", "Auto"],
  ["dzieci", "Dzieci"],
  ["osobiste", "Osobiste"],
  ["rozrywka", "Rozrywka"],
  ["platnosci", "Płatności"],
  ["nieistotne", "Nieistotne"],
  ["firmowe", "Firmowe"],
  ["nieskat", "Inne"], // not "Bez kategorii": that means uncategorised (owner, 2026-10-03)
  ["przychody", "Przychody"],
  ["oszczednosci", "Oszczędności"],
  ["neutral", "Neutralne"],
];

/** One colour group of a grouped category list: its slug, its Polish label, its categories. */
export interface ColourGroupSection<T> {
  /** `categories.color_group`. */
  slug: string;
  /** Its label from `COLOR_GROUP_LABELS`: the section's heading. */
  label: string;
  categories: T[];
}

/**
 * Categories grouped as the category screen K1 groups them: the colour groups in
 * `COLOR_GROUP_LABELS` order, empty groups left out, each group keeping the order it was given
 * (the caller orders first). A `colorGroup` that is none of the 13 belongs to no group; the
 * database's check constraint means only a hand-made row could carry one. Returns new arrays.
 */
export function groupByColour<T extends { colorGroup: string }>(
  categories: readonly T[],
): ColourGroupSection<T>[] {
  return COLOR_GROUP_LABELS.map(([slug, label]) => ({
    slug,
    label,
    categories: categories.filter((category) => category.colorGroup === slug),
  })).filter((group) => group.categories.length > 0);
}

export type CategoryOperation = "add" | "rename" | "deactivate" | "restore";

/** Said when the database refused for a reason that has no better words. */
export const CATEGORY_SAVE_FAILED = "Nie udało się zapisać — spróbuj ponownie";

/**
 * Said on the rename sheet, and by the rename action, for the category „Oznacz jako przelew własny”
 * looks up by its name (`isOwnTransferActionCategory`, `../categorise/own-transfer.ts`; #215 T8).
 */
export const OWN_TRANSFER_NAME_LOCKED =
  "Tej nazwy nie można zmienić — korzysta z niej „Oznacz jako przelew własny”.";

/**
 * Which rule failed, in words, from the SQLSTATE of the step-1.1 RPCs (migration
 * `20261003110000_job4_categories.sql`, "ERROR CODES"): FH001 empty, FH002 over 40 characters,
 * FH003 equals an active category, FH004 equals an inactive one (§8), FH005 bad move target,
 * FH006 no such category; FH011 (`20261003160000_deactivate_category_explicit_forget.sql`) a
 * deactivation with no choice made, on a category that has remembered merchants after all;
 * FH012 (#180 S1) a forget whose shown count no longer matches. `23505` is the unique index catching a race between two adders, so it
 * reads like FH003; `23514` is a check constraint: on deactivation it is the own-transfer check
 * (AC8), elsewhere an unknown colour group.
 */
export function categoryErrorMessage(code: string | undefined, operation: CategoryOperation): string {
  switch (code) {
    case "FH001":
      return "Podaj nazwę kategorii";
    case "FH002":
      return "Nazwa może mieć najwyżej 40 znaków";
    case "FH003":
    case "23505":
      return "Taka kategoria już istnieje";
    case "FH004":
      return "Taka kategoria już istnieje (nieaktywna)";
    case "FH005":
      return "Nie można przenieść do tej kategorii — wybierz inną, aktywną";
    case "FH006":
      return "Nie ma takiej kategorii — odśwież stronę";
    case "FH011":
      return "Ta kategoria ma teraz zapamiętanych sprzedawców. Otwórz ją jeszcze raz.";
    case "FH012":
      return "Lista sprzedawców się zmieniła — otwórz to okno ponownie";
    case "23514":
      return operation === "deactivate"
        ? "Tej kategorii nie można dezaktywować — to przelew własny"
        : "Nie wybrano właściwej grupy kolorów";
    default:
      return CATEGORY_SAVE_FAILED;
  }
}
