// Back to the same place (package 1 task 1d, #117): a member who opens a row's details — or Podziel, or
// the cash screen — from a list and comes back finds the list as it was, scrolled where it was. Owner's
// note: „zescrollowałem do połowy miesiąca… po cofnięciu wróciłem na górę strony".
//
// Next does not keep a page that is navigated away from (no `cacheComponents` here; the client cache of
// screens is #116): the list or Home that comes back is a new mount, with the server's opening page and
// the window wherever the router left it. So the screen keeps its place here, in the browser's memory,
// and the screen that mounts on the way back takes it.
//
// TWO HALVES, BOTH EXPLICIT.
//   - Leaving: a row's tap that opens a screen which comes back by `wroc` (`rememberPlace(here)`) notes
//     the place of the screen at `here`: the topmost rows on screen and where they are in the viewport,
//     the window's scroll, and what the screen registered as its own (`keepPlaceData`: the rows the
//     list holds, Home's expanded section). Measured at the tap, while the screen is still on screen.
//   - Coming back: the screens that go back to `wroc` — the details' „‹", the cash screen's „‹" and its
//     save — say so (`noteReturn(href)`), and so does the browser's Back or Forward (and the iOS edge
//     swipe, the same `popstate`), noted here for the address it lands on.
// A screen that mounts takes the place only when both meet: a return is marked, not too long ago, for
// the address a place was noted for. Anything else is a fresh visit and starts as before — a tab's tap
// (which forgets a mark not taken yet, `forgetReturn`), a typed address or a reload (this memory is
// gone), a new search or filter and ‹/› (another address, no return marked).
//
// The screen applies the place before the browser paints (`restorePlace`): it scrolls the window so
// that the first noted row that is still there is where it was in the viewport — rows above it may have
// changed — and does it again in a microtask, after the whole commit, because Next's
// `ScrollAndFocusHandler` (an ancestor, so its `componentDidMount` runs after the screen's layout
// effects) scrolls the window to the top on a push whose page starts out of view
// (node_modules/next/dist/client/components/layout-router.js, `InnerScrollAndFocusHandlerOld`). A
// traversal does not scroll there (`restore-reducer.js`: no scroll ref); the browser's own restoration
// has already acted on the screen being left.
//
// Browser-only state; the server never calls any of this (a tap, an effect, a `popstate`).

/** Marks a row's element with its transaction id: the anchors are found by it. */
export const ROW_ATTRIBUTE = "data-row-id";

/** A row on screen when the place was noted, and the top of its box in the viewport. */
export interface PlaceAnchor {
  id: string;
  top: number;
}

/** Where a screen was when it was left for a screen that comes back to it. */
export interface Place {
  /** The screen's address (path and search) at the tap, the same text the tap put in `wroc`. */
  href: string;
  /** The topmost rows that were at least partly on screen, first to last. */
  anchors: readonly PlaceAnchor[];
  /** The window's scroll then, for when none of the anchors is there any more. */
  scrollY: number;
  /** What the screen registered (`keepPlaceData`); `undefined` if it registered nothing. */
  data: unknown;
}

/** How many rows are noted: the first that is still there on the way back is the one placed. */
const ANCHORS = 3;

/** How many places are kept, newest last; an older one is dropped. One per address. */
const PLACES_KEPT = 8;

/** How long a return mark waits for its screen: the server's render of it on a slow connection. A
 * mark nobody took (the navigation failed) goes stale. */
const RETURN_MARK_MS = 30_000;

const places = new Map<string, Place>();
let describe: { read: () => unknown } | null = null;
let returning: { href: string; at: number } | null = null;

/** The screen on display registers what it holds beyond its scroll; the returned function unregisters
 * it (only if it is still the one registered). */
export function keepPlaceData(read: () => unknown): () => void {
  const entry = { read };
  describe = entry;
  return () => {
    if (describe === entry) describe = null;
  };
}

/** A tap leaves the screen at `href` for one that will come back to it: note where it is. */
export function rememberPlace(href: string): void {
  if (typeof window === "undefined") return;
  const place: Place = {
    href,
    anchors: anchorsOnScreen(),
    scrollY: window.scrollY,
    data: describe?.read(),
  };
  places.delete(href);
  places.set(href, place);
  while (places.size > PLACES_KEPT) {
    const oldest = places.keys().next().value;
    if (oldest === undefined) break;
    places.delete(oldest);
  }
}

/** The navigation that starts now goes back to `href` (a „‹", a save, the browser's Back). */
export function noteReturn(href: string): void {
  returning = { href, at: Date.now() };
}

/** A fresh visit starts now (a tab's tap): a return not taken yet is over. */
export function forgetReturn(): void {
  returning = null;
}

/** The place a screen mounting now comes back to, if the navigation is a return to an address with a
 * place, and `accept` says the place is the screen's own; otherwise `null`. Reads only: it may be
 * called during render, any number of times. */
export function returningPlace(accept: (place: Place) => boolean): Place | null {
  if (returning === null || Date.now() - returning.at > RETURN_MARK_MS) return null;
  const place = places.get(returning.href);
  return place !== undefined && accept(place) ? place : null;
}

/** A screen that takes returns has mounted: the mark, whether it was this screen's or not, is spent. */
export function takeReturn(): void {
  returning = null;
}

/** Puts the window back at `place`, now and once more after the commit (above). Call it from a layout
 * effect of the screen that mounted, after its rows are in the document. */
export function restorePlace(place: Place): void {
  scrollTo(place);
  queueMicrotask(() => scrollTo(place));
}

/** Whether `href` is the address of Home. */
export function isHomeAddress(href: string): boolean {
  return href === "/" || href.startsWith("/?");
}

function scrollTo(place: Place): void {
  for (const anchor of place.anchors) {
    const element = rowElement(anchor.id);
    if (element === null) continue;
    const box = element.getBoundingClientRect();
    // Not drawn (a page hidden behind a full-screen sheet): not a place to measure from.
    if (box.height === 0) continue;
    const delta = box.top - anchor.top;
    if (delta !== 0) window.scrollBy({ top: delta, left: 0, behavior: "instant" });
    return;
  }
  if (window.scrollY !== place.scrollY) window.scrollTo({ top: place.scrollY, left: 0, behavior: "instant" });
}

function rowElement(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[${ROW_ATTRIBUTE}="${CSS.escape(id)}"]`);
}

/** The topmost rows that are drawn and at least partly on screen, in document order. */
function anchorsOnScreen(): PlaceAnchor[] {
  const noted: PlaceAnchor[] = [];
  for (const element of document.querySelectorAll<HTMLElement>(`[${ROW_ATTRIBUTE}]`)) {
    const box = element.getBoundingClientRect();
    if (box.height === 0 || box.bottom <= 0) continue;
    const id = element.getAttribute(ROW_ATTRIBUTE);
    if (id === null) continue;
    noted.push({ id, top: box.top });
    if (noted.length >= ANCHORS) break;
  }
  return noted;
}

// The browser's Back and Forward, and the iOS edge swipe: a traversal to the entry it lands on. Next's
// own `popstate` listener renders that entry in a transition, so the screen mounts after this has run.
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    noteReturn(`${window.location.pathname}${window.location.search}`);
  });
}
