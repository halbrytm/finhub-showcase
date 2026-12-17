/** Screen helpers shared by every spec (#102): one copy of navigation, rows, gestures and the picker. */
import { expect, type Locator, type Page, type Request, type Response } from "@playwright/test";

const hydrated = () => document.documentElement.dataset.hydrated === "1";

/** No request for this long counts as quiet: Next's prefetch batches follow each other within 2–35 ms. */
const QUIET_MS = 150;
/** A page that is never quiet is left after this long anyway: a signed-out Transakcje page re-prefetches
 * through the login redirect every ~15 ms for as long as it is open (auth.spec.ts, 2026-10-18). */
const GIVE_UP_MS = 3_000;

/** Each page's requests still on their way, and when the last one started or ended. */
const traffic = new WeakMap<Page, { open: Set<Request>; last: number }>();

/** Starts counting a page's requests the first time a helper navigates it (before its first `goto`). */
function watchTraffic(page: Page) {
  const watched = traffic.get(page);
  if (watched) return watched;
  const state = { open: new Set<Request>(), last: Date.now() };
  const done = (request: Request) => { state.open.delete(request); state.last = Date.now(); };
  page.on("request", (request) => { state.open.add(request); state.last = Date.now(); });
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  traffic.set(page, state);
  return state;
}

/**
 * Before a document navigation leaves the page: wait until the page has had no request on its way for
 * `QUIET_MS`. A freshly hydrated screen prefetches its tab links in two batches (Next's route tree, then
 * its segments, a few ms apart); a `goto` started while those were being cancelled failed in WebKit with
 * "WebKit encountered an internal error" (details.spec.ts:51, a full run on 2026-10-18). Waiting for a
 * quiet page, as Playwright's `networkidle` does, is waiting for what the screen itself started.
 */
async function leaveQuietly(page: Page): Promise<void> {
  const state = watchTraffic(page);
  if (page.url() === "about:blank") return;
  const deadline = Date.now() + GIVE_UP_MS;
  while (Date.now() < deadline && (state.open.size > 0 || Date.now() - state.last < QUIET_MS)) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * `page.goto`, then wait until React has hydrated the whole page (`<html data-hydrated="1">`, set by
 * `src/app/hydrated-marker.tsx`). Playwright waits for a button to be visible and stable, not for it to
 * answer: a server-rendered client button ignores a tap until hydration. Client navigations (a tab, a
 * link, Back) render interactive at once and need no wait. The page being left is let finish its own
 * requests first (`leaveQuietly`).
 */
export async function gotoHydrated(page: Page, url: string): Promise<Response | null> {
  await leaveQuietly(page);
  const response = await page.goto(url);
  await page.waitForFunction(hydrated);
  return response;
}

/**
 * `page.reload`, then the same wait as `gotoHydrated` — but not `leaveQuietly` first. A reload re-reads
 * the address, and on Transakcje the address follows the screen (`miesiac`, AC36): waiting for the page
 * to settle changes which month is reloaded (miesiac.spec.ts:101, 5/5 with the wait, 2026-10-18).
 */
export async function reloadHydrated(page: Page): Promise<void> {
  watchTraffic(page);
  await page.reload();
  await page.waitForFunction(hydrated);
}

/**
 * A member's scroll: the input, then the window moving, as the browser delivers them. On Transakcje the
 * month follows the screen only after the member's own scroll (task 01, 2026-10-19): a test's
 * `window.scrollTo`/`scrollBy` alone is a scroll the app could have made, so a test that positions the
 * list that way calls this first. Mobile WebKit has no mouse wheel and Playwright no touch drag, and an
 * arrow key did not move the window mid-list (2026-10-19), so the wheel event is dispatched and the
 * window moved by its delta. Down, or up when the page is already at its bottom.
 */
export async function scrollAsMember(page: Page): Promise<void> {
  const moved = await page.evaluate(() => {
    const before = window.scrollY;
    const atBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
    const deltaY = atBottom ? -60 : 60;
    document.body.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY }));
    window.scrollBy({ top: deltaY, left: 0, behavior: "instant" });
    return window.scrollY !== before;
  });
  expect(moved).toBe(true);
  // The follow measures once per frame after the scroll event.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

/** The list row (`li`) whose title is exactly `label`, on Home, Transakcje or Miesiąc. */
export function row(scope: Page | Locator, label: string): Locator {
  return scope.getByText(label, { exact: true }).locator("xpath=ancestor::li");
}

/** Pointer events as a finger makes them: touch, primary, button 0. */
async function pointer(target: Locator, type: string, x: number, y: number, pointerId = 1) {
  await target.evaluate((el, e) => el.dispatchEvent(new PointerEvent(e.type, {
    bubbles: true, isPrimary: true, button: 0, pointerId: e.pointerId, pointerType: "touch",
    clientX: e.x, clientY: e.y,
  })), { type, x, y, pointerId });
}

/**
 * A long press on a list row: the finger goes down and stays until the row has entered selection mode
 * (its checkbox shows; the row's 500 ms timer fires while the finger is down), then lifts. Waiting on
 * the outcome, not on a fixed 650 ms, so a busy page cannot let the release arrive first.
 */
export async function longPress(target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  await target.scrollIntoViewIfNeeded();
  // Locator clicks use a native mouse even in phone emulation. A mouse left over the list after
  // the previous drawer click gets a trusted move/leave when scrolling repositions the rows. It
  // must finish BEFORE the invented touch starts, not cancel a different finger mid-hold (#110).
  // Keep the original outcome assertion; do not suppress any event the row actually receives.
  const page = target.page();
  await page.mouse.move(0, 0);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await pointer(target, "pointerdown", x, y);
  await expect(target.getByRole("checkbox")).toBeVisible();
  await pointer(target, "pointerup", x, y);
}

/**
 * A horizontal (or any) drag on a row, as dispatched touch PointerEvents: down at `startX`, one move,
 * up at `endX`. WebKit cannot capture an unregistered synthetic pointer, so the row's capture call is
 * made a no-op; the move and the release still target the same row.
 */
export async function swipe(target: Locator, startX: number, endX: number, startY = 300, endY = 301): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  await target.evaluate((el) => { el.setPointerCapture = () => {}; });
  await pointer(target, "pointerdown", startX, startY, 11);
  await pointer(target, "pointermove", endX, endY, 11);
  await pointer(target, "pointerup", endX, endY, 11);
}

/** The category screen for one transaction, by either of its titles. */
export function categoryScreen(page: Page): Locator {
  return page.getByRole("dialog", { name: /Kategoria transakcji|Zmiana kategorii/ });
}

/**
 * Search the open category screen (or bulk drawer, or part picker) and tap the named category.
 *
 * The search field is tapped before it is typed into, as a person does. That tap is what the screen
 * counts as a finger (`src/components/category-drawer/room.tsx`): a row's or a selection's part that
 * arrives within 300 ms of it keeps its room instead of collapsing it. `fill` alone touches nothing, so
 * the screen counted as quiet, the rooms collapsed with a 200 ms animation in the middle of the tap on
 * the result, and the tap landed where the tile had been (home.spec.ts:46, 2026-10-18: no write sent,
 * the bulk sheet still open).
 */
export async function choose(screen: Locator, name: string): Promise<void> {
  await screen.getByRole("searchbox").click();
  await screen.getByRole("searchbox").fill(name);
  await screen.getByRole("button", { name, exact: true }).click();
}
