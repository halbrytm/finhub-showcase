"use client";

import { currentScreen, trackAction, useUsageError } from "@/lib/usage/actions";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { dayLabel, monthLabel } from "@shared/calendar.ts";
import { groupByDay } from "@shared/transactions/keyset.ts";
import { useListSync } from "@/components/category-drawer/provider";
import { useNavigate } from "@/components/navigation-provider";
import { ClosedBanner } from "@/components/month-lock/closed-banner";
import { Button } from "@/components/standard/button";
import { keepPlaceData, restorePlace, returningPlace, takeReturn, type Place } from "@/lib/place-memory";
import { takeTabRetap } from "@/lib/tab-retap";
import { heldOf, rangeOf, withNewer, withOlder, withRange, type HeldList } from "@/lib/transakcje/held";
import { followedMonth, jumpSearch, monthsOfDays } from "@/lib/transakcje/stream-ui";
import type { ListSort } from "@/lib/transakcje/query";
import type { PageView } from "@/lib/transakcje/view";
import { EmptyState } from "./empty-state";
import { noteJump, takeJump, useMonthFollow } from "./month-follow";
import { followOffsetPx } from "./pinned-bar";
import { TransactionRow } from "./transaction-row";

// The chronological list, in keyset pages of 50 (docs/decisions/2026-09-29-transaction-list-loads-
// by-keyset-pages-of-50.md, AC17), loaded in both directions (transaction list spec §4.2, task 3b).
// The server renders the first page; this component asks for the others.
//
// It asks `GET /transakcje/wiersze?<the view's parameters>&po=<cursor>` for older rows, where the
// cursor is the last row it holds, and `…&przed=<cursor>` for newer ones, where it is the first. The
// server reads from the cursor on, applies the same search and filters, and returns the rows strictly
// beyond it, so a row that a sync inserts meanwhile changes nothing about what comes next, and the
// same page cannot be returned twice.
//
// A route handler and not a Server Action, on purpose. Next runs Server Actions one at a time
// through a single queue, and category picks and their undo go through actions: a page of rows that
// scrolling asks for must never wait behind a pick, nor a pick behind a page. A page is also a
// read, and a GET is what a read is.
//
// NO JUMP. Rows put above the ones on screen would push them down. iOS Safari does not anchor the
// scroll position to what is on screen (`overflow-anchor`), and a browser that does (Chrome) must
// not do it a second time on top of this, so the list switches the browser's anchoring off and does
// it itself: before any change that can move what is on screen it notes where the topmost visible
// rows are (`keepInPlace`), and after React has put the change in the DOM, before the browser paints,
// it scrolls the window by exactly as far as one of those rows moved (`useLayoutEffect`). Nothing
// else ever scrolls the list: a page appended below, a pick, a toast move no row, and the delta is 0.
//
// FRESH STATE. The list keeps its rows in client state, so the server's `refresh()` (after a pick,
// an undo, a cash change; and the other member's changes, seen on the next one) reaches them only as
// new props. Each such render is the signal to re-read the whole range the list holds
// (`kursor-od`…`kursor-do`) and replace its rows, their state and their day nets with the answer
// (`withRange`), so a row of any month shows what the database holds. The provider draws a row with
// the member's own pick until a re-read that started after it has arrived (`ListSync`).
//
// MONTHS (task 4, spec §4.2, §4.9). Each month the list holds starts with a header — the month's
// name in capitals — and, when the month is closed, the closed banner under it; a month split
// across pages is one group, so it has one header. In the stream the list also tells the switcher
// which month is on screen (`MonthFollow`): once the member scrolls, or the opened month has no header,
// after every commit and scroll it
// finds the last header that has reached the top of the viewport and publishes its month. That is a store outside
// React, so it never re-renders this list. In one-month mode nothing follows: the header names the
// month the address names.
//
// BACK TO THE SAME PLACE (#117, `place-memory.ts`). A row's tap that opens the details, Podziel or the
// cash screen notes where the list is, and the list registers what it holds (`keepPlaceData`): the run
// of rows, so that the rows paged in are there again. A list that mounts on the way back — „‹", a save,
// the browser's Back — at the address that was noted, with the same identity, starts from that run
// instead of the server's opening page, puts the window back where it was before the first paint, and
// re-reads the run at once like after any render (§4.1): what changed meanwhile shows. A fresh visit
// (a tab, a typed address, another search or filter, ‹/›) starts from the opening page as before.
//
// THE TAB TAPPED AGAIN (#142, `tab-retap.ts`). In the stream, a list that holds the newest rows leaves
// the tap to the tab bar, which scrolls to the top: those rows are the current month's. A list that
// does not — opened at an older month, newer rows not loaded — takes the tap and jumps to the current
// month, as › does: a new list with the same search and filters, its opening day at the top.

/** What the list keeps with its place: the run it held, for the address `query` names. */
interface ListPlace {
  kind: "transakcje";
  query: string;
  held: HeldList;
}

function isListPlace(data: unknown): data is ListPlace {
  return typeof data === "object" && data !== null && (data as { kind?: unknown }).kind === "transakcje";
}

/** The place this list comes back to, or `null` when it is not coming back. */
function listPlaceOf(query: string): (Place & { data: ListPlace }) | null {
  const place = returningPlace(
    (candidate) =>
      candidate.href.split("?")[0] === "/transakcje" && isListPlace(candidate.data) && candidate.data.query === query,
  );
  return place === null ? null : (place as Place & { data: ListPlace });
}

// The next page is asked for when the row this many from the end (or from the top) comes into view,
// so it is usually there before it is needed (decision 2026-09-29).
//
// That row is watched together with an empty marker after the last row (and one before the first).
// An observer reports a change, and a jump straight to an end (End on a keyboard, `scrollTo`, a long
// fling) can carry the viewport past the row 15 from it without it ever having been on screen: no
// change, no report, and the list would stop. The marker catches that case.
const ASK_AHEAD = 15;

/** Where a row was on screen before a change. */
interface Anchor {
  id: string;
  top: number;
}

/** How many of the topmost visible rows are noted: the first one that survives the change is the one
 * the window is scrolled by. */
const ANCHORS = 3;

/** The row elements by id, for the anchors and the observers. One ref callback per id, kept, so React
 * does not detach and attach every row on each render. */
function makeRowElements() {
  const elements = new Map<string, HTMLLIElement>();
  const setters = new Map<string, Ref<HTMLLIElement>>();
  return {
    element: (id: string): HTMLLIElement | undefined => elements.get(id),
    ref: (id: string): Ref<HTMLLIElement> => {
      let setter = setters.get(id);
      if (setter === undefined) {
        setter = (element: HTMLLIElement | null) => {
          if (element === null) elements.delete(id);
          else elements.set(id, element);
        };
        setters.set(id, setter);
      }
      return setter;
    },
  };
}

export function TransactionList({
  initial,
  query,
  month,
  closures,
  emptyMessage,
  searching = false,
  narrowed = false,
  byAmount = false,
  sort = "chronologicznie",
  monthSums = {},
  currentMonth,
}: {
  /** The first page, rendered by the server. A later render of the page gives a new object: that is
   * the signal that the server's state of the rows may have changed. */
  initial: PageView;
  /** The view's parameters, serialised: month, search and filters, without a cursor. */
  query: string;
  /** The month the address names: the one month's header, when the list is empty in one-month mode. */
  month: string;
  /** The words of the closed banner of each closed month (`YYYY-MM` → „Miesiąc zamknięty 3.10 ·
   * Ewa"), whether or not the list holds rows of it. */
  closures: Readonly<Record<string, string>>;
  /** What to say when there is nothing to list, or `null` when there is. */
  emptyMessage: { title: string; hint: string | null } | null;
  /** A search is on (not a filter): the rows say where they stand in it for the usage events. It
   * changes nothing that is drawn (#231: a search is laid out as a filter is). */
  searching?: boolean;
  /** A search or a filter narrows the list (#231, frames L1, L5, L2): each month's header carries
   * its sum, `monthSums`. Day lines stay, as on the full list. */
  narrowed?: boolean;
  /** An amount sort (spec §4.6): no day lines — one day's rows are not adjacent — and each row
   * says its date (/pm-cpo, 2026-10-14, at the package 3 shots). */
  byAmount?: boolean;
  /** The list's sort, the order the held run is in: a re-read places its range by it. */
  sort?: ListSort;
  /** While narrowed, the sum of each month's results (`YYYY-MM` → „−1 486,20 zł"), the server's
   * figures as they are; a month without a match is absent. */
  monthSums?: Readonly<Record<string, string>>;
  /** The current month (Warsaw, the page's clock): where a re-tap of the tab takes the stream. */
  currentMonth: string;
}) {
  const sync = useListSync();
  const follow = useMonthFollow();
  const navigate = useNavigate();
  // Coming back to where the list was left (#117): decided once, as the list mounts.
  const [restored] = useState(() => listPlaceOf(query));
  const [held, setHeld] = useState<HeldList>(() => restored?.data.held ?? heldOf(initial));
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [failedOlder, setFailedOlder] = useState(false);
  const [loadingNewer, setLoadingNewer] = useState(false);
  const [failedNewer, setFailedNewer] = useState(false);
  useUsageError(failedOlder, "load");
  useUsageError(failedNewer, "load");
  // Bumped with every change that may move a row, so that a commit always follows the anchors noted.
  const [, setCommits] = useState(0);

  const heldRef = useRef(held);
  const alive = useRef(false);
  const inFlightOlder = useRef(false);
  const inFlightNewer = useRef(false);
  const rereading = useRef(false);
  const rereadAfterCommit = useRef(false);
  // How many server renders this list has seen. A page that was asked for before one and arrived
  // after it may carry state older than the render: it is re-read once it is held.
  const renders = useRef(0);
  const lastInitial = useRef(initial);
  const anchors = useRef<Anchor[] | null>(null);
  const rowElements = useMemo(() => makeRowElements(), []);
  const root = useRef<HTMLDivElement | null>(null);
  const topMarker = useRef<HTMLDivElement | null>(null);
  const endMarker = useRef<HTMLDivElement | null>(null);

  /** The topmost rows that are at least partly on screen, as they are now. */
  const noteAnchors = useCallback((): Anchor[] => {
    const noted: Anchor[] = [];
    for (const row of heldRef.current.rows) {
      const element = rowElements.element(row.id);
      if (element === undefined) continue;
      const box = element.getBoundingClientRect();
      if (box.bottom <= 0) continue;
      noted.push({ id: row.id, top: box.top });
      if (noted.length >= ANCHORS) break;
    }
    return noted;
  }, [rowElements]);

  /** Runs a change of state that may move rows, and has the window follow the row that stays. */
  const keepInPlace = useCallback(
    (change: () => void) => {
      anchors.current = noteAnchors();
      change();
      setCommits((count) => count + 1);
    },
    [noteAnchors],
  );

  // After every commit of the list: if a change noted where rows were, scroll by how far the first
  // of them that is still there has moved. A delta of 0 scrolls nothing. Runs before the browser
  // paints, so nothing is seen to move.
  useLayoutEffect(() => {
    heldRef.current = held;
    const noted = anchors.current;
    anchors.current = null;
    if (noted === null) return;
    for (const anchor of noted) {
      const element = rowElements.element(anchor.id);
      if (element === undefined) continue;
      const delta = element.getBoundingClientRect().top - anchor.top;
      if (delta !== 0) window.scrollBy({ top: delta, left: 0, behavior: "instant" });
      return;
    }
  });

  // The opening day at the top (spec §4.2: "the list opens with the last day of `miesiac` at the top";
  // a jump of ‹ or › is the same opening). When newer rows exist, the first of them is loaded at once
  // and put above, and the no-jump rule above keeps what was on screen where it was — which, with the
  // list starting below the page's header, would leave the tail of the newer month at the top of the
  // screen, and the month on screen would not be the one asked for. So, once, before the first paint,
  // the window is scrolled so that the first month's header is just under the pinned bar (`followOffsetPx`); the
  // rows put above afterwards then stay above the fold. Nothing lies above: the list starts where the
  // page does, and a load leaves the window to the browser. A jump does not: the window was wherever
  // the replaced list had been scrolled to, so it goes to the top of the page. An empty opening page
  // has no day to put at the top.
  //
  // Coming back (#117), the window goes to where it was instead, and the rows above it stay above it.
  const alignOpening = useRef(true);
  /** The opening month, while its alignment is to be repeated after `load` (below). */
  const realignMonth = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!alignOpening.current) return;
    alignOpening.current = false;
    const jumped = follow !== null && takeJump();
    takeReturn();
    if (restored !== null) {
      restorePlace(restored);
      return;
    }
    const heading = root.current?.querySelector("[data-month-header]");
    if (initial.previous !== null && heading !== null && heading !== undefined) {
      const delta = heading.getBoundingClientRect().top - followOffsetPx();
      if (delta !== 0) window.scrollBy({ top: delta, left: 0, behavior: "instant" });
      // Hydrated before the document finished loading: the browser's own scroll restoration has not run
      // yet and, for a reload, it runs after `load` and puts the window back (observed in WebKit: to the
      // top). The alignment is then repeated once, below.
      if (document.readyState !== "complete" && heading instanceof HTMLElement) {
        realignMonth.current = heading.dataset.monthHeader ?? null;
      }
    } else if (jumped) {
      window.scrollTo({ top: 0, left: 0, behavior: "instant" });
    }
    // Once, for the page this list started with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The opening alignment above, repeated once when it ran before the document had loaded. The browser
  // restores a reloaded page's scroll position after the `load` event, and that undoes the alignment (the
  // window ends at the top and the opening month sits a header's height below the pinned bar). So: on
  // `load`, then one animation frame — the scroll event of the restoration is delivered in the rendering
  // step ahead of the frame's callbacks — the opening month's header is put under the bar again. It is
  // looked up by its month, because rows may have been put above it by then. Nothing is done if the
  // member has acted meanwhile (wheel, touch, key, pointer): a list somebody already moved is not yanked
  // back. Scroll events do not count as the member's, the restoration emits them too.
  useEffect(() => {
    const month = realignMonth.current;
    if (month === null) return;
    let moved = false;
    let frame = 0;
    const acted = () => {
      moved = true;
    };
    const inputs = ["wheel", "touchstart", "touchmove", "keydown", "pointerdown", "mousedown"] as const;
    for (const type of inputs) window.addEventListener(type, acted, { passive: true, capture: true });
    const realign = () => {
      frame = window.requestAnimationFrame(() => {
        realignMonth.current = null;
        if (moved || root.current === null) return;
        const header = root.current.querySelector(`[data-month-header="${month}"]`);
        if (header === null) return;
        const delta = header.getBoundingClientRect().top - followOffsetPx();
        if (delta !== 0) window.scrollBy({ top: delta, left: 0, behavior: "instant" });
      });
    };
    if (document.readyState === "complete") realign();
    else window.addEventListener("load", realign, { once: true });
    return () => {
      for (const type of inputs) window.removeEventListener(type, acted, { capture: true });
      window.removeEventListener("load", realign);
      window.cancelAnimationFrame(frame);
    };
  }, []);

  // Once the member scrolls, the month on screen (AC3): the last header at the top of the viewport, else the
  // first one. Published to the switcher's store, which writes it to the address (AC36). After every
  // commit — after the compensation above, so a page put above is measured where the rows now are —
  // and on every scroll, once per frame.
  const publish = follow?.publish;
  const openedMonth = useRef(month);
  const memberScrolled = useRef(false);
  const measure = useCallback(() => {
    if (publish === undefined || root.current === null) return;
    // The page behind a full-screen sheet is not drawn (the category screen hides it and scrolls the
    // window to the top): every header would read as 0, which is not where the member is.
    if (root.current.getClientRects().length === 0) return;
    const headers = Array.from(root.current.querySelectorAll<HTMLElement>("[data-month-header]"), (element) => ({
      month: element.dataset.monthHeader!,
      top: element.getBoundingClientRect().top,
    }));
    // Before the member scrolls, keep the opened month only while its header is held. If search,
    // filters or a deletion leave no such header, publish the measured month: there is none to keep.
    // Remember the opening month across refreshes, even when following rewrites the address.
    if (!memberScrolled.current && headers.some((header) => header.month === openedMonth.current)) return;
    const named = followedMonth(headers, followOffsetPx());
    if (named !== null) publish(named);
  }, [publish]);

  useLayoutEffect(() => {
    measure();
  });

  useEffect(() => {
    if (publish === undefined) return;
    let frame = 0;
    let lastScrollY = window.scrollY;
    let inputY: number | null = null;
    let inputAt = 0;
    let touch: { x: number; y: number } | null = null;
    // A native scroll event does not identify its cause: opening alignment, #117 restoration and
    // prepend compensation emit it too. Require the member's vertical scrolling input followed by
    // an actual change of scrollY before following; input alone (e.g. at an edge) publishes nothing.
    // This gate belongs to this mounted list, so a reload or month jump starts closed again.
    const canScrollPage = (event: Event) =>
      root.current !== null &&
      root.current.getClientRects().length > 0 &&
      !(event.target instanceof Element && event.target.closest('dialog, [role="dialog"]'));
    const arm = () => {
      // WebKit can apply a wheel/touch scroll before delivering its input event, but delivers the
      // scroll event afterwards. Compare against the previous scroll event's position, not the
      // already moved window, or the member's first wheel tick would be mistaken for no movement.
      inputY = lastScrollY;
      inputAt = performance.now();
    };
    const onWheel = (event: WheelEvent) => {
      if (canScrollPage(event) && !event.defaultPrevented && !event.ctrlKey && event.deltaY !== 0) arm();
    };
    const onTouchStart = (event: TouchEvent) => {
      const point = event.touches.length === 1 ? event.touches[0] : undefined;
      touch = canScrollPage(event) && point !== undefined ? { x: point.clientX, y: point.clientY } : null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const point = event.touches.length === 1 ? event.touches[0] : undefined;
      if (touch === null || point === undefined || !canScrollPage(event) || event.defaultPrevented) return;
      if (Math.abs(point.clientY - touch.y) > Math.abs(point.clientX - touch.x)) arm();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!canScrollPage(event) || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof Element) {
        if (event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
        if (event.key === " " && event.target.closest('button, a, [role="button"]')) return;
      }
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) arm();
    };
    const scheduleMeasure = () => {
      if (frame !== 0) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    const onScroll = () => {
      // Do not leave a key/wheel at an edge armed for a later app scroll.
      if (inputY !== null && performance.now() - inputAt > 250) inputY = null;
      if (inputY !== null && window.scrollY !== inputY) {
        memberScrolled.current = true;
        inputY = null;
      }
      lastScrollY = window.scrollY;
      scheduleMeasure();
    };
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", scheduleMeasure);
    return () => {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", scheduleMeasure);
      if (frame !== 0) window.cancelAnimationFrame(frame);
    };
  }, [publish, measure]);

  // A re-tap of the tab (above): the stream jumps to the current month when it does not hold the newest
  // rows. One-month mode has no follow; the page decides there (`RetapToCurrentMonth`).
  useEffect(() => {
    if (follow === null) return;
    return takeTabRetap("/transakcje", () => {
      if (heldRef.current.previous === null) return false;
      noteJump();
      navigate.push(`/transakcje?${jumpSearch(query, currentMonth, window.location.search)}`, { scroll: false });
      return true;
    });
  }, [follow, navigate, query, currentMonth]);

  // The browser must not compensate on top of the list's own compensation. `overflow-anchor: none` on
  // the list takes its rows out of the browser's anchoring, and on the page's scroller (the root)
  // switches it off for that scroller while a list is on screen.
  useEffect(() => {
    alive.current = true;
    const root = document.documentElement;
    const before = root.style.overflowAnchor;
    root.style.overflowAnchor = "none";
    return () => {
      alive.current = false;
      root.style.overflowAnchor = before;
    };
  }, []);

  // What the list holds, for the place a row's tap notes (#117). The rows as they are at the tap.
  useLayoutEffect(
    () => keepPlaceData((): ListPlace => ({ kind: "transakcje", query, held: heldRef.current })),
    [query],
  );

  // The state of the opening page is the server's word on its rows until something newer arrives. A
  // list that came back holds rows as their last re-read left them, and the re-read below brings the
  // server's word on them: nothing is known before that.
  useEffect(() => {
    sync.begin(restored === null ? initial.state : {});
    // Once, for the page this list started with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sync]);

  const loadOlder = useCallback(async () => {
    const cursor = held.next;
    if (cursor === null || inFlightOlder.current) return;
    inFlightOlder.current = true;
    const generation = renders.current;
    setLoadingOlder(true);
    setFailedOlder(false);
    try {
      const response = await fetch(`/transakcje/wiersze?${query}&po=${encodeURIComponent(cursor)}`);
      if (!response.ok) throw new Error(`page request answered ${response.status}`);
      const page = (await response.json()) as PageView;
      if (!alive.current) return;
      keepInPlace(() => {
        setHeld((current) => withOlder(current, page));
        sync.addState(page.state);
      });
      if (renders.current !== generation) rereadAfterCommit.current = true;
    } catch {
      setFailedOlder(true);
    } finally {
      inFlightOlder.current = false;
      setLoadingOlder(false);
    }
  }, [held.next, query, keepInPlace, sync]);

  const loadNewer = useCallback(async () => {
    const cursor = held.previous;
    if (cursor === null || inFlightNewer.current) return;
    inFlightNewer.current = true;
    const generation = renders.current;
    keepInPlace(() => {
      setLoadingNewer(true);
      setFailedNewer(false);
    });
    try {
      const response = await fetch(`/transakcje/wiersze?${query}&przed=${encodeURIComponent(cursor)}`);
      if (!response.ok) throw new Error(`page request answered ${response.status}`);
      const page = (await response.json()) as PageView;
      if (!alive.current) return;
      keepInPlace(() => {
        setHeld((current) => withNewer(current, page));
        sync.addState(page.state);
        setLoadingNewer(false);
      });
      if (renders.current !== generation) rereadAfterCommit.current = true;
    } catch {
      if (alive.current) {
        keepInPlace(() => {
          setFailedNewer(true);
          setLoadingNewer(false);
        });
      }
    } finally {
      inFlightNewer.current = false;
    }
  }, [held.previous, query, keepInPlace, sync]);

  // Re-reads the range the list holds and replaces it with the answer (spec §4.1). One at a time: a
  // render that arrives while one is on its way asks for another after it, so answers cannot cross.
  // An answer that fails changes nothing and shows nothing; the next render tries again.
  const reread = useCallback(async () => {
    if (rereading.current) {
      rereadAfterCommit.current = true;
      return;
    }
    const range = rangeOf(heldRef.current);
    if (range === null) {
      // A list that holds no rows has no range to re-read, and its old cursors name rows that are
      // gone (#209). Edits can empty it (the last row of „Bez kategorii” given a category), and the
      // rows come back by Cofnij, a sync or the other member's change, each of which ends in a new
      // render. That render's opening page is the server's word on the whole list, so the empty list
      // takes it as it started: rows, day nets, cursors and state.
      const fresh = lastInitial.current;
      const since = sync.clock();
      keepInPlace(() => {
        setHeld(heldOf(fresh));
        sync.settle(fresh.state, since);
      });
      return;
    }
    rereading.current = true;
    const since = sync.clock();
    try {
      const response = await fetch(
        `/transakcje/wiersze?${query}&kursor-od=${encodeURIComponent(range.from)}&kursor-do=${encodeURIComponent(range.to)}`,
      );
      if (!response.ok) throw new Error(`range request answered ${response.status}`);
      const answer = (await response.json()) as PageView;
      if (!alive.current) return;
      keepInPlace(() => {
        setHeld((current) => withRange(current, answer, range.from, range.to, sort));
        sync.settle(answer.state, since);
      });
    } catch {
      // Left as it is (spec §4.1): the rows, their state and the standing patches.
    } finally {
      rereading.current = false;
      // Asked for again while this one was on its way: a commit is what starts it, and a failed
      // answer commits nothing by itself.
      if (rereadAfterCommit.current) setCommits((count) => count + 1);
    }
  }, [query, sort, keepInPlace, sync]);

  // A list that came back re-reads the run it was given at once (#117, AC4): an edit, a pick or the
  // other member's change made meanwhile shows.
  useEffect(() => {
    if (restored !== null) void reread();
    // Once, for the run this list started with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A new render of the page: the server's state may have changed under the rows held.
  useEffect(() => {
    if (lastInitial.current === initial) return;
    lastInitial.current = initial;
    renders.current += 1;
    void reread();
  }, [initial, reread]);

  // A re-read that was asked for while the held rows were still changing starts once they have
  // changed, so its range is the rows the list holds then.
  useEffect(() => {
    if (!rereadAfterCommit.current || rereading.current) return;
    rereadAfterCommit.current = false;
    void reread();
  });

  const sentinelOlder = held.rows[Math.max(0, held.rows.length - ASK_AHEAD)]?.id;
  const sentinelNewer = held.rows[Math.min(ASK_AHEAD, held.rows.length - 1)]?.id;

  useEffect(() => {
    if (held.next === null || failedOlder) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadOlder();
      },
      { rootMargin: "200px" },
    );
    const sentinel = sentinelOlder === undefined ? undefined : rowElements.element(sentinelOlder);
    if (sentinel) observer.observe(sentinel);
    if (endMarker.current) observer.observe(endMarker.current);
    return () => observer.disconnect();
  }, [sentinelOlder, held.next, failedOlder, loadOlder, rowElements]);

  useEffect(() => {
    if (held.previous === null || failedNewer) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadNewer();
      },
      { rootMargin: "200px" },
    );
    const sentinel = sentinelNewer === undefined ? undefined : rowElements.element(sentinelNewer);
    if (sentinel) observer.observe(sentinel);
    if (topMarker.current) observer.observe(topMarker.current);
    return () => observer.disconnect();
  }, [sentinelNewer, held.previous, failedNewer, loadNewer, rowElements]);

  const { rows } = held;
  const searchPositions = searching ? new Map(rows.map((row, index) => [row.id, index + 1])) : null;
  // The header of the one month, with its banner, for an empty month in one-month mode: the list has
  // no rows to start it with, and a closed month still says so (spec §4.9).
  const oneMonthHeading = follow === null ? <MonthHeading month={month} closure={closures[month]} sum={narrowed ? monthSums[month] : undefined} /> : null;
  // Nothing at all, at either end: the page's words. An opening page with nothing on it but newer
  // rows above (`miesiac` older than every row, or filters that leave nothing below) is not empty:
  // those load at once.
  if (rows.length === 0 && held.next === null && held.previous === null && emptyMessage) {
    return (
      <div>
        {oneMonthHeading}
        <EmptyState {...emptyMessage} />
      </div>
    );
  }

  const newerStatus =
    loadingNewer &&
    (rows.length === 0 ? (
      <p role="status" className="t-caption py-3 text-center text-ink-muted">
        Wczytuję…
      </p>
    ) : (
      // Above the first row and out of the flow: it takes no room, so saying it moves nothing.
      <p
        role="status"
        className="t-caption pointer-events-none absolute right-0 bottom-full left-0 text-center text-ink-muted"
      >
        Wczytuję…
      </p>
    ));

  return (
    <div ref={root} className="relative flex flex-col [overflow-anchor:none]">
      {held.previous !== null && (
        <div ref={topMarker} aria-hidden="true" className="pointer-events-none absolute top-0 left-0 h-px w-full" />
      )}
      {newerStatus}
      {failedNewer && (
        <div role="alert" className="t-caption flex flex-col items-center gap-2 py-3 text-ink-muted">
          <p>Nie udało się wczytać nowszych transakcji.</p>
          <Button
            variant="secondary"
            size="small"
            onClick={() => {
              trackAction("retry_tapped", { screen: currentScreen(), kind: "page" });
              void loadNewer();
            }}
          >
            Spróbuj ponownie
          </Button>
        </div>
      )}
      {monthsOfDays(groupByDay(rows)).map((group) => (
        <div key={group.month}>
          <MonthHeading
            month={group.month}
            closure={closures[group.month]}
            sum={narrowed ? (monthSums[group.month] ?? "") : undefined}
          />
          {byAmount ? (
            // No day lines in an amount sort (/pm-cpo, 2026-10-14): the rows of the month run on, in
            // the list's order, each saying its own date. A search has day lines like a filter (#231).
            <ul className="flex flex-col gap-2 pt-[10px] pb-2">
              {group.days.flatMap((day) =>
                day.rows.map((row) => (
                  <TransactionRow key={row.id} row={row} ref={rowElements.ref(row.id)} showDate searchPosition={searchPositions?.get(row.id)} />
                )),
              )}
            </ul>
          ) : (
            group.days.map((day) => {
              const net = held.dayNets[day.date];
              return (
                <section key={day.date} aria-label={dayLabel(day.date)} className="flex flex-col">
                  <div className="flex items-end justify-between border-b border-line pt-[10px] pb-2">
                    <span className="t-meta font-bold tracking-[0.8px] whitespace-nowrap text-ink-muted uppercase">
                      {dayLabel(day.date)}
                    </span>
                    {net && (
                      <span className="t-caption font-semibold whitespace-nowrap text-ink-muted">{net.text}</span>
                    )}
                  </div>
                  <ul className="flex flex-col gap-2 pt-[10px] pb-2">
                    {day.rows.map((row) => (
                      <TransactionRow
                        key={row.id}
                        row={row}
                        ref={rowElements.ref(row.id)}
                        searchPosition={searchPositions?.get(row.id)}
                      />
                    ))}
                  </ul>
                </section>
              );
            })
          )}
        </div>
      ))}
      {held.next !== null && <div ref={endMarker} aria-hidden="true" className="h-px" />}
      {loadingOlder && (
        <p role="status" className="t-caption py-3 text-center text-ink-muted">
          Wczytuję…
        </p>
      )}
      {failedOlder && (
        <div role="alert" className="t-caption flex flex-col items-center gap-2 py-3 text-ink-muted">
          <p>Nie udało się wczytać kolejnych transakcji.</p>
          <Button
            variant="secondary"
            size="small"
            onClick={() => {
              trackAction("retry_tapped", { screen: currentScreen(), kind: "page" });
              void loadOlder();
            }}
          >
            Spróbuj ponownie
          </Button>
        </div>
      )}
    </div>
  );
}

/** A month's header (L1 `o76YCr`: 15 px, weight 800, ink, padding 14 top and 6 bottom) with nothing
 * else on the line, and the closed banner under it when the month is closed (spec §4.2, §4.9). Also
 * drawn by the by-category view, which has one month (round 2 of #109). While the list is narrowed by a
 * search or a filter (`sum` is given; frames L1 `YY8qD`, L5 `cVPCb`) the month's sum stands on the
 * right in the name's own font without its bold (15 px, 400, ink; owner 2026-11-06) and the bottom
 * padding is 4. */
export function MonthHeading({
  month,
  closure,
  sum,
}: {
  month: string;
  closure: string | undefined;
  sum?: string;
}) {
  return (
    <>
      <h2
        data-month-header={month}
        className={`flex items-baseline justify-between gap-3 t-strong pt-[14px] text-ink ${
          sum === undefined ? "pb-[6px]" : "pb-1"
        }`}
      >
        {monthLabel(month).toUpperCase()}
        {sum !== undefined && sum !== "" && (
          <span className="font-normal whitespace-nowrap text-ink">{sum}</span>
        )}
      </h2>
      {closure !== undefined && (
        <div className="pb-1">
          <ClosedBanner text={closure} month={month} />
        </div>
      )}
    </>
  );
}
