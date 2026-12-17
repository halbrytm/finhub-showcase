"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

// The cross-fades of the savings screens (spec §4.4, AC22a): when what a place shows changes — a row's
// amount, the header, „brak danych” in place of a balance, the chart's scale between the two modes —
// the old content fades out while the new one fades in, in the same place (`savings-out` /
// `savings-in`, `globals.css`; 0 s under reduced motion, AC23). The same key again is no change and
// does not fade, and nothing fades on the first render: on entry everything is simply there.

/** How long the old content stays in the document: the fade's 200 ms (`--duration-fast`) and a frame to spare.
 * A keep-alive, not a motion, so a constant: reading the token here (`getComputedStyle` in the effect, wave B)
 * made the figures' cross-fade miss its start in 7 of 22 runs of savings AC22a, and 0 of 16 with this constant
 * (/cto, 2026-11-09). Under reduced motion the fade is 0 s and the old content is already invisible. */
const OLD_FOR_MS = 240;

interface Shown<T> {
  key: string;
  value: T;
  old: { key: string; value: T } | null;
  generation: number;
}

/**
 * What a cross-fading place draws: the current `value`, and while it fades out the one it replaced.
 * `generation` changes with every change, for keys; `fading` is true while the old one is drawn.
 */
export function useCrossFade<T>(key: string, value: T): { old: { key: string; value: T } | null; generation: number; fading: boolean } {
  const [shown, setShown] = useState<Shown<T>>({ key, value, old: null, generation: 0 });
  // A new key during render: keep the one shown as the old content (React's „storing information from
  // previous renders”), so that both are in the same commit and nothing flashes.
  // The key names the content: under one key the value drawn is the same, so the one kept is enough.
  if (shown.key !== key) {
    setShown({ key, value, old: { key: shown.key, value: shown.value }, generation: shown.generation + 1 });
  }

  const { old, generation } = shown;
  useEffect(() => {
    if (old === null) return;
    const timer = window.setTimeout(
      () => setShown((current) => (current.generation === generation ? { ...current, old: null } : current)),
      OLD_FOR_MS,
    );
    return () => window.clearTimeout(timer);
  }, [old, generation]);

  return { old, generation, fading: old !== null };
}

/** A text that cross-fades when it changes. `className` styles the place (alignment goes on it). */
export function FadeText({ text, className = "" }: { text: string; className?: string }) {
  const { old, generation, fading } = useCrossFade(text, text);
  return (
    <span className={`inline-grid ${className}`}>
      {old !== null && (
        <span key={`old:${generation}`} aria-hidden="true" className="savings-out pointer-events-none [grid-area:1/1]">
          {old.value}
        </span>
      )}
      <span key={`new:${generation}`} className={`[grid-area:1/1] ${fading ? "savings-in" : ""}`}>
        {text}
      </span>
    </span>
  );
}

// The list's rows sliding to their new places when a selected month changes the list's order (spec
// §4.4, AC22d; task S3, #162), by FLIP — no layout animation library:
//   - First: after every commit each row's layout top is kept (`offsetTop` within the list, which a
//     transform does not move, so the scroll position and a slide in progress never skew it).
//   - Last: after a commit that changed the order (the sequence of the rows' keys), each row's new top
//     is read before the browser paints (`useLayoutEffect`).
//   - Invert: each row that moved is put back where it was drawn — its old top plus whatever is left of
//     a slide it was still in (the computed transform, so an interrupted slide continues from where it
//     is instead of jumping) — by `translateY` with its transition switched off.
//   - Play: the transition is handed back to the row's class and the transform cleared, so the row
//     slides to its new place: `savings-move`, `transform 250ms ease-out` (`globals.css`), the same
//     class the chart's segments move with (AC22b).
// Only transforms animate. A commit that does not change the order moves nothing, even when a row above
// grew or shrank (a mode switch never reorders, AC2a); a row new to the list (an archived item's months)
// simply appears.
// Reduced motion (AC23): no movement at all — the hook does nothing, and `savings-move` is 0 s there anyway.

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

/** The list's rows: its direct children carrying `data-position`, keyed by it. */
function rowsOf(list: HTMLElement): HTMLElement[] {
  return Array.from(list.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement && child.dataset.position !== undefined,
  );
}

/** What is left of a slide the row is in: the vertical part of its computed transform, in px. */
function slideInProgress(row: HTMLElement): number {
  const transform = window.getComputedStyle(row).transform;
  if (transform === "" || transform === "none") return 0;
  return new DOMMatrixReadOnly(transform).m42;
}

/**
 * Slides the rows of `list` (its children with `data-position`, each with the class `savings-move`)
 * from their old places to their new ones whenever `keys` — the rows' keys in the order drawn — change
 * order. Call it in the component that renders the list, with the keys of the rows it renders.
 */
export function useReorderSlide(list: RefObject<HTMLElement | null>, keys: readonly string[]): void {
  const order = keys.join("\n");
  const tops = useRef<Map<string, number> | null>(null);
  const drawn = useRef<string | null>(null);

  // No dependency list on purpose: the tops are kept after every commit, so that a change of height
  // without a reorder (a longer second line in Zmiana) never leaves stale tops for the next reorder.
  useLayoutEffect(() => {
    const element = list.current;
    if (element === null) return;
    const rows = rowsOf(element);
    const before = tops.current;
    const reordered = before !== null && drawn.current !== null && drawn.current !== order;

    if (reordered && !window.matchMedia(REDUCED_MOTION).matches) {
      const moved: HTMLElement[] = [];
      for (const row of rows) {
        const was = before.get(row.dataset.position as string);
        if (was === undefined) continue;
        const shift = was + slideInProgress(row) - row.offsetTop;
        if (Math.abs(shift) < 0.5) continue;
        row.style.transition = "none";
        row.style.transform = `translateY(${shift}px)`;
        moved.push(row);
      }
      if (moved.length > 0) {
        // One forced layout, so the inverted places are applied before the transition is handed back.
        void element.offsetHeight;
        for (const row of moved) {
          row.style.transition = "";
          row.style.transform = "";
        }
      }
    }

    tops.current = new Map(rows.map((row) => [row.dataset.position as string, row.offsetTop]));
    drawn.current = order;
  });
}
