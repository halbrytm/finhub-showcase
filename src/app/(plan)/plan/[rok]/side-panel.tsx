"use client";

import { useEffect, useRef, type ReactNode } from "react";

// The planning screen's side panel (task E5; frames W2 `m9TQJe`, W5 `WRJHd`): on the right over the
// grid, 400 px wide (399.5 px and the 1 px left border, `card-line` = card-line), the canvas colour,
// padding 20/24/24. The grid stays visible and usable beside it (W5 note: „Siatka zostaje widoczna”),
// so it is not modal and has no backdrop. On a phone it is the full screen (§4.10: „W2/W5 open full
// screen”). It slides in by 16 px and fades, 200 ms, opacity and transform only, none under reduced
// motion. Escape closes it, unless a window or sheet opened from it is the one Escape is for.

export function SidePanel({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("dialog[open]") !== null) return;
      close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <aside
      ref={panel}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      className="fixed inset-0 z-40 overflow-y-auto overscroll-contain bg-canvas px-6 pt-5 pb-6 outline-none transition-[opacity,transform] duration-(--duration-fast) ease-enter starting:translate-x-4 starting:opacity-0 motion-reduce:transition-none md:left-auto md:w-[400px] md:border-l md:border-card-line"
    >
      {children}
    </aside>
  );
}
