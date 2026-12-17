// The arithmetic that sizes and places a bottom sheet while the on-screen keyboard is up. Pure: no
// DOM, no window. `use-keyboard-fit.ts` reads the measurements and applies the result.
//
// Why it exists: iOS Safari does not shrink the layout viewport (nor `dvh`) when the keyboard opens;
// only the visual viewport shrinks, and it may also be panned (`offsetTop`). A sheet anchored to the
// bottom of the layout viewport therefore sits behind the keyboard. MDN, "Visual Viewport API":
// `height`, `offsetTop` and `scale` of `window.visualViewport`, with `resize` and `scroll` events on it.

export interface ViewportMeasures {
  /** Height of the layout viewport, `window.innerHeight`: unchanged by the keyboard on iOS. */
  layoutHeight: number;
  /** `visualViewport.height`. */
  visualHeight: number;
  /** `visualViewport.offsetTop`: how far the visual viewport is panned down inside the layout one. */
  visualOffsetTop: number;
  /** `visualViewport.scale`: above 1 when the member has pinch-zoomed. */
  scale: number;
}

export type SheetFit =
  | { keyboardUp: false }
  | {
      keyboardUp: true;
      /** Gap, in px, between the sheet's bottom edge and the bottom of the layout viewport: the
       * sheet's bottom edge lands on the keyboard's top edge. */
      bottom: number;
      /** The sheet's height in px, fixed so that it does not shrink around a shorter list. */
      height: number;
    };

/** The least the visual viewport must have lost, in px, to count as a keyboard. The shortest
 * on-screen keyboards are over 200 px; browser toolbars that slide away change it by less. */
export const KEYBOARD_MIN_PX = 120;

/** The share of the visible area a sheet may take, as the 92dvh it has without a keyboard. */
export const SHEET_SHARE = 0.92;

export function fitSheet(m: ViewportMeasures): SheetFit {
  const values = [m.layoutHeight, m.visualHeight, m.visualOffsetTop, m.scale];
  // A zero scale or a visual viewport above the layout one is not a measurement anything can be
  // placed by; treat it as no keyboard, and the next `resize` or `scroll` measures again.
  if (
    values.some((value) => !Number.isFinite(value)) ||
    m.visualHeight <= 0 ||
    m.scale <= 0 ||
    m.visualOffsetTop < 0
  ) {
    return { keyboardUp: false };
  }
  // A pinch-zoomed page also has a smaller visual viewport; that is not a keyboard.
  if (m.scale > 1.01) return { keyboardUp: false };
  if (m.layoutHeight - m.visualHeight < KEYBOARD_MIN_PX) return { keyboardUp: false };

  const keyboardTop = m.visualOffsetTop + m.visualHeight;
  return {
    keyboardUp: true,
    bottom: Math.max(0, Math.round(m.layoutHeight - keyboardTop)),
    height: Math.max(0, Math.floor(m.visualHeight * SHEET_SHARE)),
  };
}
