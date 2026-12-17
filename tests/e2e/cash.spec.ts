/**
 * Cash entries (#102; job 1 step 3.3, #82): add, edit and delete through the screens with the totals they
 * change, where the entry lives and how its screen is laid out, and where each way back leads. The
 * server's validation, a tampered action, the bank-row guard and the activity log are Vitest:
 * tests/cash, tests/activity-log.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  STATE_PATHS, cashRow, category, connect, fixtures, gotoHydrated, longPress, resetHousehold, row,
} from "./_support";

const sql = connect();
const MONTH = "2026-07";
test.use({ storageState: STATE_PATHS.member, locale: "pl-PL", timezoneId: "Europe/Warsaw" });
test.beforeAll(resetHousehold);
test.afterAll(async () => { await sql.end(); });

const cashRows = (note: string) => sql<{ id: string; amount_minor: string; direction: string; transaction_date_resolved: string;
  category_id: string; account_id: string | null; origin: string }[]>`
  select id, amount_minor::text, direction, transaction_date_resolved::text, category_id, account_id, origin
  from public.transactions where merchant_display = ${note}`;

async function chooseCashCategory(page: Page, name: string) {
  await page.locator("main").getByRole("button", { name: "Kategoria Wybierz kategorię" }).click();
  const drawer = page.getByRole("dialog", { name: "Kategoria transakcji" });
  await expect(drawer.getByRole("switch", { name: /Zapamiętaj/ })).toHaveCount(0);
  await drawer.getByRole("searchbox", { name: /Szukaj wśród/ }).fill(name);
  await drawer.getByRole("button", { name, exact: true }).click();
  await expect(drawer).toHaveCount(0);
}

test("AC29/AC30/§4.3: an invalid entry names its fields and saves nothing; add, edit, a cancelled and a confirmed delete each update the cash row and the filtered totals", async ({ page }) => {
  const token = crypto.randomUUID().slice(0, 8);
  const note = `Invented cash ${token}`;
  const changed = `Invented changed ${token}`;
  const catName = `Invented cash category ${token}`;
  const catId = await category(sql, catName);
  const sums = page.locator("main > p").filter({ hasText: /transakcj/ });
  await gotoHydrated(page, "/wiecej");
  await page.getByRole("link", { name: /Transakcja gotówkowa/ }).click();
  let sheet = page.locator("main");
  await expect(sheet.getByRole("radio", { name: "Wydatek" })).toBeChecked();
  await sheet.getByRole("textbox", { name: /Opis/ }).fill(note);
  await sheet.getByRole("button", { name: "Zapisz" }).click();
  await expect(sheet.getByRole("alert").filter({ hasText: "Kwota" })).toBeVisible();
  await expect(sheet.getByRole("alert").filter({ hasText: "Kategoria" })).toBeVisible();
  expect(await cashRows(note)).toEqual([]);
  await sheet.getByRole("textbox", { name: "Kwota" }).fill("48,5");
  await sheet.getByLabel("Data").fill(`${MONTH}-12`);
  await chooseCashCategory(page, catName);
  // K-AC10: the pick returns to the form; only saving the cash entry writes a row.
  await expect(sheet.getByRole("button", { name: `Kategoria ${catName}` })).toBeVisible();
  expect(await cashRows(note)).toEqual([]);
  await sheet.getByRole("button", { name: "Zapisz" }).click();
  await expect(page).toHaveURL(/\/transakcje\?miesiac=/);
  await gotoHydrated(page, `/transakcje?miesiac=${MONTH}&q=${token}`);
  await expect(row(page, note)).toContainText("Gotówka");
  await expect(row(page, note)).toContainText("−48,50 zł");
  await expect(sums).toContainText("−48,50 zł");
  expect(await cashRows(note)).toMatchObject([{ amount_minor: "4850", direction: "DBIT", category_id: catId,
    transaction_date_resolved: `${MONTH}-12`, account_id: null, origin: "manual" }]);

  await longPress(row(page, note));
  await page.getByRole("button", { name: "Edytuj" }).click();
  sheet = page.locator("main");
  await sheet.getByText("Wpływ", { exact: true }).click();
  await expect(sheet.getByRole("radio", { name: "Wpływ" })).toBeChecked();
  await sheet.getByRole("textbox", { name: "Kwota" }).fill("12,30");
  await sheet.getByRole("textbox", { name: /Opis/ }).fill(changed);
  await sheet.getByRole("button", { name: "Zapisz" }).click();
  await expect(page).toHaveURL(/\/transakcje\?miesiac=/);
  await expect(row(page, changed)).toBeVisible();
  await expect(row(page, note)).toHaveCount(0);
  await expect(sums).toContainText("+12,30 zł");
  expect(await cashRows(changed)).toMatchObject([{ amount_minor: "1230", direction: "CRDT", category_id: catId }]);

  await longPress(row(page, changed));
  await page.getByRole("button", { name: "Edytuj" }).click();
  sheet = page.locator("main");
  await sheet.getByRole("button", { name: "Usuń", exact: true }).click();
  await expect(sheet.getByRole("group", { name: "Potwierdź usunięcie" })).toBeVisible();
  await sheet.getByRole("button", { name: "Nie, zostaw" }).click();
  await expect(sheet.getByRole("group", { name: "Potwierdź usunięcie" })).toHaveCount(0);
  expect(await cashRows(changed)).toHaveLength(1);
  await sheet.getByRole("button", { name: "Usuń", exact: true }).click();
  await sheet.getByRole("button", { name: "Tak, usuń" }).click();
  await expect(page).toHaveURL(/\/transakcje\?miesiac=/);
  await expect(row(page, changed)).toHaveCount(0);
  await expect(sums).toContainText("0,00 zł");
  expect(await cashRows(changed)).toEqual([]);
});

test("#82 §4.3/AC23/§4.6: no add in the list's header; at 390 pt the title and switcher share a row; the entry sits in RĘCZNIE above Aktualizacja salda; its fields in order, the amount focused", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoHydrated(page, `/transakcje?miesiac=${MONTH}`);
  await expect(page.getByRole("button", { name: "Dodaj transakcję gotówkową" })).toHaveCount(0);
  const title = await page.getByRole("heading", { name: "Transakcje" }).boundingBox();
  const switcher = await page.getByRole("group", { name: "Wybór miesiąca" }).boundingBox();
  expect(Math.abs(title!.y - switcher!.y)).toBeLessThan(8);
  await gotoHydrated(page, "/wiecej");
  const texts = await page.locator("main h2").allTextContents();
  expect(texts.indexOf("BANKI")).toBeLessThan(texts.indexOf("RĘCZNIE"));
  expect(texts.indexOf("RĘCZNIE")).toBeLessThan(texts.indexOf("PORZĄDEK"));
  const cashLink = page.getByRole("link", { name: /Transakcja gotówkowa wydatek lub wpływ poza bankiem/ });
  const balanceLink = page.getByRole("link", { name: /Aktualizacja salda/ });
  expect((await cashLink.boundingBox())!.y).toBeLessThan((await balanceLink.boundingBox())!.y);
  await cashLink.click();
  await expect(page).toHaveURL(/\/wiecej\/gotowka$/);
  await expect(page.getByRole("heading", { name: "Transakcja gotówkowa" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Kwota" })).toBeFocused();
  const y = async (locator: Locator) => (await locator.boundingBox())!.y;
  // Frame E2's order, the sheet's as built (/cto, #82 round 2): §4.6 lists the fields, not their layout.
  expect(await y(page.getByRole("radio", { name: "Wydatek" }))).toBeLessThan(await y(page.getByRole("textbox", { name: "Kwota" })));
  expect(await y(page.getByRole("textbox", { name: "Kwota" }))).toBeLessThan(await y(page.getByRole("button", { name: "Kategoria Wybierz kategorię" })));
  expect(await y(page.getByRole("button", { name: "Kategoria Wybierz kategorię" }))).toBeLessThan(await y(page.getByLabel("Data")));
  expect(await y(page.getByLabel("Data"))).toBeLessThan(await y(page.getByRole("textbox", { name: /Opis/ })));
  await page.getByRole("main").getByRole("link", { name: "Więcej" }).click();
  await expect(page).toHaveURL(/\/wiecej$/);
});

test("#82/§4.4: an edited date keeps the source list; on the details a cash entry has no bank lines, its comment opens in place with author and time, and the menu's Edytuj and Usuń use their own returns", async ({ page }) => {
  const token = crypto.randomUUID().slice(0, 8);
  const note = `Invented cash return ${token}`;
  const categoryId = await category(sql, `Invented return category ${token}`);
  const id = await cashRow(sql, note, { date: `${MONTH}-12`, categoryId });
  const source = `/transakcje?miesiac=${MONTH}&q=${token}`;
  await gotoHydrated(page, source);
  await longPress(row(page, note));
  await page.getByRole("button", { name: "Edytuj" }).click();
  await expect(page.getByRole("main").getByRole("link", { name: "Transakcje" })).toHaveAttribute("href", source);
  await page.getByLabel("Data").fill("2026-08-12");
  await page.getByRole("button", { name: "Zapisz" }).click();
  await expect(row(page, note)).toBeVisible();
  // AC36: the source filters survive, but the month follows the moved entry on screen.
  await expect.poll(() => new URL(page.url()).searchParams.get("miesiac")).toBe("2026-08");
  expect(new URL(page.url()).searchParams.get("q")).toBe(token); // §4.2: newer rows load above the opening month.

  // The details of a cash entry with a comment (formerly details.spec.ts §4.4).
  const commented = await cashRow(sql, `${note} commented`, { date: "2026-04-12", categoryId });
  await sql`insert into public.transaction_comments (transaction_id, body, updated_by, updated_at)
    values (${commented}, 'Pierwsza linia\nDruga linia', ${fixtures().member.id}, '2026-04-12T05:05:00Z')`;
  await gotoHydrated(page, `/transakcje/${commented}`);
  await expect(page.locator("[data-details-merchant-source]")).toHaveCount(0);
  await expect(page.locator("[data-bank-description]")).toHaveCount(0);
  await expect(page.locator("[data-comment-body]")).toHaveText("Pierwsza linia\nDruga linia");
  await expect(page.locator("[data-comment-author]")).toContainText("Ty · 12 kwi, 7:05");
  await page.locator("[data-comment-card]").click();
  await expect(page.locator("[data-comment-field]")).toHaveValue("Pierwsza linia\nDruga linia");
  await page.locator("[data-comment-cancel]").click();

  const details = `/transakcje/${id}?wroc=${encodeURIComponent(source)}`;
  await gotoHydrated(page, details);
  await page.getByRole("main").getByRole("button", { name: "Więcej" }).click();
  await page.getByRole("menuitem", { name: "Edytuj" }).click();
  await expect(page.getByRole("main").getByRole("link", { name: "Transakcja" })).toHaveAttribute("href", details);
  await page.getByRole("main").getByRole("link", { name: "Transakcja" }).click();
  await expect(page).toHaveURL(details);
  await page.getByRole("main").getByRole("button", { name: "Więcej" }).click();
  await page.getByRole("menuitem", { name: "Usuń" }).click();
  await expect(page.getByRole("group", { name: "Potwierdź usunięcie" })).toBeVisible();
  await page.getByRole("button", { name: "Tak, usuń" }).click();
  // AC36 also applies after deleting the newer matching row: the April comment row is on screen.
  await expect(row(page, `${note} commented`)).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("miesiac")).toBe("2026-04");
  expect(new URL(page.url()).searchParams.get("q")).toBe(token);
  expect(await sql`select id from public.transactions where id = ${id}`).toEqual([]);
});

test("G1/G2/G4 #143: create with optional comment, see its author/time in details, rename in place and cancel; bank details have no rename", async ({ page }) => {
  const token = crypto.randomUUID().slice(0, 8);
  const note = `Invented cash name ${token}`;
  const renamed = `Invented renamed ${token}`;
  const catName = `Invented comment category ${token}`;
  await category(sql, catName);
  await gotoHydrated(page, "/wiecej/gotowka");
  const description = page.getByRole("textbox", { name: /Opis/ });
  const comment = page.getByRole("textbox", { name: "Komentarz (opcjonalnie)", exact: true });
  await expect(comment).toBeVisible();
  expect((await comment.boundingBox())!.y).toBeGreaterThan((await description.boundingBox())!.y);
  await page.getByRole("textbox", { name: "Kwota" }).fill("12,34");
  await description.fill(note);
  await comment.fill("Invented form comment\nSecond line");
  await chooseCashCategory(page, catName);
  await page.getByRole("button", { name: "Zapisz", exact: true }).click();
  await expect(page).toHaveURL(/\/transakcje\?miesiac=/);
  await row(page, note).getByText(note, { exact: true }).click();
  await expect(page.locator("[data-comment-body]")).toHaveText("Invented form comment\nSecond line");
  await expect(page.locator("[data-comment-author]")).toContainText(/Ty · \d.*\d:\d{2}/);
  await page.locator("[data-cash-name]").click();
  const field = page.getByRole("textbox", { name: "Opis", exact: true });
  await expect(field).toBeFocused();
  await field.fill(" \t ");
  await expect(page.locator("[data-cash-name-save]")).toBeEnabled();
  await page.locator("[data-cash-name-save]").click();
  await expect(page.locator("[data-cash-name]")).toHaveText("Gotówka");
  await page.reload();
  await expect(page.locator("[data-cash-name]")).toHaveText("Gotówka");
  await page.locator("[data-cash-name]").click();
  await expect(field).toHaveValue("");
  await field.fill(renamed);
  await page.locator("[data-cash-name-save]").click();
  await expect(page.locator("[data-cash-name]")).toHaveText(renamed);
  await expect(page.locator("[data-cash-name]")).toBeFocused();
  await page.locator("[data-cash-name]").click();
  await field.fill("Invented cancelled");
  await page.locator("[data-cash-name-cancel]").click();
  await expect(page.locator("[data-cash-name]")).toHaveText(renamed);
  await page.reload();
  await expect(page.locator("[data-cash-name]")).toHaveText(renamed);
  await page.locator("[data-comment-card]").click();
  await expect(page.locator("[data-comment-field]")).toHaveValue("Invented form comment\nSecond line");
  await page.locator("[data-comment-cancel]").click();
  await gotoHydrated(page, `/transakcje/${fixtures().ids.transactions!}`);
  await expect(page.locator("[data-details-title]")).toBeVisible();
  await expect(page.locator("[data-cash-name]")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Opis", exact: true })).toHaveCount(0);
});


// CZĘŚCI AC66, AC67 (§4.7) and /pm-cpo's 2026-11-09 ruling for the cash form: the comment card's own counter, always shown
// (t-meta, right-aligned, ink-muted; warning-ink 600 over the limit; aria-hidden). 2000 after trimming saves; over 2000
// Zapisz is off and nothing is sent.
test("CZĘŚCI AC66/AC67: the cash form's Komentarz always shows n/2000 (ruled look); over 2000 Zapisz is off and nothing is sent", async ({ page }) => {
  const token = crypto.randomUUID().slice(0, 8);
  const catName = `Invented counter category ${token}`;
  await category(sql, catName);
  await gotoHydrated(page, "/wiecej/gotowka");
  const comment = page.getByRole("textbox", { name: "Komentarz (opcjonalnie)", exact: true });
  const counter = page.locator("main").getByText(/^\d+\/2000$/);
  // Always shown, before anything is typed.
  await expect(counter).toHaveCount(1);
  await expect(counter).toHaveText("0/2000");
  await expect(counter).toHaveAttribute("aria-hidden", "true");
  expect(await counter.evaluate((el) => getComputedStyle(el).textAlign)).toMatch(/right|end/);
  const rest = await counter.evaluate((el) => ({ color: getComputedStyle(el).color, weight: getComputedStyle(el).fontWeight }));
  // Below the field it counts.
  expect((await counter.boundingBox())!.y).toBeGreaterThan((await comment.boundingBox())!.y);

  // Over the limit: 2001 after trimming.
  const note = `Invented over ${token}`;
  await page.getByRole("textbox", { name: "Kwota" }).fill("12,34");
  await page.getByRole("textbox", { name: /Opis/ }).fill(note);
  await chooseCashCategory(page, catName);
  await comment.fill(` ${"x".repeat(2001)} `);
  await expect(counter).toHaveText("2001/2000");
  const over = await counter.evaluate((el) => ({ color: getComputedStyle(el).color, weight: getComputedStyle(el).fontWeight }));
  expect(over.color).toBe("rgb(106, 78, 18)");
  expect(over.color).not.toBe(rest.color);
  expect(over.weight).toBe("600");
  expect(rest.weight).not.toBe("600");
  let posts = 0;
  page.on("request", (request) => { if (request.method() === "POST" && request.headers()["next-action"]) posts++; });
  const save = page.getByRole("button", { name: "Zapisz", exact: true });
  // Nothing is sent, whatever the button looks like (a forced click reaches it even if it is off).
  await save.click({ force: true });
  await comment.press("Control+Enter").catch(() => undefined);
  await page.waitForTimeout(500);
  expect(posts).toBe(0);
  expect(await cashRows(note)).toEqual([]);
  await expect(page).toHaveURL(/\/wiecej\/gotowka$/);
  // AC67's own words: Zapisz shall be disabled.
  await expect(save).toBeDisabled();
});

test("CZĘŚCI AC66: the cash form saves a 2000-character comment (trimmed) and the details show it whole", async ({ page }) => {
  const token = crypto.randomUUID().slice(0, 8);
  const catName = `Invented max category ${token}`;
  await category(sql, catName);
  await gotoHydrated(page, "/wiecej/gotowka");
  const note = `Invented max ${token}`;
  await page.getByRole("textbox", { name: "Kwota" }).fill("3,21");
  await page.getByRole("textbox", { name: /Opis/ }).fill(note);
  const body = "ś".repeat(2000);
  await page.getByRole("textbox", { name: "Komentarz (opcjonalnie)", exact: true }).fill(`\n  ${body}  \n`);
  await expect(page.locator("main").getByText(/^\d+\/2000$/)).toHaveText("2000/2000");
  await chooseCashCategory(page, catName);
  const save = page.getByRole("button", { name: "Zapisz", exact: true });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page).toHaveURL(/\/transakcje\?miesiac=/);
  const [entry] = await cashRows(note);
  expect(entry).toBeDefined();
  expect((await sql<{ body: string }[]>`select body from public.transaction_comments where transaction_id = ${entry!.id}`)[0]?.body).toBe(body);
});

test("G2 #143 partial-save outcome: the member sees the warning and cannot submit a duplicate", async ({ page }) => {
  const catName = `Invented warning category ${crypto.randomUUID().slice(0, 8)}`;
  await category(sql, catName);
  await gotoHydrated(page, "/wiecej/gotowka");
  await page.getByRole("textbox", { name: "Kwota" }).fill("12,34");
  await page.getByRole("textbox", { name: /Opis/ }).fill("Invented partial-save UI");
  await page.getByRole("textbox", { name: "Komentarz (opcjonalnie)", exact: true }).fill("Invented retained comment");
  await chooseCashCategory(page, catName);
  let posts = 0;
  let replaced = 0;
  // The real partial-save server outcome is proved in Vitest. Here only the browser's rendering
  // and duplicate-submit guard are under test: inject that outcome at the action response boundary.
  await page.route("**/*", async route => {
    if (route.request().method() !== "POST" || !route.request().headers()["next-action"]) return route.continue();
    posts++;
    const response = await route.fetch();
    const body = (await response.text()).split("\n").map(line => {
      const match = /^([0-9a-f]+:)(.*)$/.exec(line);
      if (!match) return line;
      let value: unknown;
      try {
        value = JSON.parse(match[2]!, (_key, item) => {
          if (item?.ok === true && item.patch?.transactionId) {
            replaced++;
            return { ok: false, savedWithoutComment: true, patch: item.patch, fields: {},
              error: "Zapisano bez komentarza — dodaj go w szczegółach transakcji" };
          }
          return item;
        });
      } catch { return line; }
      return match[1] + JSON.stringify(value);
    }).join("\n");
    await route.fulfill({ response, body });
  });
  const save = page.getByRole("button", { name: "Zapisz", exact: true });
  await save.click();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Zapisano bez komentarza — dodaj go w szczegółach transakcji");
  expect(replaced).toBe(1);
  await expect(page).toHaveURL(/\/wiecej\/gotowka$/);
  await expect(save).toBeDisabled();
  await expect(page.getByRole("textbox", { name: "Komentarz (opcjonalnie)", exact: true })).toHaveValue("Invented retained comment");
  await page.getByRole("textbox", { name: "Kwota" }).press("Enter");
  await expect(save).toBeDisabled();
  expect(posts).toBe(1);
});
