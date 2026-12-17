import { parseAmountMinor } from "@shared/cash/entry.ts";
import { exactSum } from "@shared/budget/pieces.ts";
import { formatMagnitude } from "@shared/money.ts";
import type { ItemKind } from "@shared/budget/types.ts";
import { countBucket } from "@shared/usage/buckets.ts";
import { NO_PAYMENT_MESSAGE } from "./items";

// The item form's state and what it decides before a save (task E2; spec §4.5, AC29, AC30, AC30c;
// frames B4 `q1M15k`, B4b `b0YLy`, B4c `sCW2n`, B4d `TV4o9`). Pure: no I/O, no React, so the same
// form can be hosted by the phone's full-screen route and later by the wide screen's panel (W5).
//
// Amounts are read by the app's one parser of a typed amount, `parseAmountMinor` (the cash form's,
// which Podziel's `readPartEntry` wraps): integer grosze from the digits, never a float, and its own
// Polish messages for what it cannot read. Months are never typed: they are picked in the month sheet,
// which offers only the months AC30 allows (a payment: the plan's year; a refund: the plan's year and
// the next), so a month outside them is not a state this form can be in. The database checks all of it
// again (`budget_save_item`), and a refusal is shown.

/** The frame review's copy (B4 note `OMx0d`): an empty name, no category. */
export const NAME_MISSING = "Wpisz nazwę";
export const CATEGORY_MISSING = "Wybierz kategorię";
/** The frame review's copy (B4 note `OMx0d`) for a save that did not go through. */
export const SAVE_NOT_SENT = "Nie zapisano — sprawdź połączenie";
/** The details screen's notice after „Nowa pozycja z tej transakcji” saved the item and pinned the
 * piece (frame B7 note `GfYNk`: „wraca do B5 z dymkiem”; copy by /cto, to be confirmed by /pm-cpo). */
export function pinnedToNewItemNotice(name: string): string {
  return `Przypięto do nowej pozycji „${name}”`;
}
/** B3a's BU019 in the member's words (`pin-outcome.ts`): the item went meanwhile. */
export const ITEM_GONE = "Tej pozycji już nie ma";
/** `budget_items` name check (B1): 1–80 characters after trimming. */
export const NAME_MAX_LENGTH = 80;

export { NO_PAYMENT_MESSAGE };

/** One payment or refund row as it is edited: the month as picked, the amount as typed. */
export interface AmountRow {
  /** Stable within one form, for React and for the row's error. */
  key: string;
  /** 1–12. */
  month: number;
  /** 0: a month of the plan's year; 1: of the next year (a refund only, AC30). */
  yearOffset: 0 | 1;
  /** What the amount field holds. */
  text: string;
}

export interface ItemFormState {
  name: string;
  kind: ItemKind;
  categoryId: string | null;
  payments: AmountRow[];
  /** Kept while the kind is *wpływ*, so that switching back to *wydatek* brings them back (B4d); saved
   * only for a *wydatek* (AC30c). */
  refunds: AmountRow[];
}

/** What `saveItem` takes, less the id and the plan. */
export interface ItemPayload {
  name: string;
  kind: ItemKind;
  categoryId: string;
  payments: { month: number; amountMinor: number }[];
  refunds: { month: number; amountMinor: number; yearOffset: 0 | 1 }[];
}

export interface ItemFormEvaluation {
  nameError: string | null;
  categoryError: string | null;
  /** AC29: no payment row at all. */
  paymentsError: string | null;
  /** The parser's message for each row whose amount it cannot read, by row key. Refund rows only for
   * a *wydatek*: a *wpływ* saves none of them (AC30c). */
  rowErrors: Record<string, string>;
  /** Σ of the payment rows that read as amounts, grosze: the header's „Razem”; `null` past the safe
   * integer range (fifteen-digit amounts, many of them), where no sum is drawn rather than a wrong one. */
  paymentsTotalMinor: number | null;
  /** What to save, or `null` while anything above is wrong. */
  payload: ItemPayload | null;
}

/**
 * What an amount field shows while it does not have the cursor (frames B4 `q1M15k`, B4d `TV4o9`:
 * „3 200,00”; the B4 note: „format kwoty jak w Podziel (P4)”): the amount as Podziel draws its amounts,
 * `formatMagnitude` (thousands grouped by U+00A0, two decimals). Only text that `parseAmountMinor` reads
 * is redrawn, and what it draws reads back to the same grosze (the parser ignores the grouping space);
 * anything else is shown as typed, so that its error names what the member sees. The form's state keeps
 * the text as typed: this is a view of it, not a rewrite.
 */
export function amountFieldDisplay(text: string): string {
  const parsed = parseAmountMinor(text);
  return parsed.ok ? formatMagnitude(parsed.minor) : text;
}

/**
 * Saved payments or refunds in the order B3 lists them: by year (a refund's `yearOffset`; a payment is
 * always of the plan's year), then by month; rows of one month keep their stored order. For opening an
 * item in the form; rows the member adds afterwards stay where they were added.
 */
export function inMonthOrder<T extends { month: number; yearOffset?: 0 | 1 }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => (a.yearOffset ?? 0) - (b.yearOffset ?? 0) || a.month - b.month);
}

function readRows(rows: readonly AmountRow[], errors: Record<string, string>) {
  const read: { row: AmountRow; minor: number }[] = [];
  for (const row of rows) {
    const parsed = parseAmountMinor(row.text);
    if (parsed.ok) read.push({ row, minor: parsed.minor });
    else errors[row.key] = parsed.message;
  }
  return read;
}

function safeSum(values: readonly number[]): number | null {
  try {
    return exactSum(values);
  } catch {
    return null;
  }
}

/** Everything the form says about its state, and the payload when it can be saved. */
export function evaluateItemForm(state: ItemFormState): ItemFormEvaluation {
  const name = state.name.trim();
  const rowErrors: Record<string, string> = {};
  const payments = readRows(state.payments, rowErrors);
  const refunds = state.kind === "wydatek" ? readRows(state.refunds, rowErrors) : [];
  const nameError = name === "" ? NAME_MISSING : null;
  const categoryError = state.categoryId === null ? CATEGORY_MISSING : null;
  const paymentsError = state.payments.length === 0 ? NO_PAYMENT_MESSAGE : null;
  const valid = nameError === null && categoryError === null && paymentsError === null
    && Object.keys(rowErrors).length === 0;
  return {
    nameError,
    categoryError,
    paymentsError,
    rowErrors,
    paymentsTotalMinor: safeSum(payments.map((entry) => entry.minor)),
    payload: !valid || state.categoryId === null ? null : {
      name,
      kind: state.kind,
      categoryId: state.categoryId,
      payments: payments.map(({ row, minor }) => ({ month: row.month, amountMinor: minor })),
      refunds: refunds.map(({ row, minor }) => ({ month: row.month, amountMinor: minor, yearOffset: row.yearOffset })),
    },
  };
}

/** Where the form was opened from (`budget_item_saved.from`). */
export type ItemFormFrom = "plan_grid" | "month" | "pin_picker";

/** `budget_item_saved` (`.ai/design/usage-events.md` → „Budżet”) for a saved payload: counts as
 * buckets, no name, amount or id. */
export function itemSavedProps(payload: ItemPayload, isNew: boolean, from: ItemFormFrom): Record<string, unknown> {
  return {
    kind: payload.kind,
    is_new: isNew,
    payments: countBucket(payload.payments.length),
    refunds: countBucket(payload.kind === "wydatek" ? payload.refunds.length : 0),
    from,
    refund_next_year: payload.kind === "wydatek" && payload.refunds.some((refund) => refund.yearOffset === 1),
  };
}
