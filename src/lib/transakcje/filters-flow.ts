import { paramsOf, parseListQuery, serialiseListQuery, type ListQuery } from "./query";
import { applyFromScreen } from "./filters-screen";
import { JUMP_PARAM } from "./stream-ui";

// How the pending address travels between the list and the filters screens (transaction list spec
// §4.5, AC12, AC37). The list's address is the whole state; the filters screen (`/transakcje/filtry`)
// and the category picker below it (`/transakcje/filtry/kategorie`) edit a copy of it, and every
// change rewrites the screen's own URL with `history.replaceState` (a reload keeps it). What a URL
// cannot do is reach the entry *behind* it in the history: when the member goes Back — the button, the
// browser's, the iOS edge swipe — the list is shown again from its own entry, and has to learn what
// was chosen. That is one small record in `sessionStorage` (per tab, gone with the tab):
//
//   from      the list's address when the filter button was tapped; `null` when the filters screen was
//             opened without a list behind it (a typed address). The list applies the pending address
//             only if this is the address it is showing.
//   pending   the address the screens last wrote.
//   child     the filters screen opened the category picker, so a filters screen is behind it.
//   returning the picker handed its selection back with a `history.back()`; the filters screen that
//             is shown again adopts `pending` (its own URL is the old one).
//   entered   the filters screen has mounted. The list consumes the record only after that, so a
//             re-render of the list between the tap and the navigation cannot eat it.
//   entry     the history entry the filters screen was made for: an id the screen writes into
//             `history.state` (`currentEntry`), which a reload and a Back keep and a typed address
//             does not have. The record is continued by that entry and by no other, whatever the
//             address says; `null` until the screen arrives from the button.
//   pickerEntry  the same for the category picker.
//
// Every change on either screen is in `pending` at once, so nothing is needed when the member leaves
// the picker by the browser's Back or the iOS swipe: the filters screen that is shown again, at its
// own older URL, sees that the record is its own and adopts `pending`.
//
// The functions below are pure (the record in, the record out); the three at the bottom touch the
// storage and nothing else. A browser that refuses the storage (private mode) loses the hand-over
// but nothing else: the screens still work and the list shows what it showed.

export interface FlowRecord {
  from: string | null;
  pending: string;
  child: boolean;
  returning: boolean;
  entered: boolean;
  entry: string | null;
  pickerEntry: string | null;
}

/** An address's search part in one spelling: `?a=b%20c` and `a=b+c` compare equal. */
export function normaliseSearch(search: string): string {
  return new URLSearchParams(search).toString();
}

/** The filter button was tapped on the list at `listSearch`, going to `filtersSearch`. */
export function openFilters(listSearch: string, filtersSearch: string): FlowRecord {
  return {
    from: normaliseSearch(listSearch),
    pending: normaliseSearch(filtersSearch),
    child: false,
    returning: false,
    entered: false,
    entry: null,
    pickerEntry: null,
  };
}

/** A record of nothing: the screen was reached by its address alone. */
function fresh(pending: string, entry: string | null, pickerEntry: string | null): FlowRecord {
  return { from: null, pending, child: false, returning: false, entered: true, entry, pickerEntry };
}

/**
 * The filters screen has mounted on `url` (its search part), in the history entry `entry`
 * (`currentEntry`). The record is continued only by its own entry:
 *  - the entry the record was made for (a reload, or the picker's Back or „Gotowe" — the URL of this
 *    entry may be older than `pending`, which is then adopted);
 *  - the first arrival from the button (the record names no entry yet and `pending` is the address
 *    the button opened);
 * anything else — a typed address, a record left by an earlier visit, a stale hand-back — is a fresh
 * screen from its own URL, with no list behind it.
 *
 * Without `entry` (a caller that has no history to ask) the old reading by address applies: a
 * hand-back adopts `pending`, an address equal to `pending` continues.
 */
export function enterFilters(
  record: FlowRecord | null,
  url: string,
  entry?: string,
): { record: FlowRecord; pending: string; hasList: boolean } {
  const own = normaliseSearch(url);
  if (entry !== undefined) {
    if (record !== null && record.entry === entry) {
      return {
        record: { ...record, returning: false, child: false, entered: true },
        pending: record.pending,
        hasList: record.from !== null,
      };
    }
    if (record !== null && record.entry === null && !record.entered && record.pending === own) {
      return {
        record: { ...record, child: false, entered: true, entry },
        pending: own,
        hasList: record.from !== null,
      };
    }
    return { record: fresh(own, entry, null), pending: own, hasList: false };
  }
  if (record !== null && record.returning) {
    return {
      record: { ...record, returning: false, child: false, entered: true },
      pending: record.pending,
      hasList: record.from !== null,
    };
  }
  if (record !== null && record.pending === own) {
    return { record: { ...record, child: false, entered: true }, pending: own, hasList: record.from !== null };
  }
  return { record: fresh(own, null, null), pending: own, hasList: false };
}

/**
 * The category picker has mounted on `url`, in the history entry `entry`. A filters screen is behind
 * it only if that screen opened this picker (`child`) at this address, and the picker is the entry it
 * opened (or the first arrival); otherwise Back and „Gotowe" have to go to the filters screen by
 * navigating there. Without `entry`, the old reading by address.
 */
export function enterPicker(
  record: FlowRecord | null,
  url: string,
  entry?: string,
): { record: FlowRecord; hasFilters: boolean } {
  const own = normaliseSearch(url);
  if (entry !== undefined) {
    if (record !== null && record.child && record.pending === own && (record.pickerEntry === null || record.pickerEntry === entry)) {
      return { record: { ...record, pickerEntry: entry }, hasFilters: true };
    }
    return { record: fresh(own, null, entry), hasFilters: false };
  }
  if (record !== null && record.pending === own) {
    return { record, hasFilters: record.child };
  }
  return { record: fresh(own, null, null), hasFilters: false };
}

/** The filters screen opens the picker: the record keeps the pending address and notes a parent. */
export function openPicker(record: FlowRecord, pending: string): FlowRecord {
  return { ...record, pending: normaliseSearch(pending), child: true, returning: false, pickerEntry: null };
}

/** The screen changed the pending address. */
export function withPending(record: FlowRecord, pending: string): FlowRecord {
  return { ...record, pending: normaliseSearch(pending), returning: false };
}

/** The picker goes back to the filters screen behind it, handing the selection over. */
export function handBack(record: FlowRecord): FlowRecord {
  return { ...record, child: false, returning: true };
}

/** Whether the record was made from the list that is showing `listSearch` and the member is back on
 * it (not still inside the screens): the list consumes such a record, whatever it then does with it. */
export function belongsToList(record: FlowRecord | null, listSearch: string): record is FlowRecord {
  return (
    record !== null &&
    record.from !== null &&
    record.entered &&
    !record.child &&
    !record.returning &&
    record.from === normaliseSearch(listSearch)
  );
}

/**
 * What the list does when it is shown (spec §4.5): `null` to do nothing, or the search to
 * `router.replace` to. Nothing unless the record was made from this very address and the member is
 * not still inside the screens (`child`/`returning`). The pending address passes through
 * `applyFromScreen` (§4.3: no filter left, `zakres` dropped), then carries the list's own jump
 * counter; an address equal to the one shown is not navigated to.
 */
export function listApplies(
  record: FlowRecord | null,
  listSearch: string,
  now: Date,
  isClosed: (month: string) => boolean,
): string | null {
  if (!belongsToList(record, listSearch)) return null;
  const pending = parseListQuery(paramsOf(new URLSearchParams(record.pending)), now);
  const applied = applyFromScreen(pending, isClosed(pending.month));
  const jump = new URLSearchParams(listSearch).get(JUMP_PARAM);
  const text = screenSearch(applied, jump);
  // The same list in another spelling (parameter order, an ignored parameter) is not navigated to.
  const current = parseListQuery(paramsOf(new URLSearchParams(listSearch)), now);
  return text === screenSearch(current, jump) ? null : text;
}

/** The address of a query: its parameters, and the list's jump counter if it had one. */
export function screenSearch(query: ListQuery, jump: string | null): string {
  const search = serialiseListQuery(query);
  if (jump !== null) search.set(JUMP_PARAM, jump);
  return search.toString();
}

// --- the storage -------------------------------------------------------------------------------

const KEY = "finhub:filters-flow";

export function readFlow(): FlowRecord | null {
  try {
    const text = window.sessionStorage.getItem(KEY);
    if (text === null) return null;
    const value = JSON.parse(text) as Partial<FlowRecord>;
    if (typeof value.pending !== "string") return null;
    return {
      from: typeof value.from === "string" ? value.from : null,
      pending: value.pending,
      child: value.child === true,
      returning: value.returning === true,
      entered: value.entered === true,
      entry: typeof value.entry === "string" ? value.entry : null,
      pickerEntry: typeof value.pickerEntry === "string" ? value.pickerEntry : null,
    };
  } catch {
    return null;
  }
}

export function writeFlow(record: FlowRecord | null): void {
  try {
    if (record === null) window.sessionStorage.removeItem(KEY);
    else window.sessionStorage.setItem(KEY, JSON.stringify(record));
  } catch {
    // Storage refused: the hand-over is lost, nothing else.
  }
}

// --- the history entry --------------------------------------------------------------------------

const ENTRY_KEY = "finhubEntry";

/** The id of the history entry the page is in; one is written into `history.state` if it has none.
 * A reload and Back keep an entry's state, a typed address starts an entry without one. */
export function currentEntry(): string {
  const state = window.history.state as Record<string, unknown> | null;
  const held = state?.[ENTRY_KEY];
  if (typeof held === "string") return held;
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  // Next's own entries carry its internals and must keep them: its `replaceState` copies them.
  window.history.replaceState({ ...(state ?? {}), [ENTRY_KEY]: id }, "");
  return id;
}

/** `history.replaceState` to `url` that keeps the entry's id (the router's own state is copied by
 * Next's patched `replaceState`, which also tells `useSearchParams`). */
export function replaceUrl(url: string): void {
  const state = window.history.state as Record<string, unknown> | null;
  const held = state?.[ENTRY_KEY];
  window.history.replaceState(typeof held === "string" ? { [ENTRY_KEY]: held } : null, "", url);
}
