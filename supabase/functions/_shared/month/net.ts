/**
 * The net and the totals of §6.5 of .ai/specs/2026-09-29-job1-close-the-month.md
 * (step 1.4: "net and totals only"). What this file does not do — the "Skąd" and
 * "Gdzie" sections, shares, comparisons with the previous month — is step 4.1
 * (`summary.ts`), which builds on the functions below instead of writing a
 * second netting rule.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in
 * supabase/functions/_shared/"). Integer grosze throughout, never a float (R06).
 *
 * The rules, in the spec's words:
 *   - Leave out rows *excluded from settlements*: their category is flagged
 *     `is_own_transfer`, or the row has `excluded_from_totals = true`. "The same
 *     exclusion applies to every total, day net and list count in this spec."
 *   - Leave out, too, rows whose category has `counts_in_totals = false`
 *     („Wypłata gotówki”, #145 W1): outside every total like an own transfer,
 *     but not one — never pair evidence, never a gap (W6, W7), and not listed
 *     by the „Własne” filter. See `isOutsideTotals`.
 *   - Uncategorised rows form one pseudo-category, "Bez kategorii".
 *   - A category's net = Σ CRDT − Σ DBIT.
 *   - Przychody = Σ of positive nets. Wydatki = Σ of negative nets. Zostaje =
 *     Przychody + Wydatki. No category is typed as income or expense (R07): the
 *     side a category lands on is the sign of its net in the rows given.
 *
 * Currencies: every figure below is drawn in one currency, the `currency`
 * argument. The spec has no rule for a figure over rows in several currencies —
 * that is an open product decision — so none is invented here: no row is
 * skipped into the total and nothing is converted. When the rows that count are
 * not all in `currency`, the result is `{ kind: "mixed-currencies" }`, a value
 * the caller must handle, not an exception. An exception is kept for input that
 * is invalid whatever the rule (a negative or non-integer amount). A row that
 * does not count (excluded from settlements) never makes a figure mixed: it is
 * not totalled.
 */

import type { Direction } from "../money.ts";

/** A transaction, as far as netting reads it. */
export interface NetRow {
  /** `transactions.amount_minor`: unsigned, in grosze. */
  amountMinor: number;
  /** ISO-4217 code of the row. */
  currency: string;
  /** `transactions.direction`. Direction, never the sign of a number, decides
   * which way the amount counts (AGENTS.md, Conventions). */
  direction: Direction;
  /** `transactions.category_id`; `null` is the "Bez kategorii" pseudo-category. */
  categoryId: string | null;
  /** `categories.is_own_transfer` of the row's category; `false` when the row
   * has none. */
  categoryIsOwnTransfer: boolean;
  /** `transactions.excluded_from_totals` (the "Ignoruj w rozliczeniach" switch,
   * set in job 2). */
  excludedFromTotals: boolean;
  /** The row's category has `categories.counts_in_totals = false` (#145: „Wypłata gotówki”, money
   * moved from an account into the wallet, whose spending is entered as cash rows). `false` or
   * absent when the row has no category or its category counts. Optional, as `paired` is, so a row
   * built before the flag existed still counts; every loader sets it (`toListRow`). */
  categoryOutsideTotals?: boolean;
  /** The row has a `transaction_pair_members` row: it is one side of an own-transfer pair
   * (.ai/specs/2026-10-03-sosna-upload-and-own-transfer-pairs.md, AC28). Independent of
   * `excludedFromTotals`, which a pair never changes. */
  paired?: boolean;
}

/** Excluded from settlements: an own transfer, or switched out by hand. */
export function isExcludedFromSettlements(
  row: Pick<NetRow, "categoryIsOwnTransfer" | "excludedFromTotals">,
): boolean {
  return row.categoryIsOwnTransfer || row.excludedFromTotals;
}

/**
 * Outside every total, day net and group count: excluded from settlements (R10/D31), **or paired**
 * (AC28, S6), **or in a category that counts in no total** (#145 W1). The one place "does this row
 * count" is decided; `isExcludedFromSettlements` stays the narrower question the "Własne" filter
 * and the "Bez kategorii" count ask, which neither a pair nor such a category changes: „Własne”
 * lists own transfers, and a cash withdrawal is not one (W6, W7).
 */
export function isOutsideTotals(
  row: Pick<NetRow, "categoryIsOwnTransfer" | "excludedFromTotals" | "paired" | "categoryOutsideTotals">,
): boolean {
  return isExcludedFromSettlements(row) || row.paired === true || row.categoryOutsideTotals === true;
}

/** The amount with its direction as a sign: CRDT is `+`, DBIT is `−`. */
export function signedAmount(row: Pick<NetRow, "amountMinor" | "direction">): number {
  if (!Number.isSafeInteger(row.amountMinor) || row.amountMinor < 0) {
    throw new Error(
      `net: an amount is a non-negative integer count of minor units, got ${row.amountMinor}`,
    );
  }
  return row.direction === "CRDT" ? row.amountMinor : -row.amountMinor;
}

/**
 * A figure that cannot be given because the rows that count are not all in the
 * currency it would be drawn in. Not an error: the rows are fine, it is the
 * *sum* that has no defined value until the product decides what one is.
 */
export interface MixedCurrencies {
  kind: "mixed-currencies";
}

/** Narrows a result to the "no such figure" case. */
export function isMixedCurrencies(value: unknown): value is MixedCurrencies {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "mixed-currencies"
  );
}

/**
 * The rows that count, in the order given, or `mixed-currencies` when one of
 * them is not in `currency`. Rows that do not count are not looked at for their
 * currency: an own transfer into a foreign account does not make a złoty total
 * unavailable.
 *
 * Every counted row's amount is validated first (`signedAmount` throws on a
 * negative or non-integer one), so invalid input is an error whether or not the
 * currencies also happen to be mixed.
 */
function countedRows(rows: readonly NetRow[], currency: string): NetRow[] | MixedCurrencies {
  const counted: NetRow[] = [];
  let mixed = false;
  for (const row of rows) {
    if (isOutsideTotals(row)) continue;
    signedAmount(row);
    if (row.currency !== currency) mixed = true;
    counted.push(row);
  }
  return mixed ? { kind: "mixed-currencies" } : counted;
}

/**
 * One category's two directions, unsigned. The net is their difference; the
 * month summary (step 4.1, §6.5) also shows both halves for its top category —
 * "brutto" (Σ DBIT) and "zwroty" (Σ CRDT) — which is why they are kept apart
 * here instead of being summed into a signed figure and lost.
 */
export interface CategoryFlow {
  /** `null` is "Bez kategorii". */
  categoryId: string | null;
  /** Σ CRDT of the counted rows, in grosze. Unsigned: zero or more. */
  creditMinor: number;
  /** Σ DBIT of the counted rows, in grosze. Unsigned: zero or more. */
  debitMinor: number;
  /** How many counted rows the two sums cover. */
  count: number;
}

/**
 * The credits and debits of every category present among the counted rows. A
 * category whose rows are all excluded does not appear. Order: first appearance
 * in `rows`, which is stable for a given input. `mixed-currencies` when the
 * counted rows are not all in `currency`.
 *
 * This is the one place rows are netted: `netByCategory` is this, subtracted.
 */
export function categoryFlows(
  rows: readonly NetRow[],
  currency: string,
): CategoryFlow[] | MixedCurrencies {
  const counted = countedRows(rows, currency);
  if (isMixedCurrencies(counted)) return counted;
  const flows = new Map<string | null, CategoryFlow>();
  for (const row of counted) {
    const entry = flows.get(row.categoryId) ?? {
      categoryId: row.categoryId,
      creditMinor: 0,
      debitMinor: 0,
      count: 0,
    };
    // `countedRows` has already validated the amount, so the sign is the
    // direction's alone: CRDT adds to the credits, anything else to the debits —
    // exactly what `signedAmount` does.
    if (row.direction === "CRDT") entry.creditMinor += row.amountMinor;
    else entry.debitMinor += row.amountMinor;
    entry.count += 1;
    flows.set(row.categoryId, entry);
  }
  return [...flows.values()];
}

/** One category's figure. */
export interface CategoryNet {
  /** `null` is "Bez kategorii". */
  categoryId: string | null;
  /** Σ CRDT − Σ DBIT of the counted rows, in grosze. Signed. */
  netMinor: number;
  /** How many counted rows the net covers. */
  count: number;
}

/**
 * The net of every category present among the counted rows. A category whose
 * rows are all excluded does not appear. Order: first appearance in `rows`,
 * which is stable for a given input; a caller that wants another order sorts.
 * `mixed-currencies` when the counted rows are not all in `currency`.
 */
export function netByCategory(
  rows: readonly NetRow[],
  currency: string,
): CategoryNet[] | MixedCurrencies {
  const flows = categoryFlows(rows, currency);
  if (isMixedCurrencies(flows)) return flows;
  return flows.map(({ categoryId, creditMinor, debitMinor, count }) => ({
    categoryId,
    netMinor: creditMinor - debitMinor,
    count,
  }));
}

/** Przychody, Wydatki and what is left. It has no `kind`: the other member of
 * `computeTotals`'s result, `MixedCurrencies`, is told apart by having one. */
export interface Totals {
  kind?: undefined;
  /** Σ of the positive category nets. Zero or more. */
  incomeMinor: number;
  /** Σ of the negative category nets. Zero or less: a signed sum, as the spec
   * writes it, so that `remainderMinor` is a plain addition. */
  expensesMinor: number;
  /** "Zostaje" = Przychody + Wydatki. */
  remainderMinor: number;
}

/** `mixed-currencies` when the counted rows are not all in `currency`. */
export function computeTotals(
  rows: readonly NetRow[],
  currency: string,
): Totals | MixedCurrencies {
  const nets = netByCategory(rows, currency);
  if (isMixedCurrencies(nets)) return nets;
  let incomeMinor = 0;
  let expensesMinor = 0;
  for (const { netMinor } of nets) {
    if (netMinor > 0) incomeMinor += netMinor;
    else if (netMinor < 0) expensesMinor += netMinor;
  }
  return { incomeMinor, expensesMinor, remainderMinor: incomeMinor + expensesMinor };
}

/**
 * A day header's figure (AC14): the net of the day's rows excluding own
 * transfers, or `outside-settlements` — "poza wydatkami" — when the day holds
 * rows and none of them counts. The two are told apart by *whether any row
 * counted*, not by the value: a day of a +10 and a −10 nets to 0 and still
 * says `0,00 zł`. `mixed-currencies` when a counted row is not in `currency`;
 * a day whose only foreign rows are excluded ones is still `net` or
 * `outside-settlements`.
 *
 * The rows are one day's, whatever the caller's grouping. For an empty day
 * there is no header and this is not called.
 */
export type DayNet =
  | { kind: "net"; netMinor: number }
  | { kind: "outside-settlements" }
  | MixedCurrencies;

export function dayNet(rows: readonly NetRow[], currency: string): DayNet {
  const counted = countedRows(rows, currency);
  if (isMixedCurrencies(counted)) return counted;
  if (counted.length === 0) return { kind: "outside-settlements" };
  let netMinor = 0;
  for (const row of counted) netMinor += signedAmount(row);
  return { kind: "net", netMinor };
}
