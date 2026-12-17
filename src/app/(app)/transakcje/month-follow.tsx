"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useNavigationActions, useNavigationState } from "@/components/navigation-provider";
import { addressWithMonth, JUMP_PARAM, jumpOf } from "@/lib/transakcje/stream-ui";

// The month the stream shows on screen (transaction list spec §4.2, AC3, AC36), shared by the list,
// which sees which month's header last passed under the top of the viewport, and the switcher, which
// names it. It is an external store and not React state of a parent: following the scroll must never
// re-render the list, and a parent holding the month would.
//
// The address follows the store. When the month changes, `miesiac` is rewritten with
// `history.replaceState` — no history entry — so a reload, the tab bar (which hands `miesiac` to
// Miesiąc) and the filters screen get the month on screen. Next syncs `replaceState` into its router
// (`useSearchParams` sees it, and a later `refresh()` fetches the rewritten address), so `miesiac`
// is not part of the list's identity here: the page keys the list and the provider on the address
// without it. `null` is passed as the history state on purpose: Next copies its own into it.
//
// In Next 16.4 this still restores the router without fetching the page. The month-bearing tab
// links also change, though, and Next now caches their prefetched metadata per search query, even
// without a loading boundary. Each uncached month would therefore send a metadata-only RSC request.
// TabBar disables prefetch for those two links while on Transakcje (#139); the address still uses
// Next's patched `replaceState`, so `useSearchParams` and `refresh()` keep seeing the followed month.
//
// Never while a navigation is in flight (#118). Next's patched `replaceState` dispatches a router
// action of its own (`ACTION_RESTORE`) with the URL written here and the tree of the entry on screen —
// the old one, because the navigation has not committed. A navigation still in the router's queue is
// discarded by it; one already handed to React is overridden by it, the later state. Either way the
// address the navigation was going to (a search typed, the filters applied on return) is lost, and the
// old address comes back with another `miesiac`. So the follow waits (`inFlight()`, which is true from
// the call that starts the navigation, before it renders) and writes the month on screen once the
// navigation has settled.
//
// Used in the stream only. In one-month mode the address names what is listed, nothing follows, and
// there is no provider: `useMonthFollow()` is then `null`.

interface MonthStore {
  get: () => string;
  set: (month: string) => void;
  subscribe: (listener: () => void) => () => void;
}

function createStore(initial: string): MonthStore {
  let month = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => month,
    set: (next) => {
      if (next === month) return;
      month = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

const StoreContext = createContext<MonthStore | null>(null);

// A tap on ‹ or › is a navigation the list that is replaced cannot tell from a reload: both come
// with the same address. The new list must tell them apart — after a jump it puts the opening day at
// the top of the screen whatever the window was scrolled to, after a load it leaves the window to
// the browser — so the tap leaves a mark here, in the browser's memory and not in the address, and
// the next list to mount takes it. A mark nobody took (the navigation failed) goes stale.
const JUMP_MARK_MS = 10_000;
let jumpMarkedAt = 0;

/** The switcher: a jump to another month is on its way. */
export function noteJump(): void {
  jumpMarkedAt = Date.now();
}

/** The list, as it mounts: whether it is the one a jump asked for. Taken once. */
export function takeJump(): boolean {
  const fresh = jumpMarkedAt !== 0 && Date.now() - jumpMarkedAt < JUMP_MARK_MS;
  jumpMarkedAt = 0;
  return fresh;
}

/** Makes the store; `month` is what is shown until the list says otherwise (the address's month), and
 * `currentMonth` what an address with no `miesiac` names. Keyed by the page on the jump counter, so
 * a jump starts the store afresh from the month it opened. */
export function MonthFollowProvider({
  month,
  currentMonth,
  jump,
  children,
}: {
  month: string;
  currentMonth: string;
  /** The jump counter this provider was started for. */
  jump: number;
  children: ReactNode;
}) {
  const [store] = useState(() => createStore(month));
  const navigation = useNavigationActions();

  // Writes the month on screen into the address. Not while a navigation is in flight (above), and not
  // while the address says another jump: a tap on ‹ or › has pushed a new address and this screen is
  // only waiting to be replaced; writing its month into that address would undo the jump.
  const write = useCallback(() => {
    if (navigation !== null && navigation.inFlight()) return;
    if (jumpOf(new URLSearchParams(window.location.search).get(JUMP_PARAM)) !== jump) return;
    const search = addressWithMonth(window.location.search, store.get(), currentMonth);
    if (search !== null) window.history.replaceState(null, "", `${window.location.pathname}${search}`);
  }, [store, currentMonth, jump, navigation]);

  useEffect(() => store.subscribe(write), [store, write]);

  // Next scrolls the window to the top when a render of the page arrives whose segment key — the
  // search parameters it was rendered for — is not the one the router holds, if the top of the page
  // is out of the viewport (`ScrollAndFocusHandler`). `replaceState` does not update that key (Next
  // copies its old internals into the entry), so after the first rewrite of `miesiac` every refresh
  // — a pick, a comment, a cash change — would throw the member to the top of the list, and the list
  // with it. This effect runs in the same commit as that handler but before it (a descendant's layout
  // effects precede an ancestor's), so it notes where the window is, and a microtask — after the whole
  // commit, before the browser paints — puts it back if something has moved it to the top. Nothing
  // else scrolls to the top in a commit of this provider: it is not re-rendered by a sheet opening.
  useLayoutEffect(() => {
    const y = window.scrollY;
    if (y === 0) return;
    queueMicrotask(() => {
      if (window.scrollY === 0) window.scrollTo(0, y);
    });
  });

  // After every render of the page too, and the first one: a server render that was on its way while
  // the list scrolled may have put the address it was asked for back, and the list that mounted
  // before this effect subscribed has already named its month.
  useEffect(() => {
    write();
  });

  return (
    <StoreContext.Provider value={store}>
      {children}
      <WriteWhenSettled write={write} />
    </StoreContext.Provider>
  );
}

// And once more when a navigation settles: one that did not re-render the page (superseded, failed)
// leaves no render behind it to write the month the follow held back. A child of its own, so that the
// provider — and the scroll guard above — is re-rendered by nothing new; after the page, so that on a
// mount its effect runs after the page's (`ApplyPending` reads the address before anything rewrites
// it, as it did when only the provider's effect wrote).
function WriteWhenSettled({ write }: { write: () => void }) {
  const { busy } = useNavigationState();
  useEffect(() => {
    if (!busy) write();
  }, [busy, write]);
  return null;
}

/** What the list tells the store; `null` where nothing follows the scroll (one-month mode). */
export function useMonthFollow(): { publish: (month: string) => void } | null {
  const store = useContext(StoreContext);
  const [follow] = useState(() => (store === null ? null : { publish: (month: string) => store.set(month) }));
  return store === null ? null : follow;
}

/** The month on screen, for the switcher. */
export function useFollowedMonth(): string {
  const store = useContext(StoreContext);
  if (store === null) throw new Error("useFollowedMonth: no MonthFollowProvider above");
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
