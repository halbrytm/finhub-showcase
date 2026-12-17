/**
 * The savings screens (#153 S2; .ai/specs/2026-10-24-savings-detail.md §4.2–§4.4, AC1, AC9, AC12, AC13,
 * AC16, AC17, AC19–AC23): what only a browser can show — the card as a link, a tap selecting and clearing
 * a month, the address keeping mode and selection across Back, the detail's links and its return trip
 * through the update screen, and the motion. The figures and words are Vitest's
 * (tests/savings-s2/screen.test.ts).
 *
 * Data: the frames' own content (`seedSavingsFrames`), dates counted back from today, every value invented.
 * `resetHousehold()` in `beforeAll`; a test that writes (the balance update) removes its row itself.
 */
import { chromium, expect, test, type Locator, type Page } from "@playwright/test";
import {
  STATE_PATHS, connect, gotoHydrated, monthsBack, resetHousehold, seedSavingsFrames, warsawToday, type SavingsSeed,
} from "./_support";

const sql = connect();
// Deletes now log too (ED10). Remove those fixture logs only after the trigger has fired.
async function removeTestBalance(itemId: string, amount: number) {
  await sql.begin(async tx => {
    const removed = await tx`delete from public.manual_balances where item_id = ${itemId} and amount_minor = ${amount} returning id`;
    if (removed.length) await tx`delete from public.activity_log where entity = 'manual_balance' and entity_id in ${tx(removed.map(r => r.id))}`;
  });
}

test.use({ storageState: STATE_PATHS.member, locale: "pl-PL", timezoneId: "Europe/Warsaw" });
test.afterAll(async () => { await sql.end(); });

const GENITIVE = ["stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca", "lipca", "sierpnia", "września", "października", "listopada", "grudnia"];
const LOCATIVE = ["w styczniu", "w lutym", "w marcu", "w kwietniu", "w maju", "w czerwcu", "w lipcu", "w sierpniu", "we wrześniu", "w październiku", "w listopadzie", "w grudniu"];
const genitive = (month: string) => GENITIVE[Number(month.slice(5, 7)) - 1]!;
const locative = (month: string) => LOCATIVE[Number(month.slice(5, 7)) - 1]!;
const flat = (text: string | null) => (text ?? "").replace(/[  ]/g, " ").trim();

const CURRENT = warsawToday().slice(0, 7);
let seed: SavingsSeed;

const chart = (page: Page) => page.getByTestId("savings-chart");
const bar = (page: Page, month: string) => chart(page).locator(`button[data-month="${month}"]`);
/** A bar's segments' group (the outline's group, also `savings-fade`, draws a stroke). */
const fadeOf = (page: Page, month: string) => chart(page).locator(`[data-bar="${month}"] > g.savings-fade:not([stroke])`);
const pressedBars = (page: Page) => chart(page).locator('button[data-month][aria-pressed="true"]');
// Standard wave B (AC50, AC33/AC34, B3): Stan | Zmiana is the Segmented primitive — two radios (`aria-checked`) inside
// a wrapper carrying `data-track="savings-mode"`, with one ground (`.segmented__ground`) that slides under the chosen one.
const modeButton = (page: Page, name: "Stan" | "Zmiana") => chart(page).getByRole("radio", { name, exact: true });
const OTHER_MODE = '[data-testid="savings-chart"] [data-track="savings-mode"] [role="radio"][aria-checked="false"]';
const opacity = (target: Locator) => target.evaluate((el) => Number(getComputedStyle(el).opacity));
const weight = (target: Locator) => target.evaluate((el) => getComputedStyle(el).fontWeight);
const label = (page: Page, month: string) => chart(page).locator(`[data-month-label="${month}"]`);
const query = (page: Page) => new URL(page.url()).searchParams;

test.beforeAll(async () => {
  await resetHousehold();
});

// ---- §8: no positions --------------------------------------------------------------------------------------
// First, before anything is seeded: the two seeded savings items archived for the length of this test.

test("§8: with no positions, Home's „Oszczędności i inwestycje” card is no link and keeps its empty text", async ({ page }) => {
  const setArchived = (on: boolean) => sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    await tx`update public.manual_items set archived_at = ${on ? new Date() : null} where item_group = 'oszczednosci'`;
  });
  await setArchived(true);
  try {
    await gotoHydrated(page, "/");
    const card = page.locator('[data-card="oszczednosci"]');
    await expect(card).toBeVisible();
    await expect(card.locator("a")).toHaveCount(0);
    await expect(card).toContainText("Brak pozycji");
  } finally {
    await setArchived(false);
  }
});

test.describe("with the frames' content", () => {
  test.beforeAll(async () => {
    seed = await seedSavingsFrames(sql, { archived: true });
  });

  // ---- AC1 ---------------------------------------------------------------------------------------------------

  test("AC1: tapping Home's card anywhere opens the savings screen; Back returns to Home", async ({ page }) => {
    await gotoHydrated(page, "/");
    const card = page.locator('[data-card="oszczednosci"]');
    const link = card.getByRole("link");
    await expect(link).toHaveCount(1);
    // „Anywhere”: the card scrolled into view in the carousel, then a tap near its lower right corner, away
    // from the figures.
    await card.evaluate((el) => el.scrollIntoView({ inline: "start", block: "nearest", behavior: "instant" }));
    await page.waitForTimeout(300);
    const box = (await card.boundingBox())!;
    const width = page.viewportSize()!.width;
    await page.mouse.click(Math.min(box.x + box.width - 12, width - 12), box.y + box.height - 12);
    await page.waitForURL((url) => url.pathname === "/oszczednosci");
    await expect(page.getByTestId("savings-header")).toContainText("OSZCZĘDNOŚCI I INWESTYCJE");
    await page.goBack();
    await page.waitForURL((url) => url.pathname === "/");
    await expect(page.locator('[data-card="oszczednosci"]')).toBeVisible();
  });

  // ---- AC9 ---------------------------------------------------------------------------------------------------

  test("AC9: on entry the chart is in Stan, no month selected, every bar at full colour; the current month outlined and „*”", async ({ page }) => {
    await gotoHydrated(page, "/oszczednosci");
    await expect(chart(page)).toHaveAttribute("data-mode", "stan");
    const buttons = chart(page).locator("button[data-month]");
    await expect(buttons).toHaveCount(12);
    for (const month of seed.months) {
      await expect(bar(page, month)).toHaveAttribute("aria-pressed", "false");
      expect(await opacity(fadeOf(page, month)), month).toBe(1);
    }
    await expect(page.getByText("dotknij miesiąc")).toBeVisible();
    await expect(page.getByRole("button", { name: "pokaż dziś ×" })).toHaveCount(0);
    await expect(label(page, CURRENT)).toHaveText(/\*$/);
    await expect(chart(page).locator("[data-outline]")).toHaveCount(1);
    await expect(chart(page).locator(`[data-bar="${CURRENT}"] [data-outline]`)).toHaveCount(1);
    await expect(page.getByTestId("savings-header")).toContainText(`dziś · ${locative(CURRENT)}`);
    // Each bar is a button named with the month and its total (impl brief, accessibility).
    await expect(bar(page, CURRENT)).toHaveAttribute("aria-label", /\d.*zł/);
    // The phone viewport: nothing wider than the screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  // ---- AC12, AC13 --------------------------------------------------------------------------------------------

  test("AC12/AC13: a tapped month is selected — others fade, its label bold, header, list and interest show it; tapping it again clears", async ({ page }) => {
    await gotoHydrated(page, "/oszczednosci");
    const month = monthsBack(CURRENT, 3);
    const other = monthsBack(CURRENT, 5);
    await bar(page, month).click();
    await expect(bar(page, month)).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => opacity(fadeOf(page, other))).toBeCloseTo(0.35, 2);
    expect(await opacity(fadeOf(page, month))).toBe(1);
    expect(Number(await weight(label(page, month)))).toBeGreaterThanOrEqual(700);
    expect(Number(await weight(label(page, other)))).toBeLessThan(700);
    const header = page.getByTestId("savings-header");
    await expect(header).toContainText(`na koniec ${genitive(month)} · w miesiącu`);
    await expect(page.getByRole("heading", { name: `POZYCJE · NA KONIEC ${genitive(month).toUpperCase()}` })).toBeVisible();
    const capital = locative(month).charAt(0).toUpperCase() + locative(month).slice(1);
    await expect(page.getByTestId("savings-interest")).toContainText(capital);
    await expect(page.getByTestId("savings-numbers")).toContainText(capital);
    expect(query(page).get("wybrany")).toBe(month);
    // The current month is no longer the one shown: no outline, no „*”.
    await expect(label(page, CURRENT)).not.toHaveText(/\*$/);

    await bar(page, month).click();
    await expect(bar(page, month)).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => opacity(fadeOf(page, other))).toBe(1);
    await expect(header).toContainText(`dziś · ${locative(CURRENT)}`);
    await expect(page.getByRole("heading", { name: "POZYCJE · DZIŚ" })).toBeVisible();
    await expect.poll(() => query(page).has("wybrany")).toBe(false);
  });

  test("AC13: „pokaż dziś ×” clears the selection and shows today; the current month tapped reads „na dziś”", async ({ page }) => {
    await gotoHydrated(page, "/oszczednosci");
    await bar(page, monthsBack(CURRENT, 7)).click();
    await page.getByRole("button", { name: "pokaż dziś ×" }).click();
    await expect(pressedBars(page)).toHaveCount(0);
    await expect(page.getByTestId("savings-header")).toContainText(`dziś · ${locative(CURRENT)}`);
    await expect(page.getByText("dotknij miesiąc")).toBeVisible();
    await bar(page, CURRENT).click();
    await expect(page.getByTestId("savings-header")).toContainText("na dziś");
    await expect(page.getByRole("heading", { name: "POZYCJE · NA DZIŚ" })).toBeVisible();
  });

  // ---- AC10, AC11, AC14 in the browser; the archive line -----------------------------------------------------

  test("Zmiana: changes listed signed, a 0 level and a negative level (a withdrawal month), the zero line, the archive line in Zmiana only", async ({ page }) => {
    await gotoHydrated(page, "/oszczednosci");
    await expect(page.getByTestId("savings-archive-drop")).toHaveCount(0);
    await modeButton(page, "Zmiana").click();
    await expect(chart(page)).toHaveAttribute("data-mode", "zmiana");
    await expect(modeButton(page, "Zmiana")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("heading", { name: /^POZYCJE · ZMIANA / })).toBeVisible();
    // The scale cross-fades: wait until the old layer has gone.
    await expect.poll(async () => (await chart(page).locator(".savings-out [data-scale-level]").count())).toBe(0);
    const shown = (await chart(page).locator("[data-scale-level]").evaluateAll((els) => els.map((el) => el.getAttribute("data-scale-level")))).map(flat);
    expect(shown).toContain("0");
    expect(shown.some((l) => l.startsWith("−")), `levels ${shown.join(" | ")}`).toBe(true);
    expect(shown.some((l) => l.startsWith("+")), `levels ${shown.join(" | ")}`).toBe(true);
    await expect(chart(page).locator("[data-zero-line]")).toHaveCount(1);
    // Each row's amount (right-aligned, after the name and second line).
    const amounts = await page.locator("li[data-position] a > span.inline-grid.text-right > span:not(.savings-out)").allTextContents();
    expect(amounts.length).toBeGreaterThan(0);
    for (const amount of amounts) expect(flat(amount)).toMatch(/^([+−]\d[\d ]* zł|0 zł|brak danych|—)$/);
    await expect(page.getByTestId("savings-archive-drop")).toHaveText(`Lokata archiwalna zarchiwizowana ${locative(monthsBack(CURRENT, 3))}: −10 000 zł`);
    await expect(page.getByTestId("savings-numbers")).toContainText("Średnio");
    expect(query(page).get("tryb")).toBe("zmiana");
    await modeButton(page, "Stan").click();
    await expect(page.getByTestId("savings-archive-drop")).toHaveCount(0);
    await expect(page.getByTestId("savings-numbers")).toContainText("12 mies.");
    await expect.poll(() => query(page).has("tryb")).toBe(false);
  });

  // ---- AC16, AC17 --------------------------------------------------------------------------------------------

  test("AC16/AC17: a position opened with Zmiana and a month opens on them; Back (browser and „‹ Oszczędności”) keeps mode and selection", async ({ page }) => {
    const month = monthsBack(CURRENT, 2);
    await gotoHydrated(page, "/oszczednosci");
    await modeButton(page, "Zmiana").click();
    await bar(page, month).click();
    await expect.poll(() => query(page).get("wybrany")).toBe(month);
    await page.locator(`li[data-position] a[href^="/oszczednosci/${seed.adam}"]`).click();
    await page.waitForURL((url) => url.pathname === `/oszczednosci/${seed.adam}`);
    await expect(page.getByTestId("position-header")).toContainText("Sosna Bank · Adam");
    await expect(chart(page)).toHaveAttribute("data-mode", "zmiana");
    await expect(bar(page, month)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(`[data-month-row="${month}"]`)).toHaveAttribute("data-highlighted", "true");
    expect(Number(await weight(label(page, month)))).toBeGreaterThanOrEqual(700);

    // A tap inside the detail changes the detail only, not where Back leads.
    await bar(page, monthsBack(CURRENT, 4)).click();
    await expect(page.locator(`[data-month-row="${monthsBack(CURRENT, 4)}"]`)).toHaveAttribute("data-highlighted", "true");
    await expect(page.locator(`[data-month-row="${month}"]`)).not.toHaveAttribute("data-highlighted", "true");

    await page.goBack();
    await page.waitForURL((url) => url.pathname === "/oszczednosci");
    expect(query(page).get("tryb")).toBe("zmiana");
    expect(query(page).get("wybrany")).toBe(month);
    await expect(chart(page)).toHaveAttribute("data-mode", "zmiana");
    await expect(bar(page, month)).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("heading", { name: /^POZYCJE · ZMIANA / })).toContainText(locative(month).toUpperCase());

    await page.locator(`li[data-position] a[href^="/oszczednosci/${seed.adam}"]`).click();
    await page.waitForURL((url) => url.pathname === `/oszczednosci/${seed.adam}`);
    await page.getByRole("link", { name: "Oszczędności" }).click();
    await page.waitForURL((url) => url.pathname === "/oszczednosci");
    expect(query(page).get("tryb")).toBe("zmiana");
    expect(query(page).get("wybrany")).toBe(month);
    await expect(bar(page, month)).toHaveAttribute("aria-pressed", "true");
  });

  test("AC17 across a reload: the address alone restores mode and selection", async ({ page }) => {
    const month = monthsBack(CURRENT, 6);
    await gotoHydrated(page, `/oszczednosci?tryb=zmiana&wybrany=${month}`);
    await expect(chart(page)).toHaveAttribute("data-mode", "zmiana");
    await expect(bar(page, month)).toHaveAttribute("aria-pressed", "true");
    // A month outside the chart selects nothing.
    await gotoHydrated(page, "/oszczednosci?wybrany=1999-01");
    await expect(pressedBars(page)).toHaveCount(0);
  });

  // ---- §4.3 detail: AC18 seven then more, tap highlights the row ---------------------------------------------

  test("detail: „Miesiąc po miesiącu” newest first, seven then „Pokaż wcześniejsze miesiące”; a tapped old month opens the list and is highlighted", async ({ page }) => {
    await gotoHydrated(page, `/oszczednosci/${seed.adam}`);
    const rows = page.locator("[data-month-row]");
    await expect(rows).toHaveCount(7);
    expect(await rows.evaluateAll((els) => els.map((el) => el.getAttribute("data-month-row")))).toEqual(
      Array.from({ length: 7 }, (_, k) => monthsBack(CURRENT, k)),
    );
    await page.getByRole("button", { name: "Pokaż wcześniejsze miesiące" }).click();
    await expect(rows).toHaveCount(14);
    await expect(page.getByRole("button", { name: "Pokaż wcześniejsze miesiące" })).toHaveCount(0);

    await gotoHydrated(page, `/oszczednosci/${seed.adam}`);
    await bar(page, monthsBack(CURRENT, 10)).click();
    await expect(page.locator(`[data-month-row="${monthsBack(CURRENT, 10)}"]`)).toHaveAttribute("data-highlighted", "true");
    await expect(page.locator(`[data-month-row="${monthsBack(CURRENT, 10)}"]`)).toBeVisible();
    await bar(page, monthsBack(CURRENT, 10)).click();
    await expect(page.locator('[data-month-row][data-highlighted="true"]')).toHaveCount(0);
  });

  // ---- AC19, AC21 --------------------------------------------------------------------------------------------

  test("AC19: a statement month row opens Transakcje filtered by that account and that month", async ({ page }) => {
    const month = monthsBack(CURRENT, 1);
    await gotoHydrated(page, `/oszczednosci/${seed.adam}`);
    await page.locator(`[data-month-row="${month}"] a`).click();
    await page.waitForURL((url) => url.pathname === "/transakcje");
    const params = query(page);
    expect(params.get("miesiac")).toBe(month);
    expect(params.getAll("konto")).toEqual([seed.adam]);
    expect(params.get("zakres")).toBe("miesiac");
    await expect(page.getByText(`Odsetki ${month}`, { exact: true })).toBeVisible();
    await expect(page.getByText(`Odsetki ${monthsBack(CURRENT, 2)}`, { exact: true })).toHaveCount(0);
    // The other account's rows of the month are filtered out.
    await expect(page.getByText(`Wpłata ${month}`, { exact: true })).toHaveCount(1);
  });

  test("AC21: a statement detail offers „Wgraj wyciąg” and „Transakcje” side by side at the bottom; a manual one offers neither", async ({ page }) => {
    await gotoHydrated(page, `/oszczednosci/${seed.adam}`);
    const upload = page.getByRole("link", { name: "Wgraj wyciąg" });
    const all = page.getByRole("link", { name: "Transakcje", exact: true }).and(page.locator("main a"));
    await expect(upload).toBeVisible();
    await expect(all).toBeVisible();
    const [a, b] = [(await upload.boundingBox())!, (await all.boundingBox())!];
    expect(Math.abs(a.y - b.y)).toBeLessThan(2);
    expect(a.x + a.width).toBeLessThanOrEqual(b.x + 1);
    const list = (await page.getByRole("region", { name: "Miesiąc po miesiącu" }).boundingBox())!;
    expect(a.y).toBeGreaterThan(list.y + list.height - 1);
    await expect(page.getByRole("link", { name: "Zaktualizuj stan" })).toHaveCount(0);

    await upload.click();
    await page.waitForURL((url) => url.pathname === "/wiecej/polaczenia" && url.hash === "#sosna");
    await expect(page.getByTestId("sosna-card")).toBeInViewport();
    await page.goBack();
    await page.waitForURL((url) => url.pathname === `/oszczednosci/${seed.adam}`);
    await all.click();
    await page.waitForURL((url) => url.pathname === "/transakcje");
    expect(query(page).getAll("konto")).toEqual([seed.adam]);
    expect(query(page).has("zakres")).toBe(false);

    await gotoHydrated(page, `/oszczednosci/${seed.bonds}`);
    await expect(page.getByRole("link", { name: "Zaktualizuj stan" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Wgraj wyciąg" })).toHaveCount(0);
    await expect(page.locator("[data-month-row] a")).toHaveCount(0);
  });

  // ---- AC20 and the return target ----------------------------------------------------------------------------

  test("AC20: „Zaktualizuj stan” opens this item's update with no picker, and a save returns to the detail (mode and month kept)", async ({ page }) => {
    const month = monthsBack(CURRENT, 2);
    await gotoHydrated(page, `/oszczednosci?tryb=zmiana&wybrany=${month}`);
    await page.locator(`li[data-position] a[href^="/oszczednosci/${seed.bonds}"]`).click();
    await page.waitForURL((url) => url.pathname === `/oszczednosci/${seed.bonds}`);
    await page.getByRole("link", { name: "Zaktualizuj stan" }).click();
    await page.waitForURL((url) => url.pathname === `/wiecej/aktualizacja-salda/${seed.bonds}`);
    await expect(page.locator("main")).toContainText("Obligacje skarbowe");
    // No item picker: the screen is this item's, with no list of the other items to choose from.
    await expect(page.getByText("WrzosBank EKO")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Obligacje skarbowe" })).toHaveAttribute("href", `/oszczednosci/${seed.bonds}?tryb=zmiana&wybrany=${month}`);
    try {
      // A date with no entry: „Stan na” defaults to today, and on the 1st–15th the seed's 68 000 zł is dated today,
      // so a save there replaced it and the cleanup below then deleted it (the next test's start, 2026-11-01).
      await page.getByLabel("Stan na").fill(`${monthsBack(CURRENT, 1)}-15`);
      await page.getByLabel("Kwota").fill("69 123,00");
      await page.getByRole("button", { name: "Zapisz stan" }).click();
      await page.waitForURL((url) => url.pathname === `/oszczednosci/${seed.bonds}`);
      expect(query(page).get("wybrany")).toBe(month);
      await expect(page.getByTestId("position-header")).toContainText("Obligacje skarbowe");
      const [saved] = await sql<{ n: number }[]>`select count(*)::int as n from public.manual_balances where item_id = ${seed.bonds} and amount_minor = 6912300`;
      expect(saved!.n).toBe(1);
      // Its own Back still goes to the savings screen with the same mode and month (AC17).
      await page.getByRole("link", { name: "Oszczędności" }).click();
      await page.waitForURL((url) => url.pathname === "/oszczednosci");
      expect(query(page).get("wybrany")).toBe(month);
    } finally {
      await removeTestBalance(seed.bonds, 6912300);
    }
  });

  // The update screen's own comment: a save goes back to the detail „where the new balance shows”; the
  // point of returning there. Today's balance in the header is the one just saved (dated today).
  test("AC20, what the member sees: back on the detail after the save, its header shows the balance just saved", async ({ page }) => {
    await gotoHydrated(page, `/oszczednosci/${seed.bonds}`);
    await expect(page.getByTestId("position-balance")).toHaveText(/68\s000,00\szł/);
    await page.getByRole("link", { name: "Zaktualizuj stan" }).click();
    await page.waitForURL((url) => url.pathname === `/wiecej/aktualizacja-salda/${seed.bonds}`);
    try {
      // „Stan na” defaults to today (owner 2026-10-31); filled anyway, so the test does not lean on the default.
      await page.getByLabel("Stan na").fill(warsawToday());
      await page.getByLabel("Kwota").fill("69 125,00");
      await page.getByRole("button", { name: "Zapisz stan" }).click();
      await page.waitForURL((url) => url.pathname === `/oszczednosci/${seed.bonds}`);
      await expect.poll(async () => (await sql<{ n: number }[]>`select count(*)::int as n from public.manual_balances
        where item_id = ${seed.bonds} and amount_minor = 6912500 and as_of = ${warsawToday()}`)[0]!.n).toBe(1);
      const shownAfterSave = flat(await page.getByTestId("position-balance").textContent());
      await page.reload();
      const shownAfterReload = flat(await page.getByTestId("position-balance").textContent());
      expect({ shownAfterSave, shownAfterReload }).toEqual({ shownAfterSave: "69 125,00 zł", shownAfterReload: "69 125,00 zł" });
    } finally {
      await removeTestBalance(seed.bonds, 6912500);
    }
  });

  test("ED222 ED14/15: savings return toast survives ?wroc, Cofnij refreshes the detail figures without reload and keeps its mode", async ({ page }) => {
    const returnPath = `/oszczednosci/${seed.wrzos}?tryb=zmiana`;
    await gotoHydrated(page, returnPath);
    await expect(page.getByTestId("position-balance")).toHaveText(/11\s550,00\szł/);
    const figures = async () => ({ header: flat(await page.getByTestId("position-header").textContent()),
      chart: flat(await chart(page).textContent()),
      months: flat(await page.getByRole("region", { name: "Miesiąc po miesiącu", exact: true }).textContent()) });
    const before = await figures();
    await page.getByRole("link", { name: "Zaktualizuj stan" }).click();
    await expect(page).toHaveURL(new RegExp(`/wiecej/aktualizacja-salda/${seed.wrzos}\\?wroc=`));
    try {
      await page.getByLabel("Stan na").fill(warsawToday());
      await page.getByLabel("Kwota").fill("69 126,00");
      await page.getByRole("button", { name: "Zapisz stan", exact: true }).click();
      await page.waitForURL(url => url.pathname === `/oszczednosci/${seed.wrzos}`);
      expect(query(page).get("tryb")).toBe("zmiana");
      await expect(page.getByTestId("position-balance")).toHaveText(/69\s126,00\szł/);
      const day = warsawToday(), short = `${day.slice(8)}.${day.slice(5, 7)}`;
      const undo = page.getByRole("button", { name: "Cofnij", exact: true });
      await expect(page.getByRole("status").filter({ has: undo })).toContainText(`Zapisano stan z ${short}`);
      await page.screenshot({ path: test.info().outputPath("ed222-savings.png") });
      await undo.click(); await expect(undo).toHaveCount(0);
      await expect(page.getByTestId("position-balance")).toHaveText(/11\s550,00\szł/);
      await expect.poll(figures).toEqual(before);
      expect(query(page).get("tryb")).toBe("zmiana");
      // Check persisted UI, not just a local optimistic reversal.
      await page.getByRole("link", { name: "Zaktualizuj stan" }).click();
      await expect(page.locator(`[data-entry="${warsawToday()}"]`)).toHaveCount(0);
    } finally {
      // Undo deletes the inserted row, so recover its ID from the full insert log
      // before cleaning logs. Preserve every pre-existing fixture entry and log.
      const ids = await sql`select entity_id from public.activity_log where entity = 'manual_balance'
        and new_value->>'item_id' = ${seed.wrzos} and new_value->>'amount_minor' = '6912600'`;
      await sql`delete from public.manual_balances where item_id = ${seed.wrzos} and amount_minor = 6912600`;
      if (ids.length) await sql`delete from public.activity_log where entity = 'manual_balance' and entity_id in ${sql(ids.map(r => r.entity_id))}`;
    }
  });

  test("return target: only a same-app path is followed; another site, protocol-relative or a script URL is ignored", async ({ page }) => {
    const refused = [
      "https://evil.example/",
      "https://evil.example/oszczednosci",
      "//evil.example/oszczednosci",
      "/\\evil.example",
      "\\\\evil.example",
      "javascript:alert(1)",
      "http://localhost:3100.evil.example/oszczednosci",
    ];
    for (const target of refused) {
      await gotoHydrated(page, `/wiecej/aktualizacja-salda/${seed.bonds}?wroc=${encodeURIComponent(target)}`);
      await expect(page.getByRole("link", { name: "Aktualizacja salda" }), target).toHaveAttribute("href", "/wiecej/aktualizacja-salda");
      const origins = await page.locator("main a").evaluateAll((els) => els.map((el) => (el as HTMLAnchorElement).href));
      for (const href of origins) expect(new URL(href).origin, `${target} → ${href}`).toBe(new URL(page.url()).origin);
    }
    for (const target of ["/oszczednosci", `/oszczednosci/${seed.bonds}?tryb=zmiana`]) {
      await gotoHydrated(page, `/wiecej/aktualizacja-salda/${seed.bonds}?wroc=${encodeURIComponent(target)}`);
      await expect(page.locator(`main a[href="${target}"]`), target).toHaveCount(1);
    }
    // A save with a refused target goes where a save from Więcej goes: the list of balances (owner 2026-10-31).
    await gotoHydrated(page, `/wiecej/aktualizacja-salda/${seed.bonds}?wroc=${encodeURIComponent("https://evil.example/")}`);
    try {
      await page.getByLabel("Kwota").fill("69 124,00");
      await page.getByRole("button", { name: "Zapisz stan" }).click();
      await page.waitForURL((url) => url.pathname === "/wiecej/aktualizacja-salda");
      await page.waitForTimeout(500);
      expect(new URL(page.url()).origin).toBe("http://localhost:3100");
      expect(new URL(page.url()).pathname).toBe("/wiecej/aktualizacja-salda");
    } finally {
      await removeTestBalance(seed.bonds, 6912400);
    }
  });

  // ---- AC22a–c, AC23 -----------------------------------------------------------------------------------------

  interface Seen { kind: string; property: string; duration: number; target: string; keyframes: string[] }

  /** Clicks `selector` and reports every animation running in `main` two frames later. */
  async function animationsAfter(page: Page, selector: string): Promise<Seen[]> {
    return page.evaluate(async (sel) => {
      (document.querySelector(sel) as HTMLElement).click();
      const main = document.querySelector("main")!;
      const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      // Two frames, then up to four more until a figure's cross-fade has started: under load React's commit of the
      // new figure can land a frame later (wave B ship-check, 2026-11-09: „clear” sampled before it, 4 runs in 6).
      // The fades last 200 ms, so a sample within six frames still sees every one of them running.
      await frame(); await frame();
      for (let i = 0; i < 4 && !document.getAnimations().some((a) => a.constructor.name === "CSSAnimation" && main.contains((a.effect as KeyframeEffect | null)?.target as Node)); i++) await frame();
      return document.getAnimations()
        .filter((a) => {
          const t = (a.effect as KeyframeEffect | null)?.target;
          return t instanceof Element && main.contains(t);
        })
        .map((a) => {
          const effect = a.effect as KeyframeEffect;
          const t = effect.target as Element;
          const kind = a.constructor.name;
          const property = kind === "CSSTransition" ? (a as CSSTransition).transitionProperty
            : kind === "CSSAnimation" ? (a as CSSAnimation).animationName : "script";
          const keys = new Set<string>();
          for (const frame of effect.getKeyframes()) for (const k of Object.keys(frame)) if (!["offset", "computedOffset", "easing", "composite"].includes(k)) keys.add(k);
          return {
            kind, property, duration: Number(effect.getComputedTiming().duration ?? 0),
            target: `${t.tagName.toLowerCase()}.${(t.getAttribute("class") ?? "").split(" ").filter((c) => c.startsWith("savings") || c.startsWith("segmented")).join(".")}`,
            keyframes: [...keys],
          };
        });
    }, selector);
  }

  const MOTION_PROPS = ["opacity", "transform"];

  test("AC22a: selecting and clearing a month fades the bars and the changed numbers, 150–300 ms, opacity only", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await gotoHydrated(page, "/oszczednosci");
    for (const label of ["select", "clear"]) {
      const seen = await animationsAfter(page, `[data-testid="savings-chart"] button[data-month="${monthsBack(CURRENT, 3)}"]`);
      expect(seen.length, label).toBeGreaterThan(0);
      for (const a of seen) {
        expect(a.duration, `${label} ${a.target} ${a.property}`).toBeGreaterThanOrEqual(150);
        expect(a.duration, `${label} ${a.target} ${a.property}`).toBeLessThanOrEqual(300);
        if (a.kind === "CSSTransition") expect(a.property, `${label} ${a.target}`).toBe("opacity");
        else expect(a.keyframes, `${label} ${a.target} ${a.property}`).toEqual(["opacity"]);
      }
      expect(seen.some((a) => a.target.startsWith("g.savings-fade")), `${label}: the bars fade`).toBe(true);
      expect(seen.some((a) => a.kind === "CSSAnimation"), `${label}: a number cross-fades`).toBe(true);
      await page.waitForTimeout(400);
    }
  });

  // Standard wave B (AC33/AC34): the thumb is the Segmented ground, which slides by transform over `duration-base`
  // (350 ms) with `ease-move`; the bars keep their own 150–300 ms (AC22b).
  test("AC22b/AC22c: switching mode moves each bar segment (150–300 ms) and slides the Segmented ground (duration-base), by transforms; no height animates", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await gotoHydrated(page, "/oszczednosci");
    const heightsBefore = await chart(page).locator("rect[data-segment]").evaluateAll((els) => els.map((el) => el.getAttribute("height")));
    const seen = await animationsAfter(page, OTHER_MODE);
    const ground = seen.filter((a) => a.target === "span.segmented__ground");
    expect(ground.map((a) => [a.kind, a.property, a.duration]), "the ground slides").toEqual([["CSSTransition", "transform", 350]]);
    await expect(chart(page).locator(".segmented__ground")).toHaveCSS("transition-timing-function", "cubic-bezier(0.32, 0.72, 0, 1)");
    for (const a of seen.filter((x) => x.target !== "span.segmented__ground")) {
      expect(a.duration, `${a.target} ${a.property}`).toBeGreaterThanOrEqual(150);
      expect(a.duration, `${a.target} ${a.property}`).toBeLessThanOrEqual(300);
      if (a.kind === "CSSTransition") expect(MOTION_PROPS, `${a.target}`).toContain(a.property);
      else for (const k of a.keyframes) expect(MOTION_PROPS, `${a.target} ${a.property}`).toContain(k);
    }
    const moved = seen.filter((a) => a.target === "rect.savings-move" && a.property === "transform");
    expect(moved.length, "segments move by transform").toBeGreaterThan(0);
    const heightsAfter = await chart(page).locator("rect[data-segment]").evaluateAll((els) => els.map((el) => el.getAttribute("height")));
    expect(heightsAfter).toEqual(heightsBefore);
    expect(new Set(heightsAfter)).toEqual(new Set(["1"]));
    // The thumb ends under „Zmiana”.
    const zmiana = (await modeButton(page, "Zmiana").boundingBox())!;
    await expect.poll(async () => Math.abs((await chart(page).locator(".segmented__ground").boundingBox())!.x - zmiana.x)).toBeLessThan(2);
  });

  test("AC23: with reduced motion every change is immediate (duration 0) — selection, clearing, mode switch, on both screens", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const path of ["/oszczednosci", `/oszczednosci/${seed.adam}`]) {
      await gotoHydrated(page, path);
      const taps = [
        `[data-testid="savings-chart"] button[data-month="${monthsBack(CURRENT, 3)}"]`,
        `[data-testid="savings-chart"] button[data-month="${monthsBack(CURRENT, 3)}"]`,
        OTHER_MODE,
        OTHER_MODE,
      ];
      for (const tap of taps) {
        const seen = await animationsAfter(page, tap);
        for (const a of seen) expect(a.duration, `${path} ${a.target} ${a.property}`).toBe(0);
      }
      const durations = await page.locator(".savings-fade, .savings-move, .savings-move-fade, .segmented__ground").evaluateAll((els) =>
        [...new Set(els.map((el) => getComputedStyle(el).transitionDuration))]);
      for (const d of durations) expect(d.split(",").map((x) => x.trim()).every((x) => x === "0s"), `${path}: ${d}`).toBe(true);
      // Selected at once: no fade in flight.
      await page.locator(`[data-testid="savings-chart"] button[data-month="${monthsBack(CURRENT, 5)}"]`).click();
      expect(await opacity(fadeOf(page, monthsBack(CURRENT, 3)))).toBeCloseTo(path === "/oszczednosci" ? 0.35 : 0.55, 2);
    }
  });
});

// #163 S4: browser-only evidence. Computations and row counts live in Vitest.
// Synthetic touch PointerEvents for WebKit; a separate Chrome/CDP test below uses trusted touch input
// to check browser scrolling and the compatibility click (synthetic events cannot prove either).
async function dragMonths(page: Page, back: number, clickAtEnd = true) {
  await chart(page).scrollIntoViewIfNeeded();
  return chart(page).evaluate(async (card, { back, clickAtEnd }) => {
    const plot = card.querySelector<HTMLElement>("[data-pannable]")!;
    const buttons = card.querySelectorAll<HTMLButtonElement>("button[data-month]");
    const a = buttons[0]!.getBoundingClientRect(), b = buttons[1]!.getBoundingClientRect();
    const slot = b.x - a.x;
    const x = a.x + a.width / 2, y = a.y + 40;
    plot.setPointerCapture = () => {}; // WebKit cannot capture an unregistered synthetic pointer.
    const send = (type: string, dx: number) => plot.dispatchEvent(new PointerEvent(type, {
      bubbles: true, isPrimary: true, pointerType: "touch", pointerId: 71, button: 0, clientX: x + dx, clientY: y,
    }));
    send("pointerdown", 0);
    send("pointermove", slot * back + (back === 0 ? 0 : Math.sign(back) * slot * 0.17));
    const layer = card.querySelector<HTMLElement>("[data-pan-layer]")!;
    const during = getComputedStyle(layer).transform;
    // Commit the direct manipulation to a browser paint, as a real drag does.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    send("pointerup", slot * back);
    if (clickAtEnd) buttons[3]!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const animations = layer.getAnimations().map(a => ({ duration: Number(a.effect!.getComputedTiming().duration), property: (a as CSSTransition).transitionProperty }));
    return { during, animations, duration: getComputedStyle(layer).transitionDuration, property: getComputedStyle(layer).transitionProperty };
  }, { back, clickAtEnd });
}
const visibleMonths = (page: Page) => chart(page).locator("button[data-month]").evaluateAll(els => els.map(el => el.getAttribute("data-month")));

// Every new test gets the same independent fixture, and the suite's teardown replays migrations.
test.describe("S4 whole history", () => {
  let historySeed: SavingsSeed;
  test.beforeEach(async () => {
    await resetHousehold();
    historySeed = await seedSavingsFrames(sql, { historyMonths: 34 });
  });

  test("S4 AC12a/b/13: pan changes only the chart; selection is kept even offscreen; selected tap keeps window, × restores today", async ({ page }) => {
    for (const path of ["/oszczednosci", `/oszczednosci/${historySeed.adam}`]) {
      await gotoHydrated(page, path);
      const shown = monthsBack(CURRENT, 2);
      await bar(page, shown).tap();
      await page.waitForTimeout(350);
      const outside = async () => ({
        header: await page.getByTestId(path === "/oszczednosci" ? "savings-header" : "position-header").textContent(),
        list: await page.getByRole("region", { name: path === "/oszczednosci" ? "Pozycje" : "Miesiąc po miesiącu", exact: true }).textContent(),
        interest: await page.getByTestId("savings-interest").count() ? await page.getByTestId("savings-interest").textContent() : null,
        numbers: await page.getByTestId("savings-numbers").count() ? await page.getByTestId("savings-numbers").textContent() : null,
      });
      const before = await outside();
      await dragMonths(page, 6);
      await expect(bar(page, monthsBack(CURRENT, 6))).toBeVisible();
      await expect(bar(page, CURRENT)).toHaveCount(0);
      await expect(pressedBars(page)).toHaveCount(0); // selected month is now offscreen, not cleared
      await expect(page.getByRole("button", { name: "pokaż dziś ×" })).toBeVisible();
      await page.waitForTimeout(350);
      expect(await outside()).toEqual(before);
      await expect(chart(page).locator("[data-outline]")).toHaveCount(0);
      expect((await visibleMonths(page)).length).toBe(12);
      // A swipe-ending click must not choose a different bar. Panning back exposes the same selected bar.
      await dragMonths(page, -6);
      await expect(bar(page, shown)).toHaveAttribute("aria-pressed", "true");
      await dragMonths(page, 6);
      const old = monthsBack(CURRENT, 14);
      await bar(page, old).tap();
      await expect(bar(page, old)).toHaveAttribute("aria-pressed", "true");
      const window = await visibleMonths(page);
      await bar(page, old).tap();
      await expect(pressedBars(page)).toHaveCount(0);
      expect(await visibleMonths(page)).toEqual(window);
      await expect(page.getByRole("button", { name: "dziś ›" })).toBeVisible();
      await bar(page, old).tap();
      await page.getByRole("button", { name: "pokaż dziś ×" }).tap();
      await expect(bar(page, CURRENT)).toBeVisible();
      await expect(pressedBars(page)).toHaveCount(0);
      await expect(page.getByText("dotknij miesiąc")).toBeVisible();
    }
  });

  test("S4 AC12a/b: each swipe moves at most 12 months and clamps both ends; today action returns the window", async ({ page }) => {
    await gotoHydrated(page, "/oszczednosci");
    await dragMonths(page, 100);
    expect((await visibleMonths(page)).at(-1)).toBe(monthsBack(CURRENT, 12));
    await dragMonths(page, 100);
    expect((await visibleMonths(page))[0]).toBe(monthsBack(CURRENT, 33));
    await dragMonths(page, 100);
    expect((await visibleMonths(page))[0]).toBe(monthsBack(CURRENT, 33));
    await expect(pressedBars(page)).toHaveCount(0);
    await page.getByRole("button", { name: "dziś ›" }).tap();
    await expect(bar(page, CURRENT)).toBeVisible();
    await expect(page.getByRole("heading", { name: "OSTATNIE 12 MIESIĘCY" })).toBeVisible();
    await dragMonths(page, -100);
    expect((await visibleMonths(page)).at(-1)).toBe(CURRENT);
  });

  test("S4 AC17: both Back paths keep the originating window, mode and selection after detail interactions", async ({ page }) => {
    for (const browserBack of [false, true]) {
      await gotoHydrated(page, "/oszczednosci");
      await modeButton(page, "Zmiana").tap();
      await dragMonths(page, 6);
      const selected = monthsBack(CURRENT, 14);
      await bar(page, selected).tap();
      const before = await visibleMonths(page);
      const address = page.url();
      await page.locator(`li[data-position] a[href^="/oszczednosci/${historySeed.adam}"]`).click();
      await page.waitForURL(url => url.pathname === `/oszczednosci/${historySeed.adam}`);
      await expect(bar(page, selected)).toHaveAttribute("aria-pressed", "true");
      await dragMonths(page, 3);
      await modeButton(page, "Stan").tap();
      await bar(page, monthsBack(CURRENT, 10)).tap();
      if (browserBack) await page.goBack();
      else await page.getByRole("link", { name: "Oszczędności", exact: true }).click();
      await page.waitForURL(url => url.pathname === "/oszczednosci");
      expect(page.url()).toBe(address);
      expect(await visibleMonths(page)).toEqual(before);
      await expect(chart(page)).toHaveAttribute("data-mode", "zmiana");
      await expect(bar(page, selected)).toHaveAttribute("aria-pressed", "true");
    }
  });

  test("S4 AC12d: year line sits between Dec/Jan, labels below months outside plot, both modes on both screens", async ({ page }) => {
    // A 12-month window ending in December holds no December→January (the next test proves none is drawn), so
    // the windows checked here — ending at `end` and six months earlier — must not end in December or June:
    // in December 2026 the default window was Jan–Dec 2026 and this test failed on a correct chart.
    const endsBadly = (month: string) => month.endsWith("-12") || month.endsWith("-06");
    const end = endsBadly(CURRENT) ? monthsBack(CURRENT, 1) : CURRENT;
    const okno = end === CURRENT ? "" : `&okno=${end}`;
    for (const path of ["/oszczednosci", `/oszczednosci/${historySeed.adam}`]) {
      for (const mode of ["stan", "zmiana"]) {
        await gotoHydrated(page, `${path}?tryb=${mode}${okno}`);
        for (const back of [0, 6]) {
          if (back) await dragMonths(page, back);
          await chart(page).locator("[data-pan-layer]").evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished)); });
          const jan = (await visibleMonths(page)).find(m => m!.endsWith("-01"))!;
          const december = monthsBack(jan, 1);
          const marker = chart(page).locator("[data-year-marker]");
          await expect(marker).toHaveCount(1);
          const line = (await marker.locator('[data-year-line="plot"]').boundingBox())!;
          const monthRow = (await label(page, jan).boundingBox())!;
          const dec = (await bar(page, december).boundingBox())!;
          const january = (await bar(page, jan).boundingBox())!;
          expect(line.x).toBeGreaterThan(dec.x + dec.width);
          expect(line.x + line.width).toBeLessThan(january.x);
          const years = marker.locator("[data-year]");
          expect(await years.allTextContents()).toEqual([december.slice(0, 4), jan.slice(0, 4)]);
          for (const year of await years.all()) {
            const box = (await year.boundingBox())!;
            expect(box.y).toBeGreaterThanOrEqual(monthRow.y + monthRow.height);
            expect(box.y).toBeGreaterThanOrEqual(line.y + line.height);
            expect(box.x).toBeGreaterThanOrEqual(dec.x - 40);
            expect(box.x + box.width).toBeLessThanOrEqual(january.x + january.width + 40);
          }
        }
      }
    }
  });

  // The verifier's screenshot of a January–December window showed „2025” at both edges: the neighbouring
  // boundaries' years leaked inside the plot's clip (/cto, #163 round 4).
  test("S4 AC12d: a window with no December→January inside shows no year and no year line", async ({ page }) => {
    const lastDecember = `${Number(CURRENT.slice(0, 4)) - 1}-12`;
    for (const path of ["/oszczednosci", `/oszczednosci/${historySeed.adam}`]) {
      await gotoHydrated(page, `${path}?okno=${lastDecember}`);
      const layer = chart(page).locator("[data-pan-layer]");
      await expect(layer.getByText(/^\d{4}$/)).toHaveCount(0);
      await expect(layer.locator("span.w-px")).toHaveCount(0);
    }
  });

  test("S4 AC22e/AC23: swipe snap and today use only transform, 150–300 ms; reduced motion is immediate on both screens", async ({ page }) => {
    for (const reduced of [false, true]) {
      await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
      for (const path of ["/oszczednosci", `/oszczednosci/${historySeed.adam}`]) {
        await gotoHydrated(page, path);
        const beforePan = await chart(page).locator("[data-pan-layer]").evaluate(el => getComputedStyle(el).transform);
        const snap = await dragMonths(page, 6);
        expect(snap.during, "the bars follow the finger before release").not.toBe(beforePan);
        expect(snap.property).toBe("transform");
        const durationMs = Number.parseFloat(snap.duration) * 1000;
        if (reduced) expect(durationMs).toBe(0);
        else { expect(durationMs).toBeGreaterThanOrEqual(150); expect(durationMs).toBeLessThanOrEqual(300); }
        if (!reduced) {
          expect(snap.animations.length, "a real snap ran after release").toBeGreaterThan(0);
          for (const a of snap.animations) {
            expect(a.property).toBe("transform");
            expect(a.duration).toBeGreaterThanOrEqual(150);
            expect(a.duration).toBeLessThanOrEqual(300);
          }
        } else expect(snap.animations).toEqual([]);
        await page.waitForTimeout(350);
        const today = await page.getByRole("button", { name: "dziś ›" }).evaluate(async el => {
          (el as HTMLElement).click();
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          const layer = document.querySelector("[data-pan-layer]")!;
          return layer.getAnimations().map(a => ({ duration: Number(a.effect!.getComputedTiming().duration), property: (a as CSSTransition).transitionProperty }));
        });
        expect(today.length > 0).toBe(!reduced);
        for (const a of today) {
          expect(a.property).toBe("transform");
          expect(a.duration).toBeGreaterThanOrEqual(150);
          expect(a.duration).toBeLessThanOrEqual(300);
        }
        await expect(bar(page, CURRENT)).toBeVisible();
      }
    }
  });

  test("S4 trusted phone touch: horizontal pans without a click-selection, sub-8 px selects, vertical scrolls the page", async () => {
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    const context = await browser.newContext({ storageState: STATE_PATHS.member, viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, locale: "pl-PL", timezoneId: "Europe/Warsaw", serviceWorkers: "block" });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    try {
      await gotoHydrated(page, "http://localhost:3100/oszczednosci");
      const swipe = async (dx: number, dy: number) => {
        const target = (await bar(page, monthsBack(CURRENT, 8)).boundingBox())!;
        const x = target.x + target.width / 2, y = target.y + 65;
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        for (let i = 1; i <= 8; i++) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx * i / 8, y: y + dy * i / 8 }] });
          await page.waitForTimeout(20);
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForTimeout(400);
      };
      await swipe(110, 1);
      expect(await visibleMonths(page)).not.toContain(CURRENT);
      await expect(pressedBars(page)).toHaveCount(0);
      await page.getByRole("button", { name: "dziś ›" }).tap();
      await swipe(5, 1);
      await expect(bar(page, monthsBack(CURRENT, 8))).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("button", { name: "pokaż dziś ×" }).tap();
      const before = await visibleMonths(page);
      const scroll = await page.evaluate(() => window.scrollY);
      await swipe(1, -110);
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(scroll + 30);
      expect(await visibleMonths(page)).toEqual(before);
      await expect(pressedBars(page)).toHaveCount(0);
    } finally { await context.close(); await browser.close(); }
  });
});

test("S4 §8: twelve months or fewer retain twelve bars and disable panning on both screens", async ({ page }) => {
  await resetHousehold();
  const short = await seedSavingsFrames(sql, { historyMonths: 12 });
  for (const path of ["/oszczednosci", `/oszczednosci/${short.adam}`]) {
    await gotoHydrated(page, path);
    await expect(chart(page).locator("button[data-month]")).toHaveCount(12);
    await expect(chart(page).locator("[data-pannable]")).toHaveCount(0);
    const before = await visibleMonths(page);
    const box = (await chart(page).boundingBox())!;
    await page.mouse.move(box.x + 100, box.y + 80);
    await page.mouse.down();
    await page.mouse.move(box.x + 250, box.y + 80, { steps: 8 });
    await page.mouse.up();
    expect(await visibleMonths(page)).toEqual(before);
    await expect(page.getByRole("button", { name: "dziś ›" })).toHaveCount(0);
    await bar(page, monthsBack(CURRENT, 2)).tap();
    await expect(bar(page, monthsBack(CURRENT, 2))).toHaveAttribute("aria-pressed", "true");
  }
});
