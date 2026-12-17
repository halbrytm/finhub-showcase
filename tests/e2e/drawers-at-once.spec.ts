/**
 * Package 1 task 1e (#119, light tier, /cto): the category sheets open with their list at once; only what depends
 * on the row or the selection arrives later (/pm-cpo, 2026-10-15). The server's answers are held back so the
 * in-between state can be seen.
 */
import { expect, test, type Page } from "@playwright/test";
import { STATE_PATHS, bankRow, category, categoryScreen, connect, gotoHydrated, longPress, resetHousehold, row, warsawToday } from "./_support";

const sql = connect();
test.use({ storageState: STATE_PATHS.member, locale: "pl-PL", timezoneId: "Europe/Warsaw" });
test.afterAll(async () => { await sql.end(); });

const token = crypto.randomUUID().slice(0, 6);
const catA = `Invented drawer A ${token}`;
const catB = `Invented drawer B ${token}`;
const ids: Record<string, string> = {};
const month = warsawToday().slice(0, 7);

test.beforeAll(async () => {
  await resetHousehold();
  ids.a = await category(sql, catA);
  ids.b = await category(sql, catB);
  await bankRow(sql, `${token} ticked`, { categoryId: ids.a, amount: 500, merchantKey: `invented-${token}`, merchantSource: "description" });
  await bankRow(sql, `${token} plain 1`, { amount: 300 });
  await bankRow(sql, `${token} plain 2`, { amount: 200 });
});

async function hold(page: Page, path: RegExp, ms: number) {
  await page.route(path, async (route) => {
    await new Promise((r) => setTimeout(r, ms));
    await route.fallback();
  });
}

test("single drawer: the list and the row's tick are on the first paint while the toggle is still on its way", async ({ page }) => {
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${token}`);
  await hold(page, /\/transakcje\/kategorie\?/, 3000);
  await row(page, `${token} ticked`).getByRole("button", { name: catA }).click();
  const sheet = categoryScreen(page);
  await expect(sheet).toBeVisible({ timeout: 500 });
  await expect(sheet.getByRole("button", { name: catB, exact: true })).toBeVisible({ timeout: 500 });
  await expect(sheet.locator('[aria-current="true"]').filter({ hasText: catA }).first()).toBeVisible({ timeout: 500 });
  await expect(sheet.getByRole("switch", { name: /Zapamiętaj/ })).toHaveCount(0);
  await expect(sheet.getByRole("switch", { name: /Zapamiętaj/ })).toBeVisible({ timeout: 5000 });
});

test("single drawer: a pick before the toggle lands is held (glint) and applied when it lands", async ({ page }) => {
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${token}`);
  await hold(page, /\/transakcje\/kategorie\?/, 2500);
  await row(page, `${token} plain 1`).getByRole("button", { name: "Bez kategorii" }).click();
  const sheet = categoryScreen(page);
  await sheet.getByRole("searchbox").fill(catB);
  await sheet.getByRole("button", { name: catB, exact: true }).click();
  await expect(page.locator("[data-loading-glint]")).toHaveAttribute("data-phase", "shown", { timeout: 1000 });
  const before = await sql`select category_id from public.transactions where merchant_display = ${`${token} plain 1`}`;
  expect(before[0]!.category_id).toBeNull();
  await expect.poll(async () => (await sql`select category_id from public.transactions where merchant_display = ${`${token} plain 1`}`)[0]!.category_id, { timeout: 8000 }).toBe(ids.b);
  await expect(page.getByRole("button", { name: "Cofnij" })).toBeVisible();
});

test("bulk drawer: the list is there at once; the warning arrives later in its reserved room", async ({ page }) => {
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${token}`);
  await longPress(row(page, `${token} ticked`));
  await row(page, `${token} plain 2`).click();
  await expect(page.getByText("Zaznaczono 2")).toBeVisible();
  await hold(page, /\/transakcje\/zbiorcza\?/, 3000);
  await page.getByRole("button", { name: /^Przypisz ·/ }).click();
  const drawer = page.getByRole("dialog", { name: "Kategoria zaznaczonych" });
  await expect(drawer.getByRole("button", { name: catB, exact: true }).first()).toBeVisible({ timeout: 500 });
  // Both selection bars are hidden while the category screen is open (found in the 1e shots: the bottom one was not).
  await expect(page.getByRole("toolbar", { name: "Działania na zaznaczonych" })).toBeHidden();
  await expect(drawer).not.toContainText("już kategorię");
  const listTop = await drawer.getByRole("searchbox").boundingBox();
  await expect(drawer).toContainText("1 z 2 ma już kategorię", { timeout: 6000 });
  const listTopAfter = await drawer.getByRole("searchbox").boundingBox();
  expect(Math.abs(listTopAfter!.y - listTop!.y)).toBeLessThanOrEqual(1);
});

// /pm-cpo's call (2026-10-15): a reserved room whose part arrives hidden collapses (200 ms) only if no touch is in
// progress on the sheet and none happened in the last 300 ms; otherwise the gap stays until the sheet closes.
async function openBulkOfPlain(page: Page, ms: number) {
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${token}`);
  await longPress(row(page, `${token} plain 1`));
  await row(page, `${token} plain 2`).click();
  await expect(page.getByText("Zaznaczono 2")).toBeVisible();
  await hold(page, /\/transakcje\/zbiorcza\?/, ms);
  await page.getByRole("button", { name: /^Przypisz ·/ }).click();
  return page.getByRole("dialog", { name: "Kategoria zaznaczonych" });
}

test("bulk: rooms whose parts arrive hidden collapse when the screen is quiet", async ({ page }) => {
  const drawer = await openBulkOfPlain(page, 1500);
  const before = (await drawer.getByRole("searchbox").boundingBox())!.y;
  await page.waitForTimeout(2500);
  const after = (await drawer.getByRole("searchbox").boundingBox())!.y;
  expect(after).toBeLessThan(before - 20);
});

test("bulk: a finger on the sheet when the counts land keeps the gap", async ({ page }) => {
  const drawer = await openBulkOfPlain(page, 1500);
  const before = (await drawer.getByRole("searchbox").boundingBox())!.y;
  // A press held down on the sheet (no pointerup) while the counts land.
  await drawer.evaluate((el) => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0, clientX: 100, clientY: 400 }));
  });
  await page.waitForTimeout(2500);
  const after = (await drawer.getByRole("searchbox").boundingBox())!.y;
  expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
});
