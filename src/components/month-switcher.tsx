"use client";

import { IconGeometry } from "@/components/icons";

import { trackAction } from "@/lib/usage/actions";
import { routeTemplate } from "@shared/usage/routes.ts";
import { useTransition } from "react";
import { LockIcon } from "@/components/month-lock/lock-icon";
import { useNavigate } from "@/components/navigation-provider";
import { MONTH_PARAM } from "@/lib/selected-month";

// The one month switcher (spec §4.2, R21): the month's name and year and a "‹" "›" pair. It is
// written to be the same component on Transakcje and on Miesiąc (AC6), so it knows nothing of
// either: the screen tells it which month is shown, which months lie either side of it, and where
// to go.
//
// `previous` and `next` are `null` when there is no such month, and the button is then disabled.
// The screen decides that, on the server, from `canGoBack` and `canGoForward` in
// `_shared/calendar.ts` (AC8): the bounds come from Warsaw time and the first month the app
// holds, not from the phone's clock.
//
// A closed month (AC7) is drawn with a padlock beside its name, on both screens. `closed` is only
// what the screen read: the switcher does not decide it, and the padlock is the same on either.
//
// The month lives in the address (`?miesiac=2026-09`). Going to another month keeps every other
// parameter, search and filters included, and replaces only that one.
//
// In the stream (transaction list spec §4.2) the month shown is not the address's: it follows the
// scroll, and a tap re-opens the list at another month in a way only that screen knows. It then
// passes `onGo`, which is called with the month instead of the link being followed; everything
// else is the same switcher.
export function MonthSwitcher({
  label,
  previous,
  next,
  basePath,
  query,
  closed = false,
  size = "regular",
  onGo,
}: {
  /** "Wrzesień 2026". */
  label: string;
  /** The month "‹" goes to (`YYYY-MM`), or `null` to disable it. */
  previous: string | null;
  /** The month "›" goes to, or `null` to disable it. */
  next: string | null;
  /** The screen's own path, `/transakcje`. */
  basePath: string;
  /** The screen's current search parameters, without the `?`. */
  query: string;
  /** True when the month shown is closed: a padlock is drawn beside its name (AC7). */
  closed?: boolean;
  /** `compact` is the pinned bar's switcher (transaction list frame L2): 28 px buttons, month in 13 px. */
  size?: "regular" | "compact";
  /** Takes the tap in place of the link to `basePath?query&miesiac=<month>`. */
  onGo?: (month: string) => void;
}) {
  const navigate = useNavigate();
  const [pending, startTransition] = useTransition();

  function go(month: string) {
    if (onGo !== undefined) {
      startTransition(() => onGo(month));
      trackAction("month_jump", { screen: routeTemplate(basePath), direction: month === previous ? "prev" : "next" });
      return;
    }
    const params = new URLSearchParams(query);
    params.set(MONTH_PARAM, month);
    startTransition(() => navigate.push(`${basePath}?${params.toString()}`, { scroll: false }));
    trackAction("month_jump", { screen: routeTemplate(basePath), direction: month === previous ? "prev" : "next" });
  }

  const compact = size === "compact";
  return (
    <div role="group" aria-label="Wybór miesiąca" aria-busy={pending} className="flex items-center gap-1.5">
      <button
        type="button"
        aria-label="Poprzedni miesiąc"
        data-track="month-prev"
        disabled={previous === null}
        onClick={() => previous !== null && go(previous)}
        className={compact ? ARROW_COMPACT : ARROW}
      >
        <Chevron direction="left" size={compact ? 13 : 16} />
      </button>
      <span
        aria-live="polite"
        className={
          compact
            ? "flex min-w-[100px] items-center justify-center gap-1 text-center t-small font-bold text-ink"
            : "flex min-w-[112px] items-center justify-center gap-1 text-center t-body font-semibold text-ink"
        }
      >
        {label}
        {closed && (
          <span role="img" aria-label="Miesiąc zamknięty" className="flex text-ink-muted">
            <LockIcon size={compact ? 12 : 16} strokeWidth={compact ? 2.5 : 2} />
          </span>
        )}
      </span>
      <button
        type="button"
        aria-label="Następny miesiąc"
        data-track="month-next"
        disabled={next === null}
        onClick={() => next !== null && go(next)}
        className={compact ? ARROW_COMPACT : ARROW}
      >
        <Chevron direction="right" size={compact ? 13 : 16} />
      </button>
    </div>
  );
}

// The frame's 34 px round button; a disabled one is drawn at `opacity-disabled`.
const ARROW =
  "press flex size-[34px] items-center justify-center rounded-full border border-line bg-surface text-ink disabled:opacity-(--opacity-disabled)";

// The pinned bar's: 28 px (frame L2).
const ARROW_COMPACT =
  "press flex size-[28px] items-center justify-center rounded-full border border-line bg-surface text-ink disabled:opacity-(--opacity-disabled)";

// Lucide chevron-left / chevron-right, as in the exported frames.
function Chevron({ direction, size }: { direction: "left" | "right"; size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <IconGeometry name={direction === "left" ? "chevron-left" : "chevron-right"} />
    </svg>
  );
}
