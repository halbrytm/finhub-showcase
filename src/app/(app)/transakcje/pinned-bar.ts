import { FOLLOW_OFFSET_PX } from "@/lib/transakcje/stream-ui";

// Where the pinned bar ends, in viewport pixels (transaction list spec §4.2, §4.4, task 5): a month
// header whose top has reached this line has passed under the bar. The bar's height is
// `PINNED_BAR_HEIGHT_PX` and `FOLLOW_OFFSET_PX` is that height (`stream-ui.ts`); in the home-screen
// app the bar is pinned under the top band (`--top-band`, the status bar's safe area), and that is
// only known in the browser, so the line is read off the bar itself. The bar is never moved by a transform, so its box is the
// same whether it is shown or not. Without a bar on the page (not rendered yet) the constant stands.
// The list reads this to name the month on screen and to put the opening month's header at the top.

/** Marks the pinned bar, for `followOffsetPx` and for the tests. */
export const PINNED_BAR_ATTRIBUTE = "data-pinned-bar";

export function followOffsetPx(): number {
  const bar = document.querySelector(`[${PINNED_BAR_ATTRIBUTE}]`);
  if (bar === null) return FOLLOW_OFFSET_PX;
  const bottom = bar.getBoundingClientRect().bottom;
  return bottom > 0 ? bottom : FOLLOW_OFFSET_PX;
}
