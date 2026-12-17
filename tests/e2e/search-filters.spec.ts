/**
 * Owner's phone bug (2026-10-15, via /pm-cpo): a typed search, then Filtry → „Bez kategorii” → „Pokaż wyniki”
 * returns to the list without the filter; in the other order, switching the filter off does nothing.
 * Transaction list spec §4.5 (the pending address), AC12.
 */
import { expect, test, type Page } from "@playwright/test";
import { STATE_PATHS, bankRow, category, connect, gotoHydrated, previousMonth, resetHousehold, setClosed, warsawToday } from "./_support";

const sql = connect();
test.use({ storageState: STATE_PATHS.member, locale: "pl-PL", timezoneId: "Europe/Warsaw" });
test.afterAll(async () => { await sql.end(); });

const token = crypto.randomUUID().slice(0, 6);
const word = `podatek${token}`;
const older = `${previousMonth(previousMonth(warsawToday().slice(0, 7)))}-12`;

test.beforeAll(async () => {
  await resetHousehold();
  const cat = await category(sql, `Invented tax ${token}`, { group: "dom" });
  await bankRow(sql, `${word} categorised`, { categoryId: cat, amount: 700 });
  await bankRow(sql, `${word} uncategorised old`, { date: older, amount: 300 });
  await bankRow(sql, `other ${token}`, { amount: 100 });
});

async function typeSearch(page: Page) {
  await gotoHydrated(page, "/");
  await page.getByRole("navigation", { name: "Nawigacja główna" }).getByRole("link", { name: "Transakcje" }).click();
  await page.waitForURL("**/transakcje**");
  await page.getByRole("searchbox", { name: "Szukaj w całej historii" }).fill(word);
  await page.waitForURL((url) => url.searchParams.get("q") === word);
  await expect(page.getByText(`${word} categorised`, { exact: true })).toBeVisible();
}

const uncategorisedSwitch = (page: Page) => page.getByRole("switch", { name: /Bez kategorii/ });

for (const via of ["Pokaż wyniki", "Back"] as const) {
  test(`search first, then „Bez kategorii” applies (${via})`, async ({ page }) => {
    await typeSearch(page);
    await page.locator("[data-filter-button=top]").click();
    await expect(page.getByRole("heading", { name: "Filtry", exact: true })).toBeVisible();
    await uncategorisedSwitch(page).click();
    await expect(uncategorisedSwitch(page)).toHaveAttribute("aria-checked", "true");
    if (via === "Back") await page.goBack();
    else await page.getByRole("button", { name: "Pokaż wyniki" }).click();
    await expect(page.getByText(`${word} uncategorised old`, { exact: true })).toBeVisible();
    await expect(page.getByText(`${word} categorised`, { exact: true })).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("q")).toBe(word);
  });
}

test("filter on with a search, then switching it off brings the categorised match back", async ({ page }) => {
  await typeSearch(page);
  await page.locator("[data-filter-button=top]").click();
  await uncategorisedSwitch(page).click();
  await page.getByRole("button", { name: "Pokaż wyniki" }).click();
  await expect(page.getByText(`${word} categorised`, { exact: true })).toHaveCount(0);
  await page.locator("[data-filter-button=top]").click();
  await expect(uncategorisedSwitch(page)).toHaveAttribute("aria-checked", "true");
  await uncategorisedSwitch(page).click();
  await page.getByRole("button", { name: "Pokaż wyniki" }).click();
  await expect(page.getByText(`${word} categorised`, { exact: true })).toBeVisible();
});

test("search whose matches start months back (the switcher follows them), then „Bez kategorii” applies", async ({ page }) => {
  const far = `old${token}`;
  const months: string[] = [];
  let m = previousMonth(previousMonth(previousMonth(warsawToday().slice(0, 7))));
  for (let i = 0; i < 4; i++) { months.push(m); m = previousMonth(m); }
  for (const [i, month] of months.entries()) {
    for (let d = 1; d <= 12; d++) await bankRow(sql, `${far} ${i}-${d}`, { date: `${month}-${String(d + 10).padStart(2, "0")}`, amount: 100 + d, categoryId: d === 5 && i === 2 ? null : await category(sql, `c${token}${i}${d}`, { group: "dom" }) });
  }
  await gotoHydrated(page, "/");
  await page.getByRole("navigation", { name: "Nawigacja główna" }).getByRole("link", { name: "Transakcje" }).click();
  await page.waitForURL("**/transakcje**");
  await page.getByRole("searchbox", { name: "Szukaj w całej historii" }).fill(far);
  await page.waitForURL((url) => url.searchParams.get("q") === far);
  await expect(page.getByText(`${far} 0-12`, { exact: true })).toBeVisible();
  await page.evaluate(() => window.scrollBy(0, 900));
  await page.waitForTimeout(600);
  const before = page.url();
  const filter = page.locator("[data-filter-button=bar]");
  await (await filter.isVisible() ? filter : page.locator("[data-filter-button=top]")).click();
  await expect(page.getByRole("heading", { name: "Filtry", exact: true })).toBeVisible();
  await uncategorisedSwitch(page).click();
  // The server answers slowly, as production does: the list is back and following the scroll while the
  // filtered address is still on its way.
  await page.route("**/*", async (route) => {
    if (route.request().headers()["rsc"] === "1") await new Promise((r) => setTimeout(r, 800));
    await route.fallback();
  });
  await page.getByRole("button", { name: "Pokaż wyniki" }).click();
  await page.waitForTimeout(2500);
  expect(new URL(page.url()).searchParams.get("bez")).toBe("1");
  await expect(page.getByText(`${far} 2-5`, { exact: true })).toBeVisible();
  await expect(page.getByText(`${far} 0-12`, { exact: true })).toHaveCount(0);
  console.log("before filter:", before, "after:", page.url());
});

test("production-like latency on every request from the start: typed search, then „Bez kategorii” applies", async ({ page }) => {
  const w = `lat${token}`;
  let m = previousMonth(warsawToday().slice(0, 7));
  for (let i = 0; i < 6; i++) {
    for (let d = 1; d <= 15; d++) await bankRow(sql, `${w} ${i}-${d}`, { date: `${m}-${String(d + 10).padStart(2, "0")}`, amount: 100 + d, categoryId: d === 7 && i === 3 ? null : await category(sql, `l${token}${i}${d}`, { group: "dom" }) });
    m = previousMonth(m);
  }
  await page.route("**/*", async (route) => {
    const r = route.request();
    if (r.resourceType() === "fetch" || r.resourceType() === "xhr" || r.headers()["rsc"] === "1") await new Promise((res) => setTimeout(res, 400));
    await route.fallback();
  });
  await gotoHydrated(page, "/");
  await page.getByRole("navigation", { name: "Nawigacja główna" }).getByRole("link", { name: "Transakcje" }).click();
  await page.waitForURL("**/transakcje**");
  await page.waitForTimeout(800);
  await page.getByRole("searchbox", { name: "Szukaj w całej historii" }).pressSequentially(w, { delay: 80 });
  await page.waitForURL((url) => url.searchParams.get("q") === w);
  await page.waitForTimeout(1500);
  const log: string[] = [];
  page.on("framenavigated", (f) => { if (f === page.mainFrame()) log.push(f.url()); });
  await page.locator("[data-filter-button=top]").click();
  await expect(page.getByRole("heading", { name: "Filtry", exact: true })).toBeVisible();
  await uncategorisedSwitch(page).click();
  await page.getByRole("button", { name: "Pokaż wyniki" }).click();
  await page.waitForTimeout(3000);
  console.log("urls:", log.map((u) => u.replace(/^https?:\/\/[^/]+/, "")).join(" -> "), "final:", page.url());
  expect(new URL(page.url()).searchParams.get("bez")).toBe("1");
});

test("the search lands on a closed month: „Bez kategorii” still applies", async ({ page }) => {
  const w = `cl${token}`;
  const closedMonth = previousMonth(warsawToday().slice(0, 7));
  await bankRow(sql, `${w} closed categorised`, { date: `${closedMonth}-14`, amount: 500, categoryId: await category(sql, `cc${token}`, { group: "dom" }) });
  await bankRow(sql, `${w} older uncategorised`, { date: `${previousMonth(closedMonth)}-14`, amount: 300 });
  await setClosed(sql, closedMonth, true);
  try {
    await gotoHydrated(page, "/");
    await page.getByRole("navigation", { name: "Nawigacja główna" }).getByRole("link", { name: "Transakcje" }).click();
    await page.waitForURL("**/transakcje**");
    await page.getByRole("searchbox", { name: "Szukaj w całej historii" }).fill(w);
    await page.waitForURL((url) => url.searchParams.get("q") === w);
    await expect(page.getByText(`${w} closed categorised`, { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
    console.log("list before:", page.url());
    await page.locator("[data-filter-button=top]").click();
    await expect(page.getByRole("heading", { name: "Filtry", exact: true })).toBeVisible();
    await uncategorisedSwitch(page).click();
    await page.getByRole("button", { name: "Pokaż wyniki" }).click();
    await page.waitForTimeout(2500);
    console.log("list after:", page.url());
    expect(new URL(page.url()).searchParams.get("bez")).toBe("1");
    await expect(page.getByText(`${w} closed categorised`, { exact: true })).toHaveCount(0);
  } finally {
    await setClosed(sql, closedMonth, false);
  }
});

test("Filtry tapped while the typed search is still loading: the filters screen and the list keep the search", async ({ page }) => {
  await gotoHydrated(page, "/");
  await page.getByRole("navigation", { name: "Nawigacja główna" }).getByRole("link", { name: "Transakcje" }).click();
  await page.waitForURL("**/transakcje**");
  await page.route("**/*", async (route) => {
    if (route.request().headers()["rsc"] === "1") await new Promise((r) => setTimeout(r, 1500));
    await route.fallback();
  });
  await page.getByRole("searchbox", { name: "Szukaj w całej historii" }).fill(word);
  await page.waitForTimeout(600); // past the typing pause, before the server has answered
  await page.locator("[data-filter-button=top]").click();
  await expect(page.getByRole("heading", { name: "Filtry", exact: true })).toBeVisible({ timeout: 5000 });
  expect(new URL(page.url()).searchParams.get("q")).toBe(word);
  await uncategorisedSwitch(page).click();
  await page.getByRole("button", { name: "Pokaż wyniki" }).click();
  await page.waitForTimeout(3500);
  const url = new URL(page.url());
  expect(url.searchParams.get("q")).toBe(word);
  expect(url.searchParams.get("bez")).toBe("1");
});

test("the month follow does not overwrite the filtered address while it is still loading", async ({ page }) => {
  const w = `fol${token}`;
  const back3 = previousMonth(previousMonth(previousMonth(warsawToday().slice(0, 7))));
  await bankRow(sql, `${w} categorised`, { date: `${back3}-20`, amount: 500, categoryId: await category(sql, `fc${token}`, { group: "dom" }) });
  await bankRow(sql, `${w} uncategorised`, { date: `${back3}-10`, amount: 300 });
  await gotoHydrated(page, `/transakcje?q=${w}`);
  await expect(page.getByText(`${w} categorised`, { exact: true })).toBeVisible();
  // The address names the current month while the list shows an older one, as after Back lands mid-scroll:
  // on its return the follow will want to write the older month.
  await page.evaluate(() => {
    const p = new URLSearchParams(location.search);
    p.set("miesiac", new Date().toISOString().slice(0, 7));
    history.replaceState(history.state, "", `${location.pathname}?${p}`);
  });
  await page.locator("[data-filter-button=top]").click();
  await expect(page.getByRole("heading", { name: "Filtry", exact: true })).toBeVisible();
  await uncategorisedSwitch(page).click();
  await page.route("**/*", async (route) => {
    if (route.request().headers()["rsc"] === "1") await new Promise((r) => setTimeout(r, 1500));
    await route.fallback();
  });
  await page.getByRole("button", { name: "Pokaż wyniki" }).click();
  await page.waitForTimeout(4000);
  expect(new URL(page.url()).searchParams.get("bez")).toBe("1");
  await expect(page.getByText(`${w} categorised`, { exact: true })).toHaveCount(0);
});
