"use client";

import { useEffect, type RefObject } from "react";
import { fitSheet } from "./viewport-fit";

// Thin DOM wiring for `fitSheet`: reads `window.visualViewport`, and while a keyboard is up sets
// `--sheet-bottom` and `--sheet-h` on the dialog and `data-keyboard`. The sheet's classes read the
// variables with a fallback to the layout it has without a keyboard, so removing them (keyboard
// closed) puts the sheet back at the bottom of the screen.
export function useKeyboardFit(dialog: RefObject<HTMLDialogElement | null>) {
  useEffect(() => {
    const element = dialog.current;
    const viewport = window.visualViewport;
    if (!element || !viewport) return;

    function apply() {
      if (!element || !viewport) return;
      const fit = fitSheet({
        layoutHeight: window.innerHeight,
        visualHeight: viewport.height,
        visualOffsetTop: viewport.offsetTop,
        scale: viewport.scale,
      });
      if (fit.keyboardUp) {
        element.style.setProperty("--sheet-bottom", `${fit.bottom}px`);
        element.style.setProperty("--sheet-h", `${fit.height}px`);
        element.setAttribute("data-keyboard", "");
      } else {
        element.style.removeProperty("--sheet-bottom");
        element.style.removeProperty("--sheet-h");
        element.removeAttribute("data-keyboard");
      }
    }

    apply();
    viewport.addEventListener("resize", apply);
    viewport.addEventListener("scroll", apply);
    return () => {
      viewport.removeEventListener("resize", apply);
      viewport.removeEventListener("scroll", apply);
    };
  }, [dialog]);
}
