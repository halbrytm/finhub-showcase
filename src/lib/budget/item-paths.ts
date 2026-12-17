import { isMonthKey } from "@shared/calendar.ts";
import { MONTH_PARAM } from "@/lib/selected-month";
import { BUDGET_PATH } from "./entry";

// Where an item's screens live (task E2, frames B3 `wHHcY`, B4 `q1M15k`): under the budget month, so
// that Miesiąc's tab stays the active one and its month goes along in the address (`?miesiac=`), as on
// every month screen. The item screen's „‹ Budżet” goes back to that month.

/** `/miesiac/budzet/pozycja`. */
export const ITEM_PATH = `${BUDGET_PATH}/pozycja`;

/** The parameters of „Nowa pozycja z tej transakcji” (frame B7 `ApIBn`): the piece, as the pin
 * picker's own address names it (`czesc` for an extra part of a split transaction). */
export const TRANSACTION_PARAM = "transakcja";
export const PART_PARAM = "czesc";

function monthQuery(month: string | null): string {
  return isMonthKey(month) ? `?${MONTH_PARAM}=${month}` : "";
}

/** The budget month an item's screens go back to; the current month without one. */
export function budgetMonthHref(month: string | null): string {
  return `${BUDGET_PATH}${monthQuery(month)}`;
}

/** B3: one item's screen. */
export function itemHref(itemId: string, month: string | null): string {
  return `${ITEM_PATH}/${itemId}${monthQuery(month)}`;
}

/** B4 in edit mode. */
export function editItemHref(itemId: string, month: string | null): string {
  return `${ITEM_PATH}/${itemId}/edytuj${monthQuery(month)}`;
}

/** B4 for a new item of the plan of `month`'s year, opened from that month (frame B1 „+ Dodaj”). */
export function newItemHref(month: string): string {
  return `${ITEM_PATH}/nowa${monthQuery(month)}`;
}

/** B4 for a new item opened from the pin picker (frame B7): the piece is pinned when it is saved.
 * `wroc` is the details screen's own return address, carried on as the picker carries it. */
export function newItemFromPieceHref(transactionId: string, part: string | null, wroc: string | null): string {
  const query = new URLSearchParams({ [TRANSACTION_PARAM]: transactionId });
  if (part !== null) query.set(PART_PARAM, part);
  if (wroc !== null) query.set("wroc", wroc);
  return `${ITEM_PATH}/nowa?${query.toString()}`;
}
