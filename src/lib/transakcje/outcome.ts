import type { CashFieldErrors } from "@shared/cash/entry.ts";
import type { PriorState } from "@shared/categorise/memory.ts";
import type { MerchantOthers } from "@shared/categorise/others.ts";
import type { ColorGroup } from "@/components/category-drawer/colours";
import type { SplitView } from "./split-view";

// What a pick or an undo answers to the screen. Types and a few strings only, and nothing that reads
// a session: the category drawer (a client component) imports this, and `pick.ts`, which does the
// work on the server, must not be pulled into the browser bundle with it.

/** The one failure copy the spec gives a pick (AC25, §8); an undo that fails says the same. */
export const SAVE_FAILED = "Nie udało się zapisać — spróbuj ponownie";

/** Cofnij refused because a row of the pick was split since (split spec §8, `undo_pick`'s SP014):
 * the whole undo is refused and nothing is restored. */
export const UNDO_AFTER_SPLIT = "Nie da się cofnąć — transakcja została w międzyczasie podzielona";

/** What a row must now be drawn as: its category's name and colour group, or neither. */
export interface RowPatch {
  transactionId: string;
  /** The category's id, which the cash sheet opens a cash entry on; `null` when there is none. */
  categoryId: string | null;
  categoryName: string | null;
  colorGroup: ColorGroup | null;
  /** How the row's parts now stand (split spec §7, AC32): the split, or `null` for a plain
   * transaction. Absent when the write says nothing about the parts (a cash edit of a split entry
   * keeps them): the row then keeps the parts it had. */
  split?: SplitView | null;
}

export type PickOutcome =
  | {
      ok: true;
      /** True when a pair for the picked category was written, as the database reports it: the
       * toast says "Zapamiętano". */
      remembered: boolean;
      /** What the pick replaced. Opaque to the client: it is sent back, unread, by Cofnij. `null`
       * when nothing was written (every picked row was split, split spec AC26): there is nothing
       * to undo, and `undo_pick` refuses an empty prior state. The toast then says only how many
       * were skipped, with no Cofnij and no „Zapamiętano". */
      undo: PriorState | null;
      /** The merchant's other rows the pick categorised because it remembered the merchant (AC21a),
       * per merchant, for the toast's „Też {n} inne od {sprzedawca}”; empty when there were none. They
       * are in `undo` and `patches` like the picked rows. */
      others: MerchantOthers[];
      /** How many picked rows were left unchanged because they are split (split spec AC26, AC29):
       * the rows the app filtered out before planning plus the rows the database dropped at the
       * moment of the write. */
      skipped: number;
      /** How the touched rows are now drawn; `null` when the write succeeded but reading the rows
       * back failed. The client then draws no patch for them (and drops any it holds): the refresh
       * the action triggers brings the real rows. */
      patches: RowPatch[] | null;
    }
  | { ok: false; error: string };

export type UndoOutcome =
  | { ok: true; patches: RowPatch[] | null }
  | { ok: false; error: string };

/** What a cash write (add, edit, delete: spec §4.6) answers to the sheet. */
export type CashOutcome =
  | {
      ok: true;
      /** How the saved entry's category must now be drawn, so that the list shows it at once even
       * while it still holds the rows it loaded; `null` for a deletion, which has none. */
      patch: RowPatch | null;
    }
  | {
      ok: false;
      /** The fields that failed validation and what to say under each (AC30); empty when the
       * failure is not about a field. */
      fields: CashFieldErrors;
      /** What to say when the failure is not about a field; `null` when `fields` says it all. */
      error: string | null;
      savedWithoutComment?: undefined;
    }
  | {
      /** Not the save the member asked for (#143, G2): the new entry was saved, but its Komentarz was
       * not, and the entry could not be removed again. The form says so and offers no second save,
       * which would add the entry twice. */
      ok: false;
      savedWithoutComment: true;
      /** How the saved entry is drawn, as for a save. */
      patch: RowPatch;
      fields: CashFieldErrors;
      /** `CASH_SAVED_WITHOUT_COMMENT`. */
      error: string;
    };

/** The add form's words for an entry saved without its Komentarz (#143, G2), in the pattern of
 * `SAVE_FAILED`: what happened, then what to do. */
export const CASH_SAVED_WITHOUT_COMMENT = "Zapisano bez komentarza — dodaj go w szczegółach transakcji";

/** A cash entry that is no longer there: the other member deleted it while the sheet was open. */
export const CASH_GONE = "Tej transakcji gotówkowej już nie ma";

/** What renaming a cash entry on its details screen answers (#143, G1). The new name reaches the
 * screen with the refresh the action triggers. */
export type RenameOutcome = { ok: true } | { ok: false; error: string };

/** What the details screen's "Ignoruj w rozliczeniach" switch answers to the screen (job 2, AC25,
 * AC26). */
export type ExcludeOutcome =
  | {
      ok: true;
      /** The value the row now holds, as the database reports it. */
      excluded: boolean;
    }
  | { ok: false; error: string };
