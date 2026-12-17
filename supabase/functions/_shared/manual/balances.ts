/**
 * The rules of manual items and their balances that are computation over a payload (manual-balances
 * spec .ai/specs/2026-10-03-manual-balances.md, §7). What is enforced over stored rows (a unique
 * active name, one entry per item and date) is the database's job, not here.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/"): every
 * date is an input, a `YYYY-MM-DD` string, which compares correctly as plain text.
 */

import { lastDayOfPreviousMonth, warsawDate } from "../calendar.ts";
import { NOTE_MAX_LENGTH } from "../cash/entry.ts";

/** AC3: a name is 1-40 characters after trimming. */
export const ITEM_NAME_MAX_LENGTH = 40;

export const MANUAL_MESSAGES = {
  nameEmpty: "Nazwa: wpisz nazwę",
  nameTooLong: `Nazwa: najwyżej ${ITEM_NAME_MAX_LENGTH} znaków`,
  noteTooLong: `Notatka: najwyżej ${NOTE_MAX_LENGTH} znaków`,
} as const;

export type NameParse = { ok: true; name: string } | { ok: false; message: string };

// Trims every edge whitespace, the no-break space an iPhone paste carries included, as the
// database's validation does.
const EDGE_WHITESPACE = /^[\s ]+|[\s ]+$/g;

/** AC3: trims the name and checks its length (1-40). A duplicate is the database's to refuse. */
export function parseItemName(text: string): NameParse {
  const name = text.replace(EDGE_WHITESPACE, "");
  if (name === "") return { ok: false, message: MANUAL_MESSAGES.nameEmpty };
  if ([...name].length > ITEM_NAME_MAX_LENGTH) {
    return { ok: false, message: MANUAL_MESSAGES.nameTooLong };
  }
  return { ok: true, name };
}

export type NoteParse = { ok: true; note: string | null } | { ok: false; message: string };

/** AC9: trims the note; blank becomes `null`; more than `NOTE_MAX_LENGTH` characters is refused. */
export function parseManualNote(text: string): NoteParse {
  const note = text.replace(EDGE_WHITESPACE, "");
  if ([...note].length > NOTE_MAX_LENGTH) return { ok: false, message: MANUAL_MESSAGES.noteTooLong };
  return { ok: true, note: note === "" ? null : note };
}

/**
 * The one staleness rule (AC15, AC19): whether an item has an entry dated on or after `required`.
 * `latestAsOf` is the item's latest "Stan na" (`null` when it has no entry), `required` the day it
 * must reach: the last day of the previous month on Home, the month's last day on the checklist.
 */
export function isUpToDate(latestAsOf: string | null, required: string): boolean {
  return latestAsOf !== null && latestAsOf >= required;
}

/** The day of the month (Europe/Warsaw) from which an item without a fresh entry is stale (S11). */
export const STALE_FROM_DAY = 5;

/**
 * The stale rule of Home, "Aktualizacja salda" and Więcej's subtitle (AC15, S11): from the 5th day of
 * the month in Warsaw, an item is stale when it has no entry dated on or after the last day of the
 * previous month; no balance (`latestAsOf` null) counts as no entry. Before the 5th, nothing is stale.
 * The month-close checklist (AC19) does not use this; it uses `isUpToDate` against its own month's end.
 */
export function isManualStale(latestAsOf: string | null, now: Date): boolean {
  if (Number(warsawDate(now).slice(8, 10)) < STALE_FROM_DAY) return false;
  return !isUpToDate(latestAsOf, lastDayOfPreviousMonth(now));
}
