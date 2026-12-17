/**
 * Więcej and its screens (#102): the Więcej page, Kategorie (add; rename, retire, restore; every menu in
 * a scrolling list), Sprzedawcy (rows and chips; change, always-ask, forget), Połączenia's renewal box,
 * and the manual balances. Every rule behind them — health and backup wording, category and merchant
 * refusals, the RPCs' writes and logs — is Vitest: tests/health, tests/categories*, tests/merchants-db,
 * tests/manual-balances-*.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  BUILD_HAS_VAPID_KEY, STATE_PATHS, bankRow, category, connect, contextAs, fixtures, gotoHydrated, inventedEndpoint, pushLog,
  resetHousehold, row as listRow, stubPush, tokenColour, warsawToday,
} from "./_support";

const sql = connect();
test.use({ storageState: STATE_PATHS.member, locale: "pl-PL", timezoneId: "Europe/Warsaw" });
test.beforeAll(resetHousehold);
test.afterAll(async () => { await sql.end(); });

const month = warsawToday().slice(0, 7);

test("AC13: Więcej shows healthy banks, today's backup, the signed-in member by name, the household when set, and the job-4 links; the other member sees their own name", async ({ page, browser }) => {
  const f = fixtures();
  await sql`update public.bank_connections set last_successful_sync_at = clock_timestamp(), consent_valid_until = clock_timestamp() + interval '90 days'
    where id = ${f.ids.bank_connections!}`;
  await sql`insert into public.sync_runs (started_at, status) values (clock_timestamp(), 'completed')`;
  await sql`delete from public.backups`;
  await sql`insert into public.backups (file_name, encrypted_size_bytes, row_counts, ran_at)
    values ('invented-backup', 100, '{}'::jsonb, now())`;
  await sql`insert into public.member_profiles (user_id, display_name) values
    (${f.member.id}, 'Iga Wymyślona'), (${f.homeMember.id}, 'Kuba Wymyślony')`;
  await gotoHydrated(page, "/wiecej");
  await expect(page.getByTestId("wiecej-banki-line")).toHaveText("Wszystko działa");
  await expect(page.getByTestId("wiecej-backup-line")).toHaveText("ostatnia dziś");
  await expect(page.getByTestId("wiecej-signed-in")).toHaveText("Zalogowano jako Iga Wymyślona");
  // #194 C1 (audit F20): the two rows that open nothing draw no › chevron; a link row does.
  const chevrons = (testId: string) => page.getByTestId(testId).locator("xpath=ancestor::*[self::div or self::a][1]/svg[path[@d='m9 18 6-6-6-6']]");
  await expect(chevrons("wiecej-backup-line")).toHaveCount(0);
  await expect(chevrons("wiecej-signed-in")).toHaveCount(0);
  await expect(page.locator("a").filter({ has: page.getByTestId("wiecej-banki-line") }).locator("svg path[d='m9 18 6-6-6-6']")).toHaveCount(1);
  const householdName = process.env.FINHUB_HOUSEHOLD_NAME?.trim();
  if (householdName) await expect(page.getByTestId("wiecej-household")).toHaveText(`gospodarstwo ${householdName}`);
  else await expect(page.getByTestId("wiecej-household")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Wyloguj" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Kategorie/ })).toHaveAttribute("href", "/wiecej/kategorie");
  await expect(page.getByRole("link", { name: /Sprzedawcy/ })).toHaveAttribute("href", "/wiecej/sprzedawcy");
  expect(await page.getByTestId("wiecej-signed-in").evaluate((el) =>
    el.closest("a, button") === null && el.querySelector("a, button") === null)).toBe(true);
  const other = await contextAs(browser, "homeMember");
  try {
    const otherPage = await other.newPage();
    await gotoHydrated(otherPage, "/wiecej");
    await expect(otherPage.getByTestId("wiecej-signed-in")).toHaveText("Zalogowano jako Kuba Wymyślony");
    await expect(otherPage.locator("main")).not.toContainText("Iga Wymyślona");
  } finally { await other.close(); }
});

// ---- Kategorie -----------------------------------------------------------------------------------

const kategoria = (page: Page, name: string): Locator =>
  page.getByTestId("kategoria-row").filter({ has: page.getByTestId("kategoria-name").getByText(name, { exact: true }) });
async function openMenu(page: Page, name: string) {
  await kategoria(page, name).getByRole("button", { name: `Opcje: ${name}` }).click();
  return kategoria(page, name).getByRole("menu");
}
async function openDrawer(page: Page, label: string) {
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${encodeURIComponent(label)}`);
  const item = listRow(page, label);
  await expect(item).toBeVisible();
  await item.getByRole("button", { name: /Bez kategorii|Invented/ }).click();
  const drawer = page.getByRole("dialog", { name: /Kategoria transakcji|Zmiana kategorii/ });
  await expect(drawer).toBeVisible();
  return { item, drawer };
}

test("Kategorie AC1/AC2/AC18: add names three distinct failures, offers Inne, then the category appears in the list and the drawer in its group's colour", async ({ page }) => {
  const tag = `Invented Kategorie ${crypto.randomUUID().slice(0, 8)}`;
  const name = `${tag} Dom`;
  const label = `${tag} purchase`;
  await bankRow(sql, label, { date: `${month}-02` });
  await gotoHydrated(page, "/wiecej/kategorie");
  await page.getByTestId("kategorie-add").click();
  const sheet = page.getByRole("dialog", { name: "Nowa kategoria" });
  await expect(sheet.getByTestId("dodaj-swatch")).toHaveCount(13);
  await expect(sheet.getByTestId("dodaj-swatch").filter({ hasText: "Inne" })).toHaveAttribute("data-group", "nieskat");
  await sheet.getByTestId("dodaj-swatch").filter({ hasText: "Dom" }).click();
  await sheet.getByRole("button", { name: "Dodaj", exact: true }).click();
  await expect(sheet.getByRole("alert")).toHaveText("Podaj nazwę kategorii");
  await sheet.getByTestId("dodaj-name").fill("X".repeat(41));
  await sheet.getByRole("button", { name: "Dodaj", exact: true }).click();
  await expect(sheet.getByRole("alert")).toHaveText("Nazwa może mieć najwyżej 40 znaków");
  await sheet.getByTestId("dodaj-name").fill(`  ${name}  `);
  await sheet.getByRole("button", { name: "Dodaj", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(kategoria(page, name)).toBeVisible();
  await expect(kategoria(page, name).getByTestId("kategoria-text")).toContainText("0 transakcji w ");
  const domDot = await page.evaluate(tokenColour, "--color-grp-dom-dot");
  expect(await kategoria(page, name).locator("span[aria-hidden='true']").first().evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(domDot);
  await page.getByTestId("kategorie-add").click();
  const duplicate = page.getByRole("dialog", { name: "Nowa kategoria" });
  await duplicate.getByTestId("dodaj-swatch").filter({ hasText: "Dom" }).click();
  await duplicate.getByTestId("dodaj-name").fill(`  ${name.toUpperCase()}  `);
  await duplicate.getByRole("button", { name: "Dodaj", exact: true }).click();
  await expect(duplicate.getByRole("alert")).toHaveText("Taka kategoria już istnieje");
  await duplicate.getByRole("button", { name: "Anuluj" }).click();
  const { drawer } = await openDrawer(page, label);
  await drawer.getByRole("searchbox", { name: /Szukaj wśród/ }).fill(name);
  const choice = drawer.getByRole("button", { name, exact: true });
  await expect(choice).toBeVisible();
  expect(await choice.locator("span").first().evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(domDot);
});

test("Kategorie AC2/AC3/AC6/AC7: a rename shows on the row, the drawer and Miesiąc; retiring leaves the old transactions their badge but the picker without it; restoring brings it back", async ({ page }) => {
  const tag = `Invented Kategorie ${crypto.randomUUID().slice(0, 8)}`;
  const oldName = `${tag} Old`;
  const newName = `${tag} New`;
  const categoryId = await category(sql, oldName);
  const label = `${tag} renamed purchase`;
  await bankRow(sql, label, { date: `${month}-02`, categoryId });
  await sql`insert into public.merchant_categories (merchant_key, category_id, origin) values (${`${tag} PAIR`}, ${categoryId}, 'import')`;
  await gotoHydrated(page, "/wiecej/kategorie");
  await (await openMenu(page, oldName)).getByRole("menuitem", { name: "Zmień nazwę" }).click();
  const sheet = page.getByRole("dialog", { name: "Zmień nazwę" });
  await sheet.getByTestId("rename-name").fill("  ");
  await sheet.getByRole("button", { name: "Zapisz" }).click();
  await expect(sheet.getByRole("alert")).toHaveText("Podaj nazwę kategorii");
  await sheet.getByTestId("rename-name").fill(newName);
  await sheet.getByRole("button", { name: "Zapisz" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(kategoria(page, newName)).toBeVisible();
  let opened = await openDrawer(page, label);
  await opened.drawer.getByRole("searchbox", { name: /Szukaj wśród/ }).fill(newName);
  await expect(opened.drawer.getByRole("button", { name: newName, exact: true })).toBeVisible();
  await opened.drawer.getByRole("button", { name: "Transakcje" }).click();
  await expect(opened.item.getByRole("button", { name: newName })).toBeVisible();
  await gotoHydrated(page, `/miesiac?miesiac=${month}`);
  await expect(page.getByRole("main")).toContainText(newName);
  await gotoHydrated(page, "/wiecej/kategorie");
  await (await openMenu(page, newName)).getByRole("menuitem", { name: "Dezaktywuj" }).click();
  const retire = page.getByRole("dialog", { name: /sprzedawc/ });
  await expect(retire).toContainText("1 sprzedawca pamięta tę kategorię");
  await retire.getByTestId("dezaktywuj-forget").check();
  await retire.getByRole("button", { name: "Dezaktywuj" }).click();
  await expect(retire).toHaveCount(0);
  await expect(kategoria(page, newName)).toHaveAttribute("data-active", "false");
  opened = await openDrawer(page, label);
  await opened.drawer.getByRole("searchbox", { name: /Szukaj wśród/ }).fill(newName);
  await expect(opened.drawer.getByRole("button", { name: newName, exact: true })).toHaveCount(0);
  await opened.drawer.getByRole("button", { name: "Transakcje" }).click();
  await expect(opened.item.getByRole("button", { name: newName })).toBeVisible();
  await gotoHydrated(page, "/wiecej/kategorie");
  await (await openMenu(page, newName)).getByRole("menuitem", { name: "Przywróć" }).click();
  await expect(kategoria(page, newName)).toHaveAttribute("data-active", "true");
  opened = await openDrawer(page, label);
  await opened.drawer.getByRole("searchbox", { name: /Szukaj wśród/ }).fill(newName);
  await expect(opened.drawer.getByRole("button", { name: newName, exact: true })).toBeVisible();
});

// #180 S1: „Zapomnij” carries the count the sheet showed. What only a browser shows: the Polish message in
// the open sheet, the sheet still saying what it said, and that opening it again offers the new count.
test("Kategorie #180 S1: two merchants taught while the sheet is open → Zapomnij is refused in Polish; opened again it shows 3 and forgets them", async ({ page }) => {
  const tag = `Invented Kategorie ${crypto.randomUUID().slice(0, 8)}`;
  const name = `${tag} Stale`;
  const categoryId = await category(sql, name);
  await sql`insert into public.merchant_categories (merchant_key, category_id, origin) values (${`${tag} PAIR 1`}, ${categoryId}, 'import')`;
  await gotoHydrated(page, "/wiecej/kategorie");
  await (await openMenu(page, name)).getByRole("menuitem", { name: "Dezaktywuj" }).click();
  let retire = page.getByRole("dialog", { name: /sprzedawc/ });
  await expect(retire).toContainText("1 sprzedawca pamięta tę kategorię");
  // The other member teaches two more merchants meanwhile.
  await sql`insert into public.merchant_categories (merchant_key, category_id, origin) values
    (${`${tag} PAIR 2`}, ${categoryId}, 'user'), (${`${tag} PAIR 3`}, ${categoryId}, 'user')`;
  await retire.getByTestId("dezaktywuj-forget").check();
  await retire.getByRole("button", { name: "Dezaktywuj" }).click();
  await expect(retire.getByRole("alert")).toHaveText("Lista sprzedawców się zmieniła — otwórz to okno ponownie");
  await expect(retire).toContainText("1 sprzedawca pamięta tę kategorię");
  const state = async () => (await sql<{ active: boolean; pairs: number }[]>`select c.active,
    (select count(*)::int from public.merchant_categories m where m.category_id = c.id) as pairs
    from public.categories c where c.id = ${categoryId}`)[0];
  expect(await state()).toEqual({ active: true, pairs: 3 });
  // What the message tells the member to do.
  await retire.getByRole("button", { name: "Anuluj" }).click();
  await expect(retire).toHaveCount(0);
  await (await openMenu(page, name)).getByRole("menuitem", { name: "Dezaktywuj" }).click();
  retire = page.getByRole("dialog", { name: /sprzedawc/ });
  await expect(retire).toContainText("3 sprzedawcy pamiętają tę kategorię");
  await retire.getByTestId("dezaktywuj-forget").check();
  await retire.getByRole("button", { name: "Dezaktywuj" }).click();
  await expect(retire).toHaveCount(0);
  await expect(kategoria(page, name)).toHaveAttribute("data-active", "false");
  expect(await state()).toEqual({ active: false, pairs: 0 });
});

test("Kategorie AC7/§4.1: every menu in a scrolling iPhone list works; inactive rows dim their text and dot but not their menu", async ({ page }) => {
  test.setTimeout(60_000); // Fourteen rows exercise up to two animated sheet lifecycles each.
  const tag = `Invented Kategorie ${crypto.randomUUID().slice(0, 8)}`;
  const activeNames = Array.from({ length: 12 }, (_, i) => `${tag} Menu ${String(i).padStart(2, "0")}`);
  const inactiveNames = [`${tag} Menu Z inactive`, `${tag} Menu ZZ last`];
  for (const name of activeNames) await category(sql, name);
  for (const name of inactiveNames) await category(sql, name, { active: false });
  await gotoHydrated(page, "/wiecej/kategorie");
  expect(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)).toBe(true);
  for (const name of [...activeNames, ...inactiveNames]) {
    const inactive = inactiveNames.includes(name);
    let menu = await openMenu(page, name);
    await expect(menu.getByRole("menuitem", { name: "Zmień nazwę" })).toBeVisible();
    if (inactive) {
      expect(await kategoria(page, name).getByTestId("kategoria-name").evaluate((el) => getComputedStyle(el.parentElement!).opacity)).toBe("0.5");
      expect(await kategoria(page, name).locator("span[aria-hidden='true']").first().evaluate((el) => getComputedStyle(el).opacity)).toBe("0.5");
      expect(await kategoria(page, name).evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
      expect(await menu.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    }
    await menu.getByRole("menuitem", { name: "Zmień nazwę" }).click();
    const rename = page.getByRole("dialog", { name: "Zmień nazwę" });
    await expect(rename).toBeVisible();
    await rename.getByRole("button", { name: "Anuluj" }).click();
    await expect(rename).toHaveCount(0); // Animated close: wait for its own confirmation.
    menu = await openMenu(page, name);
    if (inactive) {
      await expect(menu.getByRole("menuitem", { name: "Dezaktywuj" })).toHaveCount(0);
      await menu.getByRole("menuitem", { name: "Przywróć" }).click();
      await expect(kategoria(page, name)).toHaveAttribute("data-active", "true");
    } else {
      await expect(menu.getByRole("menuitem", { name: "Przywróć" })).toHaveCount(0);
      await menu.getByRole("menuitem", { name: "Dezaktywuj" }).click();
      const retire = page.getByRole("dialog", { name: `Dezaktywować ${name}?` });
      await expect(retire).toBeVisible();
      await retire.getByRole("button", { name: "Anuluj" }).click();
      await expect(retire).toHaveCount(0);
    }
  }
  const last = inactiveNames[1]!;
  await openMenu(page, last);
  await page.mouse.click(5, 150); // outside the popover, on its full-screen backdrop
  await expect(kategoria(page, last).getByRole("menu")).toHaveCount(0);
});

// Package 6 A (spec .ai/specs/2026-10-28-package-6-user-tests.md). The grouping itself is Vitest
// (tests/package-6-ab/kategorie-groups.test.ts); here, what only the running screens show.
test("package-6 AC1: the Kategorie search field is at least 16 px, so focusing it does not zoom an iPhone", async ({ page }) => {
  await gotoHydrated(page, "/wiecej/kategorie");
  const search = page.getByRole("searchbox", { name: "Szukaj kategorii" });
  await search.focus();
  await expect(search).toBeFocused();
  const px = await search.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(px).toBeGreaterThanOrEqual(16);
  expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
});

// Owner 2026-11-01: the add sheet's name field and the Sprzedawcy search zoomed an iPhone, and the page
// stayed zoomed back on the list. Every field's class is read by tests/ios-zoom/fields.test.ts; here,
// the size the running build gives the two he hit.
test("iOS zoom: the new-category name field and the Sprzedawcy search are at least 16 px", async ({ page }) => {
  const fontPx = (field: Locator) => field.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  await gotoHydrated(page, "/wiecej/kategorie");
  await page.getByTestId("kategorie-add").click();
  const name = page.getByRole("dialog", { name: "Nowa kategoria" }).getByTestId("dodaj-name");
  await name.focus();
  expect(await fontPx(name)).toBeGreaterThanOrEqual(16);
  await gotoHydrated(page, "/wiecej/sprzedawcy");
  const search = page.getByTestId("sprzedawcy-search");
  await search.focus();
  expect(await fontPx(search)).toBeGreaterThanOrEqual(16);
});

test("package-6 AC2: Kategorie lists its rows under the colour-group headings, in the order and words of the category screen K1", async ({ page }) => {
  const tag = `Invented Grupy ${crypto.randomUUID().slice(0, 8)}`;
  // Created out of group order on purpose.
  for (const [suffix, group] of [["neutral", "neutral"], ["auto", "auto"], ["codzienne", "codzienne"], ["dom", "dom"]] as const) {
    await category(sql, `${tag} ${suffix}`, { group });
  }
  const label = `${tag} purchase`;
  await bankRow(sql, label, { date: `${month}-03` });
  await gotoHydrated(page, "/wiecej/kategorie");
  const groups = page.getByTestId("kategorie-group");
  const kategorie = await groups.evaluateAll((sections) => sections.map((s) => ({
    heading: s.querySelector("h2")?.textContent ?? "",
    names: [...s.querySelectorAll("[data-testid=kategoria-name]")].map((n) => n.textContent ?? ""),
  })));
  for (const suffix of ["neutral", "auto", "codzienne", "dom"]) {
    const holder = kategorie.find((g) => g.names.includes(`${tag} ${suffix}`))!;
    expect(holder.heading).toBe({ neutral: "Neutralne", auto: "Auto", codzienne: "Codzienne", dom: "Dom" }[suffix]);
  }
  const { drawer } = await openDrawer(page, label);
  const k1 = await drawer.locator("section[aria-label]").evaluateAll((sections) => sections
    .filter((s) => s.querySelector(":scope > h2"))
    .map((s) => s.querySelector(":scope > h2")?.textContent ?? ""));
  const onBoth = (headings: string[], other: string[]) => headings.filter((h) => other.includes(h));
  const kHeadings = kategorie.map((g) => g.heading);
  expect(onBoth(kHeadings, k1)).toEqual(onBoth(k1, kHeadings));
  expect(onBoth(kHeadings, k1).length).toBeGreaterThanOrEqual(4);
  // The headings are drawn alike (K1's section label: uppercase, bold). Standard wave B (AC54): a section label is
  // `t-label` — 10 px at 700 (was 9.5 px); both screens share K1's `SECTION_LABEL`.
  const style = (l: Locator) => l.evaluate((el) => { const c = getComputedStyle(el); return [c.textTransform, c.fontSize, c.fontWeight]; });
  expect(await style(drawer.locator("section[aria-label] > h2").first())).toEqual(["uppercase", "10px", "700"]);
  await page.goBack();
  await expect(groups.first()).toBeVisible();
  expect(await style(groups.first().locator("h2"))).toEqual(["uppercase", "10px", "700"]);
});

// ---- Sprzedawcy ----------------------------------------------------------------------------------

const sprzedawca = (page: Page, id: string) => page.locator(`[data-testid="sprzedawca-row"][data-row-key="${id}"]`);
async function openSheet(page: Page, id: string) {
  await sprzedawca(page, id).click();
  const sheet = page.getByTestId("sprzedawca-sheet");
  await expect(sheet).toBeVisible();
  return sheet;
}
async function pair(merchant: string, categoryId: string, title: string | null = null, origin: "import" | "user" = "import", updatedBy: string | null = null) {
  const [r] = await sql<{ id: string }[]>`insert into public.merchant_categories (merchant_key, title_key, category_id, origin, updated_by)
    values (${merchant}, ${title}, ${categoryId}, ${origin}, ${updatedBy}) returning id`;
  return r!.id;
}
async function merchantRow(merchant: string, display: string, source: "counterparty" | "description", description: string,
  options: { categoryId?: string | null; date?: string; status?: "BOOK" | "HOLD"; holdState?: "paired" | "expired" } = {}) {
  return bankRow(sql, display, {
    date: options.date ?? "2026-10-01", merchantKey: merchant, merchantSource: source, description,
    categoryId: options.categoryId ?? null, categorySource: "import", status: options.status, holdState: options.holdState,
  });
}

test("Sprzedawcy AC9/§4.2/§9/AC17: one row per pair and per settings-only merchant, counts that ignore paired and expired holds, name and kind from the latest visible row, texts, order, and chips that count what they show", async ({ page }) => {
  const f = fixtures();
  const tag = `Invented Sprzedawcy ${crypto.randomUUID().slice(0, 8)}`;
  const key = (suffix: string) => `${tag} ${suffix}`;
  await sql`insert into public.member_profiles (user_id, display_name) values (${f.homeMember.id}, 'Kuba Wymyślony')
    on conflict (user_id) do update set display_name = excluded.display_name`;
  const food = await category(sql, key("Food"));
  const fuel = await category(sql, key("Fuel"));
  // A transfer merchant: a plain pair (import), two title pairs (mine, the other member's), always-ask.
  const transfer = key("Transfer");
  const plain = await pair(transfer, food);
  const alfa = await pair(transfer, food, "ALFA", "user", f.member.id);
  const beta = await pair(transfer, fuel, "BETA", "user", f.homeMember.id);
  await sql`insert into public.merchant_settings (merchant_key, always_ask, is_mixed, mixed_source, updated_by)
    values (${transfer}, true, true, 'user', ${f.member.id})`;
  await merchantRow(transfer, "Invented Transfer", "counterparty", "Alfa", { date: "2026-09-28" });
  await merchantRow(transfer, "Invented Transfer", "counterparty", "alfa", { date: "2026-09-29" });
  await merchantRow(transfer, "Invented Transfer", "counterparty", "Beta", { date: "2026-10-01" });
  // A pending hold is visible (§9) and counts for the plain pair.
  await merchantRow(transfer, "Invented Earlier Hold", "counterparty", "Invented pending", { date: "2026-09-20", status: "HOLD" });
  // Later paired and expired holds must neither count nor rename or reclassify the merchant (§9).
  await merchantRow(transfer, "Invented Wrong Card", "description", "Invented misleading hold", { date: "2026-10-02", status: "HOLD", holdState: "paired" });
  await merchantRow(transfer, "Invented Wrong Expired", "description", "Invented expired hold", { date: "2026-10-03", status: "HOLD", holdState: "expired" });
  // A card merchant taught by me.
  const card = key("Card");
  const cardPair = await pair(card, fuel, null, "user", f.member.id);
  await merchantRow(card, "Invented Card Shop", "description", "Invented purchase", { categoryId: fuel });
  // Settings-only rows: automatically mixed, always-ask; a member's bare "no" is not listed.
  const automatic = key("Automatic");
  await sql`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source, updated_by) values (${automatic}, true, 'automatic', ${f.member.id})`;
  const ask = key("Ask");
  await sql`insert into public.merchant_settings (merchant_key, always_ask) values (${ask}, true)`;
  const no = key("No");
  await sql`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source, updated_by) values (${no}, false, 'user', ${f.member.id})`;

  await gotoHydrated(page, "/wiecej/sprzedawcy");
  await expect(page.getByRole("heading", { name: "Sprzedawcy" })).toBeVisible();
  await expect(page.locator(`[data-merchant-key="${transfer}"]`)).toHaveCount(3);
  for (const id of [plain, alfa, beta, cardPair, `settings:${automatic}`, `settings:${ask}`]) await expect(sprzedawca(page, id)).toBeVisible();
  await expect(page.locator(`[data-merchant-key="${no}"]`)).toHaveCount(0);
  // "{n}×": plain = all visible transactions (3 booked + 1 pending hold); titles only their own.
  for (const [id, count] of [[plain, "4×"], [alfa, "2×"], [beta, "1×"], [cardPair, "1×"], [`settings:${ask}`, "0×"]] as const) {
    await expect(sprzedawca(page, id).getByTestId("sprzedawca-count")).toHaveText(count);
  }
  for (const id of [plain, alfa, beta]) {
    await expect(sprzedawca(page, id).getByTestId("sprzedawca-name")).toHaveText("Invented Transfer");
    await expect(sprzedawca(page, id)).toHaveAttribute("data-kind", "przelewy");
    await expect(sprzedawca(page, id).getByTestId("sprzedawca-always-ask")).toHaveText("— zawsze pytaj");
    await expect(sprzedawca(page, id).getByTestId("sprzedawca-badge")).toHaveAttribute("data-greyed", "true");
  }
  await expect(sprzedawca(page, cardPair)).toHaveAttribute("data-kind", "karta");
  await expect(sprzedawca(page, `settings:${ask}`)).toHaveAttribute("data-kind", "karta"); // no transactions
  await expect(sprzedawca(page, plain).getByTestId("sprzedawca-title")).toHaveCount(0);
  await expect(sprzedawca(page, alfa).getByTestId("sprzedawca-title")).toHaveText("tytuł: ALFA");
  await expect(sprzedawca(page, beta).getByTestId("sprzedawca-title")).toHaveText("tytuł: BETA");
  await expect(sprzedawca(page, plain).getByTestId("sprzedawca-badge")).toHaveText(key("Food"));
  await expect(sprzedawca(page, beta).getByTestId("sprzedawca-badge")).toHaveText(key("Fuel"));
  await expect(sprzedawca(page, cardPair).getByTestId("sprzedawca-always-ask")).toHaveCount(0);
  await expect(sprzedawca(page, cardPair).getByTestId("sprzedawca-badge")).toHaveAttribute("data-greyed", "false");
  await expect(sprzedawca(page, `settings:${automatic}`).getByTestId("sprzedawca-mixed")).toHaveText("mieszany");
  await expect(sprzedawca(page, plain).getByTestId("sprzedawca-mixed")).toHaveCount(0);
  await expect(sprzedawca(page, `settings:${ask}`).getByTestId("sprzedawca-always-ask")).toHaveText("— zawsze pytaj");
  for (const [id, taught] of [[`settings:${ask}`, "z importu"], [plain, "z importu"], [alfa, "Ty"], [beta, "Kuba Wymyślony"],
    [cardPair, "Ty"], [`settings:${automatic}`, "automatycznie"]] as const) {
    await expect(sprzedawca(page, id).getByTestId("sprzedawca-taught")).toHaveText(taught);
  }
  // Order: the plain pair before its title pairs, then by title.
  expect(await page.locator(`[data-merchant-key="${transfer}"]`).evaluateAll((els) => els.map((el) => el.getAttribute("data-row-key"))))
    .toEqual([plain, alfa, beta]);
  // Chips: each chip's count equals the rows it shows; only Wszyscy shows the number.
  const allCount = await page.getByTestId("sprzedawca-row").count();
  await expect(page.locator('[data-chip="wszyscy"]')).toHaveText(`Wszyscy · ${allCount}`);
  for (const [chip, label] of [["karta", "Karta"], ["przelewy", "Przelewy"], ["twoje", "Twoje"], ["wszyscy", `Wszyscy · ${allCount}`]] as const) {
    await page.locator(`[data-chip="${chip}"]`).click();
    await expect(page.locator(`[data-chip="${chip}"]`)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(`[data-chip="${chip}"]`)).toHaveText(label);
    await expect(page.locator(`[data-chip="${chip}"]`)).toHaveAttribute("data-count", String(await page.getByTestId("sprzedawca-row").count()));
    if (chip === "przelewy") {
      for (const id of [plain, alfa, beta]) await expect(sprzedawca(page, id)).toBeVisible();
      await expect(page.locator('[data-testid="sprzedawca-row"]:not([data-kind="przelewy"])')).toHaveCount(0);
    }
    if (chip === "karta") {
      for (const id of [cardPair, `settings:${automatic}`, `settings:${ask}`]) await expect(sprzedawca(page, id)).toBeVisible();
      await expect(page.locator('[data-testid="sprzedawca-row"]:not([data-kind="karta"])')).toHaveCount(0);
    }
    if (chip === "twoje") {
      for (const id of [alfa, beta, cardPair]) await expect(sprzedawca(page, id)).toBeVisible();
      await expect(sprzedawca(page, plain)).toHaveCount(0);
      await expect(sprzedawca(page, `settings:${automatic}`)).toHaveCount(0);
    }
  }
  // Under a search the chips still count what they show.
  await page.getByTestId("sprzedawcy-search").fill("Invented Transfer");
  for (const chip of ["wszyscy", "karta", "przelewy", "twoje"]) {
    await page.locator(`[data-chip="${chip}"]`).click();
    await expect(page.locator(`[data-chip="${chip}"]`)).toHaveAttribute("data-count", String(await page.getByTestId("sprzedawca-row").count()));
  }
  // §9: Więcej's row equals the Wszyscy count and opens Sprzedawcy.
  await gotoHydrated(page, "/wiecej");
  const form = (n: number) => n === 1 ? "zapamiętany" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "zapamiętane" : "zapamiętanych";
  await expect(page.getByTestId("wiecej-sprzedawcy-line")).toHaveText(`${allCount} ${form(allCount)}`);
  await page.getByRole("link", { name: /Sprzedawcy/ }).click();
  await expect(page).toHaveURL(/\/wiecej\/sprzedawcy$/);
});

test("Sprzedawcy AC10/AC11/AC14: change a merchant's category and turn always-ask on and off through the sheet; forget a pair and a settings-only row", async ({ page }) => {
  const f = fixtures();
  const tag = `Invented Sprzedawcy ${crypto.randomUUID().slice(0, 8)}`;
  const key = (suffix: string) => `${tag} ${suffix}`;
  const oldCategory = await category(sql, key("Old"));
  const newCategory = await category(sql, key("New"));
  const merchant = key("Editable");
  const id = await pair(merchant, oldCategory);
  const categorised = await merchantRow(merchant, "Invented Editable", "description", "Invented purchase", { categoryId: oldCategory });
  const settingsKey = key("Settings");
  await sql`insert into public.merchant_settings (merchant_key, always_ask, is_mixed, mixed_source, updated_by)
    values (${settingsKey}, true, false, 'user', ${f.member.id})`;
  await gotoHydrated(page, "/wiecej/sprzedawcy");
  // A Karta merchant is not offered "Rozróżniaj po tytule".
  let sheet = await openSheet(page, id);
  await expect(sheet.getByTestId("sprzedawca-mixed-switch")).toHaveCount(0);
  await expect(sheet.getByTestId("sprzedawca-always-ask-switch")).toHaveAttribute("aria-checked", "false");
  await sheet.getByTestId("sprzedawca-change-category").click();
  const categorySheet = page.getByRole("dialog", { name: /Zmień kategorię/ });
  await categorySheet.getByRole("searchbox", { name: /Szukaj wśród/ }).fill(key("New"));
  await categorySheet.getByRole("button", { name: key("New"), exact: true }).click();
  await expect(categorySheet).toHaveCount(0);
  await expect(sprzedawca(page, id).getByTestId("sprzedawca-badge")).toHaveText(key("New"));
  await expect(sprzedawca(page, id).getByTestId("sprzedawca-taught")).toHaveText("Ty");
  // AC10: the pair now points at the new category; the transaction keeps the one it had.
  expect(await sql`select category_id, origin from public.merchant_categories where id = ${id}`).toEqual([{ category_id: newCategory, origin: "user" }]);
  expect(await sql`select category_id from public.transactions where id = ${categorised}`).toEqual([{ category_id: oldCategory }]);
  sheet = await openSheet(page, id);
  await sheet.getByTestId("sprzedawca-always-ask-switch").click();
  await expect(sheet.getByTestId("sprzedawca-always-ask-switch")).toHaveAttribute("aria-checked", "true");
  await expect(sprzedawca(page, id).getByTestId("sprzedawca-always-ask")).toHaveText("— zawsze pytaj");
  await expect(sprzedawca(page, id).getByTestId("sprzedawca-badge")).toHaveAttribute("data-greyed", "true");
  await sheet.getByTestId("sprzedawca-always-ask-switch").click();
  await expect(sheet.getByTestId("sprzedawca-always-ask-switch")).toHaveAttribute("aria-checked", "false");
  await expect(sprzedawca(page, id).getByTestId("sprzedawca-always-ask")).toHaveCount(0);
  await sheet.getByRole("button", { name: "Zamknij" }).click();
  // Forget (formerly the AC14/AC16 test): a settings-only row, then the pair.
  sheet = await openSheet(page, `settings:${settingsKey}`);
  await expect(sheet.getByTestId("sprzedawca-change-category")).toHaveCount(0);
  await sheet.getByTestId("sprzedawca-forget").click();
  await page.getByRole("dialog", { name: /Wyczyścić ustawienia/ }).getByRole("button", { name: "Usuń z pamięci" }).click();
  await expect(sprzedawca(page, `settings:${settingsKey}`)).toHaveCount(0);
  sheet = await openSheet(page, id);
  await sheet.getByTestId("sprzedawca-forget").click();
  const confirm = page.getByRole("dialog", { name: /Usunąć/ });
  await expect(confirm).toContainText("Istniejące transakcje się nie zmienią");
  await confirm.getByRole("button", { name: "Usuń z pamięci" }).click();
  await expect(sprzedawca(page, id)).toHaveCount(0);
  expect(await sql`select id from public.merchant_categories where id = ${id}`).toEqual([]);
  expect(await sql`select merchant_key from public.merchant_settings where merchant_key = ${settingsKey}`).toEqual([]);
});

// ---- Połączenia ----------------------------------------------------------------------------------

test("Połączenia AC10: a renewal box with the four steps verbatim and the command for the card's own bank, which Kopiuj copies", async ({ page }) => {
  const command = 'cd ~/dev/Projects/FinHubClaude && read -r "R?Adres przekierowania: " && read -rs "FINHUB_DATABASE_URL?Adres bazy: " && echo && FINHUB_DATABASE_URL="$FINHUB_DATABASE_URL" node scripts/bootstrap-connection/index.ts --bank Lazur --redirect-url "$R"';
  const steps = [
    "Na laptopie otwórz aplikację Terminal.",
    "Skopiuj i wklej to polecenie:",
    "Terminal zapyta o dwa adresy. Adres przekierowania jest w panelu Enable Banking, w ustawieniach aplikacji. Adres bazy jest w Supabase: projekt FinHub → Connect. Wklej je po kolei.",
    "Otwórz link, który pokaże Terminal, i zaloguj się w banku. Adres strony, na której wylądujesz, wklej z powrotem do Terminala. Dane spłyną przy najbliższej synchronizacji.",
  ];
  await sql`insert into public.bank_connections (institution_name, eb_session_id, consent_valid_until, status, last_successful_sync_at)
    values ('Lazur', ${`invented-${crypto.randomUUID()}`}, now() + interval '3 days', 'active', now() - interval '1 hour')`;
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => { (window as unknown as { __copied: string }).__copied = text; } },
    });
  });
  await gotoHydrated(page, "/wiecej/polaczenia");
  const box = page.getByTestId("connection-card").filter({ has: page.getByRole("heading", { name: "Lazur", exact: true }) })
    .getByTestId("renewal-box");
  await expect(box).toHaveCount(1);
  await expect(box.getByText("Jak odnowić zgodę", { exact: true })).toBeVisible();
  const list = box.locator("ol > li");
  await expect(list).toHaveCount(4);
  await expect(list.nth(0)).toHaveText(steps[0]!);
  await expect(list.nth(1)).toContainText(steps[1]!);
  await expect(list.nth(2)).toHaveText(steps[2]!);
  await expect(list.nth(3)).toHaveText(steps[3]!);
  await expect(box.getByTestId("renewal-command")).toHaveText(command);
  await box.getByRole("button", { name: "Kopiuj" }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __copied?: string }).__copied)).toBe(command);
});

// ---- Manual balances (#71) -----------------------------------------------------------------------

const itemLink = (page: Page, id: string) => page.locator(`[data-manual-item="${id}"]`);
const previousEnd = (() => {
  const [year, monthNumber] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, monthNumber - 1, 0)).toISOString().slice(0, 10);
})();
async function openList(page: Page) {
  await gotoHydrated(page, "/wiecej");
  await page.getByRole("link", { name: /Aktualizacja salda/ }).click();
  await expect(page).toHaveURL(/\/wiecej\/aktualizacja-salda$/);
}
const itemId = async (name: string) => (await sql<{ id: string }[]>`select id from public.manual_items where name = ${name}`)[0]!.id;

/** Standard wave B (AC50, B5): a refused field is the Field primitive's own error line (`p#…-error`, linked to the input by
 * `aria-describedby`, the input `aria-invalid`), inside a container that becomes `role="alert"` with the refusal — so
 * the refusal is still in an alert region; it is no longer a `p[role=alert]` of its own. */
// The Field primitive's error line is itself the alert (inserted with the refusal, so a screen reader announces it;
// /pm-cpo's ruling „Field error role=alert”, /cto 2026-11-09), described by the input.
const fieldRefusal = (page: Page) => page.locator('main p[role=alert][id$="-error"]');
async function refusedField(page: Page, label: string, text: RegExp) {
  await expect(fieldRefusal(page)).toContainText(text);
  const input = page.getByLabel(label, { exact: true });
  await expect(input).toHaveAttribute("aria-invalid", "true");
  const errorId = await fieldRefusal(page).getAttribute("id");
  expect((await input.getAttribute("aria-describedby"))?.split(" ")).toContain(errorId);
}

test.describe("manual balances", () => {
// Each test starts from the migration's three items only: what one test adds would change the other's sums.
test.afterEach(async () => {
  await sql.begin(async tx => {
    // A moved/deleted row is absent from the table; full insert/delete log records retain its
    // item ID. Scalar amount/note update logs must then be removed by the recovered entry IDs.
    const balances = await tx`select id::text from public.manual_balances where item_id in
      (select id from public.manual_items where name like 'Invented #71%')
      union select entity_id as id from public.activity_log where entity = 'manual_balance' and (
        old_value->>'item_id' in (select id::text from public.manual_items where name like 'Invented #71%')
        or new_value->>'item_id' in (select id::text from public.manual_items where name like 'Invented #71%'))`;
    await tx`delete from public.manual_balances where item_id in
      (select id from public.manual_items where name like 'Invented #71%')`;
    if (balances.length) await tx`delete from public.activity_log where entity = 'manual_balance' and entity_id in ${tx(balances.map(r => r.id))}`;
    const items = await tx`delete from public.manual_items where name like 'Invented #71%' returning id`;
    if (items.length) await tx`delete from public.activity_log where entity = 'manual_item' and entity_id in ${tx(items.map(r => r.id))}`;
  });
});

test("manual AC2/AC3/AC6/AC7/AC14/AC23: Więcej creates an item in each group, refuses bad names, and Home shows it in a row that is not a control", async ({ page }) => {
  const prefix = `Invented #71 ${crypto.randomUUID().slice(0, 8)}`;
  for (const [group, radio] of [["konta", "Konta"], ["oszczednosci", "Oszczędności"], ["zobowiazania", "Zobowiązania"]] as const) {
    await openList(page);
    await page.getByRole("link", { name: "Nowa pozycja ręczna" }).click();
    await expect(page.getByRole("heading", { name: "Nowa pozycja ręczna" })).toBeVisible();
    // „Stan na” defaults to today in Warsaw (owner 2026-10-31, supersedes AC6).
    await expect(page.getByLabel("Stan na")).toHaveValue(warsawToday());
    await page.getByRole("radio", { name: radio }).check();
    const amount = page.getByLabel(group === "zobowiazania" ? "Pozostało do spłaty" : "Kwota");
    await expect(amount).toBeVisible();
    if (group === "konta") {
      await page.getByLabel("Nazwa").fill(" ");
      await amount.fill("1,01");
      await page.getByRole("button", { name: "Dodaj pozycję" }).click();
      await refusedField(page, "Nazwa", /Nazwa/);
      await page.getByLabel("Nazwa").fill("X".repeat(41));
      await page.getByRole("button", { name: "Dodaj pozycję" }).click();
      await refusedField(page, "Nazwa", /40/);
      await page.getByLabel("Nazwa").fill("wrzosbank eko");
      await page.getByRole("button", { name: "Dodaj pozycję" }).click();
      await refusedField(page, "Nazwa", /istnieje/);
    }
    const name = `${prefix} ${group}`;
    await page.getByLabel("Nazwa").fill(name);
    await amount.fill("1,01");
    await page.getByRole("button", { name: "Dodaj pozycję" }).click();
    await expect(page).toHaveURL(/\/wiecej\/aktualizacja-salda$/);
    const id = await itemId(name);
    await expect(itemLink(page, id)).toBeVisible();
    await gotoHydrated(page, "/");
    const card = page.locator(`[data-card="${group}"]`);
    const line = card.locator(`[data-line="manual:${id}"]`);
    await expect(line).toContainText(name);
    await expect(line).toContainText("1,01 zł");
    await expect(line).not.toContainText("stan na");
    await expect(line.locator("a, button")).toHaveCount(0);
    await expect(card.getByRole("button", { name: /Dodaj/ })).toHaveCount(0);
  }
});

test("manual AC4/AC5/AC12/AC13/AC25/AC26: the item screen focuses the amount, shows the change bar after it, keeps history, refuses bad renames, and archives only after confirmation", async ({ page }) => {
  const name = `Invented #71 ${crypto.randomUUID().slice(0, 8)} Screen`;
  const [created] = await sql<{ id: string }[]>`insert into public.manual_items (name, item_group) values (${name}, 'oszczednosci') returning id`;
  const id = created!.id;
  await sql`insert into public.manual_balances (item_id, as_of, amount_minor, note, entered_by)
    values (${id}, ${previousEnd}, 10000, 'First invented note', ${fixtures().member.id})`;
  const older = new Date(Date.parse(`${previousEnd}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  await gotoHydrated(page, "/");
  await expect(page.locator('[data-card="oszczednosci"] [data-sum]')).toHaveText(["100,00 zł"]);
  await openList(page);
  await itemLink(page, id).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByLabel("Stan na")).toHaveValue(warsawToday());
  const order = await page.locator("main").evaluate((main) => ["Stan na", "Kwota", "Notatka (opcjonalnie)"].map((label) =>
    [...main.querySelectorAll("label")].find((node) => node.textContent?.includes(label))?.compareDocumentPosition(main.querySelector("button[type=submit]")!)));
  expect(order).toEqual([4, 4, 4]);
  const amount = page.getByLabel("Kwota");
  await expect(amount).toBeFocused();
  await expect(page.getByTestId("manual-change-bar")).toHaveCount(0);
  await amount.fill("125,00");
  await expect(page.getByTestId("manual-change-bar")).toHaveCount(0);
  await page.getByLabel("Notatka (opcjonalnie)").click();
  await expect(page.getByTestId("manual-change-bar")).toContainText("+25,00 zł");
  await amount.fill("abc");
  await page.getByLabel("Notatka (opcjonalnie)").click();
  await expect(page.getByTestId("manual-change-bar")).toHaveCount(0);
  await amount.fill("2,01");
  await page.getByLabel("Stan na").fill(older);
  await page.getByLabel("Notatka (opcjonalnie)").fill("Older invented note");
  await page.getByRole("button", { name: "Zapisz stan" }).click();
  // Opened from Więcej, a save goes to the list of balances (owner 2026-10-31); the history is on the item screen.
  await expect(page).toHaveURL(/\/wiecej\/aktualizacja-salda$/);
  await itemLink(page, id).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.locator("[data-entry]")).toHaveCount(2);
  await expect(page.locator("[data-entry]").first()).toHaveAttribute("data-entry", previousEnd);
  await expect(page.locator("[data-entry]").nth(1)).toHaveAttribute("data-entry", older);
  await expect(page.getByLabel("Kwota")).toHaveValue("");
  await expect(page.getByLabel("Stan na")).toHaveValue(warsawToday());
  await page.getByRole("button", { name: "Zmień nazwę" }).click();
  for (const [value, alert] of [["", /Nazwa/], ["X".repeat(41), /40/], ["wrzosbank eko", /istnieje/]] as const) {
    await page.getByLabel("Nowa nazwa").fill(value);
    await page.getByRole("button", { name: "Zapisz nazwę" }).click();
    await refusedField(page, "Nowa nazwa", alert);
  }
  const renamed = `${name} Renamed`;
  await page.getByLabel("Nowa nazwa").fill(renamed);
  await page.getByRole("button", { name: "Zapisz nazwę" }).click();
  await expect(page.getByRole("heading", { name: renamed })).toBeVisible();
  await expect(page.locator("[data-entry]")).toHaveCount(2);
  await openList(page);
  await expect(itemLink(page, id)).toContainText(renamed);
  await gotoHydrated(page, "/");
  await expect(page.locator(`[data-line="manual:${id}"]`)).toContainText(renamed);
  await openList(page);
  await itemLink(page, id).click();
  await page.getByRole("button", { name: "Archiwizuj" }).click();
  await expect(page.getByRole("dialog")).toContainText(`Archiwizować ${renamed}? Zniknie z Home; historia zostanie.`);
  await page.getByRole("button", { name: "Anuluj" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: renamed })).toBeVisible();
  await page.getByRole("button", { name: "Archiwizuj" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Archiwizuj" }).click();
  await expect(page).toHaveURL(/\/wiecej\/aktualizacja-salda$/);
  await expect(itemLink(page, id)).toHaveCount(0);
  await gotoHydrated(page, "/");
  await expect(page.locator(`[data-line="manual:${id}"]`)).toHaveCount(0);
  await expect(page.locator('[data-card="oszczednosci"] [data-sum]')).toHaveText(["—"]);
});

// #221: browser-only state, navigation, confirmations and their focus/touch affordances.
// Action outputs, refusal/no-write behavior and returned database changes are Vitest.
const edDay = (daysAgo: number) => new Date(Date.parse(`${warsawToday()}T12:00:00Z`) - daysAgo * 86400000).toISOString().slice(0, 10);
const edFull = (day: string) => `${day.slice(8)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
async function edItem(count = 1) {
  const name = `Invented #71 ED221 ${crypto.randomUUID().slice(0, 8)}`;
  const [item] = await sql`insert into public.manual_items(name, item_group) values (${name}, 'konta') returning id`;
  const id = item!.id as string;
  for (let i = 1; i <= count; i++) await sql`insert into public.manual_balances(item_id, as_of, amount_minor, note, entered_by)
    values (${id}, ${edDay(i)}, ${i === 1 ? 1234567 : 735099}, ${i === 1 ? 'Invented source note' : null}, ${fixtures().member.id})`;
  return { id, name, path: `/wiecej/aktualizacja-salda/${id}` };
}
const edRow = (page: Page, day: string) => page.locator(`[data-entry="${day}"]`);
const edPencil = (page: Page, day: string) => page.getByRole('button', { name: `Edytuj wpis z ${edFull(day)}`, exact: true });
const edTrash = (page: Page, day: string) => page.getByRole('button', { name: `Usuń wpis z ${edFull(day)}`, exact: true });

// Standard wave B (/pm-cpo 2026-11-09: the standard's 44 × 44 tap-target rule): the row actions are 44 × 44, icons still 16 px.
test('ED1/2/6/6a: every row has 44×44 actions with 16px icons; pencil highlights and prefills; warning includes the unlisted date and clears on own/empty date; cancel resets', async ({ page }) => {
  const f = await edItem(14);
  await gotoHydrated(page, f.path);
  await expect(page.locator('[data-entry]')).toHaveCount(12);
  for (const row of await page.locator('[data-entry]').all()) {
    await expect(row.getByRole('button')).toHaveCount(2);
    for (const button of await row.getByRole('button').all()) {
      const box = await button.boundingBox(); expect([box!.width, box!.height]).toEqual([44, 44]);
      const icon = await button.locator('svg').boundingBox(); expect([icon!.width, icon!.height]).toEqual([16, 16]);
    }
  }
  await edPencil(page, edDay(12)).click(); // below the phone fold
  await expect(page.getByTestId('manual-edit-bar')).toBeInViewport();
  await expect(page.getByLabel('Kwota')).toHaveValue('7 350,99');
  await expect(page.getByLabel('Notatka (opcjonalnie)')).toHaveValue('');
  await edPencil(page, edDay(1)).click();
  await expect(page.getByLabel('Stan na')).toHaveValue(edDay(1));
  await expect(page.getByLabel('Kwota')).toHaveValue('12 345,67');
  await expect(page.getByLabel('Notatka (opcjonalnie)')).toHaveValue('Invented source note');
  await expect(page.getByTestId('manual-edit-bar')).toContainText(`Edytujesz wpis z ${edFull(edDay(1))}`);
  await expect(page.getByRole('button', { name: 'Zapisz zmianę', exact: true })).toBeVisible();
  expect(await edRow(page, edDay(1)).evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  const warning = page.getByTestId('manual-overwrite-warning');
  await expect(warning).toHaveCount(0);
  await page.getByLabel('Stan na').fill(edDay(14));
  await expect(warning).toHaveText(`${edFull(edDay(14))} ma już wpis: 7 350,99 zł. Zapis go zastąpi.`);
  expect(await warning.textContent()).toBe(`${edFull(edDay(14))} ma już wpis: 7\u00a0350,99 zł. Zapis go zastąpi.`);
  expect(await warning.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThan(await page.getByLabel('Stan na').evaluate(el => el.getBoundingClientRect().bottom));
  await expect(page.getByRole('button', { name: 'Zapisz zmianę', exact: true })).toBeEnabled();
  await page.getByLabel('Stan na').fill(edDay(1)); await expect(warning).toHaveCount(0);
  await page.getByLabel('Stan na').fill(edDay(20)); await expect(warning).toHaveCount(0);
  await page.getByTestId('manual-edit-bar').getByRole('button', { name: 'Anuluj' }).click();
  await expect(page.getByTestId('manual-edit-bar')).toHaveCount(0);
  await expect(page.getByLabel('Stan na')).toHaveValue(warsawToday());
  await expect(page.getByLabel('Kwota')).toHaveValue('');
  await expect(page.getByLabel('Notatka (opcjonalnie)')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Zapisz stan', exact: true })).toBeVisible();
  await page.getByLabel('Stan na').fill(edDay(1));
  await expect(warning).toHaveText(`${edFull(edDay(1))} ma już wpis: 12 345,67 zł. Zapis go zastąpi.`);
});

for (const ownDate of [true, false]) test(`ED3/ED4: edit ${ownDate ? 'same' : 'empty'} date saves without a sheet and returns to the balances list`, async ({ page }) => {
  const f = await edItem(); await gotoHydrated(page, f.path);
  await edPencil(page, edDay(1)).click();
  await page.getByLabel('Kwota').fill('9 876,54');
  await page.getByLabel('Notatka (opcjonalnie)').fill('   ');
  if (!ownDate) await page.getByLabel('Stan na').fill(edDay(3));
  let opened = false;
  await page.evaluate(() => {
    new MutationObserver(() => { if (document.querySelector('dialog')) (window as unknown as { edSheet: boolean }).edSheet = true; }).observe(document.body, { subtree: true, childList: true });
  });
  await page.getByRole('button', { name: 'Zapisz zmianę', exact: true }).click();
  await expect(page).toHaveURL(/\/wiecej\/aktualizacja-salda$/);
  opened = await page.evaluate(() => Boolean((window as unknown as { edSheet?: boolean }).edSheet));
  expect(opened).toBe(false);
  await itemLink(page, f.id).click();
  await expect(edRow(page, ownDate ? edDay(1) : edDay(3))).toContainText('9 876,54 zł');
  await expect(page.locator('[data-entry]')).toHaveCount(1);
});

test('ED5/5c: unlisted target asks, cancel sends no action; changed target is named again before reconfirming', async ({ page, browser }) => {
  const f = await edItem(14); await gotoHydrated(page, f.path);
  await edPencil(page, edDay(1)).click();
  await page.getByLabel('Stan na').fill(edDay(14));
  let posts = 0; page.on('request', r => { if (r.method() === 'POST' && r.headers()['next-action']) posts++; });
  await page.getByRole('button', { name: 'Zapisz zmianę', exact: true }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading')).toHaveText(`${edFull(edDay(14))} ma już wpis: 7 350,99 zł. Zastąpić?`);
  expect(await sheet.getByRole('heading').textContent()).toBe(`${edFull(edDay(14))} ma już wpis: 7\u00a0350,99 zł. Zastąpić?`);
  await expect(sheet).toContainText(`Wpis z ${edFull(edDay(1))} przeniesie się na ${edFull(edDay(14))} i zastąpi tamten. Zaraz po zapisie możesz to cofnąć.`);
  await sheet.getByRole('button', { name: 'Anuluj' }).click(); await expect(sheet).toHaveCount(0); expect(posts).toBe(0);
  await page.getByRole('button', { name: 'Zapisz zmianę', exact: true }).click();
  const otherContext = await contextAs(browser, 'homeMember', { locale: 'pl-PL', timezoneId: 'Europe/Warsaw' });
  try {
    const otherPage = await otherContext.newPage(); await gotoHydrated(otherPage, f.path);
    await otherPage.getByLabel('Stan na').fill(edDay(14)); await otherPage.getByLabel('Kwota').fill('8 765,43');
    await otherPage.getByRole('button', { name: 'Zapisz stan', exact: true }).click();
    await expect(otherPage).toHaveURL(/\/wiecej\/aktualizacja-salda$/); // wait for the UI's own success
    await sheet.getByRole('button', { name: 'Zastąp', exact: true }).click();
    await expect(sheet.getByRole('heading')).toHaveText(`${edFull(edDay(14))} ma już wpis: 8 765,43 zł. Zastąpić?`);
    await expect(page).toHaveURL(f.path);
    await sheet.getByRole('button', { name: 'Zastąp', exact: true }).click();
    await expect(page).toHaveURL(/\/wiecej\/aktualizacja-salda$/);
  } finally { await otherContext.close(); }
});

test('ED2/6/6a: first pencil, live full-history warnings and cancel restore the opening form', async ({ page }) => {
  const f = await edItem(14); await gotoHydrated(page, f.path);
  await edPencil(page, edDay(1)).click();
  expect(await edRow(page, edDay(1)).evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(await edRow(page, edDay(2)).evaluate(el => getComputedStyle(el).backgroundColor));
  await expect(page.getByLabel('Kwota')).toHaveValue('12 345,67');
  await expect(page.getByLabel('Notatka (opcjonalnie)')).toHaveValue('Invented source note');
  await expect(page.getByTestId('manual-edit-bar')).toContainText(`Edytujesz wpis z ${edFull(edDay(1))}`);
  const warning = page.getByTestId('manual-overwrite-warning');
  await expect(warning).toHaveCount(0);
  await page.getByLabel('Stan na').fill(edDay(14));
  await expect(warning).toHaveText(`${edFull(edDay(14))} ma już wpis: 7 350,99 zł. Zapis go zastąpi.`);
  expect(await warning.textContent()).toBe(`${edFull(edDay(14))} ma już wpis: 7\u00a0350,99 zł. Zapis go zastąpi.`);
  expect(await warning.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThan(await page.getByLabel('Stan na').evaluate(el => el.getBoundingClientRect().bottom));
  await expect(page.getByRole('button', { name: 'Zapisz zmianę', exact: true })).toBeEnabled();
  await page.getByLabel('Stan na').fill(edDay(1)); await expect(warning).toHaveCount(0);
  await page.getByLabel('Stan na').fill(edDay(20)); await expect(warning).toHaveCount(0);
  await page.getByTestId('manual-edit-bar').getByRole('button', { name: 'Anuluj' }).click();
  await expect(page.getByTestId('manual-edit-bar')).toHaveCount(0);
  await expect(page.getByLabel('Stan na')).toHaveValue(warsawToday());
  await expect(page.getByLabel('Kwota')).toHaveValue(''); await expect(page.getByLabel('Notatka (opcjonalnie)')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Zapisz stan', exact: true })).toBeVisible();
  await page.getByLabel('Stan na').fill(edDay(1));
  await expect(warning).toHaveText(`${edFull(edDay(1))} ma już wpis: 12 345,67 zł. Zapis go zastąpi.`);
});

for (const move of [false, true]) test(`ED5/7/8/9: ${move ? 'replace' : 'delete'} confirmation ignores a second phone tap while pending`, async ({ page }) => {
  const f = await edItem(move ? 2 : 1); await gotoHydrated(page, f.path);
  if (move) {
    await edPencil(page, edDay(1)).click(); await page.getByLabel('Stan na').fill(edDay(2));
    await page.getByRole('button', { name: 'Zapisz zmianę', exact: true }).click();
  } else await edTrash(page, edDay(1)).click();
  const sheet = page.getByRole('dialog');
  if (!move) {
    await expect(sheet.getByRole('heading')).toHaveText(`Usunąć wpis z ${edFull(edDay(1))} (12 345,67 zł)?`);
    await expect(sheet).toContainText('Zaraz po usunięciu możesz to cofnąć.');
    await sheet.getByRole('button', { name: 'Anuluj' }).click(); await expect(sheet).toHaveCount(0);
    await expect(edRow(page, edDay(1))).toBeVisible(); await edTrash(page, edDay(1)).click();
  }
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let posts = 0;
  await page.route('**/*', async route => {
    if (route.request().method() === 'POST' && route.request().headers()['next-action']) { posts++; await pending; }
    await route.continue();
  });
  const button = sheet.getByRole('button', { name: move ? 'Zastąp' : 'Usuń', exact: true });
  await button.scrollIntoViewIfNeeded(); // Wait for stable geometry before a coordinate-based phone tap.
  const box = (await button.boundingBox())!;
  try {
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(sheet.getByRole('button', { name: move ? 'Zastępuję…' : 'Usuwam…', exact: true })).toBeDisabled();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    expect(posts).toBe(1);
  } finally { release(); }
  if (move) await expect(page).toHaveURL(/\/wiecej\/aktualizacja-salda$/);
  else {
    await expect(sheet).toHaveCount(0); await expect(page.getByText('Brak wpisów', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(f.path);
    await openList(page); await expect(itemLink(page, f.id)).toContainText('—');
    await gotoHydrated(page, '/'); await expect(page.locator(`[data-line="manual:${f.id}"]`)).toHaveCount(0);
  }
  expect(posts).toBe(1);
});

test('ED7: a real phone tap on trash while the edited amount is focused opens the sheet', async ({ page }) => {
  const f = await edItem(); await gotoHydrated(page, f.path);
  await edPencil(page, edDay(1)).tap();
  await expect(page.getByLabel('Kwota')).toBeFocused();
  const trash = edTrash(page, edDay(1));
  await trash.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const w = window as unknown as { edEvents: unknown[] }; w.edEvents = [];
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'blur']) document.addEventListener(type, event => {
      const el = event.target as HTMLElement;
      w.edEvents.push({ type, target: el.closest('button')?.getAttribute('aria-label') ?? el.tagName, y: el.getBoundingClientRect().top });
    }, true);
  });
  const before = await trash.boundingBox();
  await trash.tap();
  console.log('ED7 phone tap diagnostic', JSON.stringify({ before, after: await trash.boundingBox(), events: await page.evaluate(() => (window as unknown as { edEvents: unknown[] }).edEvents) }));
  await expect(page.getByRole('dialog').getByRole('heading')).toHaveText(`Usunąć wpis z ${edFull(edDay(1))} (12 345,67 zł)?`);
});

test('ED5b: failed edit request shows failure line, keeps form and history', async ({ page }) => {
  const f = await edItem(2); await gotoHydrated(page, f.path);
  await edPencil(page, edDay(1)).click(); await page.getByLabel('Stan na').fill(edDay(2));
  await page.getByRole('button', { name: 'Zapisz zmianę', exact: true }).click();
  await page.route('**/*', async route => {
    if (route.request().method() === 'POST' && route.request().headers()['next-action']) await route.abort('failed');
    else await route.continue();
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Zastąp', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('main p[role=alert]')).toHaveText('Nie udało się zapisać — spróbuj ponownie');
  await expect(page.locator('[data-entry]')).toHaveCount(2);
  await expect(page.getByLabel('Stan na')).toHaveValue(edDay(2));
});

test('ED7/8/9: trash asks, cancel sends no write; deleting the edited only entry resets the form, stays here, leaves a balance-less list item and no Home row', async ({ page }) => {
  const f = await edItem(); await gotoHydrated(page, f.path);
  await edPencil(page, edDay(1)).click(); await edTrash(page, edDay(1)).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading')).toHaveText(`Usunąć wpis z ${edFull(edDay(1))} (12 345,67 zł)?`);
  await expect(sheet).toContainText('Zaraz po usunięciu możesz to cofnąć.');
  let posts = 0; page.on('request', r => { if (r.method() === 'POST' && r.headers()['next-action']) posts++; });
  await sheet.getByRole('button', { name: 'Anuluj' }).click(); await expect(sheet).toHaveCount(0); expect(posts).toBe(0);
  await expect(edRow(page, edDay(1))).toBeVisible();
  await edTrash(page, edDay(1)).click(); await sheet.getByRole('button', { name: 'Usuń', exact: true }).click();
  await expect(sheet).toHaveCount(0); await expect(page.getByText('Brak wpisów', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(f.path);
  await expect(page.getByTestId('manual-edit-bar')).toHaveCount(0);
  await expect(page.getByLabel('Kwota')).toHaveValue(''); await expect(page.getByLabel('Stan na')).toHaveValue(warsawToday());
  await openList(page); await expect(itemLink(page, f.id)).toContainText('—');
  await gotoHydrated(page, '/'); await expect(page.locator(`[data-line="manual:${f.id}"]`)).toHaveCount(0);
});

for (const deleting of [false, true]) test(`MB009: other member deletes first, ${deleting ? 'delete' : 'edit'} shows its exact line, reloads history and offers no undo`, async ({ page, browser }) => {
  const f = await edItem(); await gotoHydrated(page, f.path);
  if (deleting) await edTrash(page, edDay(1)).click(); else await edPencil(page, edDay(1)).click();
  const context = await contextAs(browser, 'homeMember', { locale: 'pl-PL', timezoneId: 'Europe/Warsaw' });
  try {
    const otherPage = await context.newPage(); await gotoHydrated(otherPage, f.path);
    await edTrash(otherPage, edDay(1)).click(); await otherPage.getByRole('dialog').getByRole('button', { name: 'Usuń', exact: true }).click();
    await expect(otherPage.getByText('Brak wpisów', { exact: true })).toBeVisible();
    if (deleting) await page.getByRole('dialog').getByRole('button', { name: 'Usuń', exact: true }).click();
    else await page.getByRole('button', { name: 'Zapisz zmianę', exact: true }).click();
    await expect(page.locator('main p[role=alert]')).toHaveText(deleting ? 'Wpis już usunięty' : 'Ten wpis już nie istnieje');
    await expect(page.getByText('Brak wpisów', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cofnij', exact: true })).toHaveCount(0);
  } finally { await context.close(); }
});
// #222: the holder's observable browser contract. Database atomicity/refusals are
// already covered by #220/#221 Vitest; these tests exercise the real action wiring,
// navigation, refresh, phone taps, timers and the exact visible failure states.
const undoButton = (page: Page) => page.getByRole('button', { name: 'Cofnij', exact: true });
const undoToast = (page: Page) => page.getByRole('status').filter({ has: undoButton(page) });
const edShort = (day: string) => edFull(day).slice(0, 5);
async function edSave(page: Page, day: string, amount = '9 876,54', note = 'Invented new note') {
  await page.getByLabel('Stan na').fill(day);
  await page.getByLabel('Kwota').fill(amount);
  await page.getByLabel('Notatka (opcjonalnie)').fill(note);
  await page.getByRole('button', { name: 'Zapisz stan', exact: true }).click();
  await expect(page).toHaveURL(/\/wiecej\/aktualizacja-salda$/);
}
async function edDelete(page: Page, day: string) {
  await edTrash(page, day).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Usuń', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(edRow(page, day)).toHaveCount(0);
}
async function edUndo(page: Page) {
  await undoButton(page).click();
  // Do not read state before the UI has acknowledged the restore.
  await expect(undoButton(page)).toHaveCount(0);
  await expect(page.getByRole('alert').filter({ hasText: /Nie .*cofn/ })).toHaveCount(0);
}
async function edSourceBack(page: Page, day = edDay(1)) {
  await expect(edRow(page, day)).toContainText('12 345,67 zł');
  await expect(edRow(page, day)).toContainText('Invented source note');
}
async function edShot(page: Page, name: string) {
  await page.screenshot({ path: test.info().outputPath(`ed222-${name}.png`), fullPage: false });
}

for (const action of ['save', 'edit', 'delete'] as const) test(`ED222 ED14: ${action} toast is on the landing screen, above tabs, and expires after four seconds without a restore`, async ({ page }) => {
  const f = await edItem(); await gotoHydrated(page, f.path);
  await page.clock.install();
  let message: string;
  if (action === 'save') {
    await edSave(page, warsawToday()); message = `Zapisano stan z ${edShort(warsawToday())}`;
  } else if (action === 'edit') {
    await edPencil(page, edDay(1)).click(); await page.getByLabel('Stan na').fill(edDay(3));
    await page.getByRole('button', { name: 'Zapisz zmianę', exact: true }).click();
    await expect(page).toHaveURL(/\/wiecej\/aktualizacja-salda$/);
    message = `Zmieniono wpis z ${edShort(edDay(3))}`;
  } else {
    await edDelete(page, edDay(1)); await expect(page).toHaveURL(f.path);
    message = `Usunięto wpis z ${edShort(edDay(1))}`;
  }
  // The toast rises into place (standard A.2, AC17): let it reach its resting place before the clock freezes,
  // or a frozen entry leaves it 12 px low, over the tabs.
  await expect(page.locator('.toast-card[data-on]')).toHaveCount(1);
  await page.waitForTimeout(400);
  // Freeze after landing so screenshot/assertion time cannot disguise a five-second timer.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 50));
  const toast = undoToast(page);
  await expect(toast).toHaveText(`${message}Cofnij`);
  await expect(undoButton(page)).toBeEnabled();
  const box = (await toast.boundingBox())!;
  const tabs = (await page.getByRole('navigation', { name: 'Nawigacja główna' }).boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(tabs.y);
  expect(box.x).toBeGreaterThan(0); expect(box.x + box.width).toBeLessThan(393);
  await edShot(page, action);
  // Enough to catch both a prematurely dismissed toast and a five-second timer.
  await page.clock.fastForward(3000); await expect(toast).toBeVisible();
  await page.clock.fastForward(1100); await page.clock.runFor(32);
  expect(await toast.count(), 'The toast has expired by 4.1 s, not eventually at 5 s').toBe(0);
  let posts = 0; page.on('request', r => { if (r.headers()['next-action']) posts++; });
  await page.clock.fastForward(4000); expect(posts).toBe(0);
  await page.clock.resume();
  // Expiration must not itself perform a restore.
  if (action === 'delete') await expect(edRow(page, edDay(1))).toHaveCount(0);
  else {
    await itemLink(page, f.id).click();
    await expect(edRow(page, action === 'save' ? warsawToday() : edDay(3))).toBeVisible();
  }
});

test('ED222 ED14: new-item save offers no Cofnij toast', async ({ page }) => {
  const name = `Invented #71 ED222 new ${crypto.randomUUID().slice(0, 8)}`;
  await openList(page); await page.getByRole('link', { name: 'Nowa pozycja ręczna' }).click();
  await page.getByLabel('Nazwa').fill(name); await page.getByLabel('Kwota').fill('123,45');
  await page.getByRole('button', { name: 'Dodaj pozycję' }).click();
  await expect(page).toHaveURL(/\/wiecej\/aktualizacja-salda$/);
  await expect(page.getByRole('link', { name: new RegExp(name) })).toBeVisible();
  await expect(undoButton(page)).toHaveCount(0);
  await expect(page.getByText(/Zapisano stan z/)).toHaveCount(0);
});

test('ED222 ED15: save adds an entry, Cofnij from the list removes it and refreshes the shown balance', async ({ page }) => {
  const f = await edItem(); await gotoHydrated(page, f.path);
  await edSave(page, warsawToday());
  await expect(itemLink(page, f.id)).toContainText('9 876,54 zł');
  await edUndo(page);
  await expect(itemLink(page, f.id)).toContainText('12 345,67 zł');
  await itemLink(page, f.id).click(); await expect(edRow(page, warsawToday())).toHaveCount(0);
  await edSourceBack(page);
});

for (const edit of [false, true]) test(`ED222 ED16: ${edit ? 'same-date edit' : 'overwrite save'} Cofnij restores previous amount and note`, async ({ page }) => {
  const f = await edItem(); await gotoHydrated(page, f.path);
  if (edit) {
    await edPencil(page, edDay(1)).click();
    await page.getByLabel('Kwota').fill('9 876,54'); await page.getByLabel('Notatka (opcjonalnie)').fill('Invented changed note');
    await page.getByRole('button', { name: 'Zapisz zmianę', exact: true }).click();
    await expect(page).toHaveURL(/\/wiecej\/aktualizacja-salda$/);
    await expect(undoToast(page)).toContainText(`Zmieniono wpis z ${edShort(edDay(1))}`);
  } else await edSave(page, edDay(1));
  await expect(itemLink(page, f.id)).toContainText('9 876,54 zł');
  await edUndo(page); await itemLink(page, f.id).click();
  await edSourceBack(page); await expect(page.locator('[data-entry]')).toHaveCount(1);
});

for (const occupied of [false, true]) test(`ED222 ED17: moving edit onto ${occupied ? 'occupied' : 'empty'} date, Cofnij restores both dates on screen`, async ({ page }) => {
  const f = await edItem(occupied ? 2 : 1);
  if (occupied) await sql`update public.manual_balances set note = 'Invented target note' where item_id = ${f.id} and as_of = ${edDay(2)}`;
  await gotoHydrated(page, f.path);
  const target = edDay(2);
  await edPencil(page, edDay(1)).click(); await page.getByLabel('Stan na').fill(target);
  await page.getByLabel('Kwota').fill('9 876,54'); await page.getByLabel('Notatka (opcjonalnie)').fill('Invented moved note');
  await page.getByRole('button', { name: 'Zapisz zmianę', exact: true }).click();
  if (occupied) await page.getByRole('dialog').getByRole('button', { name: 'Zastąp', exact: true }).click();
  await expect(page).toHaveURL(/\/wiecej\/aktualizacja-salda$/);
  await expect(undoToast(page)).toContainText(`Zmieniono wpis z ${edShort(target)}`);
  await edUndo(page); await itemLink(page, f.id).click(); await edSourceBack(page);
  if (occupied) {
    await expect(edRow(page, target)).toContainText('7 350,99 zł');
    await expect(edRow(page, target)).toContainText('Invented target note');
    await expect(edRow(page, target)).not.toContainText('Invented moved note');
  } else await expect(edRow(page, target)).toHaveCount(0);
  await expect(page.locator('[data-entry]')).toHaveCount(occupied ? 2 : 1);
});

test('ED222 ED18: delete Cofnij restores the row, date, amount and note without leaving the item screen', async ({ page }) => {
  const f = await edItem(); await gotoHydrated(page, f.path);
  await edDelete(page, edDay(1)); await expect(undoToast(page)).toContainText(`Usunięto wpis z ${edShort(edDay(1))}`);
  await edUndo(page); await expect(page).toHaveURL(f.path); await edSourceBack(page);
  await expect(page.getByText('Brak wpisów', { exact: true })).toHaveCount(0);
});

for (const changedDate of ['source', 'target'] as const) test(`ED222 ED19: other member changes moving edit's ${changedDate}; final failure has no retry and neither date is undone`, async ({ page, browser }) => {
  const f = await edItem(2);
  const other = await contextAs(browser, 'homeMember', { locale: 'pl-PL', timezoneId: 'Europe/Warsaw' });
  try {
    const otherPage = await other.newPage(); await gotoHydrated(otherPage, f.path);
    await gotoHydrated(page, f.path); await edPencil(page, edDay(1)).click();
    await page.getByLabel('Stan na').fill(edDay(2)); await page.getByLabel('Kwota').fill('9 876,54');
    await page.getByRole('button', { name: 'Zapisz zmianę', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Zastąp', exact: true }).click();
    await expect(page).toHaveURL(/\/wiecej\/aktualizacja-salda$/);
    await edSave(otherPage, changedDate === 'source' ? edDay(1) : edDay(2), '888,88', 'Invented other member');
    await undoButton(page).click();
    const failure = page.getByRole('alert').filter({ hasText: 'Nie cofnięto — wpis zmienił się w międzyczasie' });
    await expect(failure).toBeVisible(); await expect(undoButton(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Ponów', exact: true })).toHaveCount(0);
    await edShot(page, `conflict-${changedDate}`);
    await expect.soft(failure.locator('svg'), 'ED7 conflict refusal has the frame’s circle-x icon').toHaveCount(1, { timeout: 500 });
    await itemLink(page, f.id).click();
    if (changedDate === 'source') {
      await expect(edRow(page, edDay(1))).toContainText('888,88 zł');
      await expect(edRow(page, edDay(2))).toContainText('9 876,54 zł');
    } else {
      await expect(edRow(page, edDay(1))).toHaveCount(0);
      await expect(edRow(page, edDay(2))).toContainText('888,88 zł');
    }
  } finally { await other.close(); }
});

test('ED222 ED21: failed restore offers Ponów; retry with connection back restores the row; ED7 failure has its icon', async ({ page }) => {
  const f = await edItem(); await gotoHydrated(page, f.path); await edDelete(page, edDay(1));
  let offline = true, posts = 0;
  await page.route('**/*', async route => {
    if (route.request().headers()['next-action']) { posts++; if (offline) { await route.abort('failed'); return; } }
    await route.continue();
  });
  await undoButton(page).click();
  const failure = page.getByRole('alert').filter({ hasText: 'Nie udało się cofnąć — brak połączenia' });
  await expect(failure).toBeVisible(); await expect(edRow(page, edDay(1))).toHaveCount(0);
  await expect(undoButton(page)).toHaveCount(0); await expect(failure.getByRole('button', { name: 'Ponów', exact: true })).toBeEnabled();
  await edShot(page, 'offline');
  // ED7 shows a white wifi-off icon next to this line; do not hide a frame discrepancy behind green behavior tests.
  await expect.soft(failure.locator('svg'), 'ED7 offline toast has the frame’s wifi-off icon').toHaveCount(1, { timeout: 500 });
  offline = false; await failure.getByRole('button', { name: 'Ponów', exact: true }).click();
  await expect(failure).toHaveCount(0); await edSourceBack(page); expect(posts).toBe(2);
});

test('ED222 ED21a: archived meanwhile gives final archived toast with no retry; ED7 refusal has its icon', async ({ page, browser }) => {
  const f = await edItem();
  const other = await contextAs(browser, 'homeMember', { locale: 'pl-PL', timezoneId: 'Europe/Warsaw' });
  try {
    const otherPage = await other.newPage(); await gotoHydrated(otherPage, f.path);
    await gotoHydrated(page, f.path); await edDelete(page, edDay(1));
    await otherPage.getByRole('button', { name: 'Archiwizuj', exact: true }).click();
    await otherPage.getByRole('dialog').getByRole('button', { name: 'Archiwizuj', exact: true }).click();
    await expect(otherPage).toHaveURL(/\/wiecej\/aktualizacja-salda$/);
    await undoButton(page).click();
    const failure = page.getByRole('alert').filter({ hasText: 'Nie cofnięto — pozycja jest zarchiwizowana' });
    await expect(failure).toBeVisible(); await expect(edRow(page, edDay(1))).toHaveCount(0);
    await expect(undoButton(page)).toHaveCount(0); await expect(page.getByRole('button', { name: 'Ponów', exact: true })).toHaveCount(0);
    await edShot(page, 'archived');
    await expect(failure.locator('svg'), 'ED7 archived refusal has the frame’s circle-x icon').toHaveCount(1, { timeout: 500 });
  } finally { await other.close(); }
});

test('ED222 Cofnij once: real double tap sends one restore, disabled pending even beyond four seconds', async ({ page }) => {
  const f = await edItem(); await gotoHydrated(page, f.path); await edDelete(page, edDay(1));
  let release!: () => void; const pending = new Promise<void>(resolve => { release = resolve; });
  let posts = 0;
  await page.route('**/*', async route => {
    if (route.request().headers()['next-action']) { posts++; await pending; }
    await route.continue();
  });
  const box = (await undoButton(page).boundingBox())!;
  try {
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(undoButton(page)).toBeDisabled();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(() => posts).toBe(1);
    await page.waitForTimeout(4100); await expect(undoButton(page)).toBeDisabled(); expect(posts).toBe(1);
  } finally { release(); }
  await expect(undoButton(page)).toHaveCount(0); await edSourceBack(page); expect(posts).toBe(1);
});

test('ED222 adversarial: second write replaces first toast; tab navigation preserves only the latest undo and refreshes Home', async ({ page }) => {
  const first = await edItem(), second = await edItem(); await gotoHydrated(page, first.path);
  await edSave(page, warsawToday(), '111,11');
  await itemLink(page, second.id).click(); await edSave(page, edDay(1), '222,22');
  await expect(undoToast(page)).toHaveCount(1); await expect(undoToast(page)).toContainText(`Zapisano stan z ${edShort(edDay(1))}`);
  await page.getByRole('navigation', { name: 'Nawigacja główna' }).getByRole('link', { name: 'Home', exact: true }).click();
  await expect(page).toHaveURL('/');
  await expect(page.locator(`[data-line="manual:${first.id}"]`)).toContainText('111,11 zł');
  await expect(page.locator(`[data-line="manual:${second.id}"]`)).toContainText('222,22 zł');
  await edUndo(page);
  await expect(page.locator(`[data-line="manual:${second.id}"]`)).toContainText('12 345,67 zł');
  await expect(page.locator(`[data-line="manual:${first.id}"]`)).toContainText('111,11 zł');
});
});

// ---- Powiadomienia (#148 P2) ---------------------------------------------------------------------
// Spec .ai/specs/2026-10-24-push-notifications.md §4.1, AC1–AC5c, AC8; frames N1a–N1c. The device's
// `Notification` / `serviceWorker` / `pushManager` are test-only stand-ins (tests/e2e/_support/push.ts);
// the session, the Server Actions and RLS are real. Subscriptions, permission and RLS rules are Vitest
// (tests/push-p2); here only what a browser shows: which block, which button, and that permission is
// asked from the tap and nowhere else. Two states need a build with a VAPID public key
// (`NEXT_PUBLIC_VAPID_PUBLIC_KEY=<invented> npx playwright test tests/e2e/wiecej.spec.ts`); the
// „no key” state needs one without. Each test deletes the member's push rows it made.

test.describe("Powiadomienia", () => {
  const me = () => fixtures().member.id;
  const block = (page: Page) => page.getByTestId("device-block");
  const kindRow = (page: Page, kind: string) => page.locator(`[data-testid="notification-kind"][data-kind="${kind}"]`);
  const clean = async () => {
    await sql`delete from public.push_subscriptions where user_id = ${me()}`;
    await sql`delete from public.notification_settings where user_id = ${me()}`;
  };
  test.beforeEach(clean);
  test.afterEach(clean);
  const open = async (page: Page) => {
    await gotoHydrated(page, "/wiecej/powiadomienia");
    await expect(block(page)).not.toHaveAttribute("data-block", "checking");
  };
  const visibilityAgain = async (page: Page) => {
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForTimeout(300);
  };

  test("Więcej links to Powiadomienia", async ({ page }) => {
    await stubPush(page, { standalone: false, permission: "default" });
    await gotoHydrated(page, "/wiecej");
    await page.getByTestId("wiecej-powiadomienia-row").click();
    await expect(page).toHaveURL(/\/wiecej\/powiadomienia$/);
    await expect(page.getByRole("heading", { level: 1, name: "Powiadomienia" })).toBeVisible();
  });

  test("AC4/AC2: in a Safari tab — whatever the permission — where notifications work and no button; the kinds stay editable; nothing asks", async ({ page }) => {
    for (const permission of ["default", "granted"] as const) {
      await stubPush(page, { standalone: false, permission });
      await open(page);
      await expect(block(page)).toHaveAttribute("data-block", "elsewhere");
      await expect(block(page)).toContainText("Powiadomienia działają w aplikacji FinHub dodanej do ekranu głównego iPhone'a");
      await expect(block(page).getByRole("button")).toHaveCount(0);
      await expect(page.getByRole("button", { name: /Włącz powiadomienia|Wyłącz na tym telefonie/ })).toHaveCount(0);
      // §4.1 / AC8: five switches, all on by default, editable while no device is subscribed.
      await expect(page.getByRole("switch")).toHaveCount(5);
      for (const s of await page.getByRole("switch").all()) await expect(s).toHaveAttribute("aria-checked", "true");
      await expect(page.getByRole("switch").first()).toBeEnabled();
      await visibilityAgain(page);
      expect((await pushLog(page)).requests, permission).toBe(0);
    }
  });

  test("AC5c/AC2: the home-screen app with permission denied shows how to allow it in iOS Settings, and no button", async ({ page }) => {
    await stubPush(page, { standalone: true, permission: "denied", existing: inventedEndpoint("denied") });
    await open(page);
    await expect(block(page)).toHaveAttribute("data-block", "denied");
    await expect(block(page)).toContainText("Ustawieniach iPhone'a");
    await expect(block(page).getByRole("button")).toHaveCount(0);
    await visibilityAgain(page);
    expect((await pushLog(page)).requests).toBe(0);
  });

  test("N1b/AC5: a stored subscription shows „Powiadomienia włączone na tym telefonie”; „Wyłącz na tym telefonie” deletes the row and unsubscribes, asking nothing", async ({ page }) => {
    const endpoint = inventedEndpoint("on");
    await sql`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (${me()}, ${endpoint}, ${`B${"A".repeat(86)}`}, ${"Q".repeat(22)})`;
    await stubPush(page, { standalone: true, permission: "granted", existing: endpoint });
    await open(page);
    await expect(block(page)).toHaveAttribute("data-block", "on");
    await expect(block(page)).toContainText("Powiadomienia włączone na tym telefonie");
    await block(page).getByRole("button", { name: "Wyłącz na tym telefonie" }).click();
    await expect(block(page)).toHaveAttribute("data-block", BUILD_HAS_VAPID_KEY ? "enable" : "unavailable");
    expect(await sql`select 1 from public.push_subscriptions where endpoint = ${endpoint}`).toEqual([]);
    const log = await pushLog(page);
    expect(log.unsubscribes).toBe(1);
    expect(log.requests).toBe(0);
    expect(log.subscribes).toEqual([]);
  });

  test("AC5b: a browser subscription with no stored row (the sender deleted it) is not „on”", async ({ page }) => {
    await stubPush(page, { standalone: true, permission: "granted", existing: inventedEndpoint("orphan") });
    await open(page);
    await expect(block(page)).toHaveAttribute("data-block", BUILD_HAS_VAPID_KEY ? "enable" : "unavailable");
  });

  test("AC1/AC2/AC3: permission not asked yet — „Włącz powiadomienia”; nothing asks on load or on return; the tap asks once, subscribes and stores this member's row", async ({ page }) => {
    test.skip(!BUILD_HAS_VAPID_KEY, "needs a build with an invented NEXT_PUBLIC_VAPID_PUBLIC_KEY");
    const next = inventedEndpoint("ask");
    await stubPush(page, { standalone: true, permission: "default", answer: "granted", next });
    await open(page);
    await expect(block(page)).toHaveAttribute("data-block", "ask");
    const button = block(page).getByRole("button", { name: "Włącz powiadomienia" });
    await expect(button).toBeEnabled();
    await visibilityAgain(page);
    await page.waitForTimeout(500);
    expect((await pushLog(page)).requests).toBe(0);
    await button.click();
    await expect(block(page)).toHaveAttribute("data-block", "on");
    const log = await pushLog(page);
    expect(log.requests).toBe(1);
    expect(log.subscribes).toEqual([{ userVisibleOnly: true, keyBytes: 65, permission: "granted" }]);
    expect(await sql`select user_id from public.push_subscriptions where endpoint = ${next}`).toEqual([{ user_id: me() }]);
  });

  test("AC5b: permission granted, not subscribed — the button again; its tap subscribes with no new prompt", async ({ page }) => {
    test.skip(!BUILD_HAS_VAPID_KEY, "needs a build with an invented NEXT_PUBLIC_VAPID_PUBLIC_KEY");
    const next = inventedEndpoint("again");
    await stubPush(page, { standalone: true, permission: "granted", next });
    await open(page);
    await expect(block(page)).toHaveAttribute("data-block", "enable");
    await block(page).getByRole("button", { name: "Włącz powiadomienia" }).click();
    await expect(block(page)).toHaveAttribute("data-block", "on");
    const log = await pushLog(page);
    expect(log.requests).toBe(0);
    expect(log.subscribes).toHaveLength(1);
    expect(await sql`select user_id from public.push_subscriptions where endpoint = ${next}`).toEqual([{ user_id: me() }]);
  });

  test("AC2/AC5c: a prompt answered „deny” stores nothing and shows the iOS Settings hint", async ({ page }) => {
    test.skip(!BUILD_HAS_VAPID_KEY, "needs a build with an invented NEXT_PUBLIC_VAPID_PUBLIC_KEY");
    await stubPush(page, { standalone: true, permission: "default", answer: "denied" });
    await open(page);
    await block(page).getByRole("button", { name: "Włącz powiadomienia" }).click();
    await expect(block(page)).toHaveAttribute("data-block", "denied");
    const log = await pushLog(page);
    expect(log.requests).toBe(1);
    expect(log.subscribes).toEqual([]);
    expect(await sql`select 1 from public.push_subscriptions where user_id = ${me()}`).toEqual([]);
  });

  test("no VAPID key: the button shows disabled with a not-available caption, and asks nothing", async ({ page }) => {
    test.skip(BUILD_HAS_VAPID_KEY, "needs a build without NEXT_PUBLIC_VAPID_PUBLIC_KEY");
    await stubPush(page, { standalone: true, permission: "default" });
    await open(page);
    await expect(block(page)).toHaveAttribute("data-block", "unavailable");
    const button = block(page).getByRole("button", { name: "Włącz powiadomienia" });
    await expect(button).toBeDisabled();
    await button.click({ force: true });
    await page.waitForTimeout(300);
    expect((await pushLog(page)).requests).toBe(0);
    expect((await pushLog(page)).subscribes).toEqual([]);
  });

  test("§4.1 the member's kinds: a switch, the mode sheet and the threshold sheet show the change and keep it after a reload", async ({ page }) => {
    await stubPush(page, { standalone: false, permission: "default" });
    await open(page);
    // A switch.
    const deadline = kindRow(page, "deadline").getByRole("switch");
    await deadline.click();
    await expect(deadline).toHaveAttribute("aria-checked", "false");
    // „Tryb ›”: two options; a tap picks one and closes the sheet.
    await expect(kindRow(page, "new_rows")).toContainText("po każdej synchronizacji");
    await kindRow(page, "new_rows").getByRole("button", { name: "Tryb nowych transakcji" }).click();
    const modes = page.getByRole("dialog");
    await expect(modes.getByRole("radio")).toHaveText(["po każdej synchronizacji (7:00, 13:00, 20:00)", "raz dziennie po 20:00"]);
    await modes.getByRole("radio", { name: "raz dziennie po 20:00" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(kindRow(page, "new_rows").getByTestId("notification-kind-meta")).toHaveText("raz dziennie po 20:00");
    // „Próg ›”: whole złoty above zero.
    await expect(kindRow(page, "large_spend").getByTestId("notification-kind-meta")).toHaveText(/^od 1\s000\szł$/);
    await kindRow(page, "large_spend").getByRole("button", { name: "Próg dużego wydatku" }).click();
    const sheet = page.getByRole("dialog");
    const field = sheet.getByLabel("Kwota w złotych");
    await expect(field).toHaveValue("1000");
    for (const bad of ["0", "12,50", "-5"]) {
      await field.fill(bad);
      await sheet.getByRole("button", { name: "Zapisz" }).click();
      await expect(sheet.getByRole("alert"), bad).toBeVisible();
      await expect(sheet).toBeVisible();
    }
    await field.fill("1 500");
    await sheet.getByRole("button", { name: "Zapisz" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(kindRow(page, "large_spend").getByTestId("notification-kind-meta")).toHaveText(/^od 1\s500\szł$/);
    // After a reload, from the database.
    await open(page);
    await expect(kindRow(page, "deadline").getByRole("switch")).toHaveAttribute("aria-checked", "false");
    await expect(kindRow(page, "new_rows").getByTestId("notification-kind-meta")).toHaveText("raz dziennie po 20:00");
    await expect(kindRow(page, "large_spend").getByTestId("notification-kind-meta")).toHaveText(/^od 1\s500\szł$/);
  });
});

// E4-b: one browser happy path for creating from Więcej; November-card routing is also asserted
// directly in Vitest (tests/budget-e4/entry.test.ts), rather than changing the server clock.
test('budget-e4 E4-b: Więcej asks once, creates next year, opens its grid',async({page})=>{
 await resetHousehold();
 try{
  const {seedPlanFrame}=await import('./_support/plan');const f=await seedPlanFrame(sql);
  await sql.begin(async tx=>{await tx`set local session_replication_role=replica`;await tx`delete from public.budget_plans where id=${f.previous}`;await tx`update public.budget_plans set year=${f.year-1} where id=${f.plan}`;});
  await gotoHydrated(page,'/wiecej');await page.getByRole('button',{name:new RegExp(`Utwórz plan ${f.year}`)}).click();
  const dialog=page.getByRole('dialog',{name:`Utworzyć wersję roboczą planu ${f.year}?`});await expect(dialog).toBeVisible();await dialog.getByRole('button',{name:'Utwórz',exact:true}).click();
  await expect(page).toHaveURL(`/plan/${f.year}`);await expect(page.getByRole('grid',{name:`Plan ${f.year}`})).toBeVisible();
 }finally{await resetHousehold();}
});

// #191 (audit F19, /pm-cpo: no frame), written by /cto: a Kategorie row opens Transakcje filtered to that category —
// an active row for the month its own count names (zakres=miesiac); „⋯” still opens the menu and does not navigate;
// Back returns to Kategorie.
test("#191: a Kategorie row opens Transakcje filtered to it for the month it counts; „⋯” only opens the menu", async ({ page }) => {
  const name = `Invented row link ${crypto.randomUUID().slice(0, 6)}`;
  const id = await category(sql, name);
  const label = `${name} tx`;
  await bankRow(sql, label, { categoryId: id, categorySource: "import" });
  await gotoHydrated(page, "/wiecej/kategorie");
  const row = kategoria(page, name);
  await row.getByTestId("kategoria-menu-button").click();
  await expect(page.getByRole("menuitem").first()).toBeVisible();
  await expect(page).toHaveURL(/\/wiecej\/kategorie$/);
  await page.getByRole("button", { name: "Zamknij menu" }).click();
  await row.getByTestId("kategoria-link").click();
  await expect(page).toHaveURL(/\/transakcje\?/);
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({ kategoria: id, miesiac: month, zakres: "miesiac" });
  await expect(listRow(page, label)).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/wiecej\/kategorie$/);
  await expect(kategoria(page, name)).toBeVisible();
});

test('SE2 AC24–26,30,34: Połączenia renders every ordered problem, P7 code only, unbroken tiers; BANKI clamps to two lines', async ({ page }) => {
  const { clearSyncScreens, screenBank, screenOutcome, screenRun, partFailure, screenClock, sentenceGeometry } = await import('./_support/sync-screens');
  await resetHousehold();
  try {
    await clearSyncScreens(sql);
    const clock = screenClock();
    const m = await screenBank(sql,'Lazur',clock.previous);
    const r = await screenBank(sql,'Orbita',clock.previous,['current']);
    const iskra = await screenBank(sql,'Iskra Bank',null,[]);
    await screenRun(sql,clock.previous,[screenOutcome(m),screenOutcome(r)]);
    await screenRun(sql,clock.current,[screenOutcome(m,[partFailure(m,0)]),screenOutcome(r,[partFailure(r,0,'transactions','http_403')]),screenOutcome(iskra,[{endpoint:'/accounts',error_code:'no_accounts'}])],'failed');
    await gotoHydrated(page,'/wiecej/polaczenia');
    await expect(page.getByTestId('sync-card')).toHaveAttribute('data-tone','red');
    await expect(page.getByTestId('sync-state')).toHaveText('Ostatnia próba nieudana');
    await expect(page.getByTestId('sync-problem-title')).toHaveText(['Iskra: brak nowych danych','Lazur: saldo jednego konta nieaktualne od wczoraj od 20:00','Orbita: brak nowych transakcji od wczoraj od 20:00']);
    await expect(page.getByTestId('sync-problem-code')).toHaveText('Kod błędu: http_403');
    const ingCard = page.getByTestId('connection-card').filter({has:page.getByTestId('connection-bank').getByText('Iskra',{exact:true})});
    await expect(ingCard.getByTestId('renewal-box')).toBeVisible();
    for (const width of [320,390,430]) {
      await page.setViewportSize({width,height:852});
      for (const [index,sentence] of [[1,'Nic nie musisz robić.'],[2,'Zgłoś do sprawdzenia.']] as const) {
        const geometry = await sentenceGeometry(page.getByTestId('sync-problem-detail').nth(index),sentence);
        expect(geometry.sentenceLines).toBe(1);
        expect(geometry.detailLines).toBeGreaterThan(1);
      }
    }
    // BANKI chooses P6 while it applies; then a longer one-account title exercises overflow.
    await gotoHydrated(page,'/wiecej');
    await expect(page.getByTestId('wiecej-banki-line')).toHaveText('Iskra: brak nowych danych');
    await sql`delete from public.sync_runs`;
    await screenRun(sql,clock.previous,[screenOutcome(m),screenOutcome(r)]);
    await screenRun(sql,new Date(clock.now.getTime()-30_000).toISOString(),[screenOutcome(m,[partFailure(m,0,'transactions')]),screenOutcome(r)] ,'failed');
    await sql`update public.bank_connections set status='active', last_successful_sync_at=clock_timestamp() where id=${iskra.id}`;
    await sql`delete from public.bank_connections where id=${iskra.id}`;
    await gotoHydrated(page,'/wiecej');
    const line = page.getByTestId('wiecej-banki-line');
    await expect(line).toHaveText('Lazur: brak nowych transakcji z jednego konta od wczoraj od 20:00');
    // A long invented institution makes overflow certain, rather than merely checking a CSS class.
    const longBank = await screenBank(sql,'Invented Institution With A Deliberately Long Display Name',clock.previous,['current']);
    await screenRun(sql,clock.previous,[screenOutcome(longBank)]);
    await screenRun(sql,new Date(clock.now.getTime()-5_000).toISOString(),[screenOutcome(m),screenOutcome(r),screenOutcome(longBank,[partFailure(longBank,0,'transactions')])],'failed');
    await sql`update public.bank_connections set last_successful_sync_at=${new Date(clock.now.getTime()-5_000).toISOString()} where id in ${sql([m.id,r.id])}`;
    await gotoHydrated(page,'/wiecej');
    await expect(line).toHaveText('Invented Institution With A Deliberately Long Display Name: brak nowych transakcji od wczoraj od 20:00');
    await page.setViewportSize({width:320,height:852});
    const measured = await line.locator(':scope > span').evaluate(el=>{
      const style=getComputedStyle(el);
      const clone=el.cloneNode(true) as HTMLElement;
      clone.style.cssText=`position:absolute;width:${el.getBoundingClientRect().width}px;font:${style.font};line-height:${style.lineHeight};display:block;-webkit-line-clamp:unset;visibility:hidden;`;
      document.body.append(clone);const range=document.createRange();range.selectNodeContents(clone);
      const naturalLines=range.getClientRects().length;clone.remove();
      return {clamp:style.webkitLineClamp,overflow:style.overflow,height:el.getBoundingClientRect().height,lineHeight:parseFloat(style.lineHeight),naturalLines};
    });
    expect(measured.clamp).toBe('2');expect(measured.overflow).toBe('hidden');
    expect(measured.height).toBeLessThanOrEqual(measured.lineHeight*2+1);
    expect(measured.naturalLines).toBeGreaterThan(2);
  } finally { await resetHousehold(); }
});
