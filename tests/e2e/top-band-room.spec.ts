/**
 * Room on screen (owner, 2026-10-29, two defects seen on his phone):
 *   - the top band: in the home-screen app (`statusBarStyle: "default"`) the inset is 0 and the band is its 12 px
 *     floor, and every screen padded by the inset, so the band covered the top 8 pt (Miesiąc's Przepływ | Budżet
 *     switch was cut at rest). Playwright cannot enter `display-mode: standalone`, so the band is switched on
 *     exactly as that media query does, with the inset at 0, and each screen must start below it.
 *   - selection on Home: the room left for the taller bottom bar opened under the selected row's day, pushing
 *     the next day down, instead of at the end of the page.
 */
import { expect, test, type Page } from "@playwright/test";
import {
  STATE_PATHS, addDays, bankRow, category, connect, gotoHydrated, longPress, resetHousehold, row, warsawToday,
} from "./_support";

const sql = connect();
test.use({ storageState: STATE_PATHS.member });
test.beforeAll(resetHousehold);
test.afterAll(async () => { await sql.end(); });

const today = warsawToday();
const top = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => el.getBoundingClientRect().top + window.scrollY);

/** What `@media (display-mode: standalone)` in globals.css does, on a phone whose inset is 0. */
async function homeScreenApp(page: Page) {
  await page.addStyleTag({
    content: `:root { --top-band: max(0px, 12px); }
      .top-band { display: block; position: fixed; top: 0; left: 0; right: 0; height: var(--top-band); }`,
  });
}

async function bandBottom(page: Page): Promise<number> {
  const height = await page.locator("[data-top-band]").evaluate((el) => el.getBoundingClientRect().height);
  expect(height).toBe(12);
  return height;
}

test("top band: Miesiąc's view switch, Home's header and the category screen start below the 12 pt band of the home-screen app", async ({ page }) => {
  await bankRow(sql, "Invented band row", { date: today, merchantKey: "INVENTED BAND", merchantSource: "description", description: "Invented" });

  await gotoHydrated(page, "/miesiac");
  await homeScreenApp(page);
  const band = await bandBottom(page);
  expect(await top(page, 'nav[aria-label="Widok miesiąca"]')).toBeGreaterThanOrEqual(band);

  await gotoHydrated(page, "/");
  await homeScreenApp(page);
  expect(await top(page, "main")).toBeGreaterThanOrEqual(band);

  await row(page, "Invented band row").getByRole("button", { name: "Bez kategorii" }).click();
  const screen = page.getByRole("dialog").first();
  await expect(screen).toBeVisible();
  const firstChild = await screen.evaluate((el) => {
    const child = el.firstElementChild ?? el;
    return child.getBoundingClientRect().top;
  });
  expect(firstChild).toBeGreaterThanOrEqual(band);
});

test("selection on Home: the next day stays where it was, and the room for the bottom bar is at the end of the page", async ({ page }) => {
  const food = await category(sql, "Invented room food");
  await bankRow(sql, "Invented room today", { date: today, merchantKey: "INVENTED ROOM T", merchantSource: "description", description: "Invented" });
  for (let i = 0; i < 4; i++) {
    await bankRow(sql, `Invented room yesterday ${i}`, {
      date: addDays(today, -1), categoryId: food, categorySource: "merchant", merchantKey: `INVENTED ROOM Y${i}`,
      merchantSource: "description", description: "Invented",
    });
  }
  await gotoHydrated(page, "/");
  const yesterday = page.locator("main li").filter({ hasText: /^Invented room yesterday/ }).first();
  const before = await yesterday.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  const heightBefore = await page.evaluate(() => document.documentElement.scrollHeight);

  await longPress(row(page, "Invented room today"));
  await expect(page.getByText("Zaznaczono 1")).toBeVisible();
  expect(await yesterday.evaluate((el) => el.getBoundingClientRect().top + window.scrollY)).toBe(before);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThanOrEqual(heightBefore + 56);

  await page.getByRole("button", { name: "Anuluj" }).click();
  await expect(page.getByText("Zaznaczono 1")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(heightBefore);
});
