import { seedBudgetFrame } from './_support/budget';
import { shiftMonth, monthLabel } from '../../supabase/functions/_shared/calendar.ts';
/**
 * Miesiąc (#102): the month switcher shared with Transakcje, closing a month (one tap, and the
 * confirmation that names what is missing), soft close's line and change count, the uncategorised
 * preview, Pozostałe kategorie, and the pressed states of #95/#99. The figures, the checklist's ticks
 * and its wording are Vitest: tests/month, tests/month-lock, tests/soft-close-67, tests/holds.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  STATE_PATHS, bankRow, category, categoryOf, choose, connect, fixtures, gotoHydrated, monthsBack, previousMonth, reloadHydrated,
  resetHousehold, row, setClosed, warsawToday,
} from "./_support";

const sql = connect();
test.use({ storageState: STATE_PATHS.member, locale: "pl-PL", timezoneId: "Europe/Warsaw" });
test.afterAll(async () => { await sql.end(); });

const PREVIEW_MONTH = "2026-09";
const PRESS_MONTH = "2026-04";
const token = crypto.randomUUID().slice(0, 8);
const uncategorised: string[] = [];
const names: Record<string, string> = {};
const ids: Record<string, string> = {};

test.beforeAll(async () => {
  await resetHousehold();
  // A past open month with five uncategorised rows, for the preview.
  names.B = `Invented preview category ${token}`;
  ids.B = await category(sql, names.B, { group: "dom" });
  for (let index = 1; index <= 5; index++) {
    const label = `Invented no-category ${index} ${token}`;
    uncategorised.push(label);
    await bankRow(sql, label, { date: `${PREVIEW_MONTH}-${String(10 + index).padStart(2, "0")}`, amount: 100 });
  }
  // #95's month: eight expense categories (six named and three in Pozostałe with the uncategorised line, under
  // #203's 80% rule; was the top five and four), a refund, an
  // uncategorised row, income, and a previous month for the comparison.
  for (const key of ["a", "b", "c", "d", "e", "f", "g", "h", "income"]) {
    names[key] = `Invented ${key} ${token}`;
    ids[key] = await category(sql, names[key]!, { group: "dom" });
  }
  const add = (key: string | null, amount: number, month: string, direction: "DBIT" | "CRDT" = "DBIT", suffix = "") =>
    bankRow(sql, `Invented tx ${month} ${key ?? "uncat"}${suffix} ${token}`, {
      date: `${month}-15`, amount, direction, categoryId: key === null ? null : ids[key]!, categorySource: "import",
    });
  for (const month of [PRESS_MONTH, "2026-03"]) {
    for (const [key, amount] of [["a", 1000], ["b", 700], ["c", 600], ["d", 500], ["e", 400], ["f", 300], ["g", 200], ["h", 200]] as const) {
      await add(key, amount, month);
    }
    await add("a", 200, month, "CRDT", " refund");
    await add(null, month === PRESS_MONTH ? 100 : 2000, month);
    await add("income", 1234, month, "CRDT");
  }
  await add(null, 5000, "2026-05", "CRDT");
  await add("income", 100, "2026-05", "CRDT");
  await add("a", 9999, "2026-02");
});

const section = (page: Page, title: string) => page.getByRole("heading", { name: title, exact: true }).locator("xpath=ancestor::section");
const expenses = (page: Page) => section(page, "Gdzie idą pieniądze");
const rest = (page: Page) => expenses(page).getByRole("button", { name: /Pozostałe kategorie/ });
const members = (page: Page) => expenses(page).locator("#pozostale-kategorie ul > li > a");
const nav = (page: Page) => page.getByRole("navigation", { name: "Nawigacja główna" });
const closedMarker = (page: Page) => page.getByRole("group", { name: "Wybór miesiąca" }).getByRole("img", { name: "Miesiąc zamknięty" });

/** Every manual item up to date, so a month's checklist can be all "Gotowe" (manual-balances AC19). */
async function freshManualBalances() {
  await sql`insert into public.manual_balances (item_id, as_of, amount_minor, entered_by)
    select i.id, (now() at time zone 'Europe/Warsaw')::date, 0, gen_random_uuid()
      from public.manual_items as i where i.archived_at is null
    on conflict (item_id, as_of) do nothing`;
}

test("AC6: one switcher shares its month through both tabs; forward is disabled on the current month, whose link opens its uncategorised rows", async ({ page }) => {
  const today = warsawToday();
  const month = today.slice(0, 7);
  const previous = previousMonth(month);
  const [year, index] = previous.split("-").map(Number) as [number, number];
  const previousLabel = `${["Styczeń", "Luty", "Marzec", "Kwiecień", "Maj", "Czerwiec", "Lipiec", "Sierpień",
    "Wrzesień", "Październik", "Listopad", "Grudzień"][index - 1]} ${year}`;
  const label = `Invented current uncategorised ${token}`;
  await bankRow(sql, label, { amount: 123 });
  // A row in the previous month too: the seed's dated rows end in September, and Transakcje's stream
  // shows no empty month, so on an empty one it follows the scroll to the month below (2026-11-01).
  await bankRow(sql, `Invented previous-month row ${token}`, { amount: 45, date: `${previous}-15` });
  await gotoHydrated(page, `/miesiac?miesiac=${month}`);
  await expect(page.getByRole("heading", { name: "Miesiąc", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Wybór miesiąca" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Następny miesiąc" })).toBeDisabled();
  await expect(page.getByText(/miesiąc w toku/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Lista kontrolna zamknięcia" })).toHaveCount(0);
  await page.getByRole("link", { name: /transakcj\S* bez kategorii/ }).click();
  await expect(page).toHaveURL(new RegExp(`miesiac=${month}.*bez=1`));
  await expect(page.getByText(label, { exact: true })).toBeVisible();
  await nav(page).getByRole("link", { name: "Miesiąc" }).click();
  // The Miesiąc screen's own address: Transakcje's (`/transakcje?miesiac=…&bez=1`) also matches
  // `miesiac=${month}`, so the tap on ‹ below could reach Transakcje's switcher before Miesiąc had
  // replaced it (a full run, 2026-10-18).
  await expect(page).toHaveURL(new RegExp(`/miesiac\\?miesiac=${month}`));
  await page.getByRole("button", { name: "Poprzedni miesiąc" }).click();
  await expect(page).toHaveURL(new RegExp(`miesiac=${previous}`));
  await nav(page).getByRole("link", { name: "Transakcje" }).click();
  await expect(page).toHaveURL(new RegExp(`transakcje\\?miesiac=${previous}`));
  await nav(page).getByRole("link", { name: "Miesiąc" }).click();
  await expect(page).toHaveURL(new RegExp(`miesiac\\?miesiac=${previous}`));
  await expect(page.getByRole("group", { name: "Wybór miesiąca" })).toContainText(previousLabel);
});

test("AC33/AC7/AC38: a complete past month closes in one tap, records who and when, shows closed on both tabs, and the unlock sheet's Anuluj keeps it closed while Odblokuj opens it", async ({ page }) => {
  const f = fixtures();
  const month = "2026-01";
  const done = await category(sql, `Invented January ${token}`);
  await bankRow(sql, `Invented January bank ${token}`, { date: `${month}-12`, categoryId: done });
  await freshManualBalances();
  await sql`update public.bank_connections set last_successful_sync_at = '2026-10-03T00:00:00Z' where id = ${f.ids.bank_connections!}`;
  const closed = () => sql<{ closed_by: string; closed_at: Date }[]>`select closed_by, closed_at from public.closed_months where month = ${`${month}-01`}`;
  await gotoHydrated(page, `/miesiac?miesiac=${month}`);
  const checklist = page.getByRole("region", { name: "Lista kontrolna zamknięcia" });
  await expect(checklist.getByRole("listitem").filter({ hasText: "Dane z banków" })).toContainText("Gotowe");
  await expect(checklist.getByRole("listitem").filter({ hasText: "bez kategorii" })).toContainText("Gotowe");
  const start = Date.now();
  await page.getByRole("button", { name: "Zamknij styczeń" }).click();
  await expect(page.getByRole("button", { name: "Odblokuj styczeń" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const [recorded] = await closed();
  expect(recorded?.closed_by).toBe(f.member.id);
  expect(new Date(recorded!.closed_at).getTime()).toBeGreaterThanOrEqual(start - 1000);
  expect(new Date(recorded!.closed_at).getTime()).toBeLessThanOrEqual(Date.now());
  await expect(closedMarker(page)).toBeVisible();
  await nav(page).getByRole("link", { name: "Transakcje" }).click();
  await expect(closedMarker(page)).toBeVisible();
  await expect(page.getByText(/^Miesiąc zamknięty \d{1,2}\.\d{2} · \S/)).toBeVisible();
  await expect(page.getByText("tylko do odczytu")).toHaveCount(0);
  // A refresh the close starts can land after the tab switch and remount the screen, closing a sheet
  // that had just opened (the reason for the old tap-until-it-works loop). Load the page afresh
  // instead, so the sheet is opened on a settled screen.
  await reloadHydrated(page);
  await expect(closedMarker(page)).toBeVisible();
  const sheet = page.getByRole("dialog", { name: "Odblokować styczeń?" });
  await page.getByRole("button", { name: "Odblokuj", exact: true }).click();
  await expect(sheet).toContainText("Odblokowanie zdejmuje tylko oznaczenie zamknięcia.");
  await sheet.getByRole("button", { name: "Anuluj" }).click();
  await expect(sheet).toHaveCount(0);
  expect(await closed()).toHaveLength(1);
  await page.getByRole("button", { name: "Odblokuj", exact: true }).click();
  await sheet.getByRole("button", { name: "Odblokuj" }).click();
  await expect(closedMarker(page)).toHaveCount(0);
  expect(await closed()).toHaveLength(0);
  await nav(page).getByRole("link", { name: "Miesiąc" }).click();
  await expect(closedMarker(page)).toHaveCount(0);
});

test("AC34: closing a month with gaps asks first and names exactly what is missing; Anuluj writes nothing; Zamknij mimo to closes", async ({ page }) => {
  const month = "2026-06";
  await bankRow(sql, `Invented missing ${token}`, { date: `${month}-12` });
  await freshManualBalances();
  // The fixture's bank as global setup made it: never synced, so June's bank data is missing.
  await sql`update public.bank_connections set last_successful_sync_at = null where id = ${fixtures().ids.bank_connections!}`;
  const closed = async () => (await sql`select 1 from public.closed_months where month = ${`${month}-01`}`).length;
  await gotoHydrated(page, `/miesiac?miesiac=${month}`);
  await page.getByRole("button", { name: "Zamknij czerwiec" }).click();
  const sheet = page.getByRole("dialog", { name: "Zamknąć czerwiec mimo braków?" });
  const missing = sheet.getByRole("list", { name: "Czego brakuje" });
  await expect(missing.getByRole("listitem")).toHaveCount(2);
  await expect(missing).toContainText("Dane z banków do 30.06");
  await expect(missing).toContainText("1 transakcja bez kategorii");
  await sheet.getByRole("button", { name: "Anuluj" }).click();
  await expect(sheet).toHaveCount(0);
  expect(await closed()).toBe(0);
  await page.getByRole("button", { name: "Zamknij czerwiec" }).click();
  await sheet.getByRole("button", { name: "Zamknij mimo to" }).click();
  await expect(page.getByRole("button", { name: "Odblokuj czerwiec" })).toBeVisible();
  expect(await closed()).toBe(1);
  await setClosed(sql, month, false);
});

test("soft close AC6–AC9/AC12: the closed line names who, the change count opens exactly the changed rows, the filter clears, re-closing recounts, and the unlock sheet says what it does", async ({ page }) => {
  const month = "2026-07";
  const cat = await category(sql, `Invented soft ${token}`);
  const untouched = `Invented untouched ${token}`;
  const edited = `Invented edited ${token}`;
  const late = `Invented late ${token}`;
  await bankRow(sql, untouched, { date: `${month}-12` });
  const editedId = await bankRow(sql, edited, { date: `${month}-12` });
  await setClosed(sql, month, true);
  // After the close: one row arrives, one row's category changes (logged by the trigger).
  await bankRow(sql, late, { date: `${month}-12` });
  await sql`update public.transactions set category_id = ${cat}, category_source = 'manual' where id = ${editedId}`;
  const closedLine = /^Miesiąc zamknięty \d{1,2}\.\d{2} · Ty$/;
  await gotoHydrated(page, `/miesiac?miesiac=${month}`);
  await expect(page.getByText(closedLine)).toBeVisible();
  await expect(page.getByText("tylko do odczytu")).toHaveCount(0);
  await page.getByRole("link", { name: /Zmieniono po zamknięciu: 2/ }).click();
  await expect(page).toHaveURL(/zmienione=1/);
  await expect(page.getByText(edited, { exact: true })).toBeVisible();
  await expect(page.getByText(late, { exact: true })).toBeVisible();
  await expect(page.getByText(untouched, { exact: true })).toHaveCount(0);
  await expect(page.getByText(closedLine)).toBeVisible();
  const all = new URL(page.url()); all.searchParams.delete("zmienione");
  await gotoHydrated(page, all.pathname + all.search);
  await expect(page.getByText(untouched, { exact: true })).toBeVisible();
  await setClosed(sql, month, false);
  await setClosed(sql, month, true);
  await gotoHydrated(page, `/miesiac?miesiac=${month}`);
  await expect(page.getByText(closedLine)).toBeVisible();
  await expect(page.getByText(/Zmieniono po zamknięciu/)).toHaveCount(0);
  await sql`update public.transactions set category_id = null, category_source = null where id = ${editedId}`;
  await reloadHydrated(page);
  await expect(page.getByRole("link", { name: /Zmieniono po zamknięciu: 1/ })).toBeVisible();
  await page.getByRole("button", { name: "Odblokuj", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: /Odblokować lipiec/ });
  await expect(sheet).toContainText("Odblokowanie zdejmuje tylko oznaczenie zamknięcia.");
  await expect(sheet).not.toContainText("mogą zmienić raport");
  await setClosed(sql, month, false);
});

test("past open month: a four-row preview, an overflow link to the filtered list, and a pick from the preview updates count and list", async ({ page }) => {
  await gotoHydrated(page, `/miesiac?miesiac=${PREVIEW_MONTH}`);
  await expect(page.getByText("cały miesiąc · 1–30 września · otwarty")).toBeVisible();
  const list = section(page, "Bez kategorii w tym miesiącu");
  await expect(list.locator("li")).toHaveCount(4);
  await expect(list).toContainText(uncategorised[4]!);
  await expect(list).not.toContainText(uncategorised[0]!);
  await list.getByRole("link", { name: /^\+ 1 kolejn/ }).click();
  await expect(page).toHaveURL(new RegExp(`miesiac=${PREVIEW_MONTH}.*bez=1`));
  await expect(page.getByText(uncategorised[0]!, { exact: true })).toBeVisible();
  await gotoHydrated(page, `/miesiac?miesiac=${PREVIEW_MONTH}`);
  await row(list, uncategorised[4]!).getByRole("button", { name: "Bez kategorii" }).click();
  await choose(page.getByRole("dialog", { name: /Kategoria transakcji|Zmiana kategorii/ }), names.B!);
  await expect(list.locator("li")).toHaveCount(4);
  await expect(list).not.toContainText(uncategorised[4]!);
  await expect(list).toContainText(uncategorised[0]!);
  await expect(list.getByRole("link", { name: /^\+ 1 kolejn/ })).toHaveCount(0);
  await expect(page.getByRole("listitem").filter({ hasText: "4 transakcje bez kategorii" })).toBeVisible();
});

// ---- Pozostałe kategorie (#95) -------------------------------------------------------------------

// A line's chevron points right (it opens a screen). Pozostałe's toggle is the Expand primitive's chevron (B3, /pm-cpo
// 2026-11-09: „⌄ → ⌃ is Expand's rotation”): the down glyph, drawn as is when folded ("folded") and turned 180° when
// open ("down", the former open state's name, kept for the accent check below).
async function assertChevron(line: Locator, direction: "right" | "folded" | "down" = "right") {
  const svg = line.locator("svg");
  await expect(svg).toHaveCount(1);
  await expect(svg.locator("path")).toHaveAttribute("d", direction === "right" ? "m9 6 6 6-6 6" : "m6 9 6 6 6-6");
  if (direction !== "right") {
    await expect.poll(() => svg.evaluate((el) => {
      const transform = getComputedStyle(el).transform;
      const m = new DOMMatrix(transform === "none" ? undefined : transform);
      return Math.abs(Math.round(Math.atan2(m.b, m.a) * 180 / Math.PI));
    }), { timeout: 2000 }).toBe(direction === "down" ? 180 : 0);
  }
  const amount = (await line.getByText(/^[−+]\d.*zł$/).first().boundingBox())!;
  // Pozostałe's chevron turns (AC28): measure it at rest, after `duration-base`.
  await line.page().waitForTimeout(400);
  const arrow = (await svg.boundingBox())!;
  expect(arrow.x).toBeGreaterThanOrEqual(amount.x + amount.width);
  // Standard wave B (AC60): icon sizes are 10/12/13/16/17/20/22; the 14 px chevron is 16 px.
  expect(arrow.width).toBeCloseTo(16, 0);
  if (direction === "down") await expect(svg).toHaveCSS("color", "rgb(31, 111, 92)");
}
// Standard wave B (AC50, B3): the list sits in the Expand primitive's group (a `div` around the `ul`), so the figures are
// the section's children other than the list's container, and the lines are that list's items.
const snapshot = (page: Page) => expenses(page).evaluate((el) => ({
  figures: Array.from(el.children).filter((child) => child.tagName !== "UL" && child.querySelector(":scope > ul") === null).map((child) => child.outerHTML),
  lines: Array.from(el.querySelectorAll(":scope > ul > li, :scope > div > ul > li")).map((li) => li.firstElementChild?.textContent),
  segments: Array.from(el.querySelectorAll(":scope > div[aria-hidden=true] > div")).map((d) => d.getAttribute("style")),
}));

/** Folded: the Expand primitive keeps the k lines in the page, closed — inert (neither tabbable nor read out) and of no
 * height (AC22–AC26); the former test read them as absent from the page. */
async function membersFolded(page: Page) {
  await expect(rest(page)).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".expand-content:has(#pozostale-kategorie)")).toHaveAttribute("inert", "");
  await expect.poll(async () => (await page.locator(".expand-panel:has(#pozostale-kategorie)").boundingBox())?.height ?? 0).toBe(0);
  // `inert` takes the lines out of the tab order and the accessibility tree (WebKit), which Playwright's role query
  // does not model; the attribute and the zero height are what is checked.
}

test("#95 AC1: the title left and the switcher right on one row, the period beneath", async ({ page }) => {
  await gotoHydrated(page, `/miesiac?miesiac=${PRESS_MONTH}`);
  const title = (await page.getByRole("heading", { name: "Miesiąc", exact: true }).boundingBox())!;
  const switcher = (await page.getByRole("group", { name: "Wybór miesiąca" }).boundingBox())!;
  const period = (await page.getByText("cały miesiąc · 1–30 kwietnia · otwarty", { exact: true }).boundingBox())!;
  expect(title.x + title.width).toBeLessThan(switcher.x);
  expect(Math.abs(title.y + title.height / 2 - switcher.y - switcher.height / 2)).toBeLessThan(1);
  expect(period.y).toBeGreaterThanOrEqual(Math.max(title.y + title.height, switcher.y + switcher.height));
  expect(period.x).toBe(title.x);
});

test("#95 AC2–AC7: Pozostałe expands in order without navigating, with chevrons and two ways to fold, figures and bar unchanged; a member line opens the month's filtered list", async ({ page }) => {
  await gotoHydrated(page, `/miesiac?miesiac=${PRESS_MONTH}`);
  const before = await snapshot(page);
  const balance = await section(page, "Bilans miesiąca").innerText();
  const income = await section(page, "Skąd przychodzą pieniądze").innerText();
  await expect(rest(page)).toHaveAttribute("aria-expanded", "false");
  await assertChevron(rest(page), "folded");
  const url = page.url();
  await rest(page).click();
  await expect(page).toHaveURL(url);
  await expect(rest(page)).toHaveAttribute("aria-expanded", "true");
  await expect(rest(page).getByText("Pozostałe kategorie (3)", { exact: true })).toHaveCSS("font-weight", "700");
  await assertChevron(rest(page), "down");
  await expect(members(page)).toHaveCount(3);
  expect(await members(page).allTextContents()).toEqual([
    `${names.g}5% wydatków−2,00 zł`, `${names.h}5% wydatków−2,00 zł`, "Bez kategorii3% wydatków−1,00 zł",
  ]);
  for (const line of await expenses(page).locator("a").all()) await assertChevron(line);
  for (const line of await section(page, "Skąd przychodzą pieniądze").locator("a").all()) await assertChevron(line);
  const after = await snapshot(page);
  expect(after).toEqual(before);
  expect(after.segments).toHaveLength(7);
  await expect(expenses(page).locator(":scope > div[aria-hidden=true] > div").last()).toHaveCSS("flex-grow", "500");
  expect(await section(page, "Bilans miesiąca").innerText()).toBe(balance);
  expect(await section(page, "Skąd przychodzą pieniądze").innerText()).toBe(income);
  await expenses(page).getByRole("button", { name: "Zwiń" }).click();
  await membersFolded(page);
  await expect(rest(page)).toHaveAttribute("aria-expanded", "false");
  await rest(page).click();
  await rest(page).click();
  await membersFolded(page);
  await expect(rest(page)).toHaveAttribute("aria-expanded", "false");
  await assertChevron(rest(page), "folded");
  expect(await snapshot(page)).toEqual(before);
  // One tap on a member line (every line's address is tests/month/smooth-95.test.ts).
  await rest(page).click();
  await members(page).filter({ hasText: names.g! }).click();
  await expect(page).toHaveURL(/\/transakcje\?/);
  // #105: every link from Miesiąc carries `zakres=miesiac` (transaction list spec §4.3).
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ miesiac: PRESS_MONTH, kategoria: ids.g!, zakres: "miesiac" });
  await expect(page.getByText(`Invented tx ${PRESS_MONTH} g ${token}`, { exact: true })).toBeVisible();
  await expect(page.getByText(`Invented tx ${PRESS_MONTH} f ${token}`, { exact: true })).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get("sort")).toBeNull();
});

test("#95 AC8: entry, reload, tab re-entry and both directions of month switching start collapsed", async ({ page }) => {
  await gotoHydrated(page, `/miesiac?miesiac=${PRESS_MONTH}`);
  await expect(rest(page)).toHaveAttribute("aria-expanded", "false");
  await rest(page).click();
  await reloadHydrated(page);
  await expect(rest(page)).toHaveAttribute("aria-expanded", "false");
  await rest(page).click();
  await page.getByRole("button", { name: "Poprzedni miesiąc" }).click();
  await expect(page).toHaveURL(/miesiac=2026-03/);
  await expect(rest(page)).toHaveAttribute("aria-expanded", "false");
  await rest(page).click();
  await page.getByRole("button", { name: "Następny miesiąc" }).click();
  await expect(page).toHaveURL(/miesiac=2026-04/);
  await expect(rest(page)).toHaveAttribute("aria-expanded", "false");
  await rest(page).click();
  await nav(page).getByRole("link", { name: "Transakcje" }).click();
  await nav(page).getByRole("link", { name: "Miesiąc" }).click();
  await expect(rest(page)).toHaveAttribute("aria-expanded", "false");
});

// ---- Pressed states (#95 §4.7, #99 AC23): a real WebKit mouse-down, `:active` -------------------

const SURFACE = "rgb(239, 235, 223)";
const ACCENT = "rgb(24, 90, 74)";

/** Holds a mouse button down on `target`, returns the background of `painted` and whether `target`'s box
 * moved, then releases off the element so nothing is clicked. */
async function pressed(page: Page, target: Locator, painted: (t: Locator) => Locator = (t) => t) {
  await target.scrollIntoViewIfNeeded();
  const before = (await target.boundingBox())!;
  const atRest = await painted(target).evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  const during = await painted(target).evaluate((el) => getComputedStyle(el).backgroundColor);
  const after = (await target.boundingBox())!;
  await page.mouse.move(1, 1);
  await page.mouse.up();
  return { atRest, background: during, moved: JSON.stringify(before) !== JSON.stringify(after) };
}

test("pressed: Miesiąc's lines get an 8 px rounded #EFEBDF layer that moves nothing; tab bar, month arrows, filter button, a Więcej row, a transaction row and its badge press #EFEBDF; an accent button #185A4A, a disabled one nothing", async ({ page, browser }) => {
  // Desktop WebKit for Miesiąc's layers, as #95's verifier measured them.
  const context = await browser.newContext({ viewport: { width: 393, height: 852 }, locale: "pl-PL", storageState: STATE_PATHS.member });
  try {
    const probe = await context.newPage();
    await gotoHydrated(probe, `/miesiac?miesiac=${PRESS_MONTH}`);
    // Standard wave B (AC26): an open expansion closes on a pointer-down outside its group, and the income lines are
    // outside Pozostałe's group; so they are pressed first, then Pozostałe is opened and its own group's lines pressed.
    const income = await section(probe, "Skąd przychodzą pieniądze").locator("a").all();
    const opened = async () => {
      await rest(probe).click();
      await expect(rest(probe)).toHaveAttribute("aria-expanded", "true");
      await probe.waitForTimeout(500); // past the open's `duration-base` and its 80 ms delay
      return [...await expenses(probe).locator("a").all(), rest(probe)];
    };
    for (const target of income) await pressLine(target);
    for (const target of await opened()) await pressLine(target);
    async function pressLine(target: Locator) {
      await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
      const contents = () => target.evaluate((el) => Array.from(el.querySelectorAll("span, svg"))
        .filter((x) => !x.classList.contains("absolute")).map((x) => { const b = x.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }));
      const before = await contents();
      const box = (await target.boundingBox())!;
      const layer = target.locator(":scope > span.absolute");
      await expect(layer).toBeHidden();
      await probe.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await probe.mouse.down();
      await expect(layer).toBeVisible();
      expect(await target.evaluate((el) => el.matches(":active"))).toBe(true);
      await expect(layer).toHaveCSS("background-color", SURFACE);
      await expect(layer).toHaveCSS("border-radius", "8px");
      await expect(layer).toHaveCSS("transition-duration", "0s");
      const pressedBox = (await layer.boundingBox())!;
      const indented = await target.evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingLeft) === 20);
      expect(pressedBox.x).toBe(box.x + (indented ? 12 : -8));
      expect(pressedBox.x + pressedBox.width).toBe(box.x + box.width + 8);
      expect([pressedBox.y, pressedBox.height]).toEqual([box.y, box.height]);
      if (indented) expect((await target.locator(":scope > span.rounded-full").boundingBox())!.x - pressedBox.x).toBe(8);
      expect(await contents()).toEqual(before);
      await probe.mouse.move(0, 0);
      await probe.mouse.up();
      await expect(layer).toBeHidden();
    }
  } finally { await context.close(); }

  const label = `Invented pressed ${token}`;
  // A month of its own: the row must not join #95's figures above.
  const id = await bankRow(sql, label, { date: "2026-08-12" });
  await gotoHydrated(page, `/transakcje?miesiac=2026-08&q=${encodeURIComponent(label)}`);
  for (const target of [nav(page).getByRole("link", { name: "Miesiąc" }), page.getByRole("button", { name: "Poprzedni miesiąc" }),
    page.locator("[data-filter-button=top]")]) {
    const result = await pressed(page, target);
    expect(result.background, await target.innerText()).toBe(SURFACE);
    expect(result.moved).toBe(false);
  }
  const badge = await pressed(page, row(page, label).getByRole("button", { name: /Bez kategorii/ }));
  expect([badge.background, badge.moved]).toEqual([SURFACE, false]);
  // The badge press ends off the row, so the row never gets that pointerup and keeps a stale drag that
  // the next mouse move turns into a swipe (a mouse-only quirk; touch is captured). Start fresh.
  await reloadHydrated(page);
  const name = await pressed(page, row(page, label).getByText(label, { exact: true }),
    (t) => t.locator("xpath=ancestor::*[contains(@class,'press-row')][1]"));
  expect([name.background, name.moved]).toEqual([SURFACE, false]);
  await gotoHydrated(page, "/wiecej");
  const wiecej = await pressed(page, page.getByTestId("wiecej-gotowka-row"));
  expect([wiecej.background, wiecej.moved]).toEqual([SURFACE, false]);
  await gotoHydrated(page, `/transakcje/${id}`);
  await page.locator("[data-comment-card]").click();
  const save = page.getByRole("button", { name: "Zapisz" });
  const enabled = await pressed(page, save);
  expect([enabled.background, enabled.moved]).toEqual([ACCENT, false]);
  // Over the whole comment's limit (CZĘŚCI AC67: 2000) Zapisz is off.
  await page.locator("[data-comment-field]").fill("x".repeat(2001));
  await expect(save).toBeDisabled();
  const disabled = await pressed(page, save);
  expect(disabled.background).toBe(disabled.atRest);
});

// E1 is the alternate view of this same tab. Computations are tests/budget-e1; only navigation,
// cookies, focus and expansion are exercised here.
test.describe('budget-e1 phone navigation',()=>{
 test.beforeEach(async()=>{await resetHousehold();await seedBudgetFrame(sql);});
 // Owner 2026-10-28 (R1 superseded): the Miesiąc tab always opens Przepływ; no view is remembered. Rewritten by /cto.
 test('Miesiąc always opens Przepływ after Budżet was shown; the switch keeps a historical month both ways; tab highlight, sheet focus and Drobne',async({page,context})=>{
  const current=warsawToday().slice(0,7),past=previousMonth(current);
  await gotoHydrated(page,`/miesiac?miesiac=${past}`);
  await page.getByRole('navigation',{name:'Widok miesiąca'}).getByRole('link',{name:'Budżet',exact:true}).click();
  await expect(page).toHaveURL(new RegExp(`/miesiac/budzet\\?miesiac=${past}`));
  expect((await context.cookies()).find(c=>c.name==='finhub-miesiac-widok')).toBeUndefined();
  await expect(nav(page).getByRole('link',{name:'Miesiąc',exact:true})).toHaveAttribute('aria-current','page');
  await page.locator('[data-track=budget-month-title]').focus();await page.locator('[data-track=budget-month-title]').press('Enter');const sheet=page.getByRole('dialog',{name:'Wybierz miesiąc'});await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');await expect(sheet).toHaveCount(0);await expect(page.locator('[data-track=budget-month-title]')).toBeFocused();
  await page.getByRole('button',{name:/Drobne wydatki/}).click();await expect(page.getByRole('link',{name:/Fryzjer/})).toBeVisible();await expect(page.getByRole('link',{name:/Kwiaty/})).toBeVisible();
  // A cold open of /miesiac (the app closed and opened again) and a tap on the tab both show Przepływ.
  await gotoHydrated(page,`/miesiac?miesiac=${past}`);await expect(page).toHaveURL(new RegExp(`/miesiac\\?miesiac=${past}$`));
  await page.getByRole('navigation',{name:'Widok miesiąca'}).getByRole('link',{name:'Budżet',exact:true}).click();await expect(page).toHaveURL(/\/miesiac\/budzet/);
  await nav(page).getByRole('link',{name:'Miesiąc',exact:true}).click();await expect(page).toHaveURL(/\/miesiac(\?|$)/);await expect(page).not.toHaveURL(/budzet/);
  await page.getByRole('navigation',{name:'Widok miesiąca'}).getByRole('link',{name:'Budżet',exact:true}).click();
  // Wait for Budżet before tapping Przepływ: without it the second tap could land on the old page and the
  // first navigation finish last (failed 1 in 4 alone, 2026-11-09).
  await expect(page).toHaveURL(/\/miesiac\/budzet/);
  await page.getByRole('navigation',{name:'Widok miesiąca'}).getByRole('link',{name:'Przepływ',exact:true}).click();
  await expect(page).toHaveURL(/\/miesiac(\?|$)/);
 });
 // Owner 2026-10-28: „Anuluj” on a new item returns to where „+ Dodaj” was tapped, as the edge-swipe Back does.
 test('Anuluj on a new item returns to the month at the place „+ Dodaj” was tapped',async({page})=>{
  const current=warsawToday().slice(0,7);
  await gotoHydrated(page,`/miesiac/budzet?miesiac=${current}`);
  const add=page.locator('[data-track=budget-item-add]');await add.evaluate(el=>el.scrollIntoView({block:'center'}));await page.waitForTimeout(100);
  const before=await page.evaluate(()=>window.scrollY);expect(before).toBeGreaterThan(100);
  await add.click();await expect(page.getByRole('heading',{name:'Nowa pozycja'})).toBeVisible();
  await page.getByRole('link',{name:'Anuluj',exact:true}).click();
  await expect(page).toHaveURL(new RegExp(`/miesiac/budzet`));
  await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeGreaterThan(before-40);
 });
 // /pm-cpo 2026-10-27 (spec §4.10 amended, 5abaae2): „keeps the month” holds for every month up to today; Przepływ
 // for a future budget month opens the current month (Miesiąc has no future months). Rewritten by /cto to that decision.
 test('R1 switch to Przepływ from a FUTURE budget month opens the current month',async({page})=>{
  const current=warsawToday().slice(0,7),future=shiftMonth(current,1);
  await gotoHydrated(page,`/miesiac/budzet?miesiac=${future}`);
  await page.getByRole('navigation',{name:'Widok miesiąca'}).getByRole('link',{name:'Przepływ',exact:true}).click();
  await expect(page.getByRole('group',{name:'Wybór miesiąca'})).toContainText(monthLabel(current));
 });
 test('§4.10 B2 create stays on the shown month, now draft',async({page})=>{
  const y=Number(warsawToday().slice(0,4))+1;
  await resetHousehold();
  await gotoHydrated(page,`/miesiac/budzet?miesiac=${y}-03`);
  await page.getByRole('button',{name:`Utwórz plan ${y}`,exact:true}).click();
  await expect(page.getByText(`Plan ${y} · wersja robocza`,{exact:true})).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`miesiac=${y}-03`));
  await expect(page.locator('[data-track=budget-month-title]')).toContainText(monthLabel(`${y}-03`));
 });

 // Package 6 B (spec .ai/specs/2026-10-28-package-6-user-tests.md). The order and the column's values are Vitest
 // (tests/package-6-ab); only what a browser shows is here: the pinned header row, Back, and „Zwiń”.
 const card=(page:Page,title:string)=>page.getByRole('region',{name:title,exact:true});
 const header=(page:Page,title:string)=>card(page,title).locator('div[aria-hidden=true]').filter({hasText:'Faktycznie'});
 const reveal=(page:Page,title='WYDATKI · LINIE')=>card(page,title).locator('[data-track=budget-hidden-lines]');
 const zwin=(page:Page,title='WYDATKI · LINIE')=>card(page,title).getByRole('button',{name:'Zwiń',exact:true});
 const lineNames=(page:Page,title='WYDATKI · LINIE')=>card(page,title).locator('ul > li').evaluateAll(lis=>lis.map(li=>li.querySelector('span.font-semibold.text-ink')?.textContent??''));

 test('package-6 AC4/AC5: the header row reads Plan · Faktycznie · Bilans and stays pinned under the top while its card scrolls, leaving with the card’s end',async({page})=>{
  const current=warsawToday().slice(0,7);
  await gotoHydrated(page,`/miesiac/budzet?miesiac=${current}`);
  for(const title of ['WYDATKI · LINIE','WPŁYWY · LINIE'])await expect(header(page,title)).toHaveText(/^\s*Plan\s*Faktycznie\s*Bilans\s*$/);
  await reveal(page).click(); // a card several screens tall
  const box=async(l:Locator)=>(await l.boundingBox())!;
  const viewport=page.viewportSize()!;
  const cardBox=await box(card(page,'WYDATKI · LINIE').locator(':scope > div').first());
  expect(cardBox.height).toBeGreaterThan(viewport.height);
  // The card's top in document coordinates (scroll position + its box now).
  const cardTop=await page.evaluate(top=>top+window.scrollY,cardBox.y);
  // Scroll into the middle of the card: the header row sits at the very top of the viewport, visible, above the lines.
  for(const into of [0.3,0.6]){
   await page.evaluate(y=>window.scrollTo(0,y),cardTop+(cardBox.height-viewport.height)*into);
   await page.waitForTimeout(100);
   const h=await box(header(page,'WYDATKI · LINIE'));
   // Since the one top band (owner + /pm-cpo, 2026-10-28) the month row pins into a bar (`[data-month-bar]`) and the
   // header row pins right under it, not at the viewport's very top.
   const bar=await box(page.locator('[data-month-bar]'));
   expect(Math.abs(h.y-(bar.y+bar.height))).toBeLessThanOrEqual(1);
   const hit=await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.textContent??'',{x:h.x+h.width-5,y:h.y+h.height/2});
   expect(hit).toContain('Bilans'); // on top of the scrolling lines, not under them
  }
  // Past the card's end: the header row has left with the card; it never outlives the card's box.
  await page.evaluate(y=>window.scrollTo(0,y),cardTop+cardBox.height+20);
  await page.waitForTimeout(100);
  const end=await box(card(page,'WYDATKI · LINIE').locator(':scope > div').first());
  const h=await box(header(page,'WYDATKI · LINIE'));
  expect(end.y+end.height).toBeLessThan(viewport.height);
  expect(h.y+h.height).toBeLessThanOrEqual(end.y+end.height+0.5);
  expect(h.y).toBeLessThan(0);
 });

 test('package-6 AC6: expanded „+ n linii bez ruchu” survives leaving through a line and coming Back, for that month only',async({page})=>{
  const current=warsawToday().slice(0,7),past=previousMonth(current);
  await gotoHydrated(page,`/miesiac/budzet?miesiac=${current}`);
  const collapsed=await lineNames(page);
  await reveal(page).click();
  await expect(reveal(page)).toHaveCount(0);
  const expanded=await lineNames(page);
  expect(expanded.length).toBeGreaterThan(collapsed.length);
  // Leave by a line (Transakcje for its category), then Back.
  await card(page,'WYDATKI · LINIE').locator('[data-track=budget-line]').first().click();
  await expect(page).toHaveURL(/\/transakcje\?/);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/miesiac/budzet\\?miesiac=${current}`));
  await expect(zwin(page)).toBeVisible();
  await expect(reveal(page)).toHaveCount(0);
  expect(await lineNames(page)).toEqual(expanded);
  // Leave by the view switch, then Back: still expanded.
  await page.getByRole('navigation',{name:'Widok miesiąca'}).getByRole('link',{name:'Przepływ',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Miesiąc',exact:true})).toBeVisible();
  await page.goBack();
  await expect(zwin(page)).toBeVisible();
  expect(await lineNames(page)).toEqual(expanded);
  // „for the same month”: the previous month opens collapsed (its section, if any, offers the reveal).
  await page.locator('[data-track=month-prev]:visible').click(); // the row's, not the pinned bar's hidden copy
  await expect(page).toHaveURL(new RegExp(`miesiac=${past}`));
  await expect(reveal(page)).toBeVisible();
  await expect(zwin(page)).toHaveCount(0);
 });

 test('package-6 AC7: while expanded, „Zwiń” at the section’s end collapses it — and it stays collapsed after Back',async({page})=>{
  const current=warsawToday().slice(0,7);
  await gotoHydrated(page,`/miesiac/budzet?miesiac=${current}`);
  const collapsed=await lineNames(page);
  await expect(zwin(page)).toHaveCount(0);
  await reveal(page).click();
  await expect(zwin(page)).toBeVisible();
  // At its end: after the card's last line.
  const last=await card(page,'WYDATKI · LINIE').locator('ul > li').last().boundingBox();
  const z=await zwin(page).boundingBox();
  expect(z!.y).toBeGreaterThanOrEqual(last!.y+last!.height);
  expect(await card(page,'WYDATKI · LINIE').evaluate(s=>s.lastElementChild?.textContent)).toBe('Zwiń');
  await zwin(page).click();
  await expect(zwin(page)).toHaveCount(0);
  await expect(reveal(page)).toBeVisible();
  expect(await lineNames(page)).toEqual(collapsed);
  await card(page,'WYDATKI · LINIE').locator('[data-track=budget-line]').first().click();
  await expect(page).toHaveURL(/\/transakcje\?/);
  await page.goBack();
  await expect(reveal(page)).toBeVisible();
  expect(await lineNames(page)).toEqual(collapsed);
 });
});

test('budget-e1 local diagnostic: ten switch opens to painted figures (not the production AC56 gate)',async({page})=>{
 await resetHousehold();const seed=await seedBudgetFrame(sql);await gotoHydrated(page,`/miesiac/budzet?miesiac=${seed.current}`);
 const samples:number[]=[];
 for(let n=0;n<10;n++){
  await page.getByRole('navigation',{name:'Widok miesiąca'}).getByRole('link',{name:'Przepływ',exact:true}).click();await expect(page.getByRole('heading',{name:'Miesiąc',exact:true})).toBeVisible();
  const start=performance.now();await page.getByRole('navigation',{name:'Widok miesiąca'}).getByRole('link',{name:'Budżet',exact:true}).click();await expect(page.getByRole('region',{name:'Podsumowanie'})).toBeVisible();await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));samples.push(Math.round(performance.now()-start));
 }
 const sorted=[...samples].sort((a,b)=>a-b);console.log(JSON.stringify({scenario:'budget-e1-local-production-build',samples,medianMs:(sorted[4]!+sorted[5]!)/2,method:'Playwright click start to summary visible plus two animation frames, WebKit, local DB'}));
});

test('budget E2-a/b B1 item and overdue chevrons open B3; add opens B4; month survives Back',async({page})=>{
 const {seedBudgetItemFrame}=await import('./_support/budget-item');await resetHousehold();const f=await seedBudgetItemFrame(sql);
 await gotoHydrated(page,`/miesiac/budzet?miesiac=${f.current}`);
 const current=page.locator(`[data-track="budget-item"][href*="/${f.id}?"]`);await expect(current.locator('svg path[d="m9 18 6-6-6-6"]')).toBeVisible();await current.click();
 await expect(page.getByRole('heading',{name:'Wakacje Chorwacja',exact:true})).toBeVisible();await page.getByRole('button',{name:'Rozwiń listę'}).click();await expect(page.locator('[data-item-piece]')).toHaveCount(4);
 await page.getByRole('link',{name:'Budżet',exact:true}).click();await expect(page).toHaveURL(new RegExp(`miesiac=${f.current}`));
 if(f.m>1){const late=page.getByRole('region',{name:'ZALEGŁE'}).getByRole('link').filter({hasText:'Przegląd auta'});await expect(late.locator('svg path[d="m9 18 6-6-6-6"]')).toBeVisible();await late.click();await expect(page.getByRole('heading',{name:'Przegląd auta',exact:true})).toBeVisible();await page.getByRole('link',{name:'Budżet',exact:true}).click();}
 await page.getByRole('link',{name:'+ Dodaj',exact:true}).click();await expect(page.getByRole('heading',{name:'Nowa pozycja'})).toBeVisible();await expect(page.getByRole('region',{name:`PŁATNOŚCI · PLAN ${f.year}`})).toBeVisible();
 await page.getByRole('link',{name:'Anuluj'}).click();await expect(page).toHaveURL(new RegExp(`/miesiac/budzet\\?miesiac=${f.current}`));
});

// #207 (owner via /pm-cpo, 2026-10-29; frames B4 `q1M15k`, B4b, B4c, B4d), written by /cto: the top bar has no
// „Zapisz”; „Zapisz pozycję” is a full-width 48 px accent button pinned above the tab bar, visible without scrolling,
// and the form scrolls so its last control („Usuń pozycję” in edit mode) clears the button.
test("#207: „Zapisz pozycję” pinned above the tab bar; no top-bar Zapisz; title centred; „Usuń pozycję” scrolls clear", async ({ page }) => {
  const { seedBudgetItemFrame } = await import("./_support/budget-item");
  await resetHousehold();
  const f = await seedBudgetItemFrame(sql);
  for (const path of [`/miesiac/budzet/pozycja/nowa?miesiac=${f.current}`, `/miesiac/budzet/pozycja/${f.id}/edytuj?miesiac=${f.current}`]) {
    await gotoHydrated(page, path);
    await expect(page.getByRole("button", { name: "Zapisz", exact: true })).toHaveCount(0);
    const save = page.getByRole("button", { name: "Zapisz pozycję", exact: true });
    await expect(save).toBeInViewport();
    const box = (await save.boundingBox())!;
    const tabs = (await page.locator("nav").last().boundingBox())!;
    expect(box.height).toBe(48);
    expect(box.y + box.height).toBeLessThanOrEqual(tabs.y);
    expect(tabs.y - (box.y + box.height)).toBeLessThan(12);
    expect(await save.evaluate((el) => [getComputedStyle(el).fontSize, getComputedStyle(el).fontWeight, getComputedStyle(el).borderTopLeftRadius]))
      // Standard wave B (AC50, AC52): the Button primitive's full-width primary, `t-strong` and `radius-card` (14 px; was 13).
      .toEqual(["15px", "700", "14px"]);
    const heading = (await page.getByRole("heading", { level: 1 }).boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(Math.abs(heading.x + heading.width / 2 - viewport.width / 2)).toBeLessThan(3);
  }
  const remove = page.getByRole("button", { name: "Usuń pozycję" });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const removeBox = (await remove.boundingBox())!;
  const saveBox = (await page.getByRole("button", { name: "Zapisz pozycję", exact: true }).boundingBox())!;
  expect(removeBox.y + removeBox.height).toBeLessThanOrEqual(saveBox.y - 10);
  await remove.click();
  await expect(page.getByText(/Usunąć/)).toBeVisible();
});

test('budget E2 offline form retains edits and sends queued save on reconnect without a second tap',async({page,context})=>{
 const {seedBudgetItemFrame}=await import('./_support/budget-item');await resetHousehold();const f=await seedBudgetItemFrame(sql);
 await gotoHydrated(page,`/miesiac/budzet/pozycja/${f.id}/edytuj?miesiac=${f.current}`);await page.getByLabel('NAZWA',{exact:true}).fill('Invented queued journey');
 try{
  await context.setOffline(true);/* #207: the save is the pinned „Zapisz pozycję” */await page.getByRole('button',{name:'Zapisz pozycję',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'Nie zapisano — sprawdź połączenie'})).toBeVisible();await expect(page.getByLabel('NAZWA',{exact:true})).toHaveValue('Invented queued journey');
  await context.setOffline(false);
  await expect(page).toHaveURL(new RegExp(`/miesiac/budzet/pozycja/${f.id}\\?miesiac=${f.current}`),{timeout:8000});
 }finally{await context.setOffline(false);}
});

// Package 6 AC16, AC17a, AC17b (frames B3 `wHHcY`, B3c `cj7qO`): what only the browser shows — the pills' computed
// colours (the pill carries both `text-ink` and its group's ink class; CSS decides), their sizes, and the over-plan
// bar's widths at the phone viewport. The figures and the rulings are Vitest: tests/package-6-ac16-17.
test('package 6 AC16/AC17: B3 pills in their group tint with ink text; over plan the bar splits at Σ payments, excess red; inflows row with saldo',async({page})=>{
 const {seedBudgetItemFrame}=await import('./_support/budget-item');await resetHousehold();
 try{
  const f=await seedBudgetItemFrame(sql);
  // Push the frame's item (plan 6 000 zł, spent 2 040 zł, +300 zł in, 500 zł refund planned) over plan by 540 zł.
  const extra=await bankRow(sql,'Invented hotel',{date:`${f.current}-05`,amount:450000,direction:'DBIT',categoryId:f.travel});
  await sql`insert into public.budget_pins(transaction_id,part,item_id) values (${extra},${null},${f.id})`;
  await gotoHydrated(page,`/miesiac/budzet/pozycja/${f.id}?miesiac=${f.current}`);
  await expect(page.getByRole('heading',{name:'Wakacje Chorwacja',exact:true})).toBeVisible();
  const css=(l:Locator,props:string[])=>l.evaluate((e,ps)=>{const s=getComputedStyle(e);return Object.fromEntries(ps.map(p=>[p,s.getPropertyValue(p)]));},props);
  const INK='rgb(25, 23, 16)',TINT='rgb(232, 217, 220)',DOT='rgb(196, 146, 156)',RED='rgb(163, 52, 42)'; // alarm #a3342a since standard 0.1 (AC4; was #A93425)
  const item=page.locator('[data-item-category]');
  await expect(item).toHaveText('Podróże i wakacje');
  expect(await css(item,['background-color','color','border-top-left-radius','padding-top','padding-left','font-size'])).toEqual({'background-color':TINT,color:INK,'border-top-left-radius':'14px','padding-top':'6px','padding-left':'11px','font-size':'13px'});
  expect(await css(item.locator('[aria-hidden="true"]'),['background-color','width','height'])).toEqual({'background-color':DOT,width:'8px',height:'8px'});
  await page.getByRole('button',{name:'Rozwiń listę'}).click();
  const pills=page.locator('[data-item-piece-category]');await expect(pills).toHaveCount(5);
  for(const pill of await pills.all()){
   // Standard wave B (AC51 10.5 px → `t-meta` 11 px; AC52 and the standard README: pills are `radius-full`).
   expect(await css(pill,['background-color','color','border-top-left-radius','padding-top','padding-left','font-size'])).toEqual({'background-color':TINT,color:INK,'border-top-left-radius':'9999px','padding-top':'3px','padding-left':'8px','font-size':'11px'});
   expect(await css(pill.locator('[aria-hidden="true"]'),['background-color','width','height'])).toEqual({'background-color':DOT,width:'6px',height:'6px'});
  }
  // The split piece's pill is its part's category (osobiste), not the transaction's own (codzienne).
  await expect(page.locator('[data-item-piece]').filter({hasText:'Decathlon'}).getByText(/część podziału:/)).toBeVisible();
  await expect(page.getByRole('region',{name:'Planowane płatności'}).getByText('PLANOWANE PŁATNOŚCI',{exact:true})).toBeVisible();
  // AC17a: whole width = Σ pinned DBIT 6 540 zł; the plan share 6 000/6 540 of it, the excess the rest, in red.
  // Standard wave B (AC50, B3): the bar is the ProgressBar primitive; its plan part and its `expense` end segment are
  // full-width layers scaled on X, so their drawn boxes are the shares.
  const track=page.locator('[data-item-progress] [role="progressbar"]');
  const plan=track.locator('[data-part="plan"]'),excess=track.locator('[data-part="excess"][data-excess="expense"]');
  await page.waitForTimeout(600); // past `duration-slow`, in case the fill animates in
  const [pb,eb,bar]=await Promise.all([plan.boundingBox(),excess.boundingBox(),track.boundingBox()]);
  expect(pb!.width+eb!.width).toBeCloseTo(bar!.width,0);
  expect(Math.abs(pb!.width/bar!.width-600000/654000)).toBeLessThan(0.01);
  expect((await css(excess,['background-color']))['background-color']).toBe(RED);
  const caption=page.locator('[data-item-caption="over"]');await expect(caption).toHaveText('przekroczono o 540 zł');
  expect((await css(caption,['color'])).color).toBe(RED);
  // AC17b: wpłynęło +300 z +500 zł, saldo 300 − 6 540 = −6 240 zł in ink, on one row at the phone width.
  const inflows=page.locator('[data-item-inflows]');
  await expect(inflows).toContainText('wpłynęło +300 z +500 zł');
  const saldo=page.locator('[data-item-saldo]');await expect(saldo).toHaveText('saldo −6\u00a0240 zł');
  expect((await css(saldo,['color'])).color).toBe(INK);
  const [left,right]=await Promise.all([inflows.locator('span').first().boundingBox(),saldo.boundingBox()]);
  expect(Math.abs((left!.y+left!.height/2)-(right!.y+right!.height/2))).toBeLessThan(2);
  await expect(page.getByText(/zwroty \+/)).toHaveCount(0);
 }finally{await resetHousehold();}
});

// Package 6 D (frame B3b `GrjWq`, note `oCulp`): AC12 the offer at the screen's end, AC13 marking leaves ZALEGŁE
// and reads zrealizowana, AC14 the reopen. Statuses per loader are Vitest: tests/package-6-d/loader.test.ts.
test('package 6 D AC12–AC14: B3 „Oznacz jako zrealizowaną” at its end; marked leaves ZALEGŁE; „Przywróć jako otwartą” brings it back',async({page})=>{
 const {seedBudgetItemFrame}=await import('./_support/budget-item');await resetHousehold();const f=await seedBudgetItemFrame(sql);
 test.skip(f.m===1,'ZALEGŁE needs an earlier month this year');
 const [late]=await sql<{id:string}[]>`select id from public.budget_items where name='Przegląd auta'`;
 const zalegle=()=>page.getByRole('region',{name:'ZALEGŁE'});
 await gotoHydrated(page,`/miesiac/budzet?miesiac=${f.current}`);await expect(zalegle().getByText('Przegląd auta',{exact:true})).toBeVisible();
 await zalegle().getByRole('link').filter({hasText:'Przegląd auta'}).click();await expect(page.getByRole('heading',{name:'Przegląd auta',exact:true})).toBeVisible();
 const markButton=page.getByRole('button',{name:'Oznacz jako zrealizowaną',exact:true});
 const note=page.getByText('Gdy wiesz, że nic więcej tu nie wydasz. Pozycja przejdzie do Zrealizowanych i przestanie być zaległa; plan się nie zmienia. Możesz to cofnąć.',{exact:true});
 await expect(markButton).toBeVisible();await expect(note).toBeVisible();
 // At its end: below the pinning hint, and nothing with text below its explanation line.
 const hint=page.getByText(/^Przypinasz z ekranu transakcji/);
 const [h,b,n]=await Promise.all([hint.boundingBox(),markButton.boundingBox(),note.boundingBox()]);
 expect(b!.y).toBeGreaterThan(h!.y+h!.height-1);expect(n!.y).toBeGreaterThan(b!.y+b!.height-1);
 const lowest=await page.locator('main').evaluate(main=>Math.max(...[...main.querySelectorAll('*')].filter(e=>e.children.length===0&&(e.textContent??'').trim()!=='').map(e=>e.getBoundingClientRect().bottom+window.scrollY)));
 expect(Math.round(lowest)).toBeLessThanOrEqual(Math.round(n!.y+n!.height+(await page.evaluate(()=>window.scrollY))));
 await markButton.click();
 const reopen=page.getByRole('button',{name:'Przywróć jako otwartą',exact:true});await expect(reopen).toBeVisible();
 await expect(markButton).toHaveCount(0);await expect(note).toHaveCount(0);
 await expect(page.getByText('zrealizowana',{exact:true}).first()).toBeVisible();await expect(page.getByText('zaległa',{exact:true})).toHaveCount(0);
 const stored=await sql<{marked_by:string}[]>`select marked_by from public.budget_item_realised where item_id=${late!.id}`;
 expect(stored).toHaveLength(1);expect((await sql`select 1 from public.household_members where user_id=${stored[0]!.marked_by}`).length).toBe(1);
 await page.getByRole('link',{name:'Budżet',exact:true}).click();await expect(page).toHaveURL(new RegExp(`miesiac=${f.current}`));
 await expect(page.getByRole('region',{name:'Podsumowanie'})).toBeVisible();await expect(page.getByRole('main').getByText('Przegląd auta',{exact:true})).toHaveCount(0);
 await gotoHydrated(page,`/miesiac/budzet/pozycja/${late!.id}?miesiac=${f.current}`);await page.getByRole('button',{name:'Przywróć jako otwartą',exact:true}).click();
 await expect(markButton).toBeVisible();await expect(note).toBeVisible();await expect(page.getByText('zaległa',{exact:true}).first()).toBeVisible();
 expect(await sql`select 1 from public.budget_item_realised`).toHaveLength(0);
 await page.getByRole('link',{name:'Budżet',exact:true}).click();await expect(zalegle().getByText('Przegląd auta',{exact:true})).toBeVisible();
});

test('audit-f11-f27 R1 R2: pending markers and ink inflows across budget and picker screens', async ({ page }) => {
  const { seedAuditAmounts } = await import('./_support/audit-f3-f11-f27');
  await resetHousehold();
  const f = await seedAuditAmounts(sql);
  const marker = 'oczekuje na zaksięgowanie';
  async function amount(scope: import('@playwright/test').Locator, pending: boolean) {
    const text = scope.locator('.whitespace-nowrap').filter({ hasText: /zł/ });
    await expect(text).toHaveCount(1);
    // Computed CSS, not another unit assertion on the classes: the browser must actually draw grey/ink.
    await expect(text).toHaveCSS('color', pending ? 'rgb(110, 105, 89)' : 'rgb(25, 23, 16)');
    await expect(scope.getByText(marker, { exact: false })).toHaveCount(pending ? 1 : 0);
    if (pending) {
      const spoken = scope.locator('.sr-only').filter({ hasText: marker });
      await expect(spoken).toHaveCSS('position', 'absolute');
      await expect(spoken).toHaveCSS('width', '1px');
      const hourglass = scope.locator('svg[aria-hidden="true"]').filter({ has: page.locator('path[d="M6 2h12"]') });
      await expect(hourglass).toBeVisible();
      await expect(hourglass).toHaveCSS('color', 'rgb(110, 105, 89)');
      const [a, h] = await Promise.all([text.boundingBox(), hourglass.boundingBox()]);
      expect(h!.y).toBeGreaterThanOrEqual(a!.y + a!.height);
    } else await expect(scope.locator('path[d="M6 2h12"]')).toHaveCount(0);
  }
  try {
    await gotoHydrated(page, `/miesiac/budzet/pozycja/${f.item}?miesiac=${f.month}`);
    await page.getByRole('button', { name: 'Rozwiń listę' }).click();
    await amount(page.locator('[data-item-piece]').filter({ hasText: 'Audyt · oczekujący wpływ' }), true);
    await amount(page.locator('[data-item-piece]').filter({ hasText: 'Audyt · zaksięgowany wpływ' }), false);
    await expect(page.locator('[data-item-saldo]')).toHaveCSS('color', 'rgb(31, 111, 92)');
    await expect(page.locator('[data-item-refund] .text-accent')).toHaveCSS('color', 'rgb(31, 111, 92)');
    await gotoHydrated(page, `/miesiac/budzet?miesiac=${f.month}`);
    const outside = page.getByRole('region', { name: 'Nieplanowane', exact: true }); // #216: renamed
    await amount(outside.locator('li').filter({ hasText: 'Audyt · oczekujący jednorazowy' }), true);
    await amount(outside.locator('li').filter({ hasText: 'Audyt · zaksięgowany jednorazowy' }), false);
    // #216 AC51b: both rows are flagged one-offs — the ⚡ in the meta line under the title, right before „jednorazowy”
    // (owner's final placement via /pm-cpo, frame B1 avRAZ; re-expressed by /cto).
    for (const title of ['Audyt · oczekujący jednorazowy', 'Audyt · zaksięgowany jednorazowy']) {
      const li = outside.locator('li').filter({ hasText: title });
      const zap = li.getByRole('img', { name: 'Jednorazowy', exact: true });
      await expect(zap).toBeVisible();
      const [z, t, r] = await Promise.all([zap.boundingBox(), li.getByText(title, { exact: true }).boundingBox(), li.boundingBox()]);
      expect(z!.y).toBeGreaterThanOrEqual(t!.y + t!.height - 1);
      expect(z!.x - r!.x).toBeLessThan(16);
      expect(z!.width).toBeGreaterThan(8);
    }
    for (const [id, pending] of [[f.pending, true], [f.booked, false]] as const) {
      await gotoHydrated(page, `/transakcje/${id}/przypnij`);
      await amount(page.locator('[data-picker-row]'), pending);
      await gotoHydrated(page, `/transakcje/${id}/polacz`);
      await amount(page.locator('[data-picker-row]'), pending);
    }
    // F27 originally concerned the CRDT candidate too, not just the top row.
    await gotoHydrated(page, `/transakcje/${f.outside}/polacz`);
    await amount(page.locator('[data-candidate]').first(), false);
  } finally { await resetHousehold(); }
});

// ---- audit F4/F5 (#186/#187, `.ai/review/audit-f4-f5-impl.md` C1/C2): a closed month on Budżet and Miesiąc ------
// Run with `-g audit-f4-f5`. What the page decides (closed or not, which months the sheet marks, the banner's words,
// the closures read after the gate) is Vitest: tests/audit-f4-f5. Here only what a browser shows: where the padlocks
// stand, their size and colour, the pinned bar after a scroll, the sheet, the banner's place and its Odblokuj, and a
// pick in the closed month's uncategorised list.
test.describe('audit-f4-f5', () => {
  const INK_MUTED = 'rgb(110, 105, 89)'; // --color-ink-muted #6e6959, the frame's ink2 (/pm-cpo)
  const BANNER = /^Miesiąc zamknięty \d{1,2}\.\d{2} · \S/;
  const titleButton = (page: Page) => page.locator('[data-track=budget-month-title]');
  const titleLock = (page: Page) => titleButton(page).locator('[role=img][aria-label="Miesiąc zamknięty"]');
  const barLock = (page: Page) => page.locator('[data-month-bar] [role=img][aria-label="Miesiąc zamknięty"]');
  const box = async (l: Locator) => (await l.boundingBox())!;
  async function pin(page: Page) {
    await page.evaluate(() => window.scrollTo(0, 700));
    await expect(page.locator('[data-month-bar]')).toBeVisible();
  }
  test.beforeEach(async () => { await resetHousehold(); await seedBudgetFrame(sql); });
  test.afterAll(async () => { await resetHousehold(); });

  test('audit-f4-f5 C1 Budżet closed month: padlock after the title before the chevron, in the pinned bar, on closed sheet cells, and the closed banner with Odblokuj directly under the header', async ({ page }) => {
    const current = warsawToday().slice(0, 7), closed = previousMonth(current), older = monthsBack(current, 3), open = monthsBack(current, 2);
    await setClosed(sql, closed, true); await setClosed(sql, older, true);
    try {
      await gotoHydrated(page, `/miesiac/budzet?miesiac=${closed}`);
      // (a) after the title, before the chevron-down of B1's own month control; 18 px, ink2.
      await expect(titleLock(page)).toBeVisible();
      const h1 = await box(titleButton(page).locator('h1')), lock = await box(titleLock(page).locator('svg'));
      const chevron = await box(titleButton(page).locator(':scope > svg').last());
      expect(lock.x).toBeGreaterThanOrEqual(h1.x + h1.width);
      expect(chevron.x).toBeGreaterThanOrEqual(lock.x + lock.width);
      expect(Math.abs((lock.y + lock.height / 2) - (h1.y + h1.height / 2))).toBeLessThan(4);
      // Standard wave B (AC60): icon sizes are 10/12/13/16/17/20/22; the 18 px padlock is 20 px.
      expect([lock.width, lock.height]).toEqual([20, 20]);
      await expect(titleLock(page)).toHaveCSS('color', INK_MUTED);
      // (b) the banner directly under the header: the header's next element, nothing between them.
      const banner = page.getByText(BANNER);
      await expect(banner).toBeVisible();
      expect(await titleButton(page).evaluate(el => el.closest('header')!.nextElementSibling?.textContent ?? '')).toMatch(/^Miesiąc zamknięty \d{1,2}\.\d{2} · \S.*Odblokuj$/);
      const header = await box(page.locator('header').filter({ has: titleButton(page) }));
      expect((await box(banner)).y).toBeGreaterThanOrEqual(header.y + header.height);
      await expect(page.getByRole('button', { name: 'Odblokuj', exact: true })).toBeVisible();
      // In the pinned bar after a scroll (/pm-cpo): the compact switcher's padlock.
      await pin(page);
      await expect(barLock(page)).toBeVisible();
      const small = await box(barLock(page).locator('svg'));
      // WebKit reports a sub-pixel width (11.99994) now and then: a 12 px icon within 0.005 px.
      expect(small.width).toBeCloseTo(12, 2);
      expect(small.height).toBeCloseTo(12, 2);
      await expect(barLock(page)).toHaveCSS('color', INK_MUTED);
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(page.locator('[data-month-bar]')).toBeHidden();
      // (c) the B1b sheet: every closed month has the padlock, 12 px, 3 px after the label; no open month has one.
      await titleButton(page).click();
      const sheet = page.getByRole('dialog', { name: 'Wybierz miesiąc' });
      await expect(sheet).toBeVisible();
      const cell = (month: string) => sheet.getByRole('region', { name: month.slice(0, 4), exact: true }).locator('[data-track=budget-month-pick]').nth(Number(month.slice(5)) - 1);
      const cellLock = (month: string) => cell(month).locator('[role=img][aria-label="zamknięty"]');
      for (const month of [closed, older]) {
        await expect(cellLock(month)).toHaveCount(1);
        const icon = await box(cellLock(month).locator('svg'));
        expect(icon.width).toBeCloseTo(12, 2);
        expect(icon.height).toBeCloseTo(12, 2);
        const labelRight = await cell(month).evaluate(el => { const range = document.createRange(); range.selectNodeContents(el.firstChild!); return range.getBoundingClientRect().right; });
        expect(Math.abs(icon.x - labelRight - 3)).toBeLessThanOrEqual(0.5);
      }
      await expect(cellLock(older)).toHaveCSS('color', INK_MUTED); // not the shown month: ink2 on the surface
      await expect(cellLock(open)).toHaveCount(0);
      await expect(cellLock(current)).toHaveCount(0);
      expect(await sheet.locator('[role=img][aria-label="zamknięty"]').count()).toBe(2);
      await page.keyboard.press('Escape');
      await expect(sheet).toHaveCount(0);
      // Odblokuj from Budżet opens the shared unlock sheet and unlocks this month only.
      await page.getByRole('button', { name: 'Odblokuj', exact: true }).click();
      const unlock = page.getByRole('dialog', { name: /^Odblokować / });
      await expect(unlock).toContainText('Odblokowanie zdejmuje tylko oznaczenie zamknięcia.');
      await unlock.getByRole('button', { name: 'Odblokuj' }).click();
      await expect(page.getByText(BANNER)).toHaveCount(0);
      await expect(titleLock(page)).toHaveCount(0);
      expect(await sql`select 1 from public.closed_months where month = ${`${closed}-01`}`).toHaveLength(0);
      expect(await sql`select 1 from public.closed_months where month = ${`${older}-01`}`).toHaveLength(1);
    } finally { await setClosed(sql, closed, false); await setClosed(sql, older, false); }
  });

  test('audit-f4-f5 C1 Budżet open months: no padlock after the title or in the pinned bar, no banner, no Odblokuj, and no padlock on an open sheet cell', async ({ page }) => {
    const current = warsawToday().slice(0, 7), other = previousMonth(current), open = monthsBack(current, 2);
    await setClosed(sql, other, true); // another month is closed; the months shown here are not
    try {
      for (const month of [open, current]) {
        await gotoHydrated(page, `/miesiac/budzet?miesiac=${month}`);
        await expect(page.getByRole('region', { name: 'Podsumowanie' })).toBeVisible();
        await expect(titleLock(page)).toHaveCount(0);
        await expect(page.getByText(/Miesiąc zamknięty/)).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Odblokuj', exact: true })).toHaveCount(0);
        await pin(page);
        await expect(barLock(page)).toHaveCount(0);
        await page.evaluate(() => window.scrollTo(0, 0));
        await expect(page.locator('[data-month-bar]')).toBeHidden();
        await titleButton(page).click();
        const sheet = page.getByRole('dialog', { name: 'Wybierz miesiąc' });
        await expect(sheet).toBeVisible();
        await expect(sheet.locator('[aria-current=date] [role=img]')).toHaveCount(0);
        expect(await sheet.locator('[role=img][aria-label="zamknięty"]').count()).toBe(1);
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
      }
    } finally { await setClosed(sql, other, false); }
  });

  test('audit-f4-f5 C2 Miesiąc closed month keeps „Bez kategorii w tym miesiącu” with its drawer, as a past open month; a pick works and counts as changed after the close', async ({ page }) => {
    const month = monthsBack(warsawToday().slice(0, 7), 4);
    const picked = `Invented F5 category ${token}`;
    const cat = await category(sql, picked, { group: 'dom' });
    const labels: string[] = [];
    const rowIds: string[] = [];
    for (let index = 1; index <= 5; index++) {
      labels.push(`Invented F5 no-category ${index} ${token}`);
      rowIds.push(await bankRow(sql, labels.at(-1)!, { date: `${month}-${String(10 + index).padStart(2, '0')}`, amount: 100 }));
    }
    await setClosed(sql, month, true);
    try {
      await gotoHydrated(page, `/miesiac?miesiac=${month}`);
      await expect(page.getByText(BANNER)).toBeVisible();
      await expect(page.getByText(/Zmieniono po zamknięciu/)).toHaveCount(0);
      const list = section(page, 'Bez kategorii w tym miesiącu');
      // As on a past open month: four rows, newest first, and the overflow link to the month's filtered list.
      await expect(list.locator('li')).toHaveCount(4);
      await expect(list).toContainText(labels[4]!);
      await expect(list).not.toContainText(labels[0]!);
      await expect(list.getByRole('link', { name: /^\+ 1 kolejn/ })).toBeVisible();
      await row(list, labels[4]!).getByRole('button', { name: 'Bez kategorii' }).click();
      await choose(page.getByRole('dialog', { name: /Kategoria transakcji|Zmiana kategorii/ }), picked);
      await expect(list).not.toContainText(labels[4]!);
      await expect(list).toContainText(labels[0]!);
      await expect(list.locator('li')).toHaveCount(4);
      await expect(list.getByRole('link', { name: /^\+ 1 kolejn/ })).toHaveCount(0);
      // Soft close: the edit is allowed and the change count reflects it, as it does today.
      await expect(page.getByRole('link', { name: /Zmieniono po zamknięciu: 1/ })).toBeVisible();
      expect(await categoryOf(sql, rowIds[4]!)).toBe(cat);
      await expect(page.getByText(BANNER)).toBeVisible();
    } finally { await setClosed(sql, month, false); }
  });

  test('audit-f4-f5 C2 a closed month with nothing uncategorised draws no empty list', async ({ page }) => {
    const month = monthsBack(warsawToday().slice(0, 7), 5);
    await bankRow(sql, `Invented F5 categorised ${token}`, { date: `${month}-12`, amount: 100, categoryId: await category(sql, `Invented F5 done ${token}`) });
    await setClosed(sql, month, true);
    try {
      await gotoHydrated(page, `/miesiac?miesiac=${month}`);
      await expect(page.getByText(BANNER)).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Bez kategorii w tym miesiącu', exact: true })).toHaveCount(0);
    } finally { await setClosed(sql, month, false); }
  });
});

// #206: phone-only evidence of prefill, editable controls and the real picker → form → details flow.
// Exact stored grosze and pin identities are asserted in Vitest (budget-e2/prefill-206).
test.describe('#206 prefill from a transaction', () => {
 test.afterEach(async () => { await resetHousehold(); });
 const payment = (page: Page) => page.getByRole('textbox', { name: /^Kwota płatności:/ });
 async function fromPicker(page: Page, id: string, part?: string) {
  await gotoHydrated(page, `/transakcje/${id}/przypnij${part ? `?czesc=${part}` : ''}`);
  await page.getByRole('link', { name: 'Nowa pozycja z tej transakcji', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Nowa pozycja', exact: true })).toBeVisible();
 }
 test('P1 P2 P4 P5 P7: list title, unchanged money, picker save returns pinned details; month Add stays blank', async ({page}) => {
  await resetHousehold(); const f = await seedBudgetFrame(sql);
  const id = await bankRow(sql, '  Invented prefill merchant  ', {date: `${f.current}-05`, amount: 123456, categoryId: f.cats.food!});
  await gotoHydrated(page, `/transakcje?miesiac=${f.current}`);
  await expect(row(page, 'Invented prefill merchant')).toBeVisible();
  await fromPicker(page, id);
  await expect(page.getByLabel('NAZWA', {exact:true})).toHaveValue('Invented prefill merchant');
  await expect(page.getByRole('radio', {name:'Wydatek',exact:true})).toBeChecked();
  await expect(page.getByRole('button', {name:'KATEGORIA Żywność i chemia',exact:true})).toBeVisible();
  await expect(payment(page)).toHaveValue('1\u00a0234,56');
  const month = monthLabel(f.current).split(' ')[0]!;
  await expect(page.getByRole('button', {name:`Miesiąc: ${month}`,exact:true})).toBeVisible();
  await page.getByRole('button', {name:'Zapisz pozycję',exact:true}).click();
  await expect(page).toHaveURL(new RegExp(`/transakcje/${id}(?:\\?|$)`));
  await expect(page.getByText('Przypięto do nowej pozycji „Invented prefill merchant”', {exact:true})).toBeVisible();
  await expect(page.getByRole('link', {name:/Invented prefill merchant/})).toBeVisible();
  await gotoHydrated(page, `/miesiac/budzet?miesiac=${f.current}`);
  await page.getByRole('link', {name:'+ Dodaj',exact:true}).click();
  await expect(page.getByLabel('NAZWA', {exact:true})).toHaveValue(''); await expect(payment(page)).toHaveValue('');
 });
 test('P2 P3 P4 P8: a CRDT refund qualifies and opens as income, never showing a refunds section', async ({page}) => {
  await resetHousehold(); const f = await seedBudgetFrame(sql);
  const id = await bankRow(sql, 'Invented refund merchant', {date:`${f.current}-06`,amount:123456,direction:'CRDT',categoryId:f.cats.food!});
  await fromPicker(page, id);
  await expect(page.getByRole('radio',{name:'Wpływ',exact:true})).toBeChecked();
  await expect(page.getByLabel('NAZWA',{exact:true})).toHaveValue('Invented refund merchant');
  await expect(payment(page)).toHaveValue('1\u00a0234,56');
  await expect(page.locator('[data-item-refunds]')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Dodaj zwrot',exact:true})).toHaveCount(0);
 });
 test('P3 P4 P5: every split piece has its own amount/category, and all prefilled fields remain editable', async ({page}) => {
  await resetHousehold(); const f = await seedBudgetFrame(sql);
  const id = await bankRow(sql, 'Invented split merchant', {date:`${f.current}-07`,amount:123456,categoryId:f.cats.food!});
  await sql`insert into public.transaction_split_parts(transaction_id,category_id,amount_minor) values (${id},${f.cats.kids!},23456),(${id},${f.cats.fuel!},10000)`;
  for (const [part,cat,amount] of [[undefined,'Żywność i chemia','900,00'],[f.cats.fuel,'Paliwo','100,00'],[f.cats.kids,'Zajęcia dzieci','234,56']] as const) {
   await fromPicker(page,id,part); await expect(payment(page)).toHaveValue(amount);
   await expect(page.getByRole('button',{name:`KATEGORIA ${cat}`,exact:true})).toBeVisible();
  }
  await page.getByLabel('NAZWA',{exact:true}).fill('Invented edited split item');
  await page.getByRole('radio',{name:'Wpływ',exact:true}).click();
  await page.getByRole('button',{name:'KATEGORIA Zajęcia dzieci',exact:true}).click();
  await choose(page.getByRole('dialog',{name:'Kategoria pozycji',exact:true}),'Wynagrodzenie');
  const next = f.m === 12 ? 1 : f.m + 1;
  await page.getByRole('button',{name:/^Miesiąc:/}).click();
  const short = ['Sty','Lut','Mar','Kwi','Maj','Cze','Lip','Sie','Wrz','Paź','Lis','Gru'][next-1];
  await page.getByRole('button',{name:`${short} ${f.year}`,exact:true}).click();
  // Standard wave B (AC11, AC50): the month sheet is the Sheet primitive and leaves the page only after its exit;
  // until then it is modal and the form behind it takes no input.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await payment(page).fill('2 345,67'); await page.getByLabel('NAZWA',{exact:true}).click();
  await expect(payment(page)).toHaveValue('2\u00a0345,67');
  await page.getByRole('button',{name:'Zapisz pozycję',exact:true}).click();
  await expect(page).toHaveURL(new RegExp(`/transakcje/${id}(?:\\?|$)`));
  await expect(page.getByText('Przypięto do nowej pozycji „Invented edited split item”',{exact:true})).toBeVisible();
  // CZĘŚCI AC2/AC4: the per-part budget card is gone; the pin shows as the part's marker in the CZĘŚCI card.
  await expect(page.locator('[data-split-part]').filter({hasText:'Zajęcia dzieci'}).locator('[data-part-pin]')).toContainText('Invented edited split item');
  // Split-piece pins are plain text in details, not item links; reopen through the budget month.
  await gotoHydrated(page, `/miesiac/budzet?miesiac=${f.year}-${String(next).padStart(2,'0')}`);
  await page.getByRole('link',{name:/Invented edited split item/}).click();
  await expect(page.getByRole('heading',{name:'Invented edited split item',exact:true})).toBeVisible();
  await page.getByRole('link',{name:'Edytuj',exact:true}).first().click();
  await expect(page.getByLabel('NAZWA',{exact:true})).toHaveValue('Invented edited split item');
  await expect(page.getByRole('radio',{name:'Wpływ',exact:true})).toBeChecked();
  await expect(page.getByRole('button',{name:'KATEGORIA Wynagrodzenie',exact:true})).toBeVisible();
  await expect(payment(page)).toHaveValue('2\u00a0345,67');
  await expect(page.getByRole('button',{name:`Miesiąc: ${monthLabel(`${f.year}-${String(next).padStart(2,'0')}`).split(' ')[0]}`,exact:true})).toBeVisible();
 });
 // #175 I1/I3 (verifier): only a browser shows a lost server-action response. The first „Zapisz pozycję” reaches
 // the server (route.fetch) but its answer never reaches the page (abort); the form offers „Ponów”; the retry
 // completes. One item, one pin. The stored rows are read only after the details screen confirms the save.
 test('#175 a save whose response is lost, then „Ponów”: one item and one pin', async ({page}) => {
  await resetHousehold(); const f = await seedBudgetFrame(sql);
  const name = `Invented lost response ${crypto.randomUUID().slice(0, 8)}`;
  const id = await bankRow(sql, name, {date: `${f.current}-05`, amount: 4321, categoryId: f.cats.food!});
  await fromPicker(page, id);
  let actions = 0;
  await page.route('**/*', async route => {
   const request = route.request();
   if (request.method() !== 'POST' || request.headers()['next-action'] === undefined) return route.fallback();
   actions += 1;
   if (actions === 1) { await route.fetch(); return route.abort('failed'); }
   return route.fallback();
  });
  await page.getByRole('button', {name:'Zapisz pozycję',exact:true}).click();
  const toast = page.getByRole('alert').filter({hasText:'Nie zapisano — sprawdź połączenie'});
  await expect(toast).toBeVisible();
  await toast.getByRole('button', {name:'Ponów',exact:true}).click();
  await expect(page).toHaveURL(new RegExp(`/transakcje/${id}(?:\\?|$)`));
  await expect(page.getByText(`Przypięto do nowej pozycji „${name}”`, {exact:true})).toBeVisible();
  expect(actions).toBe(2);
  const items = await sql`select id from public.budget_items where name = ${name}`;
  expect(items).toHaveLength(1);
  expect(await sql`select item_id, part from public.budget_pins where transaction_id = ${id}`).toEqual([{item_id: items[0]!.id, part: null}]);
  expect(await sql`select count(*)::int as n from public.budget_item_payments where item_id = ${items[0]!.id}`).toEqual([{n: 1}]);
 });
});

// Standard A.1 AC13: hold the real server action at the browser boundary, not a static busy prop.
test('standard A.1 live unlock cannot dismiss while the action is in flight', async ({ page }, testInfo) => {
  const month = previousMonth(previousMonth(warsawToday().slice(0, 7)));
  const wasClosed = (await sql`select 1 from public.closed_months where month = ${`${month}-01`}`).length > 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let intercepted = false;
  try {
    await setClosed(sql, month, true);
    await gotoHydrated(page, `/miesiac?miesiac=${month}`);
    await page.getByRole('button', { name: /^Odblokuj / }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();
    await page.route('**/*', async route => {
      if (route.request().method() === 'POST' && route.request().headers()['next-action']) {
        intercepted = true;
        await held;
        await route.abort('failed'); // Simulated failure: do not mutate the closed month.
      } else await route.continue();
    });
    await sheet.getByRole('button', { name: 'Odblokuj', exact: true }).click();
    await expect.poll(() => intercepted).toBe(true);
    await expect(sheet.getByRole('button', { name: 'Anuluj' })).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath('sheet-live-unlock-busy.png') });
    await page.touchscreen.tap(10, 50);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(450);
    await expect(sheet).toHaveAttribute('open', '');
    release();
    await expect(sheet.getByRole('alert')).toBeVisible();
    await sheet.getByRole('button', { name: 'Anuluj' }).click();
    await expect(sheet).toHaveCount(0);
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
    if (!wasClosed) await setClosed(sql, month, false);
  }
});
