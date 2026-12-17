import type { ColorGroup } from "@/components/category-drawer/colours";
import type { PickerItem } from "@/lib/budget/pin-outcome";

// What the CZĘŚCI editor is handed (CZĘŚCI spec 2026-11-09 §4.2). Types only, nothing that reads a session: the
// editor is a client component and imports this, and `czesci.ts`, which runs on the server, must not be pulled
// into the browser with it.

/** A category as the editor knows it: every one, retired and own-transfer ones too, because a part keeps its
 * category and its badge needs the name. The category screen offers only the eligible ones. */
export interface EditorCategory {
  id: string;
  name: string;
  colorGroup: ColorGroup;
  active: boolean;
  isOwnTransfer: boolean;
  /** `categories.counts_in_totals`: `false` for a category whose rows count in no total („Wypłata gotówki”). */
  countsInTotals: boolean;
}

/**
 * What the editor needs to offer each piece a place in the budget (spec §4.2, §7): the transaction's year and its plan,
 * the plan's side of every category, and the items a pin can go to. Display only — the database's guard decides.
 */
export interface EditorBudget {
  /** The transaction's calendar year (`transaction_date_resolved`). */
  year: number;
  hasPlan: boolean;
  /** The transaction is outside every total: excluded by hand, or one side of a pair. */
  outsideTotals: boolean;
  /** The year's plan: the side of each category it names. Empty without a plan. */
  sides: Record<string, string>;
  /** `loadPickerItems` for the year: what the pin picker offers (suggestions included, they are not pinnable). */
  items: PickerItem[];
}

export interface CzesciEditorData {
  categories: EditorCategory[];
  /** The whole ranking of Najczęstsze, most used first (ids of active, non-own-transfer categories), not only the
   * eight: the editor drops the categories the split already uses and keeps eight tiles. */
  frequent: string[];
  budget: EditorBudget;
}

/** What a save answers to the editor. `bookedId` only when the save was refused because the pending hold was booked
 * meanwhile (spec §8): the booked row it was paired with, which the editor offers to open. */
export type SplitOutcome = { ok: true } | { ok: false; error: string; bookedId?: string };

/** SP008 reaching a save the editor allowed: the transaction's amount changed under an open editor (spec §8, AC35). */
export const AMOUNT_CHANGED = "Kwota transakcji się zmieniła — otwórz podział jeszcze raz";

/** SP002 reaching a save on a pending hold that a sync booked while the editor was open (spec §8, AC36): the hold is
 * now `paired` and hidden; the split belongs on the booked row. */
export const HOLD_BOOKED = "Ta transakcja została właśnie zaksięgowana — podziel ją jeszcze raz.";

/** The button under {@link HOLD_BOOKED}: the booked row's details. */
export const OPEN_BOOKED = "Otwórz zaksięgowaną";
