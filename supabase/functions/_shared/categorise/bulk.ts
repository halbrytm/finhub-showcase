/**
 * The words and the small rules of the bulk category drawer and its toasts (step 2.5 of
 * .ai/specs/2026-09-29-job1-close-the-month.md, §4.5, AC27, AC28). What a bulk pick *writes* is
 * `planPick` (./memory.ts), row by row; this is only what the drawer says about it: whether the
 * "Zapamiętaj {m} sprzedawców" toggle is shown, what it and its subline read, the overwrite warning,
 * and the toast.
 *
 * Dependency-free with no I/O, per AGENTS.md's "Domain logic goes in supabase/functions/_shared/":
 * the strings are the spec's, so the one place they are written is one place a test can read.
 *
 * Where a template of the spec cannot be filled in correct Polish for every number, and the spec
 * says nothing about it, the choice made is named next to the function.
 */
import { polishPlural, transactionCount, type PolishForms } from "../plural.ts";

export type BulkToggle =
  | { visible: false }
  | {
      visible: true;
      /** Off, always: §4.5 "off by default". It is not a function of the merchants' state, as the
       * single drawer's is, because the selection holds merchants in every state. */
      defaultOn: false;
      label: string;
      subline: string;
    };

/**
 * §4.5: `Zapamiętaj {m} sprzedawców`, off by default, with the subline `Wyłączone: zmienia tylko te
 * {N} transakcje. Włączone: przyszłe transakcje tych sprzedawców też dostaną tę kategorię.`
 *
 * `merchantCount` is `m`, the number of distinct merchant keys among the selected rows that the
 * single drawer would let a member remember for (`drawerToggle` visible: a key, and not a transfer
 * with no title key); `transactionTotal` is `N`. With no such merchant there is nothing to
 * remember, and the toggle is not shown (as the single drawer's is not, §4.4).
 *
 * Two readings of the template, stated so each can be changed here and nowhere else:
 *   - `m` of 1 reads "Zapamiętaj 1 sprzedawcę", not "1 sprzedawców": the template is for several,
 *     and one merchant (four rows of one shop) is the commonest case.
 *   - `{N} transakcje` takes the form of its number — "te 3 transakcje" (the spec's own and the
 *     frame's), "te 8 transakcji", "tę 1 transakcję" — because the literal template would say "te 8
 *     transakcje" on most selections.
 */
export function bulkToggle(merchantCount: number, transactionTotal: number): BulkToggle {
  if (merchantCount < 1) return { visible: false };
  const accusative = polishPlural(transactionTotal, {
    one: "transakcję",
    few: "transakcje",
    many: "transakcji",
  });
  const determiner = transactionTotal === 1 ? "tę" : "te";
  return {
    visible: true,
    defaultOn: false,
    label: merchantCount === 1 ? "Zapamiętaj 1 sprzedawcę" : `Zapamiętaj ${merchantCount} sprzedawców`,
    subline: `Wyłączone: zmienia tylko ${determiner} ${transactionTotal} ${accusative}. Włączone: przyszłe transakcje tych sprzedawców też dostaną tę kategorię.`,
  };
}

/**
 * §4.5: `{k} z {N} mają już kategorię — zostaną nadpisane wybraną.`, shown when `k` of the `N`
 * selected rows already carry a category (AC27); `null` when none does. The verb agrees with `k`
 * (`polishPlural`; owner, audit F16, /pm-cpo 2026-10-29): "1 z 3 ma", "2 z 3 mają", "5 z 7 ma",
 * "22 z 30 mają". The rest of the sentence is the spec's.
 */
export function overwriteWarning(categorised: number, total: number): string | null {
  if (categorised < 1) return null;
  const verb = polishPlural(categorised, { one: "ma", few: "mają", many: "ma" });
  return `${categorised} z ${total} ${verb} już kategorię — zostaną nadpisane wybraną.`;
}

/**
 * The toast of a bulk category pick. The spec says only that both bulk actions "show the undo toast"
 * (§4.5); the words are chosen here, in the shape of §4.4's `Zapisano: {kategoria}`, with the count
 * the single toast has no need of:
 *
 *   Zapisano: Paliwo · 3 transakcje
 *   Zapisano: Paliwo · 3 transakcje · sprzedawcy zapamiętani    (when a pair was written)
 */
export function bulkPickToast(categoryName: string, total: number, remembered: boolean): string {
  const base = `Zapisano: ${categoryName} · ${transactionCount(total)}`;
  return remembered ? `${base} · sprzedawcy zapamiętani` : base;
}

/** The toast of "Oznacz jako przelew własny"; the same remark applies as to `bulkPickToast`. */
export function ownTransferToast(total: number): string {
  return `Oznaczono jako przelew własny · ${transactionCount(total)}`;
}

const SPLIT_SKIPPED_FORMS: PolishForms = {
  one: "podzielona transakcja pominięta",
  few: "podzielone transakcje pominięte",
  many: "podzielonych transakcji pominiętych",
};

/**
 * What a pick says about the split transactions it left alone (split spec §4 "Bulk categorisation",
 * AC26, §6a.2): `1 podzielona transakcja pominięta`, `2 podzielone transakcje pominięte`, `5
 * podzielonych transakcji pominiętych`. A split row's category is written only by its own save, so
 * a pick, a bulk pick and „Oznacz jako przelew własny" skip it, and say how many.
 */
export function splitSkippedMessage(skipped: number): string {
  return `${skipped} ${polishPlural(skipped, SPLIT_SKIPPED_FORMS)}`;
}

/**
 * The toast of a pick that wrote `written` rows and skipped `skipped` split ones: `base` (the toast
 * of what was written) with the skip appended, or the skip alone when nothing was written, since
 * then there is no „Zapisano" to claim. With nothing skipped it is `base`.
 */
export function withSplitSkipped(base: string, written: number, skipped: number): string {
  if (skipped < 1) return base;
  if (written < 1) return splitSkippedMessage(skipped);
  return `${base} · ${splitSkippedMessage(skipped)}`;
}
