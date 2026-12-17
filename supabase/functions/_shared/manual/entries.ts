/**
 * The words and rules of editing, deleting and undoing a manual balance entry (spec
 * .ai/specs/2026-10-31-manual-balance-edit-delete-undo.md, §7, frames ED1-ED7). What is enforced over
 * stored rows (one entry per item and date, the expected-target and restore checks) is the database's job
 * (migration 20261031120000), not here.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/"): every date is
 * a `YYYY-MM-DD` string, and an amount arrives already formatted (`formatBalance`), so that this file knows
 * no currency.
 */

import { isRealDay } from "../cash/entry.ts";

/** What an entry holds besides its date: the `state` of the migration header. */
export interface EntryState {
  amount_minor: number;
  note: string | null;
}

/** A date's state: `null` is no entry. */
export type BalanceState = EntryState | null;

/** What one date went through in a save, an edit or a delete: the migration header's `change`. */
export interface BalanceChange {
  as_of: string;
  before: BalanceState;
  after: BalanceState;
}

const MAX_AMOUNT_MINOR = 999_999_999_999_999;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A state as the database sends and takes it: `null`, or `{amount_minor: integer, note: text|null}`.
 * Returns `undefined` for anything else (not `null`, which is a valid state).
 */
export function parseState(value: unknown): BalanceState | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const amount = value.amount_minor;
  const note = value.note === undefined ? null : value.note;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0 || amount > MAX_AMOUNT_MINOR) {
    return undefined;
  }
  if (note !== null && typeof note !== "string") return undefined;
  return { amount_minor: amount, note };
}

/**
 * The changes an RPC returned, or the ones a client sends back to Cofnij: an array of
 * `{as_of, before, after}`, no date twice. `null` when anything is malformed.
 */
export function parseChanges(value: unknown): BalanceChange[] | null {
  if (!Array.isArray(value)) return null;
  const changes: BalanceChange[] = [];
  for (const element of value) {
    if (!isRecord(element)) return null;
    const asOf = element.as_of;
    if (typeof asOf !== "string" || !isRealDay(asOf)) return null;
    if (!("before" in element) || !("after" in element)) return null;
    const before = parseState(element.before);
    const after = parseState(element.after);
    if (before === undefined || after === undefined) return null;
    if (changes.some((change) => change.as_of === asOf)) return null;
    changes.push({ as_of: asOf, before, after });
  }
  return changes;
}

/** `30.09.2026` from `2026-09-30`. */
export function formatFullDay(day: string): string {
  return `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
}

/** `30.09` from `2026-09-30`: the day and month, both two digits (the toast's `dd.mm`). */
export function formatDayMonth(day: string): string {
  return `${day.slice(8, 10)}.${day.slice(5, 7)}`;
}

/** `410150,00` from grosze: the amount as the form's field reads it back (`parseAmountMinor`). */
export function amountFieldText(minor: number): string {
  return `${Math.floor(minor / 100)},${String(minor % 100).padStart(2, "0")}`;
}

/**
 * ED6, ED6a: the entry a save of the form's date would replace, or `null`. `entries` is every entry of the
 * item, not only the listed ones; `editingAsOf` is the date of the entry being edited, or `null` for a new
 * balance. The entry being edited is not a replacement of itself.
 */
export function entryToReplace<T extends { asOf: string }>(
  entries: readonly T[],
  day: string,
  editingAsOf: string | null,
): T | null {
  if (day === editingAsOf) return null;
  return entries.find((entry) => entry.asOf === day) ?? null;
}

/** The `expected_target` of `edit_manual_balance`: the state of the entry the member was shown, or `null`. */
export function expectedTarget(shown: { amountMinor: number; note: string | null } | null): BalanceState {
  return shown === null ? null : { amount_minor: shown.amountMinor, note: shown.note };
}

/** ED6: under the date. */
export const overwriteWarning = (day: string, amount: string): string =>
  `${formatFullDay(day)} ma już wpis: ${amount}. Zapis go zastąpi.`;

/** ED2: the bar above the form. */
export const editingBarText = (day: string): string => `Edytujesz wpis z ${formatFullDay(day)}`;

/** ED3: the sheet of an edit that moves onto a date that has an entry. */
export const moveConfirmTitle = (toDay: string, amount: string): string =>
  `${formatFullDay(toDay)} ma już wpis: ${amount}. Zastąpić?`;
export const moveConfirmBody = (fromDay: string, toDay: string): string =>
  `Wpis z ${formatFullDay(fromDay)} przeniesie się na ${formatFullDay(toDay)} i zastąpi tamten. ` +
  "Zaraz po zapisie możesz to cofnąć.";

/** ED4: the sheet of a delete. */
export const deleteConfirmTitle = (day: string, amount: string): string =>
  `Usunąć wpis z ${formatFullDay(day)} (${amount})?`;
export const DELETE_CONFIRM_BODY = "Zaraz po usunięciu możesz to cofnąć.";

/** ED14: what the toast says after a save, an edit and a delete. */
export const toastSaved = (day: string): string => `Zapisano stan z ${formatDayMonth(day)}`;
export const toastEdited = (day: string): string => `Zmieniono wpis z ${formatDayMonth(day)}`;
export const toastDeleted = (day: string): string => `Usunięto wpis z ${formatDayMonth(day)}`;

/** ED19, ED21, ED21a: what the toast says when Cofnij does not undo. */
export const UNDO_MESSAGES = {
  changed: "Nie cofnięto — wpis zmienił się w międzyczasie",
  offline: "Nie udało się cofnąć — brak połączenia",
  archived: "Nie cofnięto — pozycja jest zarchiwizowana",
} as const;
export const UNDO_RETRY = "Ponów";

/** §8: an entry that is gone when a member edits or deletes it. */
export const ENTRY_MESSAGES = {
  editGone: "Ten wpis już nie istnieje",
  deleteGone: "Wpis już usunięty",
} as const;
