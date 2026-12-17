/**
 * The category screen (#102): the categorise critical path, its four entry points, its sections and
 * search, focus, scroll restore, Escape and the return to the cash screen. Which pair or flag a pick
 * writes is Vitest (tests/categorise: pick-rpc, memory-rules, set-mixed).
 */
import { expect, test, type Page } from "@playwright/test";
import {
  STATE_PATHS, bankRow, category, categoryScreen, choose, connect, fixtures, gotoHydrated, resetHousehold, row,
  earlierDayOfPreviousMonth, tokenColour, warsawToday,
} from "./_support";

const sql = connect();
const today = warsawToday();
const currentMonth = today.slice(0, 7);
test.use({ storageState: STATE_PATHS.member });
test.afterAll(async () => { await sql.end(); });

test.beforeAll(async () => {
  await resetHousehold();
  // A long list in a month of its own (not September's, which the preview test reads), and more
  // categories than the screen shows at once.
  for (let i = 0; i < 35; i++) {
    // Inserted long ago, so they are older than any `member_seen` baseline and never "new": a pick would
    // otherwise clear the new-dot, shrink the row and move the restored scroll by 2 px (/cto, 2026-10-14).
    await bankRow(sql, `Invented long row ${i}`, { date: "2026-05-12", amount: 100, insertedAt: new Date("2026-05-12T10:00:00Z") });
    await category(sql, `Invented phone category ${String(i).padStart(2, "0")}`);
  }
});

async function assertScreen(page: Page, label: string) {
  const screen = categoryScreen(page);
  await expect(screen).toBeVisible();
  await expect(screen).toContainText(label);
  await expect(screen.getByRole("button", { name: "Transakcje", exact: true })).toBeVisible();
  await expect(screen.getByRole("button", { name: /Anuluj|Wszystkie \d+ kategorii/ })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Nawigacja główna" })).toBeHidden();
  await expect(screen.getByRole("searchbox", { name: /Szukaj wśród/ })).not.toBeFocused();
  return screen;
}

for (const entry of ["list", "details", "description fallback"] as const) {
  test(`merchant-retro AC21a/D-5: ${entry} drawer names the merchant and other count; zero stays unchanged`, async ({ page }) => {
    const token = crypto.randomUUID().slice(0, 8);
    const label = `Wymyślony sklep ${token}`;
    const key = `INVENTED KEY ${token}`;
    const catName = `Invented home ${token}`;
    const cat = await category(sql, catName, { group: "dom" });
    const id = await bankRow(sql, `  ${label}  `, { merchantKey: key, merchantSource: "description", description: label });
    const other = await bankRow(sql, `Invented other ${token}`, { date: earlierDayOfPreviousMonth(), merchantKey: key, merchantSource: "description" });
    try {
      if (entry === "description fallback") await sql`update public.transactions set merchant_display = null, merchant_source = null where id = ${id}`;
      const open = async () => {
        if (entry === "details") {
          await gotoHydrated(page, `/transakcje/${id}`);
          await page.getByRole("button", { name: "Zmień" }).click();
        } else {
          await gotoHydrated(page, `/transakcje?miesiac=${currentMonth}&q=${encodeURIComponent(label)}`);
          await row(page, label).getByRole("button", { name: "Bez kategorii" }).click();
        }
        await expect(categoryScreen(page)).toContainText(label);
        await expect(categoryScreen(page).getByRole("switch", { name: "Zapamiętaj sprzedawcę" })).toHaveAttribute("aria-checked", "true");
      };
      await open();
      await choose(categoryScreen(page), catName);
      const toast = page.getByRole("status").filter({ hasText: `Zapamiętano: ${label} → ${catName}` });
      await expect(toast).toContainText(`Też 1 inna od ${label}`);
      const badge = entry === "details" ? page.locator("[data-category-badge]") : row(page, label).getByRole("button", { name: catName });
      await expect(badge).toBeVisible();
      expect(await badge.evaluate((el) => getComputedStyle(el).backgroundColor))
        .toBe(await page.evaluate(tokenColour, "--color-grp-dom-tint"));
      await toast.getByRole("button", { name: "Cofnij" }).click();
      await expect(page.getByRole("button", { name: "Cofnij", exact: true })).toHaveCount(0);
      if (entry === "details") await expect(page.locator("[data-category-badge]")).toHaveText("Bez kategorii");
      else await expect(row(page, label).getByRole("button", { name: "Bez kategorii" })).toBeVisible();
      // The second pick has nobody else to categorise: its toast must remain the pre-AC21a one.
      await sql`delete from public.transactions where id = ${other}`;
      await open();
      await choose(categoryScreen(page), catName);
      const zero = page.getByRole("status").filter({ hasText: `Zapamiętano: ${label} → ${catName}` });
      await expect(zero).toBeVisible();
      await expect(zero).not.toContainText("Też");
      await zero.getByRole("button", { name: "Cofnij" }).click();
      await expect(page.getByRole("button", { name: "Cofnij", exact: true })).toHaveCount(0);
      if (entry === "details") await expect(page.locator("[data-category-badge]")).toHaveText("Bez kategorii");
      else await expect(row(page, label).getByRole("button", { name: "Bez kategorii" })).toBeVisible();
    } finally {
      await sql`delete from public.transactions where id in (${id}, ${other})`;
      await sql`delete from public.merchant_categories where merchant_key = ${key}`;
      await sql`delete from public.categories where id = ${cat}`;
      await sql`delete from public.activity_log where entity_id in (${id}, ${other}) or new_value ->> 'merchant_key' = ${key} or old_value ->> 'merchant_key' = ${key}`;
    }
  });
}

test("K-AC1/K-AC2: badges on Transakcje, Home and Miesiąc, plus details Zmień, open the same screen, and back writes nothing", async ({ page }) => {
  const token = crypto.randomUUID().slice(0, 8);
  const current = `Invented current ${token}`;
  const previous = `Invented previous ${token}`;
  const currentId = await bankRow(sql, current);
  const previousId = await bankRow(sql, previous, { date: "2026-09-12" });
  await gotoHydrated(page, `/transakcje?miesiac=${currentMonth}&q=${token}`);
  await row(page, current).getByRole("button", { name: "Bez kategorii" }).click();
  let screen = await assertScreen(page, current);
  await screen.getByRole("button", { name: "Transakcje" }).click();
  await expect(screen).toHaveCount(0);
  await gotoHydrated(page, "/");
  await row(page, current).getByRole("button", { name: "Bez kategorii" }).click();
  screen = await assertScreen(page, current);
  await screen.getByRole("button", { name: "Transakcje" }).click();
  await gotoHydrated(page, "/miesiac?miesiac=2026-09");
  const preview = page.getByRole("heading", { name: "Bez kategorii w tym miesiącu" }).locator("xpath=ancestor::section");
  await row(preview, previous).getByRole("button", { name: "Bez kategorii" }).click();
  screen = await assertScreen(page, previous);
  await screen.getByRole("button", { name: "Transakcje" }).click();
  await gotoHydrated(page, `/transakcje/${currentId}`);
  await page.getByRole("button", { name: "Zmień" }).click();
  screen = await assertScreen(page, current);
  await screen.getByRole("button", { name: "Transakcje" }).click();
  await expect(screen).toHaveCount(0);
  const rows = await sql<{ id: string; category_id: string | null }[]>`
    select id, category_id from public.transactions where id in (${currentId}, ${previousId}) order by id`;
  expect(rows).toEqual([{ id: currentId, category_id: null }, { id: previousId, category_id: null }]
    .sort((a, b) => a.id.localeCompare(b.id)));
});

test("K-AC3/K-AC4/K-AC5/K-AC9: eight tiles, inline groups, empty-focus continuity, diacritic search, no match and clear", async ({ page }) => {
  const token = crypto.randomUUID().slice(0, 8);
  const label = `Invented picker ${token}`;
  const name = `Żródło ${token}`;
  await category(sql, name, { group: "dom" });
  await bankRow(sql, label);
  for (let i = 0; i < 9; i++) {
    const cat = await category(sql, `Invented frequent ${token} ${i}`, { group: "codzienne" });
    await bankRow(sql, `Invented use ${token} ${i}`, { categoryId: cat });
  }
  await gotoHydrated(page, `/transakcje?miesiac=${currentMonth}&q=${encodeURIComponent(label)}`);
  await row(page, label).getByRole("button", { name: "Bez kategorii" }).click();
  const screen = await assertScreen(page, label);
  const frequent = screen.getByRole("region", { name: "Najczęstsze" });
  await expect(frequent.getByRole("button")).toHaveCount(8);
  expect(await frequent.locator("ul").evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length)).toBe(2);
  await expect(screen.getByRole("region", { name: "Codzienne", exact: true })).toBeVisible();
  await expect(screen.getByRole("region", { name: "Dom" }).getByRole("button", { name })).toBeVisible();
  const search = screen.getByRole("searchbox", { name: /Szukaj wśród/ });
  await search.focus();
  await expect(frequent).toBeVisible();
  await expect(screen.getByRole("region", { name: "Dom" })).toBeVisible();
  await expect(screen.getByRole("region", { name: "Neutralne" })).toBeVisible();
  await search.fill(`zrodlo ${token}`);
  await expect(frequent).toHaveCount(0);
  await expect(screen.getByRole("region", { name: "Dom" })).toHaveCount(0);
  const result = screen.getByRole("button", { name, exact: true });
  await expect(result).toBeVisible();
  await expect(result).toContainText("Dom");
  await search.fill(`no-match-${token}`);
  await expect(screen.getByText("Brak pasujących kategorii", { exact: true })).toBeVisible();
  await expect(screen.getByRole("button", { name, exact: true })).toHaveCount(0);
  await search.fill("");
  await expect(frequent.getByRole("button")).toHaveCount(8);
  await expect(screen.getByRole("region", { name: "Dom" }).getByRole("button", { name })).toBeVisible();
  await expect(screen.getByRole("region", { name: "Neutralne" })).toBeVisible();
});

// ---- The long list (formerly phone-bugs.spec.ts) -------------------------------------------------

/**
 * Opens the category screen of the row shown at `position` (0 = the top one) of the long list.
 *
 * By position, not by name: the 35 seeded rows share one date, the list breaks that tie by `id desc`, and
 * the ids are random, so "Invented long row 6" lands anywhere from the top to the bottom of the list. At
 * the bottom `saved` is the page's bottom clamp, and a pick then shrinks the row by 2 px, so the clamp
 * drops with it and the restored scroll is 2427 for a `saved` of 2429 (reproduced with the last row;
 * about one run in five by name). The position keeps the target mid-list, well above the clamp.
 */
async function openCategory(page: Page, position = 5) {
  await gotoHydrated(page, "/transakcje?miesiac=2026-05&q=Invented%20long%20row");
  const labels = page.getByText(/^Invented long row \d+$/);
  await expect(labels).toHaveCount(35);
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const target = row(page, (await labels.nth(position).textContent())!);
  await target.scrollIntoViewIfNeeded();
  const saved = await page.evaluate(() => window.scrollY);
  await target.getByRole("button", { name: "Bez kategorii" }).click();
  const sheet = categoryScreen(page);
  await expect(sheet.getByRole("searchbox", { name: /Szukaj wśród/ })).toBeVisible();
  return { sheet, saved };
}

test("K-AC1/K-AC2/K-AC5: the category screen hides the shell, starts unfocused, and restores the list's scroll on back and on a pick; the account sheet pins the page", async ({ page }) => {
  // The long rows are older than any baseline a Home visit in this file sets, so none is "new" and a
  // pick never changes a row's height under the restored scroll.
  for (let i = 0; i < 2; i++) {
    const { sheet, saved } = await openCategory(page, 10);
    const search = sheet.getByRole("searchbox", { name: /Szukaj wśród/ });
    expect(await search.evaluate((el) => document.activeElement === el)).toBe(false);
    await expect(page.locator("[data-app-shell]")).toBeHidden();
    await expect(page.getByRole("navigation", { name: /Nawigacja/ })).toBeHidden();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    if (i === 0) {
      await sheet.getByRole("button", { name: "Transakcje" }).click();
    } else {
      await search.fill("Invented phone category 34");
      await sheet.getByRole("button", { name: /Invented phone category 34/ }).click();
    }
    await expect(sheet).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(saved);
  }
  // AC8 removes the unrelated account-choice sheet. Category-screen scroll-lock assertions
  // above remain; filters are now reached through their address, not a scroll-locked choice sheet.
  const address = new URL(page.url()); address.searchParams.set("konto", fixtures().ids.accounts!);
  await gotoHydrated(page, address.pathname + address.search);
  await expect(page.locator('[data-filter-button=top]')).toHaveAttribute('aria-label', 'Filtry, aktywne: 1');

});

test("K-AC2/K-AC1: Escape closes an unfocused category screen without a backdrop", async ({ page }) => {
  const { sheet } = await openCategory(page);
  expect(await sheet.getByRole("searchbox", { name: /Szukaj wśród/ }).evaluate((el) => document.activeElement === el)).toBe(false);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(page.locator("[data-app-shell]")).toBeVisible();
});

test("B2-1/#82: closing the category picker returns to the cash screen, not a nested sheet", async ({ page }) => {
  await gotoHydrated(page, "/wiecej");
  await page.getByRole("link", { name: /Transakcja gotówkowa/ }).click();
  await expect(page.getByRole("heading", { name: "Transakcja gotówkowa" })).toBeVisible();
  await page.getByRole("button", { name: "Kategoria Wybierz kategorię" }).click();
  const category = page.getByRole("dialog", { name: "Kategoria transakcji" });
  await expect(category).toBeVisible();
  await category.getByRole("button", { name: "Transakcja gotówkowa" }).click();
  await expect(category).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Transakcja gotówkowa" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Kwota" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.body.style.position)).toBe("");
  await page.getByRole("main").getByRole("link", { name: "Więcej" }).click();
  await expect(page).toHaveURL(/\/wiecej$/);
});
