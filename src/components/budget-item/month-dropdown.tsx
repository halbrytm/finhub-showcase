"use client";

import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { monthLabel } from "@shared/calendar.ts";

// The month field's picker on a wide screen (task E5 round 5; the owner on the laptop, via /pm-cpo): a
// dropdown drawn under the field it belongs to, where the phone has the sheet (`month-sheet.tsx`, B4c).
// The same months as the sheet: a payment the plan's year, a refund the plan's year and the next
// (AC30). A list, in calendar order, each month named as the field names it („Maj”; the next year's
// with its year: „Styczeń 2028”).
//
// It is drawn inside the element that holds the field (`position: relative`, the parent of this
// element), so it scrolls with the panel. Arrows, Home and End move between the months; Enter picks
// the one with the cursor; the cursor starts on the month the row has, or else this month. Escape
// closes the dropdown and only it: the key is marked handled (`preventDefault`), which the side panel
// leaves alone (`side-panel.tsx`). A press outside closes it too, except on the field itself, which
// toggles it (the host's `onClick`). Pointer events, not focus loss, because Safari does not focus a
// button that is pressed.

export function MonthDropdown({
  label,
  planYear,
  withNextYear,
  selected,
  onPick,
  onClose,
}: {
  /** „Miesiąc płatności” / „Miesiąc zwrotu”. */
  label: string;
  planYear: number;
  /** A refund's dropdown: the next year too. */
  withNextYear: boolean;
  /** The month the row has now, or `null` for a new row. */
  selected: { month: number; yearOffset: 0 | 1 } | null;
  onPick: (month: number, yearOffset: 0 | 1) => void;
  onClose: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const pick = useRef(onPick);
  const close = useRef(onClose);
  useEffect(() => {
    pick.current = onPick;
    close.current = onClose;
  });

  // The field the dropdown belongs to: the button before it in the element that holds both.
  function focusField() {
    list.current?.parentElement?.querySelector<HTMLElement>(":scope > button")?.focus({ preventScroll: true });
  }

  useEffect(() => {
    const element = list.current;
    if (element === null) return;
    const holder = element.parentElement;
    // The cursor: the row's own month, else this month of the plan's year, else the first.
    const options = element.querySelectorAll<HTMLElement>('[role="option"]');
    const now = new Date();
    const start =
      element.querySelector<HTMLElement>('[aria-selected="true"]') ??
      (now.getFullYear() === planYear
        ? element.querySelector<HTMLElement>(`[data-offset="0"][data-month="${now.getMonth() + 1}"]`)
        : null) ??
      options[0] ??
      null;
    element.scrollIntoView({ block: "nearest" });
    start?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      focusField();
      close.current();
    };
    const onPress = (event: PointerEvent) => {
      if (holder !== null && event.target instanceof Node && holder.contains(event.target)) return;
      close.current();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPress);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPress);
    };
  }, [planYear]);

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const options = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]'));
    const at = options.indexOf(document.activeElement as HTMLElement);
    let next: number | null = null;
    if (event.key === "ArrowDown") next = Math.min(options.length - 1, at + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, at - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = options.length - 1;
    else if (event.key === "Tab") {
      // Leaves the dropdown for the field, as a select does.
      event.preventDefault();
      focusField();
      close.current();
      return;
    }
    if (next === null) return;
    event.preventDefault();
    options[next]?.focus();
  }

  const offsets: (0 | 1)[] = withNextYear ? [0, 1] : [0];
  return (
    <div
      ref={list}
      role="listbox"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="absolute top-full left-0 z-30 mt-1 max-h-[264px] w-max min-w-[max(100%,180px)] overflow-y-auto overscroll-contain rounded-card border border-card-line bg-surface py-1 shadow-pop"
    >
      {offsets.map((offset) => (
        <div key={offset} role="group" aria-label={String(planYear + offset)} className={offset === 1 ? "mt-1 border-t border-line pt-1" : undefined}>
          {Array.from({ length: 12 }, (_, index) => {
            const month = index + 1;
            const year = planYear + offset;
            const name = monthLabel(`${year}-${String(month).padStart(2, "0")}`);
            const on = selected !== null && selected.month === month && selected.yearOffset === offset;
            return (
              <button
                key={month}
                type="button"
                role="option"
                aria-selected={on}
                tabIndex={-1}
                data-month={month}
                data-offset={offset}
                onClick={() => {
                  focusField();
                  pick.current(month, offset);
                }}
                className={`flex h-9 w-full items-center px-3 text-left t-body focus-ring ${
                  on ? "bg-accent-soft font-bold text-accent" : "press font-semibold text-ink"
                }`}
              >
                {offset === 0 ? (name.split(" ")[0] ?? name) : name}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
