import {
  CURRENCY_SEPARATOR,
  currencySymbol,
  formatMagnitude,
  formatTransactionAmount,
  type Direction,
} from "@shared/money.ts";
import { UNKNOWN_CATEGORY_NAME } from "@shared/transactions/group.ts";
import { orderPartsForDisplay } from "@shared/transactions/split-badges.ts";
import { isSplit, splitParts, type PartRow } from "@shared/transactions/split.ts";
import type { ColorGroup } from "@/components/category-drawer/colours";

// A split transaction as a row draws it (split spec .ai/specs/2026-10-08-split-transaction.md §4
// "Lists (P7)", §7). Plain data, already text: it crosses the server action boundary inside a
// `RowPatch` and rides in `ServerRowState`. The one sum the client takes is of the parts a category
// filter of several categories matched (`amountOfSplit`), over the integer minor units carried for it
// (#176). Which badges of it a row draws is `_shared/transactions/split-badges.ts`' (`badgesOf`).

export interface SplitPartView {
  categoryId: string;
  /** `UNKNOWN_CATEGORY_NAME` for a category the reader does not know. */
  categoryName: string;
  colorGroup: ColorGroup;
  /** The part's amount as a row draws it: signed by the transaction's direction, `−60,00 zł`. */
  amount: string;
  /** The same amount in minor units, unsigned: what `amountOfSplit` sums for a row matched by
   * several selected parts (#176). Never drawn. */
  amountMinor: number;
}

export interface SplitView {
  /** Every part, the remainder included: largest amount first, ties by category name. */
  parts: SplitPartView[];
  /** The whole transaction's amount, signed: what the row shows when it is listed under no
   * category. */
  whole: string;
  /** The whole amount without a sign, `248,50 zł`: what „z …" under a part's amount names. */
  wholeUnsigned: string;
  /** The transaction's direction and currency, which a sum of parts is formatted with (#176). */
  direction: Direction;
  currency: string;
}

/**
 * The split of a row, or `null` for a plain transaction. The row is either the whole transaction
 * (a split one carries `extraParts`) or one part already cut from it (`split`, set by
 * `expandSplit`): both give the same view, so a row looks the same wherever it is drawn.
 */
export function splitViewOf(
  row: PartRow,
  category: (categoryId: string) => { name: string; colorGroup: ColorGroup } | undefined,
): SplitView | null {
  let parts: readonly { categoryId: string; amountMinor: number }[];
  let wholeMinor: number;
  if (row.split !== undefined) {
    parts = row.split.parts;
    wholeMinor = row.split.wholeAmountMinor;
  } else if (isSplit(row)) {
    parts = splitParts(row);
    wholeMinor = row.amountMinor;
  } else {
    return null;
  }
  const ordered = orderPartsForDisplay(
    parts.map((part) => ({ ...part, name: category(part.categoryId)?.name ?? null })),
  );
  return {
    parts: ordered.map((part) => ({
      categoryId: part.categoryId,
      categoryName: part.name ?? UNKNOWN_CATEGORY_NAME,
      colorGroup: category(part.categoryId)?.colorGroup ?? "neutral",
      amount: formatTransactionAmount(row.direction, part.amountMinor, row.currency),
      amountMinor: part.amountMinor,
    })),
    whole: formatTransactionAmount(row.direction, wholeMinor, row.currency),
    wholeUnsigned: `${formatMagnitude(wholeMinor)}${CURRENCY_SEPARATOR}${currencySymbol(row.currency)}`,
    direction: row.direction,
    currency: row.currency,
  };
}

/** A part's comment as the list reads it (CZĘŚCI spec §6, §7: `transaction_part_comments`): the part's
 * category, `null` for the remainder, and the text. `ListRow.partComments` carries them (step 1.5). */
export interface PartCommentRef {
  part: string | null;
  body: string;
}

/**
 * The comment of the part a split row is listed under (CZĘŚCI spec §4.6, AC78), or `null` when the row is
 * listed under none, is not split, or that part has no comment. A row listed under the remainder's category
 * gets the remainder's comment (`part` is `null` in the table). A blank text is no comment. A row that stands
 * for several matched parts (`matchedParts`, a category filter of two or more that matched two or more parts
 * of this split) shows the first non-empty comment among them, in `matchedParts` order (largest first),
 * never a join. The caller then shows the whole comment instead; a list under no category never calls this
 * (AC68).
 */
export function partCommentOf(
  row: PartRow & { partComments?: readonly PartCommentRef[] },
  listedUnder: string | null,
): string | null {
  if (listedUnder === null) return null;
  if (row.split === undefined && !isSplit(row)) return null;
  const remainder = row.split?.remainderCategoryId ?? row.categoryId;
  const comments = row.partComments ?? [];
  const categories =
    row.matchedParts !== undefined && row.matchedParts.length > 1
      ? row.matchedParts.map((entry) => entry.categoryId)
      : [listedUnder];
  for (const category of categories) {
    const part = category === remainder ? null : category;
    const found = comments.find((entry) => entry.part === part);
    if (found !== undefined && found.body.trim() !== "") return found.body;
  }
  return null;
}

/** The text a row's comment line shows: the comment of the part the row is listed under when it has one
 * (AC78), otherwise the whole comment. `partComment` is only ever set on a split row, and a patch may have
 * ended the split since (`withSplit`): then it no longer applies. */
export function commentLineOf(row: {
  split: SplitView | null;
  partComment?: string;
  comment: { body: string } | null;
}): string | null {
  if (row.split !== null && row.partComment !== undefined) return row.partComment;
  return row.comment?.body ?? null;
}

/** What a row listed under a category (a category filter, a „po kategorii” group) shows as its
 * amount: that category's part; the whole amount when it is listed under none or has no part
 * there.
 *
 * `matchedUnder` is the categories a category filter of two or more matched the row by (the server's
 * `matchedParts`, `RowView.matchedUnder`): when two or more of the split's parts are in it, the
 * amount is the sum of those parts, as the server drew it (#176, transaction list spec §4.7). With
 * fewer it changes nothing, so a one-category caller passes nothing. */
export function amountOfSplit(
  split: SplitView,
  listedUnder: string | null,
  matchedUnder?: readonly string[],
): string {
  if (matchedUnder !== undefined) {
    const matched = split.parts.filter((entry) => matchedUnder.includes(entry.categoryId));
    if (matched.length > 1) {
      return formatTransactionAmount(
        split.direction,
        matched.reduce((sum, entry) => sum + entry.amountMinor, 0),
        split.currency,
      );
    }
  }
  const part = listedUnder === null ? undefined : split.parts.find((entry) => entry.categoryId === listedUnder);
  return part?.amount ?? split.whole;
}

/**
 * The row as the client now knows it to be split (`split`) or plain (`null`), with the amount that
 * follows from it. A row that stops being split goes back to the whole amount, which the split it
 * had knew. A row matched by several selected parts (`matchedUnder`) keeps the sum of them.
 */
export function withSplit<
  R extends { amount: string; listedUnder: string | null; matchedUnder?: readonly string[]; split: SplitView | null },
>(row: R, split: SplitView | null): R {
  const amount =
    split === null ? (row.split?.whole ?? row.amount) : amountOfSplit(split, row.listedUnder, row.matchedUnder);
  return { ...row, split, amount };
}
