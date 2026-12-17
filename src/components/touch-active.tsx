"use client";

import { useEffect } from "react";

// iOS Safari applies `:active` styles only when a touch listener exists on the document or an
// ancestor of the element (the pressed state of spec §4.7). One passive no-op `touchstart`
// listener, added once for the whole app shell and never removed while the shell is mounted: it
// does nothing, and being passive it can never delay scrolling. Task #95 needs it for the Miesiąc
// lines; #99 reuses it for every other pressable element, so it belongs to the shell, not to a
// screen. Renders nothing.
function noop() {}

export function TouchActive() {
  useEffect(() => {
    document.addEventListener("touchstart", noop, { passive: true });
    return () => document.removeEventListener("touchstart", noop);
  }, []);
  return null;
}
