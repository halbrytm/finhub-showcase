"use client";

import type { ReactNode } from "react";

// The room the category screen holds for a part that depends on the row or the selection (#119,
// /pm-cpo 2026-10-15): the toggle, the bulk overwrite warning, „Pokaż zaznaczone". It is held from the
// first paint by an invisible holder as tall as the part can be, and the part, when it arrives, is
// drawn over it and fades in.
//
// A part that arrives hidden (no toggle; no row categorised; no row) gives its room back with a
// 200 ms height animation — but only when no finger was on the screen as it arrived, and none had
// touched it in the 300 ms before (`screenIsQuiet`); otherwise the gap stays until the screen closes,
// so nothing moves under a finger. The decision is taken once, by the drawer, when the part arrives.
// Reduced motion: the room is given back at once, under the same rule.

/** How long after a touch the screen still counts as touched. */
export const QUIET_AFTER_MS = 300;

let touches = 0;
let pressed = false;
let lastAt = Number.NEGATIVE_INFINITY;

/** Watches touches and presses on the category screen's root while it is open; returns the cleanup. */
export function watchTouches(element: HTMLElement): () => void {
  const onTouch = (event: TouchEvent) => {
    touches = event.touches.length;
    lastAt = performance.now();
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "touch") return; // counted by the touch events, which last through a scroll
    pressed = true;
    lastAt = performance.now();
  };
  const onPointerUp = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    pressed = false;
    lastAt = performance.now();
  };
  const options = { passive: true } as const;
  element.addEventListener("touchstart", onTouch, options);
  element.addEventListener("touchend", onTouch, options);
  element.addEventListener("touchcancel", onTouch, options);
  element.addEventListener("pointerdown", onPointerDown, options);
  element.addEventListener("pointerup", onPointerUp, options);
  element.addEventListener("pointercancel", onPointerUp, options);
  return () => {
    element.removeEventListener("touchstart", onTouch);
    element.removeEventListener("touchend", onTouch);
    element.removeEventListener("touchcancel", onTouch);
    element.removeEventListener("pointerdown", onPointerDown);
    element.removeEventListener("pointerup", onPointerUp);
    element.removeEventListener("pointercancel", onPointerUp);
    touches = 0;
    pressed = false;
    lastAt = Number.NEGATIVE_INFINITY;
  };
}

/** No finger or button is down on the category screen, and none was in the last `QUIET_AFTER_MS`. Read
 * when a part arrives, never while rendering. */
export function screenIsQuiet(): boolean {
  return touches === 0 && !pressed && performance.now() - lastAt >= QUIET_AFTER_MS;
}

/**
 * A held room. `holder` is laid out invisibly and gives the room its height; `children`, when given,
 * is the part that arrived, drawn over it with a fade. `collapse` gives the room back (for a part that
 * arrived hidden, when the screen was quiet): its height and `collapsedClass` — a negative margin that
 * takes back the container's gap above it — are animated away.
 */
export function ReservedRoom({
  holder,
  children,
  collapse,
  collapsedClass,
}: {
  holder: ReactNode;
  children: ReactNode;
  collapse: boolean;
  collapsedClass: string;
}) {
  return (
    <div
      className={`grid transition-[grid-template-rows,margin-top] duration-200 ease-out motion-reduce:transition-none ${
        collapse ? `grid-rows-[0fr] overflow-hidden ${collapsedClass}` : "grid-rows-[1fr]"
      }`}
    >
      <div className="grid min-h-0">
        <div aria-hidden="true" className="invisible [grid-area:1/1]">
          {holder}
        </div>
        {children !== null && children !== undefined && children !== false && (
          <div className="arrive [grid-area:1/1]">{children}</div>
        )}
      </div>
    </div>
  );
}
