import { formatMagnitude, type Direction } from "@shared/money.ts";
import { inMonth } from "@shared/month/labels.ts";
import type { ItemStatus } from "@shared/budget/items.ts";
import type { ItemKind, PiecePart, Side } from "@shared/budget/types.ts";
import type { ColorGroup } from "@/components/category-drawer/colours";

// What the pin and one-off screens (E3, spec §4.5, §4.6, §4.10; frames B5–B8b) read and what their
// writes answer. Types and strings only, nothing that reads a session: the details screen, the pin
// picker and the bulk drawer (client components) import this, and `pins.ts` / `pin-picker.ts`, which
// do the work on the server, must not be pulled into the browser bundle with it.

/** One piece of a transaction as the details screen's BUDŻET section draws it (B5, B6). */
export interface PieceView {
  /** `null` for an unsplit transaction or a split one's remainder; else the extra part's category. */
  part: PiecePart;
  /** The piece's category; `null` for an uncategorised transaction. */
  categoryId: string | null;
  /** The category's name; `null` with `categoryId`. */
  categoryName: string | null;
  colorGroup: ColorGroup;
  /** Unsigned, `158,50 zł`: the piece's own amount. */
  amount: string;
  /** The same amount in minor units, unsigned (#206: the new item's first payment). */
  amountMinor: number;
  /** Its category's side in the plan of the transaction's year; `null` without a plan or a category. */
  side: Side | null;
  /** The item it is pinned to, or `null`. */
  pin: { itemId: string; itemName: string; planYear: number } | null;
  flagged: boolean;
  /** Pinnable now (§4.3, AC34): a category, not outside totals, and not *poza planem* in the plan of
   * its year. Without that plan the side is unknown and a pin may still go to another year's item
   * (frame B5 note z8S5P); the database decides. */
  qualifies: boolean;
}

/** The BUDŻET {rok} section of the details screen; the screen draws nothing when the loader gives it `null`. */
export interface BudgetSectionView {
  /** The transaction's calendar year (`transaction_date_resolved`). */
  year: number;
  /** The row's title as the list shows it (#206: the new item's name). */
  title: string;
  /** The transaction's direction (#206: the new item's kind). */
  direction: Direction;
  /** Whether that year has a plan: without one the one-off switch is off and says why (B5 note). */
  hasPlan: boolean;
  /** `true` for a split transaction: one row per piece (B6). */
  split: boolean;
  /** `true` for an unsplit transaction with no category, no pin and no flag (frame B5d): `pieces` is
   * empty and the section draws the hint „Najpierw nadaj kategorię” instead of B5's rows. */
  uncategorised: boolean;
  /** The pieces to draw: those that qualify or carry a pin or a flag (§4.10), largest first. */
  pieces: PieceView[];
}

/** One item as the pin picker (B7) and the bulk drawer (B8) list it. */
export interface PickerItem {
  id: string;
  name: string;
  kind: ItemKind;
  categoryId: string;
  /** The category's name; `""` when the category is no longer among the choices. */
  categoryName: string;
  planYear: number;
  /** A suggestion cannot be pinned to (BU018): listed apart, greyed (B7 „PROPOZYCJE”). */
  suggestion: boolean;
  /** §4.5's status as of today (*zrealizowana* also when marked by hand, package 6 AC13; B7/B8 list
   * those under „Zrealizowane”); `null` for a suggestion or an unmarked item whose pieces are in two
   * currencies. */
  status: ItemStatus | null;
  /** The meta line under the name, without the plan year: „Podróże i wakacje · −1 040 z −6 000 zł”. */
  meta: string;
  /** Listed because it is the previous year's item with a refund planned in the piece's year (§4.10). */
  refundOnly: boolean;
}

/** What a single pin, unpin, flag or unflag answers to the screen. */
export type PinOutcome = { ok: true } | { ok: false; error: string };

/** The bulk drawer's existing skip vocabulary (frame B8b); shared with the bulk flag RPC. */
export type SkipReason = "przypieta" | "podzielona" | "bez_kategorii" | "poza_planem" | "poza_sumami" | "bez_planu";

/** What a bulk pin or a bulk flag answers to the drawer. */
export type BulkPinOutcome =
  | {
      ok: true;
      /** How many were pinned (flagged) — including those already pinned to that item. */
      written: number;
      /** How many were skipped, as the database counted them at the moment of the write. */
      skipped: number;
      /** Bulk flag: reasons observed under the database's write locks (#199). */
      skippedReasons?: Partial<Record<SkipReason, number>>;
    }
  | { ok: false; error: string };

/** The one failure copy of the app (`SAVE_FAILED`); a deadlock (40P01, B3a) is told to try again. */
export const PIN_SAVE_FAILED = "Nie udało się zapisać — spróbuj ponownie";

/** The refusal of a flag in a year with no plan (B3a BU015), in the words of frame B5's note. */
export function noPlanMessage(year: number): string {
  return `Na ${year} nie ma planu`;
}

/** The words of a refusal the database gave (B3a's codes), for a piece of a transaction of `year`. */
export function pieceRefusal(code: string | undefined, year: number): string {
  switch (code) {
    case "BU010":
    case "BU011":
      return "Tej transakcji (albo części) już nie ma w tej postaci — odśwież ekran";
    case "BU012":
      return "Najpierw odepnij — przypiętej nie da się oznaczyć jako jednorazowej";
    case "BU013":
      return "Transakcja bez kategorii — najpierw przypisz kategorię";
    case "BU014":
      return "Ta transakcja nie liczy się do sum — nie da się jej przypiąć ani oznaczyć";
    case "BU015":
      return noPlanMessage(year);
    case "BU016":
    case "BU017":
      return "Kategoria jest poza planem — nie da się jej przypiąć ani oznaczyć";
    case "BU018":
      return "To propozycja — najpierw zachowaj ją w planie, potem przypnij";
    case "BU019":
      return "Tej pozycji już nie ma";
    default:
      return PIN_SAVE_FAILED;
  }
}

/** `1 040` in whole złoty, rounded half up as every budget screen is (`money.ts` `wholeUnits`, the item
 * screen's rule; F26): one item reads the same in the picker as on its own screen. */
export function shortMagnitude(minor: number): string {
  return formatMagnitude(minor, { wholeUnits: true });
}

/** The meta line of an item (frame B7): its category, then what it has against what it plans. */
export function itemMeta(input: {
  kind: ItemKind;
  categoryName: string;
  planYear: number;
  payments: readonly { month: number; amountMinor: number }[];
  /** Spent (*wydatek*, Σ DBIT) or received (*wpływ*) so far; `null` when nothing is pinned or the
   * pinned pieces are in two currencies. */
  realisedMinor: number | null;
  plannedMinor: number;
  /** For an item listed only for its refund in the piece's year: that refund. */
  refund?: { month: number; year: number; amountMinor: number };
}): string {
  const sign = input.kind === "wydatek" ? "−" : "+";
  const parts = input.categoryName === "" ? [] : [input.categoryName];
  if (input.refund !== undefined) {
    const month = `${input.refund.year}-${String(input.refund.month).padStart(2, "0")}`;
    parts.push(`zwrot +${shortMagnitude(input.refund.amountMinor)} zł ${inMonth(month)} ${input.refund.year}`);
  } else if (input.realisedMinor !== null) {
    parts.push(`${sign}${shortMagnitude(input.realisedMinor)} z ${sign}${shortMagnitude(input.plannedMinor)} zł`);
  } else if (input.payments.length === 1) {
    const month = `${input.planYear}-${String(input.payments[0]!.month).padStart(2, "0")}`;
    parts.push(`${sign}${shortMagnitude(input.plannedMinor)} zł ${inMonth(month)}`);
  } else {
    parts.push(`${sign}${shortMagnitude(input.plannedMinor)} zł`);
  }
  return parts.join(" · ");
}

/** The status badge's words (frame B7 „Status …”). */
export const STATUS_LABEL: Readonly<Record<ItemStatus, string>> = {
  zrealizowana: "zrealizowana",
  zalegla: "zaległa",
  w_trakcie: "w trakcie",
  planowana: "planowana",
};
