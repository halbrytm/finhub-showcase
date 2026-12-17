"use client";

import { canGoBack, monthLabel, shiftMonth } from "@shared/calendar.ts";
import { MonthSwitcher } from "@/components/month-switcher";
import { useNavigate } from "@/components/navigation-provider";
import { jumpSearch } from "@/lib/transakcje/stream-ui";
import { noteJump, useFollowedMonth } from "./month-follow";

// The month switcher of the stream (transaction list spec §4.2, AC3, AC4, AC30). It names the month
// on screen — the one whose header last passed under the top of the viewport (`month-follow.tsx`) —
// and shows the padlock when that month is closed. Following the scroll navigates nothing.
//
// ‹ and › jump: the list re-opens with the last day of the previous or the next month, counted from
// the month named, at the top. That is a navigation that adds a history entry, as the links of the
// one-month switcher do; `jumpSearch` writes the address with a jump counter, because `miesiac` is
// not what makes the stream a new list (it follows the scroll) — the counter is.
export function StreamMonthSwitcher({
  query,
  currentMonth,
  closedMonths,
  size,
}: {
  /** The stream's parameters, without `miesiac` and the jump counter. */
  query: string;
  /** The newest month `›` can reach (Warsaw); the page decides it, not the phone's clock. */
  currentMonth: string;
  /** The months that are closed. */
  closedMonths: readonly string[];
  /** `compact` in the pinned bar (task 5). */
  size?: "regular" | "compact";
}) {
  const navigate = useNavigate();
  const month = useFollowedMonth();

  return (
    <MonthSwitcher
      label={monthLabel(month)}
      previous={canGoBack(month) ? shiftMonth(month, -1) : null}
      next={month < currentMonth ? shiftMonth(month, 1) : null}
      basePath="/transakcje"
      query={query}
      closed={closedMonths.includes(month)}
      size={size}
      onGo={(target) => {
        noteJump();
        navigate.push(`/transakcje?${jumpSearch(query, target, window.location.search)}`, { scroll: false });
      }}
    />
  );
}
