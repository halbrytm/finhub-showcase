"use client";

import { usePathname, useSearchParams, useRouter } from "next/navigation";
import {
  Suspense,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { track } from "@/lib/usage/client";
import { elapsed, listenForActions, screenReady, trackOpen } from "@/lib/usage/actions";
import { routeTemplate } from "@shared/usage/routes.ts";
import { readNotificationMarker } from "@shared/notify/marker.ts";
import { forgetReturn } from "@/lib/place-memory";

// What a tap answers with while the server is still working (package 1 task 1b, frame P1): the loading
// glint (`loading-glint.tsx`) and the tapped tab's highlight (`tab-bar.tsx`). The app shell mounts this
// once, above both, and it stays mounted across navigations.
//
// There are two ways a tap starts a navigation, and both report here:
//   - a `<Link>`: `NavLink` (`nav-link.tsx`) carries a child that reads Next's `useLinkStatus` and
//     calls `reportLink`. Next sets a link pending inside the navigation's own transition and sets it
//     idle when that transition ends, success or failure, and when a later tap supersedes it.
//   - the router: `useNavigate().push/.replace` run `router.push/.replace` inside one transition of
//     this provider, so `isPending` is true until the navigation commits or is superseded.
//
// What is deliberately not here: `router.refresh()` (a pick, a save, Home's foreground refresh and ↻),
// the stream's `replaceState` of `miesiac`, Server Action pending states, and `history.back()`. They
// never call into this provider, so none of them can show the glint.
//
// One wait that is not a navigation does show it (#119): a category pick made before the drawer's
// row-dependent part (the remember toggle, the overwrite warning) has arrived is held until it does,
// and `useHeldWait` reports that here as `waiting`. It feeds the glint only: `busy`, and with it
// `inFlight()` and the month follow, still speak of navigations alone.
//
// IN FLIGHT, AT ONCE (#118). Code that writes the address itself with `history.replaceState` — the
// stream's month follow — must not do it while a navigation is on its way: Next's patched
// `replaceState` turns the call into a router action of its own (`ACTION_RESTORE`, built from the old
// entry's tree), which discards a navigation still in the router's queue and overrides one that React
// is still rendering, so the navigation is lost. `busy` says that, but only from the render that shows
// it: a navigation started in an effect, or by a link's tap, is in flight before then. `inFlight()`
// is true from the call that starts one — `push`, `replace`, `openTab`, a `NavLink`'s tap — and from
// then on is `busy` as of the provider's last commit, so it follows the navigation to its end and
// cannot stay stuck past the next commit.

type NavigateOptions = { scroll?: boolean };

/**
 * A screen with unsaved work registers one (the split editor, CZĘŚCI spec 2026-11-09 §7, AC39). It is asked before a tab
 * or a back link navigates: it returns `false` when there is nothing to ask (the navigation goes on), or `true` when it
 * took the question over, and then calls `proceed` itself if the member chooses to leave.
 */
export type LeaveGuard = (proceed: () => void) => boolean;

export type NavigationActions = {
  push(href: string, options?: NavigateOptions): void;
  replace(href: string, options?: NavigateOptions): void;
  /**
   * A tap on a tab: the tab at `path` takes the active style in the same frame as the tap, and holds it
   * until the navigation to `href` commits. If it fails or is superseded the highlight goes back to the
   * screen actually shown, because the value is React's optimistic state: it lasts as long as the
   * transition does.
   */
  openTab(path: string, href: string): void;
  /** Used by `NavLink`'s status reporter; not for screens. */
  reportLink(id: string, pending: boolean): void;
  /** Used by `NavLink` when its tap starts a navigation (Next's `onNavigate`); not for screens. */
  noteLinkNavigation(via?: "link" | "back"): void;
  /** Used by `useHeldWait`; not for screens. */
  reportWait(id: string, waiting: boolean): void;
  /** Whether a navigation is in flight right now, including one started since the last render. For
   * code that writes the address with `history.replaceState`, which must wait until this is false. */
  inFlight(): boolean;
  reportGlint(shown: boolean): void;
  /** Registers the screen's leave-guard, or removes it (`null`). One at a time; the screen removes its own on unmount. */
  setLeaveGuard(guard: LeaveGuard | null): void;
  /**
   * Asks the registered guard before a navigation (a tab's tap). `true`: the guard took the question and will call
   * `proceed` if the member leaves, so the caller does nothing now; `false`: nothing to ask, the caller navigates.
   */
  askLeave(proceed: () => void): boolean;
};

export type NavigationState = {
  /** A navigation that waits on the server is in flight. */
  busy: boolean;
  /** The path of the tab that was just tapped, or `null` when the shown screen decides. */
  tab: string | null;
  /** Something the member did is held until the server answers (`useHeldWait`): the glint shows. */
  waiting: boolean;
};

const ActionsContext = createContext<NavigationActions | null>(null);
const StateContext = createContext<NavigationState>({ busy: false, tab: null, waiting: false });

const NO_LINKS: ReadonlySet<string> = new Set();

// What the usage measurement remembers lives here, not in the provider, because the provider is
// mounted twice: `(app)` (`app-shell.tsx`) and `(plan)` (`app/(plan)/layout.tsx`) each render their own
// under one root layout, so a soft navigation between the groups unmounts one and mounts the other.
// Per-provider state started the new one with no last screen, and the move was reported as a reload and
// a cold `app_opened` (#228). A full page load starts the module afresh, which is what a cold open is.
// Only the browser's effects read and write these; the server render never does.
type UsageTiming = {
  start: number;
  via: "tab" | "link" | "back" | "reload";
  glint: boolean;
  pending: boolean;
  target: string | null;
};
const usage: { current: UsageTiming } = { current: { start: 0, via: "reload", glint: false, pending: false, target: null } };
const lastScreen: { current: { address: string; screen: string } | null } = { current: null };

// A screen came from the router's cache (#116, measured as `from_cache`) when this tab has shown the same address
// within the router's `staleTimes.dynamic` (`next.config.ts`) and it was ready sooner than a server round trip:
// from the phone one is never under ~250 ms (PostHog: 1% of tab and link taps are under 255 ms), a cache hit is
// tens of ms. Both conditions: a local server can answer under that bound, and a first visit has nothing cached;
// an address seen before a write was purged by it (`purgeClientCache`).
const CACHED_BELOW_MS = 120;
const CACHE_KEEPS_MS = 300_000;
const shownAt = new Map<string, number>();

export function NavigationProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [transitionPending, startTransition] = useTransition();
  const [tab, setTab] = useOptimistic<string | null>(null);
  const [pendingLinks, setPendingLinks] = useState<ReadonlySet<string>>(NO_LINKS);
  const [waits, setWaits] = useState<ReadonlySet<string>>(NO_LINKS);
  const inFlight = useRef(false);
  const glintVisible = useRef(false);
  const leaveGuard = useRef<LeaveGuard | null>(null);
  const begin = useCallback((via: "tab" | "link" | "back", href?: string) => {
    const target = href === undefined ? null : routeTemplate(href);
    usage.current = {
      start: performance.now(), via, glint: glintVisible.current, target,
      // Query changes and a tap on the screen's own tab start no screen measurement.
      pending: via === "back" || target === null || target !== routeTemplate(window.location.pathname),
    };
  }, []);
  useEffect(() => {
    const stop = listenForActions();
    const back = () => begin("back", window.location.pathname);
    let hidden = document.visibilityState === "hidden";
    const visibility = () => {
      if (document.visibilityState === "hidden") hidden = true;
      else if (hidden) {
        hidden = false;
        // The retained screen is already in place on foregrounding.
        trackOpen("resume", 0);
      }
    };
    // Capture before Next restores the page: its effects can immediately apply pending filters.
    window.addEventListener("popstate", back, true);
    document.addEventListener("visibilitychange", visibility);
    return () => { stop(); window.removeEventListener("popstate", back, true); document.removeEventListener("visibilitychange", visibility); };
  }, [begin]);

  // A back link („‹ Transakcje”) is a plain `<Link>` in the screen, so the guard is asked here, in the capture phase,
  // before its own handlers run. If the guard takes the question the tap is held; when the member chooses to leave, the
  // same link is tapped again with the guard out of the way, so everything the link does (the place it returns to, the
  // glint) happens as it would have. Only a link marked `data-back`; a tab asks the guard itself (`tab-bar.tsx`).
  useEffect(() => {
    let replaying = false;
    const ask = (event: MouseEvent) => {
      const guard = leaveGuard.current;
      if (guard === null || replaying || event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest("a[data-back]") : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const asked = guard(() => {
        if (!anchor.isConnected) return;
        replaying = true;
        try {
          anchor.click();
        } finally {
          replaying = false;
        }
      });
      if (asked) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener("click", ask, true);
    return () => document.removeEventListener("click", ask, true);
  }, []);

  const observe = useCallback((pathname: string, search: string, busy: boolean) => {
    if (busy) return;
    const address = `${pathname}?${search}`;
    const lastShown = shownAt.get(address);
    shownAt.set(address, performance.now());
    const previous = lastScreen.current;
    const timing = usage.current;
    const screen = routeTemplate(pathname);
    // Only a route-template change is a screen change, including after a router navigation.
    if (previous !== null && previous.screen === screen) {
      if (timing.target === null || timing.target === screen) timing.pending = false;
      return;
    }
    if (previous !== null && (!timing.pending || (timing.target !== null && timing.target !== screen))) return;
    const ready_ms = previous === null ? Math.round(performance.now()) : elapsed(timing.start);
    // A page loaded from a notification's tap carries `public/sw.js`'s marker in its fragment (#148
    // P2): reported as `via: notification` with the tapped kind when the marker names one, then taken
    // off the address so a later reload is a reload.
    const tap = previous === null ? readNotificationMarker(window.location.hash) : null;
    const fromNotification = tap !== null;
    if (fromNotification) {
      try {
        window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
      } catch {
        // The marker stays in the address; nothing else depends on it.
      }
    }
    const via = fromNotification ? "notification" : previous === null ? "reload" : timing.via;
    timing.pending = false;
    lastScreen.current = { address, screen };
    screenReady();
    if (previous === null) trackOpen("cold", ready_ms);
    // A tab or link to an address shown recently, ready under CACHED_BELOW_MS, was drawn from the client cache. It is
    // not fetched again behind it: in Next 16.5 every refresh, `router.refresh()` and a Server Action's `refresh()`
    // alike, evicts the whole cache of visited screens (`invalidateBfCache` in the refresh and server-action
    // reducers), so a refresh here would leave every other tab uncached. Owner's call 2026-12-11 (#116).
    const fromCache = (via === "tab" || via === "link")
      ? lastShown !== undefined && performance.now() - lastShown < CACHE_KEEPS_MS && ready_ms < CACHED_BELOW_MS
      : null;
    track("screen_viewed", { screen, ...(previous === null ? {} : { from_screen: previous.screen }), via, ...(tap?.kind ? { notification_kind: tap.kind } : {}), ready_ms, glint_shown: timing.glint, ...(fromCache === null ? {} : { from_cache: fromCache }) });
    if (ready_ms > 1500) track("navigation_slow", { screen, ready_ms });
  }, []);

  const reportLink = useCallback((id: string, pending: boolean) => {
    setPendingLinks((previous) => {
      if (previous.has(id) === pending) return previous;
      const next = new Set(previous);
      if (pending) next.add(id);
      else next.delete(id);
      return next.size === 0 ? NO_LINKS : next;
    });
  }, []);

  const reportWait = useCallback((id: string, waiting: boolean) => {
    setWaits((previous) => {
      if (previous.has(id) === waiting) return previous;
      const next = new Set(previous);
      if (waiting) next.add(id);
      else next.delete(id);
      return next.size === 0 ? NO_LINKS : next;
    });
  }, []);

  const actions = useMemo<NavigationActions>(
    () => ({
      push: (href, options) => {
        begin("link", href);
        inFlight.current = true;
        startTransition(() => router.push(href, options));
      },
      replace: (href, options) => {
        // Applying the list's pending filters completes the Back already being measured. Keep its
        // origin and start time; this same-screen replace is not another navigation by the member.
        if (!(usage.current.pending && usage.current.via === "back" && usage.current.target === routeTemplate(href))) {
          begin("link", href);
        }
        inFlight.current = true;
        startTransition(() => router.replace(href, options));
      },
      openTab: (path, href) => {
        begin("tab", href);
        inFlight.current = true;
        // A tab's tap is a fresh visit: the screen it opens starts at its top, even at an address a
        // return was on its way to (#117).
        forgetReturn();
        startTransition(() => {
          setTab(path);
          router.push(href);
        });
      },
      reportLink,
      noteLinkNavigation: (via = "link") => {
        begin(via);
        inFlight.current = true;
      },
      reportWait,
      reportGlint: (shown) => {
        glintVisible.current = shown;
        if (shown && usage.current.pending) usage.current.glint = true;
      },
      inFlight: () => inFlight.current,
      setLeaveGuard: (guard) => {
        leaveGuard.current = guard;
      },
      askLeave: (proceed) => leaveGuard.current?.(proceed) ?? false,
    }),
    [router, startTransition, setTab, reportLink, reportWait, begin],
  );

  const busy = transitionPending || pendingLinks.size > 0;
  const waiting = waits.size > 0;
  const state = useMemo<NavigationState>(() => ({ busy, tab, waiting }), [busy, tab, waiting]);

  // Every commit of the provider hands `inFlight` over to `busy`. The provider's next render after a
  // `push`/`replace`/`openTab` always shows `busy`: React renders a transition's pending flag in the
  // sync lane, ahead of anything else (`startTransition` → `dispatchOptimisticSetState`, lane 2, in
  // react-dom). After a link's tap `busy` comes with its reporter's effect; nothing else re-renders the
  // provider in between. A layout effect, so the hand-over is done before any passive effect of the
  // same commit — the follow's write — reads it.
  useLayoutEffect(() => {
    inFlight.current = busy;
  });

  // `children` come from the server layout and are the same element on every render of this provider,
  // so a change of `busy` re-renders only the components that read `StateContext`.
  return (
    <ActionsContext.Provider value={actions}>
      <StateContext.Provider value={state}>
        {children}
        <Suspense fallback={null}><UsageNavigation busy={busy} observe={observe} /></Suspense>
      </StateContext.Provider>
    </ActionsContext.Provider>
  );
}

/** For the tab bar and the glint. */
export function useNavigationState(): NavigationState {
  return useContext(StateContext);
}

/** `null` outside the provider (nothing in the app shell is outside it). */
export function useNavigationActions(): NavigationActions | null {
  return useContext(ActionsContext);
}

/**
 * `router.push` / `router.replace` for a tap that opens another screen. Inside the app shell they run in
 * the provider's transition, which is what lets the glint show; outside it they are the router's own.
 */
export function useNavigate(): Pick<NavigationActions, "push" | "replace"> {
  const actions = useContext(ActionsContext);
  const router = useRouter();
  return actions ?? router;
}

/**
 * Shows the loading glint while `waiting` is true: for a tap that is held until the server answers,
 * not for a navigation (#119, a category pick waiting for the drawer's toggle). Outside the provider it
 * does nothing.
 */
export function useHeldWait(waiting: boolean): void {
  const actions = useContext(ActionsContext);
  const id = useId();
  useEffect(() => {
    if (actions === null || !waiting) return;
    actions.reportWait(id, true);
    return () => actions.reportWait(id, false);
  }, [actions, id, waiting]);
}

// Observes the same transition's commit; no second navigation timer or glint timer.
function UsageNavigation({ busy, observe }: { busy: boolean; observe: (pathname: string, search: string, busy: boolean) => void }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  useEffect(() => { observe(pathname, search, busy); }, [pathname, search, busy, observe]);
  return null;
}
