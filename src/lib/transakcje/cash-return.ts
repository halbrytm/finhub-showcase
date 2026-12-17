import { MONTH_PARAM } from "@/lib/selected-month";

// Where the cash screen's „‹" and its saves go when it was opened on an existing entry (spec §4.3,
// amended 2026-10-05). The member comes back to where they came from: the screen that opened it
// puts its own address in `wroc`, and only an address of a screen that lists rows, or the details of
// a transaction, is honoured — anything else is not followed.

const LIST = /^\/(transakcje|miesiac)?(\?[^#\s]*)?$/;
const DETAILS = /^\/transakcje\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\?[^#\s]*)?$/i;

function listLabel(address: string): string {
  const screen = address.split("?")[0];
  return screen === "/" ? "Home" : screen === "/miesiac" ? "Miesiąc" : "Transakcje";
}

export interface CashReturn {
  backHref: string;
  backLabel: string;
  /** Where a deletion lands: a list, never the details of an entry that is gone. */
  deletedHref: string;
}

export function cashReturn(requested: string | undefined, month: string): CashReturn {
  const fallback = `/transakcje?${MONTH_PARAM}=${encodeURIComponent(month)}`;
  if (requested !== undefined && LIST.test(requested)) {
    return { backHref: requested, backLabel: listLabel(requested), deletedHref: requested };
  }
  if (requested !== undefined && DETAILS.test(requested)) {
    // The details screen carries the list it was opened from; a deleted entry has no details to
    // go back to, so the list it names is where the member lands.
    const inner = new URLSearchParams(requested.split("?")[1] ?? "").get("wroc");
    const deletedHref = inner !== null && LIST.test(inner) ? inner : fallback;
    return { backHref: requested, backLabel: "Transakcja", deletedHref };
  }
  return { backHref: fallback, backLabel: "Transakcje", deletedHref: fallback };
}
