"use client";

import { IconGeometry } from "@/components/icons";

import { actionContext, currentScreen, elapsed, trackAction, useUsageError } from "@/lib/usage/actions";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { COLOR_GROUP_LABELS, groupByColour } from "@shared/categories/kategorie.ts";
import { foldForSearch } from "@shared/transactions/filter.ts";
import { orderInGroup, rankSearchResults } from "@shared/categorise/order.ts";
import type { DrawerCategory } from "@/lib/transakcje/drawer";
import { useHeldWait } from "@/components/navigation-provider";
import { LINE_BASE, PressedLayer } from "@/components/pressed-layer";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { Field } from "@/components/standard/field";
import { Switch } from "@/components/standard/switch";
import { dotClass, tintClasses } from "./colours";
import { ReservedRoom, watchTouches } from "./room";

// The screen both category drawers are (spec §4.4, frames K1–K3, §4.5): a full screen, not a sheet —
// sheets jump when the keyboard opens. Top to bottom: a back link, a summary of what is being
// categorised, the "Zapamiętaj" toggle, a search over the active categories, the most used and then
// every active category inline, grouped by colour group.
//
// It is drawn in normal document flow, portalled to the body, not as a fixed or transformed overlay:
// while it is open the page's own content (`[data-app-shell]`, which holds the tab bar, and the
// selection bars) is hidden with `display: none` — kept mounted, so the list keeps its state — and the
// screen scrolls with the document, which is what lets iOS keep the search field visible under the
// keyboard. The scroll offset, both ways (the planning grid scrolls sideways on a phone), is
// remembered on open and restored on close. The one exception is the planning screen on a wide
// screen, where `globals.css` draws this screen fixed over the item panel (task E5, W5): the page is
// then not scrolled at all, and the grid beside it stays where it was. Not a route: a route would
// lose the client state, and a selection of hundreds of ids does not fit an address.
//
// What differs between the drawer for one transaction (`drawer.tsx`), the one for a selection
// (`bulk-drawer.tsx`) and the cash form's picker is what they put in the summary and the toggle, where
// they fetch their data from and what a pick means; all of that is passed in. What does not differ is
// here, once. The screen decides nothing about what a pick writes: it says which category and whether
// the toggle is on, and the server's rules do the rest.
//
// THE LIST AT ONCE, THE REST A MOMENT LATER (#119, /pm-cpo 2026-10-15). The drawers of a row and of a
// selection open with their list (it comes with the screen) while the part that depends on the row or
// the selection — the toggle — is still on its way: `load` is then `partial`. The toggle's room
// (`toggleRoom`) is held empty from the first paint and the toggle fades in when it arrives, so nothing
// under a finger moves; if it arrives hidden, the room is given back only when the screen was quiet as
// it arrived (`room.tsx`, `roomCollapses`), and otherwise stays empty. A pick made in the meantime is
// held: the tiles are disabled, the loading glint runs, and the pick is sent as soon as the toggle has
// arrived, with the toggle as it starts for that row or selection — never a guessed one. If the request
// fails, the held pick is dropped and the screen shows its failure state with „Spróbuj ponownie".

/** What the toggle shows. It is passed only when the drawer has a toggle to show. */
export interface SheetToggle {
  label: string;
  subline: string;
  /** Which way it starts, until the member touches it. */
  defaultOn: boolean;
  /** The subline on one line, cut with „…", never wrapped: the single drawer's, whose room is one line
   * (/pm-cpo 2026-10-15). */
  oneLine?: boolean;
}

export interface SheetChoices {
  categories: DrawerCategory[];
  /** At most eight ids of `categories`, most used first. */
  frequent: string[];
  frequentSharePercent: number | null;
  /** The category the thing being categorised has now, ticked in the lists; `null` for none or,
   * for a selection, when there is no one category to tick. */
  currentCategoryId: string | null;
}

export type SheetLoad =
  | { kind: "loading" }
  | { kind: "failed" }
  /** The list is here, the toggle is not yet: a pick is held until it is (#119). */
  | { kind: "partial"; choices: SheetChoices }
  | { kind: "ready"; choices: SheetChoices; toggle: SheetToggle | null };

/** The words the toggle's room is measured with while the toggle is on its way: the room is as tall as
 * these would be in the toggle's place. Nothing of them is shown. */
export interface SheetToggleRoom {
  label: string;
  subline: string;
  /** As `SheetToggle.oneLine`: the room holds one line of subline. */
  oneLine?: boolean;
}

function groupLabel(slug: string): string {
  return COLOR_GROUP_LABELS.find(([key]) => key === slug)?.[1] ?? slug;
}

export const SECTION_LABEL = "t-label text-ink-muted uppercase";

/** The summary row of frames K1–K3: what is being categorised, its amount, one meta line. */
export function SheetSummary({
  title,
  amount,
  meta,
}: {
  title: string;
  amount: string | null;
  meta: string | null;
}) {
  return (
    <div className="flex flex-col gap-[3px]">
      <div className="flex items-baseline justify-between gap-2.5">
        <span className="t-field min-w-0 font-bold break-words text-ink">{title}</span>
        {amount !== null && (
          <span className="t-field shrink-0 font-bold whitespace-nowrap text-ink">{amount}</span>
        )}
      </div>
      {meta !== null && <div className="t-caption truncate text-ink-muted">{meta}</div>}
    </div>
  );
}

export function CategorySheet({
  title,
  backLabel = "Transakcje",
  heading,
  summary,
  load,
  toggleRoom = null,
  roomCollapses = false,
  onRetry,
  onChoose,
  onClose,
  usageSheet,
  usageExtra,
}: {
  usageSheet?: "single" | "bulk" | "cash";
  /** Further properties of `category_sheet_closed` (#229): how the single drawer was opened and the
   * row's transaction context. Absent for the bulk drawer and the cash form's list. */
  usageExtra?: Record<string, unknown>;
  /** The screen's accessible name; it has no visible title, the back link and the summary head it. */
  title: string;
  /** What the back link says: where „‹” goes. */
  backLabel?: string;
  /** A visible title under the back link, for the screen that has no transaction to summarise
   * (Podziel's „Kategoria części", split spec P2b). Absent for every other caller. */
  heading?: string;
  /** What is being categorised, drawn under the back link whatever the state of `load`. `null` for
   * the screen that has none (Podziel: no transaction header, K1's `GX687`). */
  summary: ReactNode;
  load: SheetLoad;
  /** Given where a toggle may arrive after the list (`partial`, #119): its room is held from the first
   * paint and it fades in. Absent where the screen knows from the start that there is no toggle. */
  toggleRoom?: SheetToggleRoom | null;
  /** Whether the toggle's room may be given back if the toggle arrived hidden: decided by the drawer
   * when its part arrived (`screenIsQuiet`). */
  roomCollapses?: boolean;
  onRetry: () => void;
  /** Saves the pick: `null` when it was saved, the words to show when it was not. */
  onChoose: (category: DrawerCategory, remember: boolean, context: Record<string, unknown>) => Promise<string | null>;
  onClose: () => void;
}) {
  const usage = useRef<{ start: number; from: string; pickedFrom?: string; context?: Record<string, unknown> } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const closed = useRef(false);
  const toggleLabelId = useId();
  const toggleHintId = useId();

  // `null` until the member touches the switch: until then it shows the state the server gives.
  const [rememberChoice, setRememberChoice] = useState<boolean | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);
  useUsageError(load.kind === "failed", "load");
  // A pick made while the toggle is still on its way (`partial`), sent when it has arrived (#119).
  const [held, setHeld] = useState<DrawerCategory | null>(null);
  // The held pick once it is let go, with the toggle it goes with; sent by the effect below.
  const [released, setReleased] = useState<{ category: DrawerCategory; remember: boolean } | null>(null);
  useHeldWait(held !== null);

  const choices = load.kind === "ready" || load.kind === "partial" ? load.choices : null;
  const toggle = load.kind === "ready" ? load.toggle : null;
  const rememberOn = toggle !== null && (rememberChoice ?? toggle.defaultOn);
  const waiting = busy || held !== null;

  // Hide the page behind, remember where it was scrolled to, and put both back on close.
  useLayoutEffect(() => {
    const scrollX = window.scrollX;
    const scrollY = window.scrollY;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.documentElement.setAttribute("data-category-screen", "");
    // Drawn over the page rather than in its flow (the planning screen's wide panel): nothing to scroll.
    const overlay = root.current !== null && typeof window.getComputedStyle === "function"
      && window.getComputedStyle(root.current).position === "fixed";
    if (!overlay) window.scrollTo(0, 0);
    return () => {
      document.documentElement.removeAttribute("data-category-screen");
      if (!overlay) window.scrollTo(scrollX, scrollY);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  // Focus goes to the screen itself, not to the search field: no keyboard until the member taps it.
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);

  // Whether a finger is on the screen, for the rooms (`room.tsx`).
  useEffect(() => (root.current === null ? undefined : watchTouches(root.current)), []);

  function reportClose(outcome: "picked" | "dismissed") {
    const visit = usage.current;
    if (usageSheet === undefined || visit === null) return;
    trackAction("category_sheet_closed", {
      sheet: usageSheet, outcome, from_screen: visit.from,
      ...(load.kind === "ready" ? { remember_on: rememberOn } : {}),
      duration_ms: elapsed(visit.start),
      ...(outcome === "picked" ? { picked_from: visit.pickedFrom } : {}),
      ...usageExtra,
    }, outcome === "picked" ? visit.context : actionContext());
  }
  const reportDismissed = useRef<() => void>(() => undefined);
  useEffect(() => { reportDismissed.current = () => reportClose("dismissed"); });
  const usageGeneration = useRef({ value: 0 });
  useEffect(() => {
    usage.current ??= { start: performance.now(), from: currentScreen() };
    const cycle = usageGeneration.current;
    const generation = ++cycle.value;
    return () => {
      // Back can remove the route underneath the sheet without calling its own back button.
      queueMicrotask(() => {
        if (cycle.value !== generation || closed.current) return;
        closed.current = true;
        reportDismissed.current();
      });
    };
  }, []);
  function close() {
    if (closed.current) return;
    closed.current = true;
    onClose();
    reportDismissed.current();
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      // The sheet is the one Escape is for: a panel beneath it (W5) sees the event handled and stays
      // (`side-panel.tsx` leaves an Escape that is already `defaultPrevented`).
      event.preventDefault();
      close();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // What a pick's answer does: a saved one closes the screen, a refused one says why.
  function settle(failure: string | null) {
    if (failure === null) {
      if (closed.current) return;
      closed.current = true;
      onClose();
      reportClose("picked");
      return;
    }
    setBusy(false);
    setError(failure);
  }

  function choose(category: DrawerCategory, remember: boolean) {
    if (busy) return;
    setBusy(true);
    setError(null);
    void onChoose(category, remember, usage.current?.context ?? actionContext()).then(settle);
  }

  // The held pick, once the toggle has arrived: let go with the toggle as it starts for this row or
  // selection, since the member never saw it to touch it. A failed request drops it. Decided while
  // rendering (the state follows `load`), sent by the effect.
  if (held !== null && load.kind === "failed") setHeld(null);
  if (held !== null && load.kind === "ready" && !busy) {
    setHeld(null);
    setBusy(true);
    setError(null);
    setReleased({ category: held, remember: load.toggle !== null && load.toggle.defaultOn });
  }
  useEffect(() => {
    if (released === null) return;
    void onChoose(released.category, released.remember, usage.current?.context ?? actionContext()).then(settle);
    // `onChoose` and `settle` are this render's; the effect runs once per released pick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [released]);

  // A tap on a category: sent now when the toggle is known, held while it is on its way.
  function tap(category: DrawerCategory, pickedFrom: "frequent" | "list" | "search" = "search") {
    if (busy || held !== null) return;
    if (usage.current) { usage.current.pickedFrom = pickedFrom; usage.current.context = actionContext(); }
    if (load.kind === "partial") {
      setError(null);
      setHeld(category);
      return;
    }
    choose(category, rememberOn);
  }

  const folded = foldForSearch(query);
  const searching = folded.length > 0;
  const categories = choices?.categories ?? [];
  const byId = new Map(categories.map((category) => [category.id, category]));
  const frequent = (choices?.frequent ?? []).flatMap((id) => byId.get(id) ?? []);
  const found = searching ? rankSearchResults(categories, query) : [];
  const groups = groupByColour(orderInGroup(categories));

  const toggleRow =
    toggle === null ? null : (
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span id={toggleLabelId} className="t-body font-semibold">
            {toggle.label}
          </span>
          <span id={toggleHintId} className={`t-meta text-ink-muted ${toggle.oneLine === true ? "truncate" : ""}`}>
            {toggle.subline}
          </span>
        </div>
        <Switch
          data-track="category-remember"
          checked={rememberOn}
          aria-labelledby={toggleLabelId}
          aria-describedby={toggleHintId}
          onCheckedChange={setRememberChoice}
        />
      </div>
    );

  return createPortal(
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      aria-busy={waiting}
      tabIndex={-1}
      data-category-screen-root=""
      className="mx-auto flex min-h-dvh w-full max-w-[390px] flex-col gap-3 bg-canvas px-4 pt-[calc(8px+var(--top-band))] pb-[max(24px,env(safe-area-inset-bottom))] text-ink outline-none"
    >
      <button
        type="button"
        data-track="category-back"
        onClick={close}
        className={`press-text t-field -my-1 flex w-fit items-center gap-1 py-1 pr-3 font-semibold text-ink focus-ring`}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <IconGeometry name="chevron-left" />
        </svg>
        {backLabel}
      </button>

      {heading !== undefined && <h1 className="t-title text-ink">{heading}</h1>}

      {summary}

      {/* Tall enough for what replaces it, so the screen does not jump when the data arrives. */}
      {load.kind === "loading" && (
        <p
          role="status"
          className="t-caption flex min-h-[300px] items-center justify-center text-center text-ink-muted"
        >
          Wczytuję…
        </p>
      )}

      {load.kind === "failed" && (
        <div
          role="alert"
          className="t-caption flex min-h-[300px] flex-col items-center justify-center gap-2 text-ink-muted"
        >
          <p>Brak połączenia z serwerem</p>
          <Button variant="secondary" size="small" onClick={onRetry}>
            Spróbuj ponownie
          </Button>
        </div>
      )}

      {choices !== null && (
        <>
          {toggleRoom !== null ? (
            // The toggle's room, held from the first paint (#119), given back when it arrived hidden on a
            // quiet screen; the screen's gap above it goes with it.
            <ReservedRoom
              collapse={load.kind === "ready" && toggle === null && roomCollapses}
              collapsedClass="-mt-3"
              holder={
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="room-text t-body font-semibold" data-room={toggleRoom.label} />
                    <span
                      className={`room-text t-meta ${toggleRoom.oneLine === true ? "truncate" : ""}`}
                      data-room={toggleRoom.subline}
                    />
                  </div>
                  <span className="h-8 w-[52px] shrink-0" />
                </div>
              }
            >
              {toggleRow}
            </ReservedRoom>
          ) : (
            toggleRow
          )}

          {error !== null && (
            <p
              role="alert"
              className="t-caption rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink"
            >
              {error}
            </p>
          )}

          {/* The Field primitive in its search kind: one search look in the app (V11, V18). */}
          <Field
            kind="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`Szukaj wśród ${categories.length} kategorii`}
            aria-label={`Szukaj wśród ${categories.length} kategorii`}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
          />

          {searching ? (
            <SearchResults
              categories={found}
              currentId={choices.currentCategoryId}
              busy={waiting}
              onChoose={tap}
            />
          ) : (
            <div data-sections className="flex flex-col gap-(--space-20)">
              {frequent.length > 0 && (
                <section aria-label="Najczęstsze" className="flex flex-col gap-2">
                  <h2 className={SECTION_LABEL}>Najczęstsze</h2>
                  <ul className="grid grid-cols-2 gap-2">
                    {frequent.map((category) => {
                      const current = category.id === choices.currentCategoryId;
                      return (
                        <li key={category.id} className="flex">
                          <button
                            type="button"
                            disabled={waiting}
                            aria-current={current ? "true" : undefined}
                            data-track="category-frequent"
                            onClick={() => tap(category, "frequent")}
                            className={`press t-small flex h-[46px] w-full items-center gap-2 rounded-control border-2 px-2.5 py-1 text-left font-semibold disabled:opacity-(--opacity-disabled) focus-ring ${tintClasses(category.colorGroup)} ${
                              current ? "border-accent" : "border-transparent"
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`size-[7px] shrink-0 rounded-full ${dotClass(category.colorGroup)}`}
                            />
                            <span className="line-clamp-2 min-w-0 flex-1">{category.name}</span>
                            {current && (
                              <span aria-hidden="true" className="flex shrink-0 text-accent">
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><IconGeometry name="check" /></svg>
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              {groups.map((group) => (
                <section
                  key={group.slug}
                  aria-label={group.label}
                  className="flex flex-col gap-2"
                >
                  <h2 className={SECTION_LABEL}>{group.label}</h2>
                  <Card className="px-(--space-14)">
                    <ul>
                      {group.categories.map((category) => {
                        const current = category.id === choices.currentCategoryId;
                        return (
                          <li key={category.id} className="border-t border-line first:border-t-0">
                            <button
                              type="button"
                              disabled={waiting}
                              aria-current={current ? "true" : undefined}
                              data-track="category-list"
                              onClick={() => tap(category, "list")}
                              className={`${LINE_BASE} t-strong flex h-11 w-full items-center gap-2.5 text-left disabled:opacity-(--opacity-disabled) focus-ring ${
                                current ? "font-semibold text-accent" : "font-normal text-ink"
                              }`}
                            >
                              <span
                                aria-hidden="true"
                                className={`size-[9px] shrink-0 rounded-full ${dotClass(category.colorGroup)}`}
                              />
                              <span className="min-w-0 flex-1">{category.name}</span>
                              {current && (
                                <span aria-hidden="true" className="flex">
                                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><IconGeometry name="check" /></svg>
                                </span>
                              )}
                              <PressedLayer />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </Card>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </div>,
    document.body,
  );
}

// What a search found (frame K2): one card, each row a dot, the name and its group's name. Nothing
// found is one line saying so (K-AC9).
function SearchResults({
  categories,
  currentId,
  busy,
  onChoose,
}: {
  categories: readonly DrawerCategory[];
  currentId: string | null;
  busy: boolean;
  onChoose: (category: DrawerCategory) => void;
}) {
  const groupId = useId();
  if (categories.length === 0) {
    return (
      <p role="status" className="t-caption py-3 text-center text-ink-muted">
        Brak pasujących kategorii
      </p>
    );
  }
  return (
    <Card className="px-(--space-14)">
      <ul>
        {categories.map((category) => (
          <li key={category.id} className="border-t border-line first:border-t-0">
            {/* Named by the category alone; its group is the description. */}
            <button
              type="button"
              aria-label={category.name}
              aria-describedby={`${groupId}-${category.id}`}
              disabled={busy}
              aria-current={category.id === currentId ? "true" : undefined}
              data-track="category-search"
              onClick={() => onChoose(category)}
              className={`${LINE_BASE} flex h-12 w-full items-center gap-2.5 text-left disabled:opacity-(--opacity-disabled) focus-ring`}
            >
              <span
                aria-hidden="true"
                className={`size-[9px] shrink-0 rounded-full ${dotClass(category.colorGroup)}`}
              />
              <span
                className={`t-strong min-w-0 flex-1 font-semibold ${
                  category.id === currentId ? "text-accent" : "text-ink"
                }`}
              >
                {category.name}
              </span>
              <span id={`${groupId}-${category.id}`} className="t-caption shrink-0 text-ink-muted">
                {groupLabel(category.colorGroup)}
              </span>
              <PressedLayer />
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
