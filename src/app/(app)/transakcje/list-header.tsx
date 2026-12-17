"use client";

import { IconGeometry } from "@/components/icons";
import { Field } from "@/components/standard/field";

import { noteSearch, settleSearch } from "@/lib/usage/search";
import { trackAction } from "@/lib/usage/actions";
import { countBucket } from "@shared/usage/buckets.ts";
import Link from "@/components/nav-link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useNavigate } from "@/components/navigation-provider";
import { PINNED_TITLE, PinnedBar, usePinned } from "@/components/pinned-bar";
import { openFilters, writeFlow } from "@/lib/transakcje/filters-flow";
import { PINNED_BAR_ATTRIBUTE } from "./pinned-bar";

// The header of Transakcje (transaction list spec §4.4, frames L1 and L2, task 5): at the top, the
// title and the month switcher over the search field and the filter button; scrolled, a small pinned
// bar with the title, the small switcher and the filter icon. The chips, the totals card and the view
// toggle are gone (the filters live on their own screen, task 6).
//
// THE COLLAPSE (`components/pinned-bar.tsx`, shared with Miesiąc's month row). Both are always on the
// page. The full header is in the flow and scrolls away with the list; the bar is `fixed`, opaque,
// pinned directly under the top band (owner 2026-10-28: no longer over the status bar itself), and
// shows (a short fade) once the window has scrolled `PIN_AFTER_PX`. While it shows, the full header's
// first row — the one the bar stands in for — is `inert` and `aria-hidden`, and while it does not, the
// bar is, so the screen has one title, one switcher and one way into the filters at any time. The
// search row stays in the flow and goes under the bar as the list scrolls. The bar is never moved by a
// transform, so `followOffsetPx` can read where it ends whatever its state.
//
// THE SEARCH. The text typed is held here and written to the address after a short pause, so that a
// request is not made per keystroke; the × empties the field and the address's `q` at once. Only `q`
// is written: the rest of the address is the live one (the month follows the scroll, spec §4.1), kept
// as it is. The text is not re-read from the address once mounted (going Back to an earlier search
// leaves the old text in the box; the list is right, the box is stale).
//
// THE FILTER BUTTON carries the text in the box as `q` (#118), not the address's: the typed text
// reaches the address only when the search's navigation commits — a second on production — and a tap
// in between must not open the filters screen, and bring the list back, without it. The tap also
// drops a write still waiting for the typing pause: it would start a navigation after the tap's and
// supersede it. A search navigation already on its way is superseded by the tap's (Next discards or
// overrides the earlier one), so the list's own history entry keeps the address it shows, which is
// what the flow record is given as `from`; on return the list applies the pending address, the
// search with it.
//
// THE COUNTER is the number the server passes (`activeFilterCount`, task 6a); nothing is counted here.
const SEARCH_PAUSE_MS = 250;

/** The list's address `search` with the search field's text as `q`: a blank text is no search, any
 * other is kept as typed. The one rule for the address a search writes and the one the filter button
 * opens. */
function withSearchText(search: string, text: string): string {
  const params = new URLSearchParams(search);
  if (text.trim() === "") params.delete("q");
  else params.set("q", text);
  return params.toString();
}

export function ListHeader({
  switcher,
  barSwitcher,
  initialText,
  filterCount,
  resultCount,
  fallbackSearch,
}: {
  /** The month switcher of the full header (34 px buttons). */
  switcher: ReactNode;
  /** The same switcher, compact, for the bar. */
  barSwitcher: ReactNode;
  /** The search text the address carried when the page was rendered. */
  initialText: string;
  /** Matches of the committed query, used only as a usage count bucket. */
  resultCount: number;
  /** The filters in force (`activeFilterCount`); 0 shows no counter. */
  filterCount: number;
  /** The list's address as the server rendered it: the filter button's link until the live one is read. */
  fallbackSearch: string;
}) {
  const navigate = useNavigate();
  const [busy, startTransition] = useTransition();
  const [text, setText] = useState(initialText);
  const pinned = usePinned();
  const timer = useRef<number | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => { settleSearch(initialText, resultCount, filterCount); }, [initialText, resultCount, filterCount]);

  function writeSearch(value: string) {
    const current = window.location.search;
    if ((new URLSearchParams(current).get("q") ?? "") === (value.trim() === "" ? "" : value)) return;
    startTransition(() => navigate.replace(`/transakcje?${withSearchText(current, value)}`, { scroll: false }));
  }

  // The filter button is tapped: a search still waiting for the typing pause is not written (the
  // button's address carries it).
  function openingFilters() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }

  function typeSearch(value: string) {
    setText(value);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      noteSearch(value);
      writeSearch(value);
      // Returning to the already displayed query needs no new request; its count is known.
      if (value === initialText) settleSearch(value, resultCount, filterCount);
    }, SEARCH_PAUSE_MS);
  }

  function clearSearch() {
    // #229: how many matches the search being cleared had.
    trackAction("search_cleared", { results_before: countBucket(resultCount) });
    window.clearTimeout(timer.current);
    noteSearch("");
    setText("");
    writeSearch("");
    input.current?.focus();
  }

  return (
    <>
      <header aria-busy={busy} className="flex flex-col gap-[10px]">
        <div
          aria-hidden={pinned}
          inert={pinned}
          className="flex items-center justify-between gap-3"
        >
          <h1 className="t-display text-ink">Transakcje</h1>
          {switcher}
        </div>
        <div className="flex items-center gap-2">
          {/* The Field primitive in its search kind (V11, V18): 48 px, 16 px value and placeholder. The browser's
              own clear button is switched off: the × over its right edge is the clear. */}
          <div className="relative min-w-0 flex-1">
            <Field
              ref={input}
              kind="search"
              value={text}
              onChange={(event) => typeSearch(event.target.value)}
              placeholder="Szukaj w całej historii"
              aria-label="Szukaj w całej historii"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="search"
              className={`[&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none ${text === "" ? "" : "pr-7"}`}
            />
            {text !== "" && (
              <button
                type="button"
                aria-label="Wyczyść wyszukiwanie"
                onClick={clearSearch}
                className={`press-text absolute top-1/2 right-[14px] flex shrink-0 -translate-y-1/2 text-ink-muted after:absolute after:-inset-2.5 after:content-[''] focus-ring`}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <IconGeometry name="circle-x" />
                </svg>
              </button>
            )}
          </div>
          <FilterLink
            count={filterCount}
            fallbackSearch={fallbackSearch}
            text={text}
            onOpen={openingFilters}
            where="top"
          />
        </div>
      </header>

      {/* The pinned bar (L2): opaque, no blur, under the top band. */}
      <PinnedBar pinned={pinned} {...{ [PINNED_BAR_ATTRIBUTE]: "" }}>
        <h1 className={PINNED_TITLE}>Transakcje</h1>
        <div className="flex items-center gap-[10px]">
          {barSwitcher}
          <FilterLink
            count={filterCount}
            fallbackSearch={fallbackSearch}
            text={text}
            onOpen={openingFilters}
            where="bar"
          />
        </div>
      </PinnedBar>
    </>
  );
}

// The way into the filters screen (`/transakcje/filtry`, task 6, with the list's address): the live
// address, because `miesiac` follows the scroll and the screen must open on the month on screen
// (spec §4.1), with the search field's text as `q` (above). Reading it makes a static render wait for
// the request, so it stands in a Suspense boundary, with the server's address until then. Not
// prefetched: the screen reads the session and the database, and is opened by a tap only. The tap
// leaves a note for the list (`filters-flow.ts`): the address it is showing, so that it can apply what
// the filters screen ends up with.
interface FilterLinkProps {
  count: number;
  fallbackSearch: string;
  /** The search field's text. */
  text: string;
  /** Called on the tap, before the note is left. */
  onOpen: () => void;
  where: "top" | "bar";
}

function FilterLink(props: FilterLinkProps) {
  return (
    <Suspense fallback={<FilterAnchor {...props} search={withSearchText(props.fallbackSearch, props.text)} />}>
      <LiveFilterLink {...props} />
    </Suspense>
  );
}

function LiveFilterLink(props: FilterLinkProps) {
  return <FilterAnchor {...props} search={withSearchText(useSearchParams().toString(), props.text)} />;
}

function FilterAnchor({
  count,
  search,
  onOpen,
  where,
}: {
  count: number;
  search: string;
  onOpen: () => void;
  where: "top" | "bar";
}) {
  const bar = where === "bar";
  return (
    <Link
      href={search === "" ? "/transakcje/filtry" : `/transakcje/filtry?${search}`}
      prefetch={false}
      onClick={() => {
        onOpen();
        writeFlow(openFilters(window.location.search, search));
      }}
      data-track="filters-open"
      data-filter-button={where}
      aria-label={count > 0 ? `Filtry, aktywne: ${count}` : "Filtry"}
      className={`press relative flex shrink-0 items-center justify-center bg-accent-soft text-accent focus-ring ${
        bar ? "size-[28px] rounded-card" : "size-12 rounded-card"
      }`}
    >
      <svg
        width={bar ? 16 : 20}
        height={bar ? 16 : 20}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <IconGeometry name="sliders-horizontal" />
      </svg>
      {count > 0 && (
        <span
          aria-hidden="true"
          data-filter-count={count}
          className={`absolute flex items-center justify-center rounded-full bg-accent text-white ${
            bar ? "t-micro -top-[4px] left-[19px] size-[15px]" : "t-label -top-[5px] left-[35px] size-[18px]"
          }`}
        >
          {count}
        </span>
      )}
    </Link>
  );
}
