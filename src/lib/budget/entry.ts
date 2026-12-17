// The way into the budget month screen (owner, 2026-10-27; spec §4.10 „Entry point”): a Przepływ |
// Budżet switch at the top of the Miesiąc tab. The switch keeps the month.
//
// The choice is no longer remembered (owner, 2026-10-28): the Miesiąc tab always opens Przepływ.
// `VIEW_COOKIE`, `isBudgetView` and `rememberView` below are what remembered it (a cookie written by
// the switch, read by `/miesiac` to send a device on to Budżet); nothing in the app calls them any
// more. They stay only because `tests/budget-e1/entry.test.ts` imports them and the typecheck
// covers `tests/`; they go with that test. A cookie already on a device is read by nothing.

/** Where the budget month screen lives (D-1: inside `(app)`, under Miesiąc's tab). */
export const BUDGET_PATH = "/miesiac/budzet";

/** The planning grid of one year (spec §4.9, task E4; frame W1): its own route group, `(plan)`, with
 * its own wide layout, outside `(app)` (AC59). */
export const PLAN_GRID_PATH = "/plan";

export function planGridHref(year: number): string {
  return `${PLAN_GRID_PATH}/${year}`;
}

export const VIEW_COOKIE = "finhub-miesiac-widok";
export type MiesiacView = "przeplyw" | "budzet";

/** One year, renewed at every tap. */
const MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

export function isBudgetView(value: string | undefined): boolean {
  return value === "budzet";
}

/** Browser only: called by the switch's tap, before the navigation leaves. */
export function rememberView(view: MiesiacView): void {
  document.cookie = `${VIEW_COOKIE}=${view}; Path=/; Max-Age=${MAX_AGE_SECONDS}; SameSite=Lax`;
}

/** `budget_month_viewed.via` (`.ai/design/usage-events.md` → „Budżet”). */
export type BudgetVia = "segment" | "link" | "arrows" | "sheet";

// How the next budget month screen is reached, noted by the tap that goes there and taken by the
// screen when it shows; anything not noted (the tab, an address, a reload) is `link`. The month sheet's pick
// is `sheet` (#229).
let pendingVia: BudgetVia | null = null;

export function noteBudgetVia(via: BudgetVia): void {
  pendingVia = via;
}

export function takeBudgetVia(): BudgetVia {
  const via = pendingVia ?? "link";
  pendingVia = null;
  return via;
}
