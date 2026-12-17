// Where a transaction's details, and the screens opened from them (the pin picker, Połącz),
// go back to (audit F1, #184). The screen that opened the details puts its own address in `wroc`, and
// only an address of one of the screens that open them is honoured: Home, Transakcje, Miesiąc, the
// budget month (Budżet) and one budget item's screen (Pozycja), each with or without its query.
// Anything else — another origin, `//host`, a scheme, a path outside this list — is not followed, and
// the caller falls back to its own default. One list, so the screens cannot drift apart.

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const QUERY = "(\\?[^#\\s]*)?";

const LIST = new RegExp(`^/(transakcje|miesiac)?${QUERY}$`);
const BUDGET = new RegExp(`^/miesiac/budzet${QUERY}$`);
const ITEM = new RegExp(`^/miesiac/budzet/pozycja/${UUID}${QUERY}$`, "i");

export interface DetailsReturn {
  href: string;
  /** The word after „‹” on the details screen. */
  label: string;
}

/** The honoured return address with its label, or `null` when `requested` is absent or not on the list. */
export function detailsReturn(requested: string | undefined): DetailsReturn | null {
  if (requested === undefined) return null;
  if (ITEM.test(requested)) return { href: requested, label: "Pozycja" };
  if (BUDGET.test(requested)) return { href: requested, label: "Budżet" };
  if (LIST.test(requested)) {
    const screen = requested.split("?")[0];
    return { href: requested, label: screen === "/" ? "Home" : screen === "/miesiac" ? "Miesiąc" : "Transakcje" };
  }
  return null;
}

// `otworz`: the part whose panel the CZĘŚCI card opens when the details are drawn (CZĘŚCI spec §7). The pin
// picker opened from a part's panel comes back with it, so the member finds that part open again (AC18).
// Its value is a part's category id, or `reszta` for the remainder; anything else is not followed.

/** `otworz`'s value for the remainder, whose pin and comment are keyed `part` NULL. */
export const OPEN_REMAINDER = "reszta";

const PART = new RegExp(`^(?:${UUID}|${OPEN_REMAINDER})$`, "i");

/** The honoured `otworz` value (a category id or `reszta`), or `null` when absent or not one of those. */
export function detailsOpenPart(requested: string | null | undefined): string | null {
  return requested != null && PART.test(requested) ? requested : null;
}

/** The details address of `id` that opens `part`'s panel (`null` for none), coming back to `wroc` (`null` for none: the
 * details then fall back to the row's own month). */
export function detailsAddress(id: string, wroc: string | null, part: string | null): string {
  const open = detailsOpenPart(part);
  const query = [
    open === null ? "" : `otworz=${encodeURIComponent(open)}`,
    wroc === null ? "" : `wroc=${encodeURIComponent(wroc)}`,
  ].filter((entry) => entry !== "");
  return `/transakcje/${id}${query.length === 0 ? "" : `?${query.join("&")}`}`;
}
