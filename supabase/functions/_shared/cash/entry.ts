/**
 * A cash entry as the cash sheet submits it and as the server accepts it (step 3.3 of
 * .ai/specs/2026-09-29-job1-close-the-month.md, §4.6, AC30): the Polish amount text read into
 * integer grosze, and the one validation both the sheet and the Server Actions run. The sheet runs
 * it so that a mistake is named at once; the actions run it again on what they receive, because an
 * action is a public endpoint and AC30 must hold when the sheet is bypassed.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/"). There
 * is no clock: `today` is an input, the Warsaw date the caller read (`calendar.ts`, `warsawDate`).
 *
 * Money is never a float: the amount is read from its digits as text, and the integer is the
 * digits of the whole part followed by two decimal digits. Nothing here multiplies a decimal.
 *
 * What this does not decide: whether the month of the date is closed. Closing does not exist yet
 * (job 1, step 4.3); when it does, the database rejects the write (the lock trigger, §6.2) and the
 * caller maps that rejection to its message (step 4.4). It is not a rule over a payload, so it is
 * not here.
 */

import type { Direction } from "../money.ts";

/** §4.6: "Opis (optional, up to 80 characters)". */
export const NOTE_MAX_LENGTH = 80;

/** The fields a mistake can be named for (AC30). `comment` is the add form's Komentarz (#143, G2):
 * its rule is the comment's own (2000 characters, `lib/comments/view.ts`), not checked here. */
export type CashField = "amount" | "direction" | "category" | "date" | "note" | "comment";

export type CashFieldErrors = Partial<Record<CashField, string>>;

/** What the sheet holds, as text, before any of it is trusted. */
export interface CashFormInput {
  /** "48,00", "48", "48,5": whatever was typed. */
  amount: string;
  /** `DBIT` (Wydatek) or `CRDT` (Wpływ). */
  direction: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** The category's id; blank when none is picked yet. */
  categoryId: string;
  /** Opis; blank means none. */
  note: string;
}

/** A cash entry that passed validation, in the units the database stores. */
export interface CashEntry {
  /** Unsigned grosze, greater than zero. */
  amountMinor: number;
  direction: Direction;
  /** `YYYY-MM-DD`, not after today. */
  date: string;
  categoryId: string;
  /** Trimmed, at most `NOTE_MAX_LENGTH` characters; `null` when blank. */
  note: string | null;
}

export type CashParse = { ok: true; entry: CashEntry } | { ok: false; errors: CashFieldErrors };

// Every message starts with the name of the field it is about: AC30 says the sheet "shall name the
// field at fault", and a message that did not say which field would leave that to the layout.
export const CASH_MESSAGES = {
  amountEmpty: "Kwota: wpisz kwotę",
  amountNotANumber: "Kwota: wpisz liczbę, np. 48,50",
  amountNotPositive: "Kwota: musi być większa od zera",
  amountDecimals: "Kwota: najwyżej dwa miejsca po przecinku",
  amountTooLarge: "Kwota: zbyt duża",
  directionMissing: "Rodzaj: wybierz wydatek albo wpływ",
  categoryMissing: "Kategoria: wybierz kategorię",
  dateMissing: "Data: wybierz dzień",
  dateInvalid: "Data: nieprawidłowy dzień",
  dateInFuture: "Data: nie może być z przyszłości",
  noteTooLong: `Opis: najwyżej ${NOTE_MAX_LENGTH} znaków`,
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

// The largest number of digits an amount may have: 15 digits (13 of whole zloty and the two of
// grosze) is below `Number.MAX_SAFE_INTEGER` (16 digits), so the integer is exact. A technical
// bound, not a product rule: no household enters a cash amount near it.
const MAX_AMOUNT_DIGITS = 15;

export type AmountParse = { ok: true; minor: number } | { ok: false; message: string };

/**
 * Reads what was typed into the Kwota field into integer grosze (§4.6: "required, > 0, up to 2
 * decimals"). A comma or a dot is the decimal separator, spaces (a thousands separator typed by
 * hand) are ignored, and "48", "48,5", "48,00", "48," and ",5" are all amounts. A sign is not part
 * of an amount (it is unsigned, direction is its own field), so a leading minus is the same mistake
 * as zero.
 *
 * `allowZero` (default `false`, so every cash caller behaves exactly as before) accepts a zero
 * amount: manual balances may be 0 (a paid-off mortgage; manual-balances spec §9, S7). A minus
 * sign is refused either way.
 */
export function parseAmountMinor(text: string, allowZero = false): AmountParse {
  const compact = text.replace(/[\s  ]/g, "");
  if (compact === "") return { ok: false, message: CASH_MESSAGES.amountEmpty };
  if (/^[-−–]/.test(compact)) {
    return { ok: false, message: CASH_MESSAGES.amountNotPositive };
  }

  const match = /^(\d*)(?:[.,](\d*))?$/.exec(compact);
  const whole = match?.[1] ?? "";
  const fraction = match?.[2] ?? "";
  if (match === null || (whole === "" && fraction === "")) {
    return { ok: false, message: CASH_MESSAGES.amountNotANumber };
  }
  if (fraction.length > 2) return { ok: false, message: CASH_MESSAGES.amountDecimals };

  // The digits of the whole part, then exactly two decimal digits: grosze, as a string of digits.
  const digits = `${whole}${fraction.padEnd(2, "0")}`.replace(/^0+(?=\d)/, "");
  if (digits.length > MAX_AMOUNT_DIGITS) return { ok: false, message: CASH_MESSAGES.amountTooLarge };
  const minor = Number(digits);
  if (!Number.isSafeInteger(minor)) return { ok: false, message: CASH_MESSAGES.amountTooLarge };
  if (minor === 0 && !allowZero) return { ok: false, message: CASH_MESSAGES.amountNotPositive };
  return { ok: true, minor };
}

/** `4800` as `48,00`: the amount as the Kwota field shows it, for an entry that is being edited.
 * No thousands separator, so that what is shown is what `parseAmountMinor` reads back. */
export function formatAmountInput(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0) {
    throw new Error(`cash: an amount must be a non-negative safe integer of grosze, got ${minor}`);
  }
  const whole = Math.floor(minor / 100);
  return `${whole},${String(minor % 100).padStart(2, "0")}`;
}

/** Whether `value` is a calendar day written `YYYY-MM-DD` ("2026-02-31" is not one). */
export function isRealDay(value: string): boolean {
  const match = DAY.exec(value);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/**
 * AC30: a cash entry whose amount is empty or zero, whose category is empty or whose date is in the
 * future is not valid, and the field at fault is named. Every field is checked, so a sheet with
 * two mistakes names both. `today` is the Warsaw date; a day compares with it as a string.
 */
export function parseCashEntry(input: CashFormInput, today: string): CashParse {
  const errors: CashFieldErrors = {};

  const amount = parseAmountMinor(input.amount);
  if (!amount.ok) errors.amount = amount.message;

  const direction: Direction | null =
    input.direction === "DBIT" || input.direction === "CRDT" ? input.direction : null;
  if (direction === null) errors.direction = CASH_MESSAGES.directionMissing;

  if (input.categoryId.trim() === "" || !UUID.test(input.categoryId)) {
    errors.category = CASH_MESSAGES.categoryMissing;
  }

  if (input.date === "") errors.date = CASH_MESSAGES.dateMissing;
  else if (!isRealDay(input.date)) errors.date = CASH_MESSAGES.dateInvalid;
  else if (input.date > today) errors.date = CASH_MESSAGES.dateInFuture;

  const note = input.note.trim();
  if ([...note].length > NOTE_MAX_LENGTH) errors.note = CASH_MESSAGES.noteTooLong;

  if (!amount.ok || direction === null || Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    entry: {
      amountMinor: amount.minor,
      direction,
      date: input.date,
      categoryId: input.categoryId,
      note: note === "" ? null : note,
    },
  };
}

export type CashNameParse =
  | {
      ok: true;
      /** Trimmed; `null` when blank: the entry then has no name and is drawn as „Gotówka". */
      name: string | null;
    }
  | { ok: false; reason: "too_long" };

/**
 * A cash entry's name as renamed on its details screen (#143, G1, G4 as changed by /cto 2026-10-24):
 * the same column and the same rule as the form's Opis — trimmed, at most `NOTE_MAX_LENGTH`
 * characters, and blank meaning none, so a blank rename restores „Gotówka" as the edit form does.
 */
export function parseCashName(text: string): CashNameParse {
  const name = text.trim();
  if ([...name].length > NOTE_MAX_LENGTH) return { ok: false, reason: "too_long" };
  return { ok: true, name: name === "" ? null : name };
}
