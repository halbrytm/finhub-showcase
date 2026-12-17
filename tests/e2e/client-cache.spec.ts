/**
 * #116 client cache (brief `.ai/review/client-cache-116-impl.md`): a screen seen in the last 5 minutes opens at once
 * from a tab with no request to the server, and a write made in the app empties the cache so no tab shows the figures
 * from before it. Only a browser shows these: the router's cache,
 * the tab tap, the timing.
 *
 * Every value is invented. `beforeAll` resets the household.
 */
import { expect, test, type Page } from "@playwright/test";
import { STATE_PATHS, bankRow, category, choose, connect, gotoHydrated, resetHousehold } from "./_support";

const sql = connect();
test.use({ storageState: STATE_PATHS.member });
test.beforeAll(resetHousehold);
test.afterAll(async () => { await sql.end(); });

const token = crypto.randomUUID().slice(0, 6);
const nav = (page: Page) => page.getByRole("navigation", { name: "Nawigacja główna" });
const listRow = (page: Page, label: string) => page.locator("main li").filter({ hasText: label });

/** Holds every router (RSC) request for `ms` from now on. */
async function slowRsc(page: Page, ms: number) {
  await page.route("**/*", async (route) => {
    if (route.request().headers()["rsc"] === "1") await new Promise((resolve) => setTimeout(resolve, ms));
    await route.fallback();
  });
}

test("a tab seen a moment ago opens at once, without waiting for the server, and without the glint", async ({ page }) => {
  const label = `Invented cached ${token}`;
  await bankRow(sql, label, { amount: 4321 });
  // Arrive by the tab, as a member does: the cache is keyed by the address the tab opens.
  await gotoHydrated(page, "/");
  await nav(page).getByRole("link", { name: "Transakcje" }).click();
  await page.waitForURL((url) => url.pathname === "/transakcje");
  await expect(listRow(page, label)).toBeVisible();
  await nav(page).getByRole("link", { name: "Home" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await expect(page.getByRole("heading", { name: /^Dziś/ })).toBeVisible();
  await slowRsc(page, 4000);
  await nav(page).getByRole("link", { name: "Transakcje" }).click();
  // The server is held for 4 s; the cached screen must be in place long before.
  await expect(listRow(page, label)).toBeVisible({ timeout: 1000 });
  expect(new URL(page.url()).pathname).toBe("/transakcje");
  await expect(page.locator("[data-loading-glint]")).toHaveAttribute("data-phase", "idle");
});

test("a cached revisit asks the server nothing: no router request for the screen", async ({ page }) => {
  const label = `Invented no request ${token}`;
  await bankRow(sql, label, { amount: 2222 });
  await gotoHydrated(page, "/");
  await nav(page).getByRole("link", { name: "Transakcje" }).click();
  await page.waitForURL((url) => url.pathname === "/transakcje");
  await expect(listRow(page, label)).toBeVisible();
  await nav(page).getByRole("link", { name: "Home" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await expect(page.getByRole("heading", { name: /^Dziś/ })).toBeVisible();
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.headers()["rsc"] === "1" && new URL(request.url()).pathname === "/transakcje" && !request.headers()["next-router-prefetch"]) {
      asked.push(request.url());
    }
  });
  await nav(page).getByRole("link", { name: "Transakcje" }).click();
  await page.waitForURL((url) => url.pathname === "/transakcje");
  await expect(listRow(page, label)).toBeVisible();
  await page.waitForTimeout(1500);
  expect(asked, "a screen seen a moment ago must come from the cache, with no refetch behind it").toEqual([]);
});

test("a write in the app empties the cache: the next tab never shows the figures from before it", async ({ page }) => {
  const label = `Invented purge ${token}`;
  const categoryName = `Invented purge category ${token}`;
  await bankRow(sql, label, { amount: 3333 });
  await category(sql, categoryName);
  await gotoHydrated(page, "/");
  await expect(listRow(page, label).getByRole("button", { name: "Bez kategorii" })).toBeVisible();
  await nav(page).getByRole("link", { name: "Transakcje" }).click();
  await page.waitForURL((url) => url.pathname === "/transakcje");
  await listRow(page, label).getByRole("button", { name: "Bez kategorii" }).click();
  await choose(page.getByRole("dialog"), categoryName);
  await expect(listRow(page, label).getByRole("button", { name: "Bez kategorii" })).toHaveCount(0);
  await slowRsc(page, 6000);
  await nav(page).getByRole("link", { name: "Home" }).click();
  // If the pick had left Home in the cache, Home would be in place by now, still uncategorised.
  await page.waitForTimeout(1500);
  if (new URL(page.url()).pathname === "/") {
    await expect(listRow(page, label).getByRole("button", { name: "Bez kategorii" }), "Home shown from before the pick").toHaveCount(0);
  }
  await page.waitForURL((url) => url.pathname === "/", { timeout: 10000 });
  await expect(listRow(page, label)).toBeVisible();
  await expect(listRow(page, label).getByRole("button", { name: "Bez kategorii" })).toHaveCount(0);
});

test("Back still returns at once, as before", async ({ page }) => {
  await gotoHydrated(page, "/wiecej");
  await nav(page).getByRole("link", { name: "Miesiąc" }).click();
  await page.waitForURL("**/miesiac**");
  await slowRsc(page, 4000);
  await page.goBack();
  await expect(page).toHaveURL(/\/wiecej$/, { timeout: 1000 });
});
