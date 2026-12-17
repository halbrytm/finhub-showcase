import { isRealDay, parseAmountMinor, CASH_MESSAGES } from "@shared/cash/entry.ts";
import { CURRENCY_SEPARATOR, MINUS_SIGN, currencySymbol, formatMagnitude } from "@shared/money.ts";
import { parseItemName, parseManualNote } from "@shared/manual/balances.ts";
import type { BalanceChange } from "@shared/manual/entries.ts";

// What the manual-item sheets submit and what the Server Actions answer (manual-balances spec §4.1,
// §4.2). Types, copy and pure validation only, nothing that reads a session: the sheets (client
// components) import this, and `save.ts`, which runs on the server, must not be pulled into the
// browser with it. The rules are `_shared/manual/balances.ts` and `parseAmountMinor`; this file
// only gathers them per form, so that the sheet and the action run the same check.

export type ManualGroup = "konta" | "oszczednosci" | "zobowiazania";

export const MANUAL_GROUPS: readonly { key: ManualGroup; label: string }[] = [
  { key: "konta", label: "Konta" },
  { key: "oszczednosci", label: "Oszczędności i inwestycje" },
  { key: "zobowiazania", label: "Zobowiązania" },
];

/** AC7: the amount field's label. */
export function amountLabel(group: ManualGroup): string {
  return group === "zobowiazania" ? "Pozostało do spłaty" : "Kwota";
}

/**
 * AC26: `+2 150,00 zł`, `−2 150,00 zł`, `0,00 zł`: what the typed balance changes against the
 * current one. Signed like a balance (`formatBalance`), plus a `+` for a rise.
 */
export function formatChange(typedMinor: number, currentMinor: number): string {
  const change = typedMinor - currentMinor;
  const sign = change > 0 ? "+" : change < 0 ? MINUS_SIGN : "";
  return `${sign}${formatMagnitude(change)}${CURRENCY_SEPARATOR}${currencySymbol("PLN")}`;
}

export const MANUAL_SAVE_FAILED = "Nie udało się zapisać — spróbuj ponownie";
export const MANUAL_MESSAGES_PL = {
  groupInvalid: "Grupa: wybierz grupę",
  nameTaken: "Nazwa: pozycja o tej nazwie już istnieje",
  amountTooLarge: CASH_MESSAGES.amountTooLarge,
  itemGone: "Tej pozycji już nie ma",
  itemArchived: "Ta pozycja jest zarchiwizowana",
} as const;

export type ManualField = "name" | "group" | "amount" | "date" | "note";
export type ManualFieldErrors = Partial<Record<ManualField, string>>;

/** One entry of an item as the item screen draws it and as an action answers about it. */
export interface ManualEntryView {
  /** `YYYY-MM-DD`. */
  asOf: string;
  /** `30.09.2026`. */
  date: string;
  amountMinor: number;
  /** `410 150,00 zł`. */
  amount: string;
  note: string | null;
}

export interface ManualFailure {
  ok: false;
  /** What to say under each field that failed. */
  fields: ManualFieldErrors;
  /** What to say when the failure is not about a field; `null` when `fields` says it all. */
  error: string | null;
  /** The screen's copy of the item's entries is out of date (an entry gone, a target changed): reload it. */
  stale?: true;
  /** An edit (ED5c): the entry now at the target date, which differs from the one the member was shown. */
  targetChanged?: ManualEntryView;
}

export type ManualOutcome = { ok: true } | ManualFailure;

/** A save, an edit or a delete that succeeded, with what each touched date went through (the input of Cofnij). */
export type ManualWriteOutcome = { ok: true; changes: BalanceChange[] } | ManualFailure;

/** Cofnij's answer: why it changed nothing, and the line the toast says. */
export type ManualRestoreOutcome =
  | { ok: true }
  | { ok: false; reason: "changed" | "archived" | "failed"; message: string };

export interface ManualBalanceForm {
  amount: string;
  /** `YYYY-MM-DD`. */
  date: string;
  note: string;
}

export interface ManualItemForm extends ManualBalanceForm {
  name: string;
  group: string;
}

export interface ParsedBalance {
  amountMinor: number;
  date: string;
  note: string | null;
}

export type BalanceParse =
  | { ok: true; balance: ParsedBalance }
  | { ok: false; errors: ManualFieldErrors };

/** AC8, AC9: the amount (zero allowed), the date (a real day, not after `today`) and the note. */
export function parseBalanceForm(form: ManualBalanceForm, today: string): BalanceParse {
  const errors: ManualFieldErrors = {};

  const amount = parseAmountMinor(form.amount, true);
  if (!amount.ok) errors.amount = amount.message;

  if (form.date === "") errors.date = CASH_MESSAGES.dateMissing;
  else if (!isRealDay(form.date)) errors.date = CASH_MESSAGES.dateInvalid;
  else if (form.date > today) errors.date = CASH_MESSAGES.dateInFuture;

  const note = parseManualNote(form.note);
  if (!note.ok) errors.note = note.message;

  if (!amount.ok || !note.ok || errors.date !== undefined) return { ok: false, errors };
  return { ok: true, balance: { amountMinor: amount.minor, date: form.date, note: note.note } };
}

export type ItemParse =
  | { ok: true; name: string; group: ManualGroup; balance: ParsedBalance }
  | { ok: false; errors: ManualFieldErrors };

export function isManualGroup(value: string): value is ManualGroup {
  return MANUAL_GROUPS.some((group) => group.key === value);
}

/** AC2, AC3: a new item with its first balance. */
export function parseItemForm(form: ManualItemForm, today: string): ItemParse {
  const errors: ManualFieldErrors = {};
  const name = parseItemName(form.name);
  if (!name.ok) errors.name = name.message;
  if (!isManualGroup(form.group)) errors.group = MANUAL_MESSAGES_PL.groupInvalid;
  const balance = parseBalanceForm(form, today);
  if (!balance.ok) Object.assign(errors, balance.errors);
  if (!name.ok || !isManualGroup(form.group) || !balance.ok) return { ok: false, errors };
  return { ok: true, name: name.name, group: form.group, balance: balance.balance };
}
