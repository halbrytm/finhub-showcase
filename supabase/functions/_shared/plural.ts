/**
 * Polish plural forms (step 1.5 of .ai/specs/2026-09-29-job1-close-the-month.md: a group header's
 * "1 transakcja", "2 transakcje", "5 transakcji"; §6.5 needs the same word for "Skąd przychodzą
 * pieniądze" in step 4.1, which reads this instead of writing a second rule).
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/"). No
 * `Intl.PluralRules`: its Polish data is ICU's, and ICU differs between Deno, Node and the
 * browser, which is the reason money and the calendar avoid `Intl` too.
 *
 * The rule, for a whole number `n` (the CLDR rule for Polish, integers only):
 *   - `one`:  n = 1                                   1 transakcja
 *   - `few`:  n ends in 2, 3 or 4, but not in 12–14   2, 3, 4, 22, 23, 24, 102 transakcje
 *   - `many`: everything else, 0 included             0, 5–21, 25–31, 112, 1000 transakcji
 */

export interface PolishForms {
  /** After 1. */
  one: string;
  /** After 2–4, 22–24, 32–34 ... but not 12–14. */
  few: string;
  /** After 0, 5–21, 25–31 ... and 12–14. */
  many: string;
}

/** The form of the noun that follows `count`. `count` is a count: a non-negative integer. */
export function polishPlural(count: number, forms: PolishForms): string {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error(`plural: a count is a non-negative integer, got ${count}`);
  }
  if (count === 1) return forms.one;
  const lastDigit = count % 10;
  const lastTwoDigits = count % 100;
  if (lastDigit >= 2 && lastDigit <= 4 && !(lastTwoDigits >= 12 && lastTwoDigits <= 14)) {
    return forms.few;
  }
  return forms.many;
}

const TRANSACTION_FORMS: PolishForms = {
  one: "transakcja",
  few: "transakcje",
  many: "transakcji",
};

/** `1 transakcja`, `2 transakcje`, `5 transakcji`. */
export function transactionCount(count: number): string {
  return `${count} ${polishPlural(count, TRANSACTION_FORMS)}`;
}
