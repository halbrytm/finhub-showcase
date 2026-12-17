/**
 * Package 1 task 1d (#117): back from a transaction's details — the back link, the browser's Back — returns to the
 * same place in the list: the rows that were paged in are still there and the window is where it was. Owner's test
 * note: „zescrollowałem do połowy miesiąca… po cofnięciu wróciłem na górę strony”. Written by /cto before the build.
 */
import { expect, test, type Page } from "@playwright/test";
import { STATE_PATHS, bankRow, connect, gotoHydrated, previousMonth, resetHousehold, row, scrollAsMember, warsawToday } from "./_support";

const sql = connect();
test.use({ storageState: STATE_PATHS.member, locale: "pl-PL", timezoneId: "Europe/Warsaw" });
test.afterAll(async () => { await sql.end(); });

const marker = `Invented-place-${crypto.randomUUID().slice(0, 6)}`;
const today = warsawToday();
const labels: string[] = [];

test.beforeAll(async () => {
  await resetHousehold();
  await sql`delete from public.transactions`;
  const current = today.slice(0, 7);
  const months = [current, previousMonth(current), previousMonth(previousMonth(current))];
  let n = 0;
  for (const month of months) {
    for (let d = 1; d <= 50; d++) {
      const day = month === current ? today : `${month}-${String(1 + (d % 27)).padStart(2, "0")}`;
      const label = `${marker}-${String(n++).padStart(3, "0")}`;
      labels.push(label);
      await bankRow(sql, label, { date: day, amount: 100 + d });
    }
  }
});

async function pageIn(page: Page, count: number) {
  while (await page.locator("main li").count() < count) {
    const before = await page.locator("main li").count();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect.poll(() => page.locator("main li").count()).toBeGreaterThan(before);
  }
}

/** The label of the first row whose top is below the pinned bar, and where it is. */
async function anchor(page: Page) {
  return page.evaluate((m) => {
    const items = [...document.querySelectorAll("main li")] as HTMLElement[];
    const hit = items.find((li) => li.getBoundingClientRect().top > 120 && li.textContent?.includes(m));
    const label = hit?.textContent?.match(new RegExp(`${m}-\\d{3}`))?.[0] ?? null;
    return { label, top: hit ? Math.round(hit.getBoundingClientRect().top) : null, y: Math.round(window.scrollY) };
  }, marker);
}

async function openDetailsOf(page: Page, label: string) {
  await row(page, label).getByText(label, { exact: true }).click();
  await page.waitForURL(/\/transakcje\/[0-9a-f-]{36}/);
}

for (const how of ["back link", "browser Back"] as const) {
  test(`Transakcje: deep in the stream, details, then ${how} — same rows held, same place`, async ({ page }) => {
    await gotoHydrated(page, "/transakcje");
    await pageIn(page, 120);
    await row(page, labels[95]!).scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -200));
    await scrollAsMember(page);
    await page.waitForTimeout(400);
    const before = await anchor(page);
    const held = await page.locator("main li").count();
    expect(before.y).toBeGreaterThan(2000);
    await openDetailsOf(page, before.label!);
    if (how === "back link") await page.locator("main a").first().click();
    else await page.goBack();
    await page.waitForURL(/\/transakcje(\?|$)/);
    await page.waitForTimeout(800);
    expect(await page.locator("main li").count()).toBeGreaterThanOrEqual(held);
    const after = await anchor(page);
    expect(after.label).toBe(before.label);
    expect(Math.abs(after.top! - before.top!)).toBeLessThanOrEqual(40);
  });
}

test("Home: scrolled down, details, then the back link — same place", async ({ page }) => {
  await gotoHydrated(page, "/");
  await page.evaluate(() => window.scrollTo(0, Math.max(0, document.body.scrollHeight - window.innerHeight * 1.5)));
  await page.waitForTimeout(400);
  const before = await anchor(page);
  expect(before.y).toBeGreaterThan(300);
  await openDetailsOf(page, before.label!);
  await page.locator("main a").first().click();
  await page.waitForURL((url) => url.pathname === "/");
  await page.waitForTimeout(800);
  const after = await anchor(page);
  expect(after.label).toBe(before.label);
  expect(Math.abs(after.top! - before.top!)).toBeLessThanOrEqual(40);
});

// #142: reuse #117's stream fixtures; phone viewport and real production navigation.
const tabBar = (page: Page) => page.getByRole("navigation", { name: "Nawigacja główna" });

test("T1/T5 #142: re-tap after paging older months reaches current month without losing search or filters", async ({ page }) => {
  await gotoHydrated(page, `/transakcje?q=${marker}&kierunek=wydatki`);
  await pageIn(page, 120);
  await row(page, labels[95]!).scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(2000);
  await scrollAsMember(page);
  const held = await page.locator("main li").count();
  const requests: string[] = [];
  page.on("request", r => { if (r.resourceType() === "document" || r.url().includes("/wiersze")) requests.push(r.url()); });
  await tabBar(page).getByRole("link", { name: "Transakcje" }).click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await expect(row(page, labels[0]!)).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("miesiac")).toBe(today.slice(0, 7));
  expect(new URL(page.url()).searchParams.get("q")).toBe(marker);
  expect(new URL(page.url()).searchParams.get("kierunek")).toBe("wydatki");
  expect(await page.locator("main li").count()).toBeGreaterThanOrEqual(held);
  expect(requests).toEqual([]);
});

for (const mode of ["stream", "one-month", "amount sort", "category sort"] as const) {
  test(`T1/T5 #142 reload: older ${mode} reaches current month keeping filters, search and mode`, async ({ page }) => {
    const params = new URLSearchParams({ miesiac: previousMonth(today.slice(0, 7)), q: marker, kierunek: "wydatki" });
    if (mode === "one-month") params.set("zakres", "miesiac");
    if (mode === "amount sort") params.set("sort", "kwota-malejaco");
    if (mode === "category sort") params.set("sort", "kategorie");
    // Hold the newer-page fetch at a realistic network failure: otherwise the stream may have
    // already loaded the current month above the fold before the tap, proving only a scroll.
    if (mode === "stream") await page.route("**/transakcje/wiersze?**", route =>
      new URL(route.request().url()).searchParams.has("przed") ? route.abort() : route.continue());
    await gotoHydrated(page, `/transakcje?${params}`);
    await expect(row(page, labels[0]!)).toHaveCount(0);
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(300);
    await scrollAsMember(page);
    await expect(row(page, labels[0]!)).toHaveCount(0);
    await tabBar(page).getByRole("link", { name: "Transakcje" }).click();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await expect(row(page, labels[0]!)).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get("miesiac")).toBe(today.slice(0, 7));
    const after = new URL(page.url()).searchParams;
    for (const [key, value] of params) if (key !== "miesiac") expect(after.get(key)).toBe(value);
    await expect(page.getByRole("searchbox")).toHaveValue(marker);
    // A second tap at the current month must still be handled after the reload/unmount.
    await tabBar(page).getByRole("link", { name: "Transakcje" }).click();
    await expect(row(page, labels[0]!)).toBeVisible();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  });
}

test("T2 #142: Home re-tap reaches the top", async ({ page }) => {
  await gotoHydrated(page, "/");
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(300);
  await tabBar(page).getByRole("link", { name: "Home" }).click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await expect(page).toHaveURL("/");
});

test("T2 #142: Miesiąc re-tap reaches the top but keeps the chosen past month", async ({ page }) => {
  const month = previousMonth(today.slice(0, 7));
  await gotoHydrated(page, `/miesiac?miesiac=${month}`);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(100);
  await tabBar(page).getByRole("link", { name: "Miesiąc" }).click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  expect(new URL(page.url()).searchParams.get("miesiac")).toBe(month);
});

for (const from of ["another tab", "details"] as const) {
  test(`T3/T4 #142: tab tap from ${from} is a fresh visit at the top and current month`, async ({ page }) => {
    await gotoHydrated(page, "/transakcje");
    await pageIn(page, 120);
    await row(page, labels[95]!).scrollIntoViewIfNeeded();
    await page.evaluate(() => scrollBy(0, -200));
    await scrollAsMember(page);
    await page.waitForTimeout(400);
    const before = await anchor(page);
    expect(before.y).toBeGreaterThan(2000);
    if (from === "another tab") {
      await tabBar(page).getByRole("link", { name: "Więcej" }).click();
      await expect(page).toHaveURL(/\/wiecej$/);
    } else await openDetailsOf(page, before.label!);
    await tabBar(page).getByRole("link", { name: "Transakcje" }).click();
    await page.waitForURL(/\/transakcje(\?|$)/);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await expect(row(page, labels[0]!)).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get("miesiac") ?? today.slice(0, 7)).toBe(today.slice(0, 7));
  });
}


test("T3 #142 adversarial: entering Transakcje from a past Miesiąc starts that month without restoring its remembered place", async ({ page }) => {
  const month = previousMonth(today.slice(0, 7));
  // Leave a genuine remembered position deep inside M, through details, without a document
  // navigation that would clear the browser's memory. A tab visit must not restore that place.
  await gotoHydrated(page, `/transakcje?miesiac=${month}`);
  await row(page, labels[95]!).scrollIntoViewIfNeeded();
  await scrollAsMember(page);
  await expect.poll(() => new URL(page.url()).searchParams.get("miesiac")).toBe(month);
  const heading = page.locator(`[data-month-header="${month}"]`);
  await expect.poll(async () => (await heading.boundingBox())!.y).toBeLessThan(-300);
  const before = await anchor(page);
  await openDetailsOf(page, before.label!);
  await tabBar(page).getByRole("link", { name: "Miesiąc" }).click();
  await page.waitForURL(/\/miesiac$/);
  await page.getByRole("button", { name: "Poprzedni miesiąc" }).click();
  await page.waitForURL(url => url.pathname === "/miesiac" && url.searchParams.get("miesiac") === month);
  await tabBar(page).getByRole("link", { name: "Transakcje" }).click();
  await page.waitForURL(/\/transakcje(\?|$)/);
  await expect.poll(() => new URL(page.url()).searchParams.get("miesiac")).toBe(month);
  // The start of M is a visual anchor, not scrollY=0: newer rows can be loaded above it.
  // M's heading must sit immediately below the pinned bar, followed by M's newest fixture
  // (day 27, generated above), rather than the row remembered partway through the month.
  await expect.poll(async () => {
    const top = (await heading.boundingBox())?.y;
    const bar = await page.locator("[data-pinned-bar]").boundingBox();
    return top === undefined || bar === null ? Infinity : Math.abs(top - (bar.y + bar.height));
  }).toBeLessThanOrEqual(2);
  await expect(row(page, labels[75]!)).toBeInViewport();
  await expect(row(page, before.label!)).not.toBeInViewport();
});
