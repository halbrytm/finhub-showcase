/**
 * The one order in which two names compare, everywhere the app lists names (categories, merchants,
 * budget items, accounts, savings positions, row titles). Polish alphabetical order, and a run of
 * digits compares by its value, not character by character: „Pozycja 2” comes before „Pozycja 10”
 * (a plain collation puts „10” first because „1” sorts before „2”).
 *
 * Every name sort calls this and no other, so two lists of the same names never disagree. Only the
 * name comparison belongs here: a tie-break on an id, a date or an amount stays with the sort that
 * needs it. Dependency-free, no I/O; one collator is built once and reused.
 */
const NAME_COLLATOR = new Intl.Collator("pl", { numeric: true });

export function compareNames(a: string, b: string): number {
  return NAME_COLLATOR.compare(a, b);
}
