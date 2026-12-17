/**
 * What the Podziel screen computes while a member edits a split
 * (.ai/specs/2026-10-08-split-transaction.md §4 "The Podziel screen", AC1, AC2, AC7–AC10): whether a
 * transaction may be split at all (the details screen's entry row), the remainder on every
 * keystroke, the "Maksymalnie X zł" bound and whether „Zapisz" is on. The screen draws what this
 * returns and decides nothing.
 *
 * The database is the law (`save_split`, migration 20261009100000): it refuses every state this
 * file calls "off", whoever asks. This file only keeps the screen from offering what the database
 * would refuse, and from drawing a figure the database would not agree with.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * Integer grosze throughout, never a float: an amount typed in is read from its digits by
 * `parseAmountMinor` (the cash form's parser), and everything here adds and subtracts integers.
 */

import { parseAmountMinor } from "../cash/entry.ts";
import { CURRENCY_SEPARATOR, currencySymbol, formatMagnitude, formatNet } from "../money.ts";

/** The smallest amount that can hold two parts of at least 0,01 each (AC2). */
export const MIN_SPLITTABLE_MINOR = 2;

/** AC1 / AC2: a booked transaction or a pending card hold (S3 superseded 2026-10-09), unpaired,
 * of at least 0,02 zł, whose category is not an own-transfer one. A cash entry, a bank row, an
 * inflow and an outflow alike. `status` and `holdState` are the stored ones: `BOOK` is booked; a
 * `HOLD` may be split only while its `hold_state` is `pending` — a `paired` or `expired` hold is
 * hidden and no longer the member's row (the database's SP002, migration 20261009120000). */
export function canSplitTransaction(input: {
  status: string;
  holdState: string | null;
  paired: boolean;
  categoryIsOwnTransfer: boolean;
  amountMinor: number;
}): boolean {
  const splittableState = input.status === "BOOK" || (input.status === "HOLD" && input.holdState === "pending");
  return (
    splittableState &&
    !input.paired &&
    !input.categoryIsOwnTransfer &&
    Number.isSafeInteger(input.amountMinor) &&
    input.amountMinor >= MIN_SPLITTABLE_MINOR
  );
}

/** `158,50 zł`: an unsigned amount with its currency, as the frames draw a part. */
export function plainAmount(minor: number, currency: string): string {
  return `${formatMagnitude(minor)}${CURRENCY_SEPARATOR}${currencySymbol(currency)}`;
}

/** The remainder as the row draws it: plain while it is above zero; once it is 0,00 or less, with
 * its sign (`−11,50 zł`), the screen drawing it in red (AC9). */
export function remainderText(minor: number, currency: string): string {
  return minor > 0 ? plainAmount(minor, currency) : formatNet(minor, currency);
}

/** One category and one amount of a split, as the database holds it. */
export interface PartAmount {
  categoryId: string;
  amountMinor: number;
}

/** What a part's amount field holds, read. `empty` and `zero` both switch „Zapisz" off; `invalid`
 * is text `parseAmountMinor` does not read as an amount (letters, three decimals, a minus). */
export type PartEntry =
  | { kind: "empty" }
  | { kind: "invalid" }
  | { kind: "zero" }
  | { kind: "amount"; minor: number };

export function readPartEntry(text: string): PartEntry {
  if (text.replace(/[\s  ]/g, "") === "") return { kind: "empty" };
  const parsed = parseAmountMinor(text, true);
  if (!parsed.ok) return { kind: "invalid" };
  return parsed.minor === 0 ? { kind: "zero" } : { kind: "amount", minor: parsed.minor };
}

/** The editing state: the remainder's category and one text field per extra part. */
export interface SplitEdit {
  /** The transaction's whole amount, unsigned. */
  amountMinor: number;
  /** `null` for an uncategorised transaction until a category is chosen. */
  remainderCategoryId: string | null;
  parts: readonly { categoryId: string; text: string }[];
}

export interface SplitSaved {
  remainderCategoryId: string | null;
  parts: readonly PartAmount[];
}

export interface SplitEvaluation {
  /** One per part, in the order of `SplitEdit.parts`. */
  entries: PartEntry[];
  /** The transaction's amount minus the extra parts that read as amounts (AC7); an empty,
   * zero or invalid field counts as nothing. May be 0 or negative. */
  remainderMinor: number;
  /** One per part: the transaction's amount minus the other parts minus 0,01 (AC9). Never below 0. */
  maxMinor: number[];
  /** Something differs from what is saved (AC10). */
  changed: boolean;
  /** „Zapisz" is on (AC9, AC10). */
  canSave: boolean;
}

export function evaluateSplit(edit: SplitEdit, saved: SplitSaved): SplitEvaluation {
  const entries = edit.parts.map((part) => readPartEntry(part.text));
  const minors = entries.map((entry) => (entry.kind === "amount" ? entry.minor : 0));
  const total = minors.reduce((sum, minor) => sum + minor, 0);
  const remainderMinor = edit.amountMinor - total;
  const maxMinor = minors.map((own) => Math.max(0, edit.amountMinor - (total - own) - 1));

  const savedByCategory = new Map(saved.parts.map((part) => [part.categoryId, part.amountMinor]));
  const changed =
    edit.remainderCategoryId !== saved.remainderCategoryId ||
    edit.parts.length !== saved.parts.length ||
    edit.parts.some((part, index) => {
      const entry = entries[index];
      return (
        entry === undefined ||
        entry.kind !== "amount" ||
        savedByCategory.get(part.categoryId) !== entry.minor
      );
    });

  const canSave =
    changed &&
    edit.remainderCategoryId !== null &&
    remainderMinor > 0 &&
    entries.every((entry) => entry.kind === "amount");
  return { entries, remainderMinor, maxMinor, changed, canSave };
}
