"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { isPinned, PINNED_BAR_HEIGHT_PX } from "@/lib/transakcje/stream-ui";

// The pinned bar (transaction list spec §4.4, frame L2; owner 2026-10-28 for Miesiąc): a screen's top row
// collapses into a small bar as the window scrolls. Transakcje's was the first; Miesiąc's month row (Przepływ
// and Budżet) is the same bar, so the mechanism, the sizes and the motion live here once.
//
// THE COLLAPSE. Both are always on the page. The full row is in the flow and scrolls away; the bar is `fixed`,
// opaque, pinned at `--top-band` (directly under the top band of the home-screen app, `components/top-band.tsx`;
// the top of the viewport in a browser tab), and shows with a short fade (150 ms, none under reduced motion) once
// the row has scrolled `PIN_AFTER_PX` past its place. While it shows, the full row is `inert` and `aria-hidden`,
// and while it does not, the bar is, so the screen has one title and one switcher at any time. The bar is never
// moved by a transform, so its box is the same whether it is shown or not (`followOffsetPx` on Transakcje reads
// where it ends). Its height is `PINNED_BAR_HEIGHT_PX`: padding 6 top and 10 bottom around the 28 px compact
// controls, and the 1 px rule under it.
//
// "Its place": a row that is the first thing on its screen (Transakcje) pins after the window has scrolled
// `PIN_AFTER_PX`; a row with something above it (Miesiąc's Przepływ | Budżet switch, which scrolls away) pins
// after the same distance counted from where the row starts, so the bar replaces the row when the row reaches
// the top, never while it is still in view below the bar.

/** The bar's title (frame L2): the full row's title, small. */
export const PINNED_TITLE = "t-headline text-ink";

/** Whether the bar shows: the window's scroll, read once per frame and once on mount (a reload can come back
 * already scrolled). With `row`, the distance the row sits below the top of its `main` is taken off first. */
export function usePinned(row?: RefObject<HTMLElement | null>): boolean {
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      setPinned(isPinned(window.scrollY - leadOf(row?.current ?? null)));
    };
    const onScroll = () => {
      if (frame === 0) frame = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame !== 0) window.cancelAnimationFrame(frame);
    };
  }, [row]);
  return pinned;
}

/** How far the row's top sits below the start of its `main`'s content; both move with the scroll, so this does
 * not depend on it. 0 without a row, or for a row that is not in a `main`. */
function leadOf(row: HTMLElement | null): number {
  const main = row?.closest("main") ?? null;
  if (row === null || main === null) return 0;
  const padding = Number.parseFloat(window.getComputedStyle(main).paddingTop) || 0;
  return Math.max(0, row.getBoundingClientRect().top - main.getBoundingClientRect().top - padding);
}

/** The bar itself; `children` is its one row, laid out title left, controls right. Extra `data-*` attributes
 * (Transakcje's `data-pinned-bar`) go on the bar. */
export function PinnedBar({
  pinned,
  children,
  ...data
}: {
  pinned: boolean;
  children: ReactNode;
  [attribute: `data-${string}`]: string;
}) {
  return (
    <div
      {...data}
      aria-hidden={!pinned}
      inert={!pinned}
      style={{ height: `${PINNED_BAR_HEIGHT_PX}px` }}
      className={`fixed inset-x-0 top-[var(--top-band)] z-30 mx-auto w-full max-w-[390px] border-b border-line bg-surface px-4 pt-[6px] pb-[10px] transition-[opacity,visibility] duration-150 motion-reduce:transition-none ${
        pinned ? "visible opacity-100" : "invisible opacity-0"
      }`}
    >
      <div className="flex items-center justify-between gap-3">{children}</div>
    </div>
  );
}

/** A full row and its bar, for a screen whose row is drawn on the server (Miesiąc, Przepływ): `children` is the
 * full row's content inside a `div` with `className`, `bar` the bar's. */
export function PinnedRow({
  className,
  children,
  bar,
  ...data
}: {
  className: string;
  children: ReactNode;
  bar: ReactNode;
  [attribute: `data-${string}`]: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  const pinned = usePinned(row);
  return (
    <>
      <div ref={row} aria-hidden={pinned} inert={pinned} className={className}>
        {children}
      </div>
      <PinnedBar pinned={pinned} {...data}>
        {bar}
      </PinnedBar>
    </>
  );
}
