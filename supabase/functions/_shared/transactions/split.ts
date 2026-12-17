/**
 * A split transaction as the per-category figures count it
 * (.ai/specs/2026-10-08-split-transaction.md, §4 "Per-category figures", §7, AC18–AC22): the one
 * place a split becomes parts. Every figure that is computed per category — the Miesiąc report,
 * Przychody / Wydatki / Zostaje, the Transakcje totals card, the "po kategorii" groups, the
 * category filter — nets the rows this returns, through `net.ts`, which writes the one netting
 * rule and is not changed. Day headers net the parts too (`net.ts` `dayNet`), so a part whose
 * category counts in no total (#145) leaves the day's figure as it leaves the totals. Row counts and
 * the balance reconciliation read whole transactions and never come here.
 *
 * Vocabulary (§4): a split transaction has a *remainder* — its own category
 * (`transactions.category_id`), its amount never stored, the transaction's amount minus the extra
 * parts — and one or more *extra parts* (`transaction_split_parts`), each a category and an amount
 * in grosze, > 0. A transaction with no extra parts is plain and expands to itself.
 *
 * A part carries everything of its transaction but the category, the amount and whether its category
 * counts: id, account, date, currency, direction (AC18: "in the transaction's direction"), the
 * "Ignoruj w rozliczeniach" switch, the own-transfer flag and the paired state (AC21: when the
 * transaction does not count, no part counts). `categoryOutsideTotals` is the part's own category's
 * (#145: `categories.counts_in_totals = false`): the remainder keeps the row's, an extra part takes
 * its `SplitPart.categoryOutsideTotals` — so a „Wypłata gotówki” part leaves every total while a
 * food part of the same transaction stays, and the other way round. It also carries `split`, the
 * whole amount and every part, so a list can draw "z <whole amount>" (S4) and so expanding it
 * again changes nothing.
 *
 * The database makes the states refused below impossible (spec §6, AC14; #90). They are refused
 * here too, as an error rather than a figure, so that a part can never be counted with no category
 * (AC20), twice in one category (AC22), or with an amount that does not add up to the
 * transaction's.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * Integer grosze throughout; the parts sum exactly, nothing is rounded.
 */

import type { ListRow, SplitPart } from "./filter.ts";

/** What a part knows of the transaction it was cut from. */
export interface SplitOf {
  /** The transaction's whole `amount_minor`, unsigned: what "z …" names. */
  wholeAmountMinor: number;
  /** The transaction's own `category_id`: the remainder's category, what a writer of the whole
   * transaction (the cash sheet) keeps. */
  remainderCategoryId: string;
  /** Every part, the remainder included: largest amount first, ties by category id. An order of
   * its own, never the embed's (known trap 5). */
  parts: readonly SplitPart[];
}

/** A row as the per-category figures read it: a plain transaction (`split` absent), or one part of
 * a split one, whose `categoryId` and `amountMinor` are the part's. */
export interface PartRow extends ListRow {
  split?: SplitOf;
  /** Set only on the one row the „Kategoria” filter makes of several selected parts of one split
   * transaction (`filter.ts` `seenBy`, transaction list spec §4.7): those parts, each with its own
   * category, amount and flag. `amountMinor` is their sum, for the list to draw; every figure nets
   * the parts instead (`expandSplit`), so each counts by its own category (#145). */
  matchedParts?: readonly SplitPart[];
}

/** The transaction has extra parts. A part already cut from one is not split again. */
export function isSplit(row: PartRow): boolean {
  return row.split === undefined && (row.extraParts?.length ?? 0) > 0;
}

/**
 * Every part of a split transaction, the remainder included, ordered largest amount first, ties by
 * category id. Throws on a state the database refuses: a split with no remainder category, an
 * extra part whose amount is not a positive integer, a category named twice, or extra parts that
 * leave the remainder at 0 or less.
 */
export function splitParts(row: Pick<ListRow, "id" | "categoryId" | "amountMinor" | "extraParts">): SplitPart[] {
  const extras = row.extraParts ?? [];
  if (extras.length === 0) {
    throw new Error(`split: transaction ${row.id} has no extra parts`);
  }
  if (row.categoryId === null) {
    throw new Error(`split: transaction ${row.id} is split but has no remainder category`);
  }
  const seen = new Set<string>([row.categoryId]);
  let extraMinor = 0;
  for (const part of extras) {
    if (!Number.isSafeInteger(part.amountMinor) || part.amountMinor <= 0) {
      throw new Error(`split: a part of transaction ${row.id} has an amount that is not > 0`);
    }
    if (seen.has(part.categoryId)) {
      throw new Error(`split: transaction ${row.id} names category ${part.categoryId} twice`);
    }
    seen.add(part.categoryId);
    extraMinor += part.amountMinor;
  }
  const remainderMinor = row.amountMinor - extraMinor;
  if (!Number.isSafeInteger(remainderMinor) || remainderMinor <= 0) {
    throw new Error(`split: the extra parts of transaction ${row.id} leave no remainder`);
  }
  return [{ categoryId: row.categoryId, amountMinor: remainderMinor }, ...extras]
    .map((part) => ({ categoryId: part.categoryId, amountMinor: part.amountMinor }))
    .sort(
      (a, b) =>
        b.amountMinor - a.amountMinor ||
        (a.categoryId === b.categoryId ? 0 : a.categoryId < b.categoryId ? -1 : 1),
    );
}

/**
 * One row per part of a split transaction, in `splitParts`' order; a plain transaction, or a part
 * already cut, as itself. The parts' amounts sum to the transaction's exactly.
 *
 * The row the „Kategoria” filter merged from several selected parts (`matchedParts`) is cut back
 * into those parts, in their order, each with its own category, amount and flag (#145 round 3): so a
 * „Wypłata gotówki” part stays outside every total and a food part stays in, whichever is larger,
 * and in „Po kategoriach” the transaction sits in each selected group with that group's part
 * (transaction list spec §4.7). The list itself draws the merged row, never this.
 */
export function expandSplit(row: PartRow): PartRow[] {
  if (row.split !== undefined && (row.matchedParts?.length ?? 0) > 0) {
    const { matchedParts, ...part } = row;
    return (matchedParts ?? []).map((matched) => ({
      ...part,
      categoryId: matched.categoryId,
      amountMinor: matched.amountMinor,
      ...(matched.categoryOutsideTotals === true || row.categoryOutsideTotals !== undefined
        ? { categoryOutsideTotals: matched.categoryOutsideTotals === true }
        : {}),
    }));
  }
  if (!isSplit(row)) return [row];
  const parts = splitParts(row);
  // `splitParts` has refused a split with no remainder category.
  const split: SplitOf = {
    wholeAmountMinor: row.amountMinor,
    remainderCategoryId: row.categoryId as string,
    parts,
  };
  // #145: each extra part's own flag; the remainder is the row's own category, so it keeps the row's.
  // Written only where it says something (true, or overriding the row's own), so a row built without
  // the flag expands exactly as before it existed.
  const outside = new Map((row.extraParts ?? []).map((part) => [part.categoryId, part.categoryOutsideTotals === true]));
  return parts.map((part) => {
    const partOutside =
      part.categoryId === row.categoryId ? row.categoryOutsideTotals === true : outside.get(part.categoryId) === true;
    return {
      ...row,
      categoryId: part.categoryId,
      amountMinor: part.amountMinor,
      ...(partOutside || row.categoryOutsideTotals !== undefined ? { categoryOutsideTotals: partOutside } : {}),
      split,
    };
  });
}

/** `expandSplit` over many rows, keeping their order: the parts of one transaction stand where it
 * stood. */
export function expandSplits(rows: readonly PartRow[]): PartRow[] {
  return rows.flatMap(expandSplit);
}

/** The part of `row` in `categoryId`, or `null` when it has none there: a plain transaction (or a
 * part already cut) only when its own category is that one. What the category filter shows. */
export function partIn(row: PartRow, categoryId: string): PartRow | null {
  return expandSplit(row).find((part) => part.categoryId === categoryId) ?? null;
}
