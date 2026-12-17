import type { MonthChecklistItemKey } from "@/lib/miesiac/view";

// What closing and unlocking a month answer to the screen (spec §4.7). Types only, and nothing that
// reads a session: the Miesiąc screen's buttons (client components) import this, and `closing.ts`,
// which does the work on the server, must not be pulled into the browser bundle with it.

/** One checklist item that is not ticked, as the confirmation sheet lists it. */
export interface MissingItem {
  key: MonthChecklistItemKey;
  /** `Dane z banków do 31.08`, `8 transakcji bez kategorii`. */
  title: string;
  /** The line under it, when there is one. */
  note: string | null;
}

/**
 * What closing a month came to.
 *   - `ok`: the month is closed — by this call, or by the other member a moment before (the screen
 *     was out of date, and what it wanted is now so);
 *   - `confirm`: something is missing and the call did not say "Zamknij mimo to": nothing was
 *     written, and `missing` is what the server found, which is what the sheet lists (AC34);
 *   - `error`: nothing was written, and `error` says so.
 */
export type CloseOutcome =
  | { ok: true }
  | { ok: false; kind: "confirm"; missing: MissingItem[] }
  | { ok: false; kind: "error"; error: string };

/** What unlocking a month came to; unlocking one that is not locked is a success too. */
export type UnlockOutcome = { ok: true } | { ok: false; error: string };
