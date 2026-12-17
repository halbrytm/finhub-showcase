"use client";

import { IconGeometry } from "@/components/icons";

import { currentScreen, notePointerAction, trackAction } from "@/lib/usage/actions";
import { countBucket } from "@shared/usage/buckets.ts";
import { rowContext } from "@/lib/usage/transaction";
import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type Ref } from "react";
import { useNavigate } from "@/components/navigation-provider";
import { shortDateLabel } from "@shared/calendar.ts";
import { badgesOf } from "@shared/transactions/split-badges.ts";
import { tintClasses } from "@/components/category-drawer/colours";
import { PinIcon, ZapIcon } from "@/components/category-drawer/budget-icons";
import { EyeIcon } from "@/components/category-drawer/eye-icon";
import { useCategoryDrawer } from "@/components/category-drawer/provider";
import { PairedWithLine } from "@/components/paired-with";
import { RowAmount } from "@/components/row-amount";
import { firstLine } from "@/lib/comments/view";
import { rememberPlace } from "@/lib/place-memory";
import { commentLineOf, type SplitView } from "@/lib/transakcje/split-view";
import type { RowView } from "@/lib/transakcje/view";

// A transaction row as frame 07 draws it, less the strip: the title, the bank's description on one
// line, the category badge and the account name, and the signed amount on the right. The 3 px strip
// in the account's colour down the left edge is gone (transaction list spec §4.2, AC7, frames L1/L2):
// the account is named in the bottom line, and the strip stays on the details screen, the category
// drawer's summary card and the other lists that draw it. The badge is the way into the category drawer (spec §4.4):
// a button, drawn in its category's group colour (AC44) with a chevron, or the outlined "+ Bez
// kategorii" one. The "new" highlight (job 2, §4.2) is drawn here, and so is the comment line: one
// line under the row with a speech bubble, the first line of the comment cut off with an ellipsis.
// A row pinned to a budget item (#204) has a line of the same shape just above it — a pin and the
// item's name — and a row flagged a one-off has a lightning-bolt icon after the account name.
//
// Swipes (job 2, §4.2, frame 02; right changed by #230, frame HM4): right marks the row „Widziane" for
// this member (and offers Cofnij), and only on a row that is new to them — on any other row it does not
// move; left opens the comment drawer. The category is changed from the badge and the details, no longer
// by a swipe. The row's face slides with the finger over a panel that names the action. How a swipe is
// told from the rest is `SWIPE` below.
//
// A tap on the row, outside the badge, opens its details (job 2, §4.2, AC21): `onClick` below. It
// only ever sees a clean tap, because `onClickCapture` has already swallowed the click that ends a
// swipe or a long press and the tap that toggles a selection; a click on a button (the badge, the
// selection circle) belongs to that button. The screen it came from goes along in `wroc`, so the
// details screen can go back to Home, or to Transakcje with its month.
//
// A long press on the row starts selection mode (§4.5, frame 08). In it the row shows a circle
// that is ticked when the row is selected, a tap anywhere on the row selects or unselects it, and
// the badge no longer opens the drawer: the tap is taken before the badge sees it.
//
// A split transaction (split spec 2026-10-08, §4 „Lists (P7)", frame P7) draws the badges of its two
// largest parts, larger first, and a „+n" chip for the rest, beside the account name; its amount is
// the whole. Listed under a category (a category filter, „po kategorii") it draws that category's
// badge and „+n", and the amount is that part's with „z <whole amount>" beneath. Its badges open
// the details in edit mode (`/transakcje/<id>?edycja=czesci`, CZĘŚCI spec 2026-11-09 §4.8), not the category drawer:
// a split is changed only there.
//
// A client component because the badge opens the drawer and the row takes part in the selection,
// and because the row is drawn through the drawer's provider: a row whose category was just picked
// shows the new one at once, even in the list that keeps its rows in client state.

// The badge is 24 px high, as the frame draws it, and a thumb needs more: an invisible margin
// around it is part of the button, so the tap lands on the badge without the badge growing.
const HIT_AREA = "relative after:absolute after:-inset-x-1 after:-inset-y-2.5 after:content-['']";

// How long a finger stays on a row before it is a long press, and how far it may wander in that
// time: a finger that starts to scroll is not pressing.
const LONG_PRESS_MS = 500;
const MOVE_TOLERANCE_PX = 10;

interface Press {
  timer: ReturnType<typeof setTimeout>;
  x: number;
  y: number;
}

// How a swipe is told from a scroll, a tap and a long press. A finger that goes down on a row is
// undecided until it has moved `SLOP_PX` in either direction. If by then it has gone sideways at
// least `DOMINANCE` times as far as it has gone up or down, it is a swipe and stays one until it
// lifts; otherwise it is a scroll (or a press that wandered) and the row never follows it again.
// The row asks the browser for vertical panning only (`touch-action: pan-y`), so a mostly
// vertical drag still scrolls the page and a horizontal one is delivered to us, not cancelled.
// A swipe commits when the finger lifts at least `COMMIT_PX` from where it went down, in a
// direction the row offers; anything shorter springs back and does nothing. A finger that goes
// down less than `EDGE_PX` from the left edge of the screen is never a swipe: that edge is iOS's
// "back", and the app must not take it (spec §8). A tap never moves `SLOP_PX`, and a long press
// is cancelled by any move past `MOVE_TOLERANCE_PX`, so the three do not overlap with a swipe.
const SWIPE = {
  EDGE_PX: 24,
  SLOP_PX: 10,
  DOMINANCE: 1.5,
  COMMIT_PX: 72,
  /** How far the face follows the finger, and the width of the panel behind it („Komentarz"). */
  PANEL_PX: 88,
  /** The same for „Widziane" (frame HM4: 88 wide, as „Komentarz"). */
  SEEN_PANEL_PX: 88,
} as const;

type Reveal = "seen" | "comment";

interface Drag {
  pointerId: number;
  x: number;
  y: number;
  /** Undecided until the finger has moved `SLOP_PX`; then a swipe or not. */
  mode: "undecided" | "swipe" | "none";
  dx: number;
}

/** A duration token's value in ms, read from the document's computed style (`350ms` or `0.35s`); 0 if unreadable. */
function tokenMs(name: string): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const value = Number.parseFloat(raw);
  if (Number.isNaN(value)) return 0;
  return raw.endsWith("ms") ? value : value * 1000;
}

export function TransactionRow({
  row,
  ref,
  showDate = false,
  searchPosition,
}: {
  row: RowView;
  ref?: Ref<HTMLLIElement>;
  searchPosition?: number;
  /** The date goes before the account in the bottom line („18 wrz · Lazur"): in an amount sort,
   * where there are no day lines to give it (transaction list spec §4.6). A search or a filter on the
   * stream has day lines and the row does not (#231). */
  showDate?: boolean;
}) {
  const drawer = useCategoryDrawer();
  const navigate = useNavigate();
  const shown = drawer.apply(row);
  const selected = drawer.isSelected(row.id);
  // The comment line: the part's comment on a split row listed under a category that has one, else the whole comment (AC78).
  const commentLine = commentLineOf(shown);

  const press = useRef<Press | null>(null);
  const drag = useRef<Drag | null>(null);
  const face = useRef<HTMLDivElement>(null);
  // Which panel is showing behind the face while a swipe is on its way.
  const [reveal, setReveal] = useState<Reveal | null>(null);
  // Set when a swipe has just ended: the click that may follow the finger lifting belongs to it.
  const swiped = useRef(false);
  // Set when a long press has just started selection mode: the click that follows the finger
  // lifting, if one comes, belongs to the press and must not toggle the row it just selected.
  const pressedLong = useRef(false);

  const endPress = useCallback(() => {
    if (press.current === null) return;
    clearTimeout(press.current.timer);
    press.current = null;
  }, []);
  useEffect(() => endPress, [endPress]);

  function moveFace(dx: number) {
    if (face.current === null) return;
    face.current.style.transition = "none";
    face.current.style.transform = dx === 0 ? "" : `translateX(${dx}px)`;
  }

  // The panel stays mounted under the returning face until the return has finished: the duration is the
  // token's, read at runtime, and a timer waits for it (never `transitionend`). Reduced motion clears it at once.
  const revealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelRevealClear = useCallback(() => {
    if (revealTimer.current === null) return;
    clearTimeout(revealTimer.current);
    revealTimer.current = null;
  }, []);
  useEffect(() => cancelRevealClear, [cancelRevealClear]);

  function springBack() {
    cancelRevealClear();
    const wait = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : tokenMs("--duration-base");
    if (wait > 0) {
      revealTimer.current = setTimeout(() => {
        revealTimer.current = null;
        setReveal(null);
      }, wait);
    } else {
      setReveal(null);
    }
    if (face.current === null) return;
    // The standard's return (AC30): `duration-base` with `ease-enter`; reduced motion is 0 s through the global rule.
    face.current.style.transition = "transform var(--duration-base) var(--ease-enter)";
    face.current.style.transform = "";
  }

  // What a swipe in this direction would do here: right marks the row seen, and is offered only on a row
  // that is new to this member (#230, AC4); left opens the comment drawer.
  function offered(dx: number): Reveal | null {
    if (dx > 0) return shown.isNew ? "seen" : null;
    if (dx < 0) return "comment";
    return null;
  }

  function onPointerDown(event: PointerEvent<HTMLLIElement>) {
    pressedLong.current = false;
    swiped.current = false;
    endPress();
    drag.current = null;
    if (drawer.selecting || !event.isPrimary || event.button !== 0) return;
    // The edge belongs to the system's "back" (spec §8): no swipe starts there.
    if (event.clientX >= SWIPE.EDGE_PX) {
      drag.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        mode: "undecided",
        dx: 0,
      };
    }
    const origin = { target: event.target, clientY: event.clientY };
    press.current = {
      x: event.clientX,
      y: event.clientY,
      timer: setTimeout(() => {
        press.current = null;
        drag.current = null;
        pressedLong.current = true;
        // #229: the press is the action, and no click follows it; its own pointer is the context.
        notePointerAction(origin);
        trackAction("multi_select_started", { via: "long_press" });
        drawer.beginSelection(row);
      }, LONG_PRESS_MS),
    };
  }

  function onPointerMove(event: PointerEvent<HTMLLIElement>) {
    if (press.current !== null) {
      const moved = Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y);
      if (moved > MOVE_TOLERANCE_PX) endPress();
    }
    const current = drag.current;
    if (current === null || current.pointerId !== event.pointerId || current.mode === "none") return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (current.mode === "undecided") {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE.SLOP_PX) return;
      if (Math.abs(dx) < SWIPE.DOMINANCE * Math.abs(dy)) {
        current.mode = "none";
        return;
      }
      current.mode = "swipe";
      endPress();
      // Keep the finger's moves and its release, even when it leaves the row.
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    current.dx = dx;
    // A new swipe during a return is not cut off by the old return's timer.
    cancelRevealClear();
    const showing = offered(dx);
    setReveal(showing);
    // A direction the row does not offer does not move it; the others follow the finger up to the
    // panel's width and then only a third as fast.
    const size = Math.abs(dx);
    const panel = showing === "seen" ? SWIPE.SEEN_PANEL_PX : SWIPE.PANEL_PX;
    const eased = size <= panel ? size : panel + (size - panel) / 3;
    moveFace(showing === null ? 0 : Math.sign(dx) * eased);
  }

  function onPointerUp(event: PointerEvent<HTMLLIElement>) {
    endPress();
    const current = drag.current;
    drag.current = null;
    if (current === null || current.pointerId !== event.pointerId || current.mode !== "swipe") return;
    swiped.current = true;
    const action = offered(current.dx);
    springBack();
    if (action === null || Math.abs(current.dx) < SWIPE.COMMIT_PX || drawer.selecting) return;
    // A completed swipe (#230, AC6): its own pointer is the action's context, as no click follows it.
    notePointerAction(event);
    trackAction("row_swiped", { direction: action === "seen" ? "right" : "left", screen: currentScreen(), ...rowContext(shown) });
    if (action === "seen") drawer.markSeen(shown);
    else drawer.openComment(shown);
  }

  function onPointerCancel() {
    endPress();
    if (drag.current?.mode === "swipe") springBack();
    drag.current = null;
  }

  // Taken before the badge's own handler, so that in selection mode a tap on the badge selects the
  // row and does not open the drawer.
  function onClickCapture(event: MouseEvent<HTMLLIElement>) {
    if (swiped.current) {
      swiped.current = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (pressedLong.current) {
      pressedLong.current = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (drawer.selecting) {
      event.preventDefault();
      event.stopPropagation();
      drawer.toggle(row);
    }
  }

  // A badge or the „+n" chip of a split row (split spec AC17, CZĘŚCI spec §4.8, AC75): the details in edit mode. The
  // address of the list goes along in `wroc`, as it does to the details and to the cash screen, so that the details'
  // „‹" and a save come back here.
  function openSplit() {
    const here = `${window.location.pathname}${window.location.search}`;
    // Opening the details clears „new" (spec §4.6), as the row's own tap does: recorded for the lists drawn on return.
    drawer.markOpened(row.id);
    // And to this place on it (#117).
    rememberPlace(here);
    navigate.push(`/transakcje/${row.id}?edycja=czesci&wroc=${encodeURIComponent(here)}`);
  }

  function onClick(event: MouseEvent<HTMLLIElement>) {
    if (event.defaultPrevented || drawer.selecting) return;
    // The badge, and anything else that is a control, has its own meaning for a tap.
    if ((event.target as Element).closest("button, a") !== null) return;
    const here = `${window.location.pathname}${window.location.search}`;
    // Opening the details clears „new" (spec §4.6): recorded for the lists drawn on return (Back); nothing repaints before the details appear.
    drawer.markOpened(row.id);
    // „‹" and the browser's Back come back to this place on the screen (#117).
    rememberPlace(here);
    navigate.push(`/transakcje/${row.id}?wroc=${encodeURIComponent(here)}`);
    if (shown.isNew) trackAction("detail_action", { action: "mark_seen_auto", ...rowContext(shown) });
    if (searchPosition !== undefined) trackAction("search_result_opened", { position: countBucket(searchPosition) });
  }

  return (
    <li
      ref={ref}
      // How the screen finds its rows when it comes back to its place (`ROW_ATTRIBUTE`, #117).
      data-track="transaction-open"
      data-row-id={row.id}
      data-new={shown.isNew ? "true" : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onPointerLeave={endPress}
      onClickCapture={onClickCapture}
      onClick={onClick}
      onContextMenu={(event) => {
        // A long press opens the browser's own menu on some devices; the row's long press is ours.
        if (drawer.selecting || press.current !== null || pressedLong.current) {
          event.preventDefault();
        }
      }}
      // No text selection and no iOS callout: a long press on text would otherwise start a text
      // selection and not selection mode. `pan-y`: the page scrolls under a vertical drag and a
      // sideways one is ours (the swipes); a pinch still zooms.
      className={`relative overflow-hidden rounded-control select-none [-webkit-touch-callout:none] [touch-action:pan-y_pinch-zoom] ${
        selected ? "ring-2 ring-accent" : ""
      }`}
    >
      {/* What a swipe opens, drawn behind the face and uncovered as it slides (frame 02). */}
      {reveal === "seen" && <SwipePanel side="left" label="Widziane" />}
      {reveal === "comment" && <SwipePanel side="right" label="Komentarz" />}
      <div
        ref={face}
        className={`press-row relative flex flex-col gap-[5px] ${shown.isNew ? "bg-new-bg" : "bg-surface"} px-3 py-2.5`}
      >
        <div className="flex items-start gap-2.5">
          {drawer.selecting && (
            // No handler of its own: the tap, or the keyboard's click, is the row's (`onClickCapture`).
            <button
              type="button"
              role="checkbox"
              aria-checked={selected}
              aria-label={`Zaznacz: ${shown.title}, ${shown.amount}`}
              className={`mt-px flex size-6 shrink-0 items-center justify-center rounded-full border-2 focus-ring ${
                selected ? "press-accent border-accent bg-accent text-white" : "press border-line bg-surface"
              }`}
            >
              {selected && (
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <IconGeometry name="check" />
                </svg>
              )}
            </button>
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-[5px]">
            <div className="t-body flex items-center gap-2 font-semibold break-words text-ink">
              {shown.isNew && (
                // New to this member (job 2, §4.2): a slate dot, never green.
                <span
                  aria-hidden="true"
                  className="size-[7px] shrink-0 rounded-full bg-new-ink"
                />
              )}
              <span className="min-w-0">{shown.title}</span>
            </div>
            <PairedWithLine name={shown.pairedWith} />
            {shown.description !== null && (
              <div className="t-meta truncate text-ink-muted">{shown.description}</div>
            )}
            <div className="flex min-w-0 items-center gap-[7px]">
              {shown.split !== null ? (
                <SplitBadges
                  split={shown.split}
                  listedUnder={shown.listedUnder}
                  selecting={drawer.selecting}
                  onOpen={openSplit}
                />
              ) : shown.categoryName === null || shown.colorGroup === null ? (
                <NoCategoryBadge
                  selecting={drawer.selecting}
                  onOpen={() => drawer.open(shown)}
                />
              ) : (
                <CategoryBadge
                  name={shown.categoryName}
                  tint={tintClasses(shown.colorGroup)}
                  selecting={drawer.selecting}
                  onOpen={() => drawer.open(shown)}
                />
              )}
              <span
                className={`t-meta text-ink-muted ${
                  // A split row's account gives way only after both badges reached their minimum (P7: the
                  // badges give way; #204: never past the row, which would push the one-off icon off it).
                  shown.split !== null ? "min-w-0 shrink truncate" : "truncate"
                }`}
              >
                {showDate ? `${shortDateLabel(shown.resolvedDate)} · ${shown.accountName}` : shown.accountName}
              </span>
              {shown.budgetMarks?.oneOff === true && (
                // #204: a piece is flagged a one-off — the icon alone, no word (frame L1 `Y8s06i`).
                <span data-one-off role="img" aria-label="Jednorazowy" className="flex shrink-0 text-ink-muted">
                  <ZapIcon size={12} />
                </span>
              )}
              {shown.outsideTotals === true && (
                // #145 W2: a category that counts in no total („Wypłata gotówki”); the details
                // screen's words for a pair.
                <span data-outside-totals className="t-meta shrink-0 whitespace-nowrap text-ink-muted">
                  · nie liczy się do sum
                </span>
              )}
            </div>
          </div>
          {shown.split !== null && wholeOf(shown.split, shown.listedUnder) !== null ? (
            // Listed under one of its categories: that part's amount, and the whole beneath (AC19).
            <div className="flex shrink-0 flex-col items-end gap-[3px]">
              <RowAmount amount={shown.amount} pending={shown.pending} className="t-strong" />
              <span data-split-whole className="t-meta whitespace-nowrap text-ink-muted">
                z {shown.split.wholeUnsigned}
              </span>
            </div>
          ) : (
            <RowAmount amount={shown.amount} pending={shown.pending} className="t-strong" />
          )}
        </div>
        {shown.budgetMarks?.pinLabel != null && (
          // #204: the item a piece is pinned to, directly above the comment line and shaped like it
          // (frame L1 `ADFH0`): the pin, then the item's name (or „{n} pozycje”) cut off with an ellipsis.
          <div data-pin-line className="t-meta flex items-center gap-1.5 text-ink-muted">
            <PinIcon size={12} className="shrink-0" />
            <span className="min-w-0 truncate">{shown.budgetMarks.pinLabel}</span>
          </div>
        )}
        {commentLine !== null && (
          // One line, the first of the comment, cut off with an ellipsis (spec §4.2, AC17).
          <div data-comment-line className="t-meta flex items-center gap-1.5 text-ink-muted">
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="shrink-0"
              aria-hidden="true"
            >
              <IconGeometry name="message-square" />
            </svg>
            <span className="min-w-0 truncate">{firstLine(commentLine)}</span>
          </div>
        )}
      </div>
    </li>
  );
}

// „z <whole amount>" is drawn when the row's amount is a part's: it is listed under a category the
// split has a part in. The text is the server's (`SplitView.wholeUnsigned`); this only decides.
function wholeOf(split: SplitView, listedUnder: string | null): string | null {
  if (listedUnder === null) return null;
  return split.parts.some((part) => part.categoryId === listedUnder) ? split.wholeUnsigned : null;
}

// The badges of a split row (frame P7): the account name and the „+n" chip never shrink; the badges
// share what is left, the longer name cut with „…" first while the shorter keeps its natural width
// (/pm-cpo's fidelity review, 2026-10-09). Every one of them opens the details in edit mode. The length of a name
// stands for its width; a tie cuts the first (the larger part). In selection mode they are not a
// way anywhere and not offered to the keyboard: the row's circle is the control there.
function SplitBadges({
  split,
  listedUnder,
  selecting,
  onOpen,
}: {
  split: SplitView;
  listedUnder: string | null;
  selecting: boolean;
  onOpen: () => void;
}) {
  const { shown, more } = badgesOf(split.parts, listedUnder);
  const second = shown[1];
  const cut = second !== undefined && second.categoryName.length > shown[0]!.categoryName.length ? 1 : 0;
  return (
    <>
      {shown.map((part, index) => (
        <button
          key={part.categoryId}
          type="button"
          data-split-badge
          data-track="row-split"
          tabIndex={selecting ? -1 : undefined}
          onClick={onOpen}
          className={`press ${HIT_AREA} focus-ring flex items-center rounded-full px-[9px] py-1 t-meta font-semibold ${tintClasses(part.colorGroup)} ${
            shown.length === 1
              ? "max-w-[70%] min-w-0"
              : // Two badges: the longer name gives way, the shorter keeps its natural width (frame P7),
                // bounded so that an extreme pair still leaves the longer one a few letters (min 56 px).
                // The shorter one gives way too, but after it and slower (#204: a long account name plus the
                // one-off icon pushed the icon off the row). Whole weights (100, 10, the account 1): a sum of
                // unfrozen weights under 1 distributes only that fraction of the overflow (CSS flexbox §9.7).
                index === cut
                ? "min-w-14 shrink-[100]"
                : "max-w-[50%] min-w-14 shrink-[10]"
          }`}
        >
          <span className="min-w-0 truncate">{part.categoryName}</span>
        </button>
      ))}
      {more > 0 && (
        <button
          type="button"
          data-split-more
          data-track="row-split"
          aria-label={`Podział na kategorie, jeszcze ${more}`}
          tabIndex={selecting ? -1 : undefined}
          onClick={onOpen}
          className={`press ${HIT_AREA} focus-ring flex shrink-0 items-center rounded-full px-[7px] py-1 t-meta font-bold ${tintClasses("neutral")}`}
        >
          +{more}
        </button>
      )}
    </>
  );
}

// The badge keeps its own width up to 70% of the line and the account name gives way, so a long
// account name does not cut the category to "Zakup…".
//
// In selection mode a badge is not a way into the drawer and is not offered to the keyboard: the
// row's circle is the control there.
function CategoryBadge({
  name,
  tint,
  selecting,
  onOpen,
}: {
  name: string;
  tint: string;
  selecting: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      aria-haspopup={selecting ? undefined : "dialog"}
      tabIndex={selecting ? -1 : undefined}
      data-track="row-category"
      onClick={onOpen}
      className={`press ${HIT_AREA} focus-ring flex max-w-[70%] shrink-0 items-center gap-1 rounded-full px-[9px] py-1 t-meta font-semibold ${tint}`}
    >
      <span className="min-w-0 truncate">{name}</span>
      <svg
        width="10"
        height="10"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="shrink-0"
        aria-hidden="true"
      >
        <IconGeometry name="chevron-down" />
      </svg>
    </button>
  );
}

// The outlined "+ Bez kategorii" badge of an uncategorised row (spec §4.3).
function NoCategoryBadge({ selecting, onOpen }: { selecting: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      aria-haspopup={selecting ? undefined : "dialog"}
      tabIndex={selecting ? -1 : undefined}
      data-track="row-category"
      onClick={onOpen}
      className={`press ${HIT_AREA} focus-ring flex shrink-0 items-center gap-1 rounded-full border border-accent bg-surface px-[9px] py-1 t-meta font-bold text-accent`}
    >
      <svg
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <IconGeometry name="plus" />
      </svg>
      Bez kategorii
    </button>
  );
}

// The panel under a sliding row: the green „Widziane" at the left edge, uncovered by a swipe to the right
// (frame HM4: 88 wide, the eye 22 and the word 12 / 700, 4 apart, as „Komentarz”); the dark „Komentarz" at the right edge,
// uncovered by a swipe to the left (frame 02: 88 wide, 22 and 12). It says what the swipe does and is no
// control of its own: the swipe is the gesture.
function SwipePanel({ side, label }: { side: "left" | "right"; label: string }) {
  const seen = side === "left";
  return (
    <div
      aria-hidden="true"
      data-swipe-panel={seen ? "seen" : "comment"}
      className={`swipe-panel absolute inset-y-0 flex flex-col items-center justify-center t-caption font-bold text-white ${
        seen ? "left-0 w-[88px] gap-1 bg-accent" : "right-0 w-[88px] gap-1 bg-ink-muted"
      }`}
    >
      {seen ? (
        <EyeIcon size={22} />
      ) : (
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <IconGeometry name="message-square" />
        </svg>
      )}
      {label}
    </div>
  );
}
