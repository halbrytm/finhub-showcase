/**
 * Transakcje (#102): the filter sheets and search, infinite scroll, the view toggle, the row gestures,
 * selection and bulk categorising, and the cards #50–#52 fixes. Totals, nets, the by-category view's
 * order and every pick's database rules are Vitest (tests/transakcje-*, tests/categorise, tests/month).
 *
 * Package 3 replaces chips, totals and toggle. Their tests now assert search/month figures and
 * address-based filters; the filters screen itself is task 6.
 */
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import {
  API_URL, STATE_PATHS, bankRow, cashRow, category, categoryOf, categoryScreen, choose, connect, contextAs,
  fixtures, gotoHydrated, longPress, newSince, ownTransferCategory, reloadHydrated, resetHousehold, row, scrollAsMember,
  setClosed, swipe, previousMonth,
  warsawToday,
} from "./_support";
import { czRpc, czSeed } from "./_support/czesci";

const sql = connect();
const PAGE_DATE = "2026-04-17";
const pageIds: string[] = [];
let secondAccount = "";
test.use({ storageState: STATE_PATHS.member });
test.afterAll(async () => { await sql.end(); });

test.beforeAll(async () => {
  await resetHousehold();
  const f = fixtures();
  const [cardBank] = await sql<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status)
    values ('Invented Card Bank', ${`invented-card-bank-${f.marker}`}, '2030-01-01T00:00:00Z', 'active') returning id`;
  const [other] = await sql<{ id: string }[]>`insert into public.accounts
    (connection_id, eb_account_uid, name, kind, currency)
    values (${cardBank!.id}, ${`${f.marker}-second`}, 'Invented card', 'card', 'PLN') returning id`;
  secondAccount = other!.id;
  const shopping = await category(sql, "Invented shopping");
  const salary = await category(sql, "Invented salary");
  const own = await category(sql, "Invented own transfer", { own: true });

  async function add(label: string, date: string, amount: number, direction: "DBIT" | "CRDT", options: {
    category?: string | null; account?: string; merchant?: string | null; description?: string | null;
    excluded?: boolean; booking?: string;
  } = {}) {
    const [created] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status,
       amount_minor, currency, direction, description_raw, merchant_display, category_id,
       raw_payload_id, excluded_from_totals)
      values (${options.account ?? f.ids.accounts!}, ${label}, ${options.booking ?? date}, ${date},
              'BOOK', ${amount}, 'PLN', ${direction}, ${options.description ?? null},
              ${options.merchant ?? label}, ${options.category ?? null}, ${f.ids.raw_payloads!},
              ${options.excluded ?? false}) returning id`;
    return created!.id;
  }
  await add("OUTSIDE-PREVIOUS", "2026-04-30", 1, "DBIT", { category: shopping });
  await add("OUTSIDE-NEXT", "2026-06-01", 1, "DBIT", { category: shopping });
  await add("FIRST-DAY", "2026-05-01", 10000, "DBIT", { category: shopping, merchant: "Łódź market", booking: "2026-04-30" });
  await add("LAST-DAY", "2026-05-31", 3000, "CRDT", { category: shopping, account: secondAccount, booking: "2026-06-01" });
  await add("DESCRIPTION-ONLY", "2026-05-25", 20000, "CRDT", { category: salary, merchant: "Plain merchant", description: "ŁÓDŹ salary" });
  await add("UNCATEGORISED", "2026-05-24", 2500, "DBIT", { description: "Invented uncategorised" });
  await add("IGNORED-UNCATEGORISED", "2026-05-23", 70000, "DBIT", { excluded: true });
  await add("OWN-TRANSFER", "2026-05-20", 50000, "DBIT", { category: own });
  await add("ZERO-DEBIT", "2026-05-21", 500, "DBIT", { category: shopping });
  await add("ZERO-CREDIT", "2026-05-21", 500, "CRDT", { category: shopping });
  for (let n = 0; n < 113; n++) {
    pageIds.push(await add(`PAGE-${String(n).padStart(3, "0")}`, PAGE_DATE, 1, "DBIT", { category: shopping }));
  }
});

test("AC8–AC14: bounded month, resolved dates, search, filters, uncategorised count and nets", async ({ page }) => {
  await gotoHydrated(page, "/transakcje?zakres=miesiac&miesiac=2026-05");
  await expect(page.getByRole("group", { name: "Wybór miesiąca" })).toContainText("Maj 2026");
  await expect(page.locator("main li")).toHaveCount(8);
  await expect(page.getByText("OUTSIDE-PREVIOUS")).toHaveCount(0);
  await expect(page.getByText("OUTSIDE-NEXT")).toHaveCount(0);
  await expect(page.locator("[data-filter-count]")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Sumy" })).toHaveCount(0); // AC8: totals removed; nets remain Vitest.
  await expect(page.getByRole("region", { name: /20 MAJ/ })).toContainText("poza wydatkami");
  await expect(page.getByRole("region", { name: /21 MAJ/ })).toContainText("0,00 zł");

  await page.getByRole("searchbox", { name: "Szukaj w całej historii" }).fill("lodz");
  await expect(page.getByText("Plain merchant")).toBeVisible(); // description-only hit
  await expect(page.getByText("Łódź market")).toBeVisible();
  await expect(page.locator("main > p").filter({ hasText: /transakcj/ })).toContainText("+100,00 zł");
  await expect(page.locator("[data-filter-count]")).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Szukaj w całej historii" }).fill("ŁÓDŹ");
  await expect(page.getByText("Łódź market")).toBeVisible();
  await expect(page.getByText("Plain merchant")).toBeVisible();

  await gotoHydrated(page, "/transakcje?zakres=miesiac&miesiac=2026-05&bez=1");
  await expect(page.locator("main li")).toHaveCount(1);
  await expect(page.getByText("UNCATEGORISED", { exact: true })).toBeVisible();
  await expect(page.locator("[data-filter-button=top]")).toHaveAttribute("aria-label", "Filtry, aktywne: 1");
  await gotoHydrated(page, "/transakcje?zakres=miesiac&miesiac=2026-05&wlasne=1");
  await expect(page.getByText("OWN-TRANSFER")).toBeVisible();
  await expect(page.getByText("IGNORED-UNCATEGORISED")).toBeVisible();
  await expect(page.locator("main li")).toHaveCount(2);
  await expect(page.locator("[data-filter-button=top]")).toHaveAttribute("aria-label", "Filtry, aktywne: 1");

  await gotoHydrated(page, "/transakcje?zakres=miesiac&miesiac=2026-05");
  await gotoHydrated(page, `/transakcje?zakres=miesiac&miesiac=2026-05&konto=${secondAccount}`);
  await expect(page.locator("main li")).toHaveCount(1);
  await expect(page.getByText("LAST-DAY", { exact: true })).toBeVisible();
  await gotoHydrated(page, "/transakcje?zakres=miesiac&miesiac=2026-05");
  const [salary] = await sql<{ id: string }[]>`select id from public.categories where name = 'Invented salary'`;
  const salaryId = salary!.id;
  await gotoHydrated(page, `/transakcje?zakres=miesiac&miesiac=2026-05&kategoria=${salaryId}`);
  await expect(page.locator("main li")).toHaveCount(1);
  await expect(page.getByText("Plain merchant", { exact: true })).toBeVisible();

  await gotoHydrated(page, "/transakcje?zakres=miesiac&miesiac=2026-01");
  await expect(page.getByText("Brak transakcji w tym miesiącu")).toBeVisible();
  await gotoHydrated(page, "/transakcje?zakres=miesiac&miesiac=2026-05&q=%25_%27");
  await expect(page.getByText("Nic nie pasuje")).toBeVisible();

  await gotoHydrated(page, "/transakcje?zakres=miesiac&miesiac=2026-01");
  await expect(page.getByRole("button", { name: "Poprzedni miesiąc" })).toBeDisabled();
  await gotoHydrated(page, "/transakcje?zakres=miesiac&miesiac=2099-01");
  await expect(page.getByRole("button", { name: "Następny miesiąc" })).toBeDisabled();
});

test("AC17: three keyset pages, ties at both boundaries, and an insert above the cursor", async ({ page }) => {
  await gotoHydrated(page, "/transakcje?miesiac=2026-04&q=PAGE-");
  await expect(page.locator("main li")).toHaveCount(50);
  await expect(page.locator("[data-month-header=\"2026-04\"]")).toContainText("−1,13 zł");
  await expect(page.locator("main > p").filter({ hasText: /transakcj/ })).toContainText("−1,13 zł");
  const first = await page.locator("main li").allTextContents();
  const ordered = [...pageIds].sort().reverse();
  // The first 50 tied-date UUIDs define the exact boundary, not the insertion order.
  const cursor = `${PAGE_DATE}_${ordered[49]}`;
  const f = fixtures();
  const service = createClient(API_URL, f.serviceKey, { auth: { persistSession: false } });
  const insert = await service.from("transactions").insert({
    account_id: f.ids.accounts, entry_reference: `${f.marker}-mid-scroll`,
    booking_date: "2026-04-18", transaction_date_resolved: "2026-04-18", status: "BOOK",
    amount_minor: 1, currency: "PLN", direction: "DBIT", merchant_display: "PAGE-INSERTED-ABOVE",
    category_id: null, raw_payload_id: f.ids.raw_payloads,
  });
  expect(insert.error).toBeNull();
  const response = await page.request.get(`/transakcje/wiersze?miesiac=2026-04&q=PAGE-&po=${encodeURIComponent(cursor)}`);
  expect(response.status()).toBe(200);
  const second = await response.json() as { rows: { id: string }[]; next: string };
  expect(second.rows.map(r => r.id)).toEqual(ordered.slice(50, 100));
  const thirdResponse = await page.request.get(`/transakcje/wiersze?miesiac=2026-04&q=PAGE-&po=${encodeURIComponent(second.next)}`);
  expect(thirdResponse.status()).toBe(200);
  const third = await thirdResponse.json() as { rows: { id: string }[]; next: string | null };
  expect(third.rows.map(r => r.id)).toEqual(ordered.slice(100));
  expect(third.next).toBeNull();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(page.locator("main li")).toHaveCount(100);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(page.locator("main li")).toHaveCount(113);
  const all = await page.locator("main li").allTextContents();
  expect(new Set(all).size).toBe(113);
  expect(all.slice(0, 50)).toEqual(first);
  await expect(page.getByText("PAGE-INSERTED-ABOVE")).toHaveCount(0);
  await reloadHydrated(page);
  await expect(page.getByText("PAGE-INSERTED-ABOVE")).toBeVisible();
});

test("AC9/AC13: both views list the same filtered rows and address-based sorting preserves the URL state", async ({ page }) => {
  await gotoHydrated(page, "/transakcje?miesiac=2026-05&q=%C5%82%C3%B3d%C5%BA&widok=kategorie");
  await expect(page.locator("main li")).toHaveCount(2);
  const categoryRows = (await page.locator("main li").allTextContents()).sort();
  const categoryTotals = (await page.locator("main > p").filter({ hasText: /transakcj/ }).textContent())!.split(" · ").at(-1);
  const chronological = new URL(page.url()); chronological.searchParams.delete("widok"); chronological.searchParams.delete("sort");
  await gotoHydrated(page, chronological.pathname + chronological.search);
  await expect(page).toHaveURL(/miesiac=2026-05/);
  await expect(page).toHaveURL(/q=%C5%82%C3%B3d%C5%BA/);
  await expect(page).not.toHaveURL(/(widok|sort)=kategorie/);
  await expect(page.locator("main li")).toHaveCount(2);
  expect((await page.locator("main li").allTextContents()).sort()).toEqual(categoryRows);
  expect((await page.locator("main > p").filter({ hasText: /transakcj/ }).textContent())!.split(" · ").at(-1)).toBe(categoryTotals);
  const grouped = new URL(page.url()); grouped.searchParams.set("sort", "kategorie");
  await gotoHydrated(page, grouped.pathname + grouped.search);
  // #105: address-based sorting writes `sort=kategorie`; an old `widok=kategorie` link still opens the view (AC19).
  await expect(page).toHaveURL(/sort=kategorie/);
  await expect(page).toHaveURL(/miesiac=2026-05/);
  await expect(page).toHaveURL(/q=%C5%82%C3%B3d%C5%BA/);
  const ownAddress = new URL(page.url()); ownAddress.searchParams.set("wlasne", "1");
  await gotoHydrated(page, ownAddress.pathname + ownAddress.search);
  await expect(page).toHaveURL(/wlasne=1/);
  ownAddress.searchParams.delete("sort");
  await gotoHydrated(page, ownAddress.pathname + ownAddress.search);
  await expect(page).toHaveURL(/wlasne=1/);
  await expect(page).toHaveURL(/miesiac=2026-05/);
  await expect(page).toHaveURL(/q=%C5%82%C3%B3d%C5%BA/);
});

// ---- Gestures (formerly gestures.spec.ts): dispatched touch PointerEvents -----------------------

const GESTURE_MONTH = previousMonth(warsawToday().slice(0, 7));
const comment = (page: Page) => page.getByRole("dialog", { name: "Komentarz" });
const picker = (page: Page) => page.getByRole("dialog", { name: "Kategoria" });

test("gestures AC15/AC16: HM4 right marks a new row seen, left opens that row's empty comment, on a bank, a pending hold and a cash row", async ({ page }) => {
  const prefix = "invented-gesture-swipes";
  await newSince(sql, fixtures().member.id);
  await bankRow(sql, `${prefix}-alpha`, { date: `${GESTURE_MONTH}-12` });
  await bankRow(sql, `${prefix}-beta`, { date: `${GESTURE_MONTH}-12` });
  await bankRow(sql, `${prefix}-hold`, { date: `${GESTURE_MONTH}-12`, status: "HOLD" });
  await cashRow(sql, `${prefix}-cash`, { date: `${GESTURE_MONTH}-12` });
  await gotoHydrated(page, `/transakcje?miesiac=${GESTURE_MONTH}&q=${prefix}`);
  await swipe(row(page, `${prefix}-alpha`), 150, 230);
  await expect(row(page, `${prefix}-alpha`)).not.toHaveAttribute("data-new", "true");
  await expect(page.getByRole("status")).toContainText("Oznaczono jako widziane.");
  await expect(picker(page)).toHaveCount(0);
  for (const label of [`${prefix}-alpha`, `${prefix}-hold`, `${prefix}-cash`]) {
    await swipe(row(page, label), 260, 160);
    await expect(comment(page)).toContainText(label);
    await expect(comment(page).locator("textarea")).toHaveValue("");
    await comment(page).getByRole("button", { name: "Zamknij" }).click();
    // Standard wave B (B1 ruling: the comment drawer animates with the Sheet's values, AC11): it leaves only after its
    // exit and is modal until then, so a finger cannot reach the next row before it is gone; the dispatched swipe waits too.
    await expect(comment(page)).toHaveCount(0);
  }
  // A swipe right straight after a swipe left chooses the row it is on.
  await swipe(row(page, `${prefix}-beta`), 150, 230);
  await expect(row(page, `${prefix}-beta`)).not.toHaveAttribute("data-new", "true");
  await expect(page.getByRole("status")).toContainText("Oznaczono jako widziane.");
  await expect(picker(page)).toHaveCount(0);
});

// #180 S3: the drawer sends the version it opened. What only a browser shows: the Polish refusal, the
// typed text kept, and that following the message (close, open again) gets the member out of it.
test("comment drawer #180 S3: the other member saves while the drawer is open; Zapisz is refused in Polish, the typed text stays, and closing and opening again shows their text", async ({ page }) => {
  const label = `invented-180-drawer-${crypto.randomUUID().slice(0, 8)}`;
  const id = await bankRow(sql, label, { date: `${GESTURE_MONTH}-14` });
  await sql`insert into public.transaction_comments (transaction_id, body, updated_by) values (${id}, 'Invented seen text', ${fixtures().member.id})`;
  await gotoHydrated(page, `/transakcje?miesiac=${GESTURE_MONTH}&q=${label}`);
  await swipe(row(page, label), 260, 160);
  const field = comment(page).locator("textarea");
  await expect(field).toHaveValue("Invented seen text");
  // The other member's save: the guard trigger stamps a new updated_at.
  await sql`update public.transaction_comments set body = 'Invented other member text', updated_by = ${fixtures().homeMember.id} where transaction_id = ${id}`;
  await field.fill("Invented my typed text");
  await comment(page).getByRole("button", { name: "Zapisz", exact: true }).click();
  await expect(comment(page).getByRole("alert")).toHaveText("Ktoś zmienił ten komentarz — zamknij i otwórz ponownie");
  await expect(comment(page)).toBeVisible();
  await expect(field).toHaveValue("Invented my typed text");
  expect((await sql<{ body: string }[]>`select body from public.transaction_comments where transaction_id = ${id}`)[0]?.body).toBe("Invented other member text");
  // What the message tells the member to do.
  await comment(page).getByRole("button", { name: "Zamknij" }).click();
  await expect(comment(page)).toHaveCount(0);
  await swipe(row(page, label), 260, 160);
  await expect.soft(comment(page).locator("textarea")).toHaveValue("Invented other member text");
  await comment(page).locator("textarea").fill("Invented after reopening");
  await comment(page).getByRole("button", { name: "Zapisz", exact: true }).click();
  await expect(comment(page)).toHaveCount(0);
  await expect(row(page, label)).toContainText("Invented after reopening");
  expect((await sql<{ body: string }[]>`select body from public.transaction_comments where transaction_id = ${id}`)[0]?.body).toBe("Invented after reopening");
});

// CZĘŚCI AC66/AC67 (§4.7): the list's drawer is a whole-comment writer: n/2000, 2000 after trimming saves, over 2000 Zapisz
// is off and nothing is sent.
test("comment drawer CZĘŚCI AC66/AC67: the counter reads n/2000; over 2000 Zapisz is off and nothing is sent; 2000 with whitespace around saves trimmed", async ({ page }) => {
  const label = `invented-2000-drawer-${crypto.randomUUID().slice(0, 8)}`;
  const id = await bankRow(sql, label, { date: `${GESTURE_MONTH}-15` });
  const stored = async () => (await sql<{ body: string }[]>`select body from public.transaction_comments where transaction_id = ${id}`)[0]?.body ?? null;
  await gotoHydrated(page, `/transakcje?miesiac=${GESTURE_MONTH}&q=${label}`);
  await swipe(row(page, label), 260, 160);
  const field = comment(page).locator("textarea");
  const counter = comment(page).getByText(/^\d+\/2000$/);
  await expect(counter).toHaveText("0/2000");
  await field.fill("x".repeat(2001));
  await expect(counter).toHaveText("2001/2000");
  // The too-long message grows the sheet; wait for it to settle before pressing anything.
  await expect(comment(page).getByRole("alert")).toHaveText("Komentarz może mieć najwyżej 2000 znaków");
  await page.waitForTimeout(400);
  let posts = 0;
  page.on("request", (request) => { if (request.method() === "POST" && request.headers()["next-action"]) posts++; });
  const save = comment(page).getByRole("button", { name: "Zapisz", exact: true });
  await save.click({ force: true });
  await page.waitForTimeout(500);
  expect(posts).toBe(0);
  expect(await stored()).toBeNull();
  await expect(comment(page)).toBeVisible();
  // AC67's own words: Zapisz shall be disabled. Soft, so the 2000 half below still runs.
  await expect.soft(save).toBeDisabled();
  const body = "ę".repeat(2000);
  await field.fill(` \n${body}\n `);
  await expect(counter).toHaveText("2000/2000");
  await expect(save).toBeEnabled();
  await save.click();
  await expect(comment(page)).toHaveCount(0);
  expect(await stored()).toBe(body);
});

test("gestures AC15/AC16/edge: short and edge right swipes open nothing; in a closed month a right swipe marks seen (HM4) and a left opens the comment", async ({ page }) => {
  const label = "invented-gesture-bounds";
  await newSince(sql, fixtures().member.id);
  await bankRow(sql, label, { date: `${GESTURE_MONTH}-12` });
  await gotoHydrated(page, `/transakcje?miesiac=${GESTURE_MONTH}&q=${label}`);
  await swipe(row(page, label), 150, 210); // 60 px, below the 72 px commit threshold.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await swipe(row(page, label), 10, 110); // starts inside the 24 px iOS back-gesture reserve.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await setClosed(sql, GESTURE_MONTH, true);
  try {
    await reloadHydrated(page);
    await swipe(row(page, label), 150, 250);
    await expect(page.getByRole("status")).toContainText("Oznaczono jako widziane.");
    await expect(row(page, label)).not.toHaveAttribute("data-new", "true");
    await expect(categoryScreen(page)).toHaveCount(0);
    // Soft close still permits the badge path to the category drawer.
    await row(page, label).getByRole("button", { name: "Bez kategorii" }).click();
    await expect(categoryScreen(page)).toBeVisible();
    await expect(page.getByText(/kategorii nie zmienisz/)).toHaveCount(0);
    await reloadHydrated(page);
    await swipe(row(page, label), 260, 150);
    await expect(comment(page).locator("textarea")).toHaveValue("");
  } finally { await setClosed(sql, GESTURE_MONTH, false); }
});

test("gestures regression: badge tap, long-press selection and vertical drag remain distinct from swipes", async ({ page }) => {
  const label = "invented-gesture-regression";
  await bankRow(sql, label, { date: `${GESTURE_MONTH}-12` });
  await gotoHydrated(page, `/transakcje?miesiac=${GESTURE_MONTH}&q=${label}`);
  const target = row(page, label);
  await swipe(target, 150, 190, 300, 390); // vertical dominates; must not open a drawer.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await target.getByRole("button", { name: "Bez kategorii" }).click();
  await expect(picker(page)).toBeVisible();
  await picker(page).getByRole("button", { name: "Transakcje" }).click();
  await longPress(target);
  await swipe(target, 260, 150);
  await swipe(target, 150, 250);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

// ---- Selection and bulk (formerly bulk.spec.ts) --------------------------------------------------

const BULK_MONTH = "2026-07";
async function bulkState(ids: string[], key: string) {
  const rows = await sql<{ id: string; category_id: string | null; category_source: string | null }[]>`
    select id, category_id, category_source from public.transactions where id in ${sql(ids)} order by id`;
  const pairs = await sql<{ title_key: string | null; category_id: string; origin: string }[]>`
    select title_key, category_id, origin from public.merchant_categories where merchant_key = ${key} order by title_key nulls first`;
  const [setting] = await sql`select is_mixed from public.merchant_settings where merchant_key = ${key}`;
  return { rows, pairs, setting };
}
const sortById = <T extends { id: string }>(rows: T[]) => rows.sort((x, y) => x.id.localeCompare(y.id));

test("bulk AC27/AC21/AC26/AC28: long-press selection, overwrite warning, no memory by default, selected rows only, own-transfer mark, one Cofnij each", async ({ page }) => {
  const token = crypto.randomUUID().slice(0, 8);
  const [labelA, labelB, labelC] = ["A", "B", "C"].map((x) => `Invented bulk ${x} ${token}`) as [string, string, string];
  const key = `INVENTED BULK ${token}`;
  const oldName = `Invented old ${token}`;
  const newName = `Invented new ${token}`;
  const old = await category(sql, oldName);
  const chosen = await category(sql, newName);
  const own = await ownTransferCategory(sql);
  // Multiple flagged categories make the named category, not an arbitrary flagged one, decisive.
  await category(sql, `Invented flagged ${token}`, { own: true });
  const date = `${BULK_MONTH}-12`;
  const common = { date, merchantKey: key, merchantSource: "description" as const, description: "Invented purchase" };
  const a = await bankRow(sql, labelA, common);
  const b = await bankRow(sql, labelB, { ...common, description: "Invented second", categoryId: old, categorySource: "merchant" });
  const c = await bankRow(sql, labelC, common);
  await gotoHydrated(page, `/transakcje?miesiac=${BULK_MONTH}&q=${token}`);
  await row(page, labelA).getByRole("button", { name: "Bez kategorii" }).click();
  await expect(categoryScreen(page)).toBeVisible();
  await categoryScreen(page).getByRole("button", { name: "Transakcje" }).click();
  await longPress(row(page, labelA));
  await expect(page.getByText("Zaznaczono 1")).toBeVisible();
  await row(page, labelB).click();
  await expect(page.getByText("Zaznaczono 2")).toBeVisible();
  await page.getByRole("button", { name: /^Przypisz ·/ }).click();
  let drawer = page.getByRole("dialog", { name: "Kategoria zaznaczonych" });
  await expect(drawer.getByRole("heading", { name: "2 transakcje" })).toBeVisible();
  await expect(drawer.getByText("Pokaż zaznaczone")).toBeVisible();
  await expect(page.locator("[data-selection-bar]")).toBeHidden();
  await drawer.getByRole("button", { name: "Transakcje" }).click();
  await expect(page.getByText("Zaznaczono 2")).toBeVisible();
  await expect(row(page, labelA).getByRole("checkbox")).toBeChecked();
  await expect(row(page, labelB).getByRole("checkbox")).toBeChecked();
  await page.getByRole("button", { name: /^Przypisz ·/ }).click();
  drawer = page.getByRole("dialog", { name: "Kategoria zaznaczonych" });
  await expect(drawer).toContainText("1 z 2 ma już kategorię — zostaną nadpisane wybraną.");
  await expect(drawer.getByRole("switch", { name: /Zapamiętaj/ })).toHaveAttribute("aria-checked", "false");
  await expect(drawer).toContainText("Wyłączone: zmienia tylko te 2 transakcje.");
  await choose(drawer, newName);
  await expect(page.getByRole("button", { name: "Cofnij" })).toBeVisible();
  let got = await bulkState([a, b, c], key);
  expect(got.rows).toEqual(sortById([
    { id: a, category_id: chosen, category_source: "manual" },
    { id: b, category_id: chosen, category_source: "manual" },
    { id: c, category_id: null, category_source: null },
  ]));
  expect(got.pairs).toEqual([]);
  await page.getByRole("button", { name: "Cofnij" }).click();
  await expect(row(page, labelA).getByRole("button", { name: "Bez kategorii" })).toBeVisible();
  await expect(row(page, labelB).getByRole("button", { name: oldName })).toBeVisible();
  expect((await bulkState([a, b, c], key)).rows).toEqual(sortById([
    { id: a, category_id: null, category_source: null },
    { id: b, category_id: old, category_source: "merchant" },
    { id: c, category_id: null, category_source: null },
  ]));

  // AC28: own transfer changes every selected row, writes neither pairs nor a mixed flag, one Cofnij.
  await longPress(row(page, labelA));
  await row(page, labelB).click();
  await page.getByRole("button", { name: "Oznacz jako przelew własny" }).click();
  await expect(page.getByRole("button", { name: "Cofnij" })).toBeVisible();
  got = await bulkState([a, b, c], key);
  expect(got.rows).toEqual(sortById([
    { id: a, category_id: own, category_source: "manual" },
    { id: b, category_id: own, category_source: "manual" },
    { id: c, category_id: null, category_source: null },
  ]));
  expect(got.pairs).toEqual([]);
  expect(got.setting).toBeUndefined();
  await page.getByRole("button", { name: "Cofnij" }).click();
  await expect(row(page, labelA).getByRole("button", { name: "Bez kategorii" })).toBeVisible();
  await expect(row(page, labelB).getByRole("button", { name: oldName })).toBeVisible();
  expect((await bulkState([a, b, c], key)).rows).toEqual(sortById([
    { id: a, category_id: null, category_source: null },
    { id: b, category_id: old, category_source: "merchant" },
    { id: c, category_id: null, category_source: null },
  ]));
});

test("selection: all matches reach beyond page one under a search, and a changed address ends the selection", async ({ page }) => {
  const token = `InventedPaged${crypto.randomUUID().slice(0, 8)}`;
  const f = fixtures();
  await sql`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date_resolved, status,
     amount_minor, currency, direction, raw_payload_id, merchant_display, description_raw)
    select ${f.ids.accounts!}, ${`${f.marker}-${token}-`} || n::text, '2026-07-12',
      '2026-07-12', 'BOOK', 1234, 'PLN', 'DBIT', ${f.ids.raw_payloads!},
      ${token} || n::text, 'Invented page test' from generate_series(1, 55) as n`;
  const first = () => page.locator("main li").filter({ hasText: token }).first();
  await gotoHydrated(page, `/transakcje?miesiac=${BULK_MONTH}&q=${token}`);
  await longPress(first());
  await page.getByRole("button", { name: "Zaznacz wszystkie" }).click();
  await expect(page.getByText("Zaznaczono 55")).toBeVisible();
  await gotoHydrated(page, `/transakcje?miesiac=${BULK_MONTH}&q=${token}&bez=1`);
  await expect(page.getByText(/Zaznaczono/)).toHaveCount(0);
  await longPress(first());
  await gotoHydrated(page, `/transakcje?miesiac=2026-06&q=${token}`);
  await expect(page.getByText(/Zaznaczono/)).toHaveCount(0);
  await gotoHydrated(page, `/transakcje?miesiac=${BULK_MONTH}&q=${token}`);
  await longPress(first());
  await gotoHydrated(page, `/transakcje?miesiac=${BULK_MONTH}&q=not-${token}`);
  await expect(page.getByText(/Zaznaczono/)).toHaveCount(0);
});

// ---- Cards #50–#52 (formerly fix-app-50-51-52.spec.ts) -----------------------------------------

async function pick(page: Page, label: string, current: string, chosen: string) {
  await row(page, label).getByRole("button", { name: current, exact: true }).click();
  await expect(categoryScreen(page)).toBeVisible();
  await choose(categoryScreen(page), chosen);
  await expect(row(page, label).getByRole("button", { name: chosen, exact: true })).toBeVisible();
}

test("#50: an own-transfer pick and back update a page-2 day net without losing pages or scroll; another member's edit follows on render", async ({ page }) => {
  const marker = `invented-fix-50-${crypto.randomUUID().slice(0, 8)}`;
  const normal = `${marker}-normal`;
  const own = "Przelew własny";
  const normalId = await category(sql, normal);
  const ownId = await ownTransferCategory(sql);
  for (let i = 0; i < 55; i++) await bankRow(sql, `${marker}-newer-${i}`, { date: "2026-07-20" });
  const label = `${marker}-page-two`;
  const id = await bankRow(sql, label, { date: "2026-07-10", categoryId: normalId });
  await gotoHydrated(page, `/transakcje?miesiac=2026-07&q=${marker}`);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(row(page, label)).toBeVisible();
  const section = page.locator("[data-month-header=\"2026-07\"]");
  await expect(section).toContainText("−691,04 zł");
  await row(page, label).scrollIntoViewIfNeeded();
  const scrollBefore = await page.evaluate(() => window.scrollY);
  const height = () => page.evaluate(() => document.documentElement.scrollHeight);
  const heightBefore = await height();
  await row(page, label).getByRole("button", { name: normal }).click();
  await choose(categoryScreen(page), own);
  await expect(section).toContainText("−678,70 zł");
  await expect(row(page, `${marker}-newer-54`)).toHaveCount(1);
  // "The scroll position stays" means the list is not remounted or sent to the top. At the bottom of the
  // page the browser may clamp scrollY by exactly the amount the page got shorter; allow that only.
  const shrink = Math.max(0, heightBefore - await height());
  const scrollAfter = await page.evaluate(() => window.scrollY);
  expect(scrollAfter).toBeGreaterThan(0);
  expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThanOrEqual(shrink + 2);
  await pick(page, label, own, normal);
  await expect(section).toContainText("−691,04 zł");
  expect(await categoryOf(sql, id)).toBe(normalId);
  await sql`update public.transactions set category_id = ${ownId}, category_source = 'manual' where id = ${id}`;
  await reloadHydrated(page);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(row(page, label)).toBeVisible();
  await expect(page.locator("[data-month-header=\"2026-07\"]")).toContainText("−678,70 zł");
});

test("#51: Transakcje and Home show the other member's later category; an immediate Cofnij restores screen and database", async ({ page, browser }) => {
  const marker = `invented-fix-51-${crypto.randomUUID().slice(0, 8)}`;
  const today = warsawToday();
  const a = `${marker}-A`;
  const b = `${marker}-B`;
  await category(sql, a);
  const bId = await category(sql, b);
  const transLabel = `${marker}-trans`;
  const homeLabel = `${marker}-home`;
  const transTrigger = `${marker}-trans-trigger`;
  const homeTrigger = `${marker}-home-trigger`;
  const transId = await bankRow(sql, transLabel, { date: "2026-07-12" });
  const homeId = await bankRow(sql, homeLabel, { date: today });
  await bankRow(sql, transTrigger, { date: "2026-07-12" });
  await bankRow(sql, homeTrigger, { date: today });
  const otherContext = await contextAs(browser, "homeMember");
  try {
    const other = await otherContext.newPage();
    await gotoHydrated(page, `/transakcje?miesiac=2026-07&q=${marker}`);
    await gotoHydrated(other, `/transakcje?miesiac=2026-07&q=${marker}`);
    await pick(page, transLabel, "Bez kategorii", a);
    await pick(other, transLabel, "Bez kategorii", b);
    expect(await categoryOf(sql, transId)).toBe(bId);
    await pick(page, transTrigger, "Bez kategorii", a); // refresh without remounting the list
    await expect(row(page, transLabel).getByRole("button", { name: b })).toBeVisible();

    await gotoHydrated(page, "/");
    await gotoHydrated(other, "/");
    await pick(page, homeLabel, "Bez kategorii", a);
    await pick(other, homeLabel, "Bez kategorii", b);
    expect(await categoryOf(sql, homeId)).toBe(bId);
    await pick(page, homeTrigger, "Bez kategorii", a); // refresh with the same Home provider
    await expect(row(page, homeLabel).getByRole("button", { name: b })).toBeVisible();

    await pick(page, homeLabel, b, a);
    await page.getByRole("button", { name: "Cofnij" }).click();
    await expect(row(page, homeLabel).getByRole("button", { name: b })).toBeVisible();
    expect(await categoryOf(sql, homeId)).toBe(bId);
    await gotoHydrated(page, `/transakcje?miesiac=2026-07&q=${marker}`);
    await pick(page, transLabel, b, a);
    await page.getByRole("button", { name: "Cofnij" }).click();
    await expect(row(page, transLabel).getByRole("button", { name: b })).toBeVisible();
    expect(await categoryOf(sql, transId)).toBe(bId);
  } finally { await otherContext.close(); }
});

test("#51 round 2: a picked new row stays cleared across renders while an untouched new row stays new", async ({ page }) => {
  const marker = `invented-fix-r2-${crypto.randomUUID().slice(0, 8)}`;
  const today = warsawToday();
  const chosen = `${marker}-category`;
  const chosenId = await category(sql, chosen);
  const [picked, untouched, nextPick] = ["picked", "untouched", "next-pick"].map((x) => `${marker}-${x}`) as [string, string, string];
  const pickedId = await bankRow(sql, picked, { date: today });
  const untouchedId = await bankRow(sql, untouched, { date: today });
  const nextPickId = await bankRow(sql, nextPick, { date: today });
  await newSince(sql, fixtures().member.id);
  await gotoHydrated(page, `/transakcje?miesiac=${today.slice(0, 7)}&q=${marker}`);
  for (const label of [picked, untouched, nextPick]) await expect(row(page, label)).toHaveAttribute("data-new", "true");
  await pick(page, picked, "Bez kategorii", chosen);
  await expect(row(page, picked)).not.toHaveAttribute("data-new", "true");
  await expect(row(page, untouched)).toHaveAttribute("data-new", "true");
  await pick(page, nextPick, "Bez kategorii", chosen); // another server render, same list address
  await expect(row(page, picked)).not.toHaveAttribute("data-new", "true");
  await expect(row(page, untouched)).toHaveAttribute("data-new", "true");
  await reloadHydrated(page);
  await expect(row(page, picked)).not.toHaveAttribute("data-new", "true");
  await expect(row(page, untouched)).toHaveAttribute("data-new", "true");
  expect(await categoryOf(sql, pickedId)).toBe(chosenId);
  expect(await categoryOf(sql, untouchedId)).toBeNull();
  expect(await categoryOf(sql, nextPickId)).toBe(chosenId);
});

// ---- A pending card hold's look (job 5 AC11, formerly holds-visibility.spec.ts) -------------------

const SECONDARY_INK = "rgb(110, 105, 89)"; // --color-ink-muted
const PRIMARY_INK = "rgb(25, 23, 16)"; // --color-ink

/** How a row draws its amount, read from the rendered page: the text a sighted user sees, the text only a
 * screen reader gets, the amount's colour and classes, and whether a graphic sits directly beneath it. */
async function looks(target: import("@playwright/test").Locator, amountPattern: string) {
  return target.evaluate((li, pattern) => {
    const amountRe = new RegExp(pattern);
    const isHidden = (el: Element) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width <= 1 || r.height <= 1 || cs.visibility === "hidden" || cs.display === "none";
    };
    const visible: string[] = [];
    const srOnly: string[] = [];
    let amount: HTMLElement | null = null;
    const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.textContent ?? "").trim();
      if (!text || !node.parentElement) continue;
      if (isHidden(node.parentElement)) srOnly.push(text);
      else visible.push(text);
      if (amountRe.test(text) && !amount) amount = node.parentElement;
    }
    if (!amount) return null;
    const a = (amount as HTMLElement).getBoundingClientRect();
    const beneath = [...li.querySelectorAll("svg")].filter((svg) => {
      const s = svg.getBoundingClientRect();
      return s.width > 1 && s.top >= a.bottom - 1 && s.top - a.bottom < 16 && s.left < a.right && s.right > a.left;
    }).length;
    const cs = getComputedStyle(amount as HTMLElement);
    return { visible, srOnly, beneath, color: cs.color, classes: [...(amount as HTMLElement).classList].sort(), childElements: (amount as HTMLElement).children.length };
  }, amountPattern);
}

test("holds AC11: a pending hold's amount is in secondary ink with an hourglass beneath and screen-reader text, otherwise drawn as its booked twin, in the list, the by-category view and Miesiąc's preview", async ({ page }) => {
  const token = crypto.randomUUID().slice(0, 8);
  const booked = `Invented twin booked ${token}`;
  const held = `Invented twin pending ${token}`;
  await bankRow(sql, booked, { date: "2026-03-14", amount: 47113 });
  await bankRow(sql, held, { date: "2026-03-14", amount: 47113, status: "HOLD" });
  await gotoHydrated(page, `/transakcje?miesiac=2026-03&q=${token}`);
  const pendingLook = await looks(row(page, held), "471,13");
  const bookedLook = await looks(row(page, booked), "471,13");
  expect(pendingLook!.color).toBe(SECONDARY_INK);
  expect(pendingLook!.beneath).toBe(1);
  expect(pendingLook!.srOnly).toContain("oczekuje na zaksięgowanie");
  // No visible label: the row shows exactly its twin's text, the title aside.
  expect(pendingLook!.visible.map((t) => t.replace(held, "TITLE"))).toEqual(bookedLook!.visible.map((t) => t.replace(booked, "TITLE")));
  expect(bookedLook!.color).toBe(PRIMARY_INK);
  expect(bookedLook!.beneath).toBe(0);
  expect(bookedLook!.srOnly).toEqual([]);
  // Standard wave B (AC51): 15 px bold is the `t-strong` type style (15 px, 700).
  expect(bookedLook!.classes).toEqual(["shrink-0", "t-strong", "text-ink", "whitespace-nowrap"].sort());
  expect(bookedLook!.childElements).toBe(0);
  await gotoHydrated(page, `/transakcje?miesiac=2026-03&widok=kategorie&q=${token}`);
  const group = page.getByRole("region", { name: "Bez kategorii" });
  const groupLook = await looks(row(group, held), "471,13");
  expect([groupLook!.color, groupLook!.beneath]).toEqual([SECONDARY_INK, 1]);
  expect((await looks(row(group, booked), "471,13"))!.beneath).toBe(0);
  await gotoHydrated(page, "/miesiac?miesiac=2026-03");
  const list = page.locator("section[aria-labelledby='bez-kategorii-title']");
  const monthLook = await looks(row(list, held), "471,13");
  expect([monthLook!.color, monthLook!.beneath]).toEqual([SECONDARY_INK, 1]);
  expect(monthLook!.srOnly).toContain("oczekuje na zaksięgowanie");
  const monthBooked = await looks(row(list, booked), "471,13");
  expect([monthBooked!.color, monthBooked!.beneath]).toEqual([PRIMARY_INK, 0]);
  // Standard wave B (AC51): 14 px is the `t-body` type style, bold as before.
  expect(monthBooked!.classes).toEqual(["font-bold", "shrink-0", "t-body", "text-ink", "whitespace-nowrap"].sort());
  expect(monthLook!.visible.map((t) => t.replace(held, "TITLE"))).toEqual(monthBooked!.visible.map((t) => t.replace(booked, "TITLE")));
});

// Task #107 — acceptance from transaction-list §4.1/§4.2/§4.9, not from the merge code.
test.describe('3b held stream', () => {
  const today = warsawToday();
  const month = today.slice(0, 7);
  const previous = new Date(`${month}-01T12:00:00Z`); previous.setUTCDate(0);
  const olderMonth = previous.toISOString().slice(0, 7);
  previous.setUTCDate(1); previous.setUTCDate(0);
  const oldestMonth = previous.toISOString().slice(0, 7);
  let marker: string;
  let chosenName: string;
  let ownName: string;
  let entries: { id: string; label: string; date: string }[];
  test.beforeEach(async () => {
    await resetHousehold();
    marker = `invented-3b-${crypto.randomUUID().slice(0,8)}`;
    chosenName = `${marker} chosen`;
    await category(sql, chosenName);
    ownName = `${marker} own`;
    await category(sql, ownName, { own: true });
    entries = [];
    for (let n = 0; n < 120; n++) {
      const date = n < 60 ? today : n < 100 ? `${olderMonth}-15` : `${oldestMonth}-15`;
      const label = `${marker}-${String(n).padStart(3,'0')}`;
      entries.push({ id: await bankRow(sql, label, { date, amount: 100 }), label, date });
    }
    entries.sort((a,b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  });
  test.afterEach(resetHousehold);
  const address = (marker: string, month: string) => `/transakcje?miesiac=${month}&q=${marker}`;
  async function down(page: Page, count: number) {
    while (await page.locator('main li').count() < count) {
      const before = await page.locator('main li').count();
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect.poll(() => page.locator('main li').count()).toBeGreaterThan(before);
    }
  }
  const singlePicker = (page: Page) => categoryScreen(page);
  async function pick(page: Page, label: string, name: string) {
    await row(page, label).getByRole('button', { name: /Bez kategorii|invented-3b/ }).click();
    await choose(singlePicker(page), name);
    await expect(singlePicker(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cofnij' })).toBeVisible();
  }

  test('AC2: prepend preserves visible anchor within 1 px, reaches today in order and stops requesting', async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    let requests = 0;
    await page.route('**/transakcje/wiersze?**', async route => {
      if (new URL(route.request().url()).searchParams.has('przed')) { requests++; if (requests === 1) await gate; }
      await route.continue();
    });
    await gotoHydrated(page, address(marker, olderMonth));
    await expect.poll(() => requests).toBe(1);
    const anchor = entries.find(e => e.date.startsWith(olderMonth))!;
    const y = (await row(page, anchor.label).boundingBox())!.y;
    release();
    await expect(page.locator('main li')).toHaveCount(100);
    const delta = (await row(page, anchor.label).boundingBox())!.y - y;
    console.log('3b WebKit prepend delta px:', delta, 'overflow-anchor support:', await page.evaluate(() => CSS.supports('overflow-anchor', 'none')));
    expect(Math.abs(delta)).toBeLessThanOrEqual(1);
    await page.evaluate(() => window.scrollBy(0, -100000));
    await expect(page.locator('main li')).toHaveCount(110);
    await page.evaluate(() => window.scrollBy(0, -100000));
    await expect(row(page, entries[0]!.label)).toBeVisible();
    expect(requests).toBe(2); // Exactly the 50 + 10 newer rows, not a duplicate terminal request.
    const labels = await page.locator('main li').allTextContents();
    expect(labels.map(text => entries.find(e => text.includes(e.label))!.id)).toEqual(entries.slice(0,110).map(e => e.id));
    const atTop = requests;
    // Re-enter both top sentinels, not just stay on one already intersecting marker.
    await page.evaluate(async () => { window.scrollBy(0, 2000); await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
    await page.evaluate(() => window.scrollBy(0, -100000));
    await page.waitForTimeout(500); // Negative assertion: no further network requests at the true end.
    expect(requests).toBe(atTop);
  });

  test('empty opening automatically loads newer rows and never draws an empty state', async ({ page }) => {
    const old = new Date(`${oldestMonth}-01T12:00:00Z`); old.setUTCDate(0);
    await gotoHydrated(page, address(marker, old.toISOString().slice(0,7)));
    await expect.poll(() => page.locator('main li').count()).toBeGreaterThan(0);
    await expect(page.getByText('Brak transakcji w tym miesiącu')).toHaveCount(0);
    await expect(page.getByText('Nic nie pasuje')).toHaveCount(0);
  });

  test('AC1: scrolling down crosses both month boundaries without a tap', async ({ page }) => {
    await gotoHydrated(page, address(marker, month));
    await down(page, 120);
    expect(await page.locator('main li').count()).toBe(120);
    await expect(row(page, entries[119]!.label)).toBeVisible();
  });

  test('§4.1/AC34: older row pick never flashes back; other member wins after refresh; whole-day net changes', async ({ page, browser }) => {
    await gotoHydrated(page, address(marker, month));
    await down(page, 120);
    const target = entries.find(e => e.date.startsWith(oldestMonth))!;
    const other = entries.find(e => e.date.startsWith(olderMonth))!;
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    let ranges = 0;
    await page.route('**/transakcje/wiersze?**', async route => {
      if (new URL(route.request().url()).searchParams.has('kursor-od')) {
        ranges++;
        // Capture the server answer BEFORE the second pick, then deliver that stale answer later.
        const response = await route.fetch();
        if (ranges === 1) await gate;
        await route.fulfill({ response });
      } else await route.continue();
    });
    await pick(page, target.label, ownName);
    await expect(row(page, target.label)).toContainText(ownName);
    await expect.poll(() => ranges).toBe(1);
    await expect(row(page, target.label)).toContainText(ownName);
    await row(page, target.label).evaluate(el => {
      const samples: string[] = [];
      (window as unknown as { categorySamples: string[] }).categorySamples = samples;
      new MutationObserver(() => samples.push(el.textContent ?? '')).observe(el, { subtree: true, childList: true, characterData: true });
    });
    const second = await contextAs(browser, 'homeMember');
    try {
      const p = await second.newPage();
      await gotoHydrated(p, address(marker, olderMonth));
      await pick(p, other.label, chosenName);
      await expect(row(p, other.label)).toContainText(chosenName);
    } finally { await second.close(); }
    // Another pick while the earlier read is held: its patch must survive that earlier answer.
    await pick(page, entries[119]!.label, chosenName);
    await row(page, entries[119]!.label).evaluate(el => {
      new MutationObserver(() => (window as unknown as { categorySamples: string[] }).categorySamples.push(el.textContent ?? '')).observe(el, { subtree: true, childList: true, characterData: true });
    });
    release();
    await expect(row(page, target.label)).toContainText(ownName);
    await expect(row(page, other.label)).toContainText(chosenName);
    await expect(row(page, entries[119]!.label)).toContainText(chosenName);
    await expect(page.locator(`[data-month-header="${oldestMonth}"]`)).toContainText('−19,00 zł');
    const samples = await page.evaluate(() => (window as unknown as { categorySamples: string[] }).categorySamples);
    expect(samples.every(text => !text.includes('Bez kategorii'))).toBe(true);
    await gotoHydrated(page, address(marker, oldestMonth));
    await expect(row(page, target.label)).toContainText(ownName);
  });

  test('§4.1: a comment changed by the other member replaces my standing comment after the next refresh', async ({ page, browser }) => {
    await gotoHydrated(page, address(marker, month));
    await down(page, 120);
    const target = entries[119]!;
    async function saveComment(p: Page, text: string) {
      await swipe(row(p, target.label), 260, 150);
      const dialog = p.getByRole('dialog', { name: 'Komentarz' });
      await dialog.locator('textarea').fill(text);
      await dialog.getByRole('button', { name: 'Zapisz', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(row(p, target.label)).toContainText(text);
    }
    await saveComment(page, 'Invented first comment');
    const second = await contextAs(browser, 'homeMember');
    try {
      const p = await second.newPage();
      await gotoHydrated(p, address(marker, oldestMonth));
      await saveComment(p, 'Invented other member comment');
    } finally { await second.close(); }
    const reread = page.waitForResponse(response => new URL(response.url()).searchParams.has('kursor-od'));
    await pick(page, entries[118]!.label, chosenName);
    const response = await reread;
    const answer = await response.json() as { rows: { id: string; comment: { body: string } | null }[] };
    expect(answer.rows.find(r => r.id === target.id)?.comment?.body).toBe('Invented other member comment');
    await expect(row(page, target.label)).toContainText('Invented other member comment');
    await expect(row(page, target.label)).not.toContainText('Invented first comment');
  });

  test('failed re-read preserves rows and standing patch silently; the next render retries', async ({ page }) => {
    await gotoHydrated(page, address(marker, month));
    await down(page, 120);
    const target = entries[119]!;
    let ranges = 0;
    await page.route('**/transakcje/wiersze?**', async route => {
      if (new URL(route.request().url()).searchParams.has('kursor-od') && ++ranges === 1) await route.fulfill({ status: 503, body: '' });
      else await route.continue();
    });
    await pick(page, target.label, chosenName);
    await expect.poll(() => ranges).toBe(1);
    await expect(row(page, target.label)).toContainText(chosenName);
    await expect(page.locator('main li')).toHaveCount(120);
    // Next's empty route announcer is role=alert; only the list's error UI matters here.
    await expect(page.locator('main').getByRole('alert')).toHaveCount(0);
    await pick(page, entries[118]!.label, ownName);
    await expect.poll(() => ranges).toBeGreaterThan(1);
    await expect(row(page, target.label)).toContainText(chosenName);
  });

  test('AC31: select-all includes unseen months; manual selection spans months; address resets selection', async ({ page }) => {
    await gotoHydrated(page, address(marker, month));
    await longPress(row(page, entries[0]!.label));
    await page.getByRole('button', { name: 'Zaznacz wszystkie' }).click();
    await expect(page.getByText('Zaznaczono 120')).toBeVisible();
    await page.getByRole('button', { name: /^Przypisz ·/ }).click();
    const drawer = page.getByRole('dialog', { name: 'Kategoria zaznaczonych' });
    await expect(drawer).toBeVisible();
    await choose(drawer, chosenName);
    await expect(drawer).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cofnij' })).toBeVisible();
    await down(page, 120);
    for (const e of entries) await expect(row(page, e.label)).toContainText(chosenName);
    await row(page, entries[0]!.label).scrollIntoViewIfNeeded();
    // Diagnose #110's unexplained second hold without changing its assertion or timing.
    await row(page, entries[0]!.label).evaluate(el => {
      const events: unknown[] = [];
      (window as unknown as { holdEvents: unknown[] }).holdEvents = events;
      for (const type of ['pointerdown', 'pointerleave', 'pointercancel', 'pointermove', 'pointerup']) {
        el.addEventListener(type, event => {
          const e = event as PointerEvent;
          events.push({ type, trusted: e.isTrusted, pointerType: e.pointerType, pointerId: e.pointerId,
            x: e.clientX, y: e.clientY, time: performance.now(), top: el.getBoundingClientRect().top, scrollY: window.scrollY });
        });
      }
    });
    try { await longPress(row(page, entries[0]!.label)); }
    finally { console.log('AC31 second hold events:', await page.evaluate(() => (window as unknown as { holdEvents: unknown[] }).holdEvents)); }
    await row(page, entries[119]!.label).click();
    await expect(page.getByText('Zaznaczono 2')).toBeVisible();
    await page.getByRole('button', { name: /^Przypisz ·/ }).click();
    await expect(drawer).toBeVisible();
    await choose(drawer, ownName);
    await expect(drawer).toHaveCount(0);
    for (const e of [entries[0]!, entries[119]!]) await expect(row(page, e.label)).toContainText(ownName);
    await longPress(row(page, entries[119]!.label));
    await gotoHydrated(page, address(marker, oldestMonth));
    await expect(page.locator('[data-selection-bar]')).toHaveCount(0);
  });

  test('Miesiąc select-all is bounded despite uncategorised rows in other months', async ({ page }) => {
    await gotoHydrated(page, `/miesiac?miesiac=${olderMonth}`);
    // Miesiąc's compact preview has no selection gesture; its overflow link opens the bounded list.
    const preview = page.getByRole('region', { name: 'Bez kategorii w tym miesiącu' });
    await preview.getByRole('link', { name: /^\+ / }).click();
    await expect(page.getByRole('heading', { name: 'Transakcje', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/transakcje\?.*zakres=miesiac/);
    await longPress(row(page, entries[60]!.label));
    let url = '';
    page.on('request', request => { if (request.url().includes('/wszystkie?')) url = request.url(); });
    await page.getByRole('button', { name: 'Zaznacz wszystkie' }).click();
    await expect(page.getByText('Zaznaczono 40')).toBeVisible();
    expect(new URL(url).searchParams.get('zakres')).toBe('miesiac');
  });

  test('cash added by another session enters held range on refresh without a jump or restart', async ({ page, browser }) => {
    await gotoHydrated(page, address(marker, month));
    await down(page, 120);
    const label = `${marker}-added-cash`;
    const second = await contextAs(browser, 'homeMember');
    try {
      const p = await second.newPage();
      await gotoHydrated(p, '/wiecej/gotowka');
      await p.getByRole('textbox', { name: 'Kwota', exact: true }).fill('8,00');
      await p.getByLabel('Data').fill(`${oldestMonth}-16`);
      await p.getByRole('textbox', { name: /Opis/ }).fill(label);
      await p.getByRole('button', { name: 'Kategoria Wybierz kategorię' }).click();
      await choose(categoryScreen(p), chosenName);
      await p.getByRole('button', { name: 'Zapisz', exact: true }).click();
      await expect(p).toHaveURL(/\/transakcje\?miesiac=/);
      await expect(row(p, label)).toContainText('−8,00 zł');
    } finally { await second.close(); }
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    let ranges = 0;
    await page.route('**/transakcje/wiersze?**', async route => {
      if (new URL(route.request().url()).searchParams.has('kursor-od')) { ranges++; await gate; }
      await route.continue();
    });
    const anchor = entries[119]!;
    await pick(page, anchor.label, chosenName);
    await expect.poll(() => ranges).toBe(1);
    const y = (await row(page, anchor.label).boundingBox())!.y;
    release();
    await expect(page.locator('main li')).toHaveCount(121);
    await expect(row(page, label)).toContainText('−8,00 zł');
    expect(Math.abs((await row(page, anchor.label).boundingBox())!.y - y)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
  });

  // /cto, 3b round 2: the 3b brief asked for this, wrongly. Coming back from another screen to the same place in
  // the list is package 1 („speed & place memory”); spec §4.1 leaves the exact position to it. Enabled by 1d (#117);
  // the address is the one at the „Edytuj” tap — the follow (AC36) has rewritten `miesiac` by then.
  test('cash edit inside held range returns without restarting at the opening page', async ({ page }) => {
    const label = `${marker}-cash`;
    await cashRow(sql, label, { date: `${oldestMonth}-16` });
    await gotoHydrated(page, address(marker, month));
    await down(page, 121);
    await row(page, label).scrollIntoViewIfNeeded();
    await longPress(row(page, label));
    const listAddress = page.url();
    await page.getByRole('button', { name: 'Edytuj', exact: true }).click();
    await page.getByRole('textbox', { name: 'Kwota', exact: true }).fill('8,00');
    await page.getByRole('button', { name: 'Zapisz', exact: true }).click();
    await expect(page).toHaveURL(listAddress);
    await expect(row(page, label)).toContainText('−8,00 zł');
    await expect(page.locator('main li')).toHaveCount(121);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
  });
});

// #109: only browser-visible contracts here. Dates move with Warsaw today; resetHousehold restores
// every invented fixture after each test. No production access and no database-state assertions.
test.describe('list 4 stream screen', () => {
  const current = warsawToday().slice(0, 7);
  function previousMonthOf(m: string) {
    const d = new Date(`${m}-01T12:00:00Z`); d.setUTCDate(0); return d.toISOString().slice(0, 7);
  }
  const newest = previousMonthOf(current);
  const middle = previousMonthOf(newest);
  const oldest = previousMonthOf(middle);
  const monthName = (m: string) => new Intl.DateTimeFormat('pl-PL', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m}-01T12:00:00Z`));
  const lastDay = (m: string) => { const d = new Date(`${m}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0); return d.toISOString().slice(0, 10); };
  const heading = (page: Page, m: string) => page.getByRole('heading', { name: monthName(m).toUpperCase(), exact: true });
  const switcher = (page: Page) => page.getByRole('group', { name: 'Wybór miesiąca' });
  let marker: string;
  let chosen: string;
  let entries: { label: string; date: string }[];
  test.beforeEach(async () => {
    await resetHousehold();
    await sql`delete from public.transactions`;
    marker = `Invented-list4-${crypto.randomUUID().slice(0, 8)}`;
    chosen = `${marker} chosen`;
    await category(sql, chosen);
    entries = [];
    for (let n = 0; n < 155; n++) {
      const date = n < 65 ? lastDay(newest) : n < 120 ? `${middle}-12` : lastDay(oldest);
      const label = `${marker}-${String(n).padStart(3, '0')}`;
      await bankRow(sql, label, { date, amount: 100 }); entries.push({ label, date });
    }
  });
  test.afterEach(async ({ page }) => { await page.goto('about:blank'); await resetHousehold(); });
  async function loadAll(page: Page) {
    while (await page.locator('main li').count() < 155) {
      const before = await page.locator('main li').count();
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect.poll(() => page.locator('main li').count()).toBeGreaterThan(before);
    }
  }
  async function atHeader(page: Page, m: string, y: number) {
    // The follow starts with the member's own scroll; the positioning below is a script's.
    await scrollAsMember(page);
    await heading(page, m).evaluate((el, target) => window.scrollBy(0, el.getBoundingClientRect().top - target), y);
    // WebKit scrollY is rounded to device pixels (up to 1 CSS px). This positions the test,
    // not a relaxation of the follow criterion: the assertions still cross from +30 to -2.
    await expect.poll(async () => Math.abs((await heading(page, m).boundingBox())!.y - y)).toBeLessThanOrEqual(1);
  }
  async function named(page: Page, m: string) {
    await expect(switcher(page)).toContainText(new RegExp(monthName(m), 'i'));
    await expect.poll(() => new URL(page.url()).searchParams.get('miesiac')).toBe(m);
  }

  test('AC3/AC36: follows only after header crosses top, back up, replaceState without navigation or history; reload opens newest available day', async ({ page }) => {
    await gotoHydrated(page, `/transakcje?miesiac=${newest}`);
    await loadAll(page);
    await atHeader(page, middle, (await page.locator('[data-pinned-bar]').boundingBox())!.height + 30); await named(page, newest);
    const history = await page.evaluate(() => window.history.length);
    const navigations: string[] = [];
    page.on('request', req => {
      const u = new URL(req.url());
      if (req.isNavigationRequest() || (u.pathname === '/transakcje' && req.headers()['rsc'] === '1')) navigations.push(u.pathname);
    });
    await atHeader(page, middle, (await page.locator('[data-pinned-bar]').boundingBox())!.height - 2); await named(page, middle);
    expect(await page.evaluate(() => window.history.length)).toBe(history);
    await atHeader(page, middle, (await page.locator('[data-pinned-bar]').boundingBox())!.height + 30); await named(page, newest);
    await atHeader(page, middle, (await page.locator('[data-pinned-bar]').boundingBox())!.height - 2); await named(page, middle);
    expect(navigations).toEqual([]);
    expect(await page.evaluate(() => window.history.length)).toBe(history);
    await reloadHydrated(page); await named(page, middle);
    // Tied-date UUID order is not insertion order; any of the first 50 of 55 rows is valid.
    await expect(page.getByRole('region', { name: /12 / }).first().locator('li').first()).toContainText(marker);
    await expect.poll(async () => Math.abs((await heading(page, middle).boundingBox())!.y - (await page.locator('[data-pinned-bar]').boundingBox())!.height)).toBeLessThanOrEqual(1);
    // No row exists after the twelfth: re-open at the newest actual row, not the next month.
    await expect(page.getByRole('region', { name: /12 / }).first()).toBeVisible();
  });

  test('AC4: next and previous jump from the followed middle month, push history; boundaries disable arrows; empty target follows actual rows', async ({ page }) => {
    await gotoHydrated(page, `/transakcje?miesiac=${middle}`);
    await named(page, middle);
    const history = await page.evaluate(() => window.history.length);
    // Switcher is not pinned until task 5. DOM click avoids an automation scroll that changes it.
    await switcher(page).getByRole('button', { name: 'Następny miesiąc' }).evaluate(el => (el as HTMLButtonElement).click());
    await named(page, newest);
    expect(await page.evaluate(() => window.history.length)).toBe(history + 1);
    // /cto, #109 round 2: with no newer rows above (the newest month), the list's top is the page's
    // top — the full header (L1) is on screen and the opening month's header is the first thing under
    // it. The 4 brief's „at the top” meant the list's top; below newer rows it is the viewport's.
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    const first = await page.locator('main [data-month-header]').first().getAttribute('data-month-header');
    expect(first).toBe(newest);
    await expect(page.locator('main li').first()).toContainText(`${marker}-0`);
    await expect(page.getByRole('region', { name: new RegExp(`${Number(lastDay(newest).slice(8))} `) }).first()).toBeVisible();
    await gotoHydrated(page, `/transakcje?miesiac=${middle}`); await named(page, middle);
    await switcher(page).getByRole('button', { name: 'Poprzedni miesiąc' }).evaluate(el => (el as HTMLButtonElement).click());
    await named(page, oldest);
    await expect(page.locator('main li').filter({ hasText: `${marker}-120` })).toHaveCount(1);
    await expect.poll(async () => Math.abs((await heading(page, oldest).boundingBox())!.y - (await page.locator('[data-pinned-bar]').boundingBox())!.height)).toBeLessThanOrEqual(1);
    await gotoHydrated(page, `/transakcje?zakres=miesiac&miesiac=${current}`);
    await expect(switcher(page).getByRole('button', { name: 'Następny miesiąc' })).toBeDisabled();
    await gotoHydrated(page, '/transakcje?zakres=miesiac&miesiac=2026-01');
    await expect(switcher(page).getByRole('button', { name: 'Poprzedni miesiąc' })).toBeDisabled();
    await gotoHydrated(page, `/transakcje?miesiac=${newest}`);
    await switcher(page).getByRole('button', { name: 'Następny miesiąc' }).click(); // current month has no rows
    await named(page, newest);
    await expect(page.locator('main li').first()).toContainText(`${marker}-0`);
  });

  test('AC5/AC6/AC7: one name-only header per paged month; whole-day net across page split; no account strip and account remains', async ({ page }) => {
    await gotoHydrated(page, `/transakcje?miesiac=${newest}`);
    const day = page.getByRole('region', { name: new RegExp(`${Number(lastDay(newest).slice(8))} `) }).first();
    await expect.soft(day).toContainText('−65,00 zł'); // 65 rows, not just the first page of 50.
    await loadAll(page);
    for (const m of [newest, middle, oldest]) {
      await expect.soft(heading(page, m)).toHaveCount(1);
      await expect.soft(heading(page, m)).toHaveText(monthName(m).toUpperCase());
      const style = await heading(page, m).evaluate(el => { const s = getComputedStyle(el); return [s.fontSize, s.fontWeight, s.paddingTop, s.paddingBottom, s.color]; });
      // Standard wave B (AC51): the month name is `t-strong` (15 px at 700); 800 is not a weight of any type style.
      expect.soft(style).toEqual(['15px', '700', '14px', '6px', 'rgb(25, 23, 16)']);
    }
    await expect.soft(day).toContainText('−65,00 zł');
    for (const target of [entries[0]!, entries[65]!, entries[120]!]) {
      const li = row(page, target.label);
      await expect.soft(li).toContainText(fixtures().marker);
      // Probe the row face, not nested category badge borders (which are not an account strip).
      await expect.soft(li.locator('[class*="border-account-"]')).toHaveCount(0);
      expect.soft(await li.locator(':scope > div').first().evaluate(el => getComputedStyle(el).borderLeftWidth)).toBe('0px');
    }
  });

  test('AC5/AC30: one-month category sort has its month header and banner directly beneath it', async ({ page }) => {
    await setClosed(sql, oldest, true);
    await gotoHydrated(page, `/transakcje?miesiac=${oldest}&sort=kategorie`);
    await expect(heading(page, oldest)).toHaveCount(1);
    await expect(heading(page, oldest).locator('xpath=following-sibling::*[1]')).toContainText('Miesiąc zamknięty');
    await expect(page.locator('main li')).toHaveCount(35);
  });

  test('AC27/AC29: Miesiąc category link is bounded; arrows keep category and switch only the month', async ({ page }) => {
    const categoryName = `${marker} bounded`;
    const id = await category(sql, categoryName);
    for (const date of [`${oldest}-01`, lastDay(oldest), lastDay(middle), `${previousMonthOf(oldest)}-15`]) {
      await bankRow(sql, `${marker}-bounded-${date}`, { date, categoryId: id });
    }
    await gotoHydrated(page, `/miesiac?miesiac=${oldest}`);
    await page.getByRole('link').filter({ hasText: categoryName }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get('zakres')).toBe('miesiac');
    await expect(page.locator('main li')).toHaveCount(2);
    await expect(page.locator('main li').first()).toContainText(lastDay(oldest));
    await expect(page.locator('main li').last()).toContainText(`${oldest}-01`);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(page.getByRole('heading', { name: monthName(middle).toUpperCase(), exact: true })).toHaveCount(0);
    await switcher(page).getByRole('button', { name: 'Następny miesiąc' }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get('miesiac')).toBe(middle);
    expect(new URL(page.url()).searchParams.get('kategoria')).toBe(id);
    await expect(page.locator('main li')).toHaveCount(1);
    await expect(page.locator('main li')).toContainText(`${marker}-bounded-${lastDay(middle)}`);
    await switcher(page).getByRole('button', { name: 'Poprzedni miesiąc' }).click();
    await expect(page.locator('main li')).toHaveCount(2);
    expect(new URL(page.url()).searchParams.get('kategoria')).toBe(id);
  });

  test('AC30/AC35: two closed banners belong under their headers; unlock sheet and action name banner month even while switcher names another', async ({ page }) => {
    await setClosed(sql, newest, true); await setClosed(sql, oldest, true);
    await gotoHydrated(page, `/transakcje?miesiac=${newest}`);
    await expect.soft(switcher(page).getByRole('img', { name: 'Miesiąc zamknięty' })).toHaveCount(1);
    await loadAll(page);
    await atHeader(page, oldest, 180); await named(page, middle);
    await expect.soft(switcher(page).getByRole('img', { name: 'Miesiąc zamknięty' })).toHaveCount(0);
    const banner = (m: string) => heading(page, m).locator('xpath=..').getByRole('button', { name: 'Odblokuj', exact: true });
    for (const m of [newest, oldest]) {
      await expect(banner(m)).toHaveCount(1);
      await expect(heading(page, m).locator('xpath=..')).toContainText('Miesiąc zamknięty');
    }
    await banner(oldest).click();
    const sheet = page.getByRole('dialog', { name: new RegExp(`Odblokować ${monthName(oldest).split(' ')[0]}\\?`, 'i') });
    await expect(sheet).toBeVisible();
    // Check what the browser sends, not DB state (Vitest owns the unlock action/database contract).
    const post = page.waitForRequest(req => req.method() === 'POST' && req.headers()['next-action'] !== undefined);
    await sheet.getByRole('button', { name: 'Odblokuj', exact: true }).click();
    expect((await post).postData()).toContain(oldest);
    await expect(sheet).toHaveCount(0);
    await expect(banner(oldest)).toHaveCount(0);
    await expect(banner(newest)).toHaveCount(1);
    await setClosed(sql, oldest, true); // explicitly restore, also restored by afterEach
    await reloadHydrated(page);
    while (await heading(page, oldest).count() === 0) {
      const before = await page.locator('main li').count();
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect.poll(() => page.locator('main li').count()).toBeGreaterThan(before);
    }
    await atHeader(page, oldest, -2); await named(page, oldest);
    await expect.soft(switcher(page).getByRole('img', { name: 'Miesiąc zamknięty' })).toHaveCount(1);
  });

  test('AC36 refresh: rewritten month keeps selection, picks, comment and every painted scroll position; genuine top stays top', async ({ page }) => {
    await gotoHydrated(page, `/transakcje?miesiac=${newest}`);
    await loadAll(page);
    await row(page, entries[0]!.label).scrollIntoViewIfNeeded();
    await longPress(row(page, entries[0]!.label));
    await atHeader(page, oldest, -2); await named(page, oldest);
    await expect(page.getByText('Zaznaczono 1')).toBeVisible();
    const target = entries[120]!;
    await row(page, target.label).scrollIntoViewIfNeeded();
    await row(page, target.label).click();
    await expect(page.getByText('Zaznaczono 2')).toBeVisible();
    const history = await page.evaluate(() => window.history.length);
    await page.getByRole('button', { name: /^Przypisz ·/ }).click();
    const drawer = page.getByRole('dialog', { name: 'Kategoria zaznaczonych' });
    await choose(drawer, chosen); await expect(drawer).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cofnij' })).toBeVisible();
    await expect(row(page, target.label)).toContainText(chosen);
    await expect(page.locator('main li')).toHaveCount(155);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
    expect(await page.evaluate(() => window.history.length)).toBe(history);
    await swipe(row(page, target.label), 260, 150);
    const comment = page.getByRole('dialog', { name: 'Komentarz' });
    await comment.locator('textarea').fill('Invented list4 comment');
    // Sample animation frames (what could be painted), not just the eventual restored position.
    await page.evaluate(() => {
      const w = window as unknown as { list4Samples: number[]; list4Stop: boolean };
      w.list4Samples = []; w.list4Stop = false;
      const sample = () => {
        // Modal scroll-lock legitimately makes scrollY zero while the sheet is on screen. The lock pins
        // `body` at `top: -offset` until the sheet unmounts, which is a frame or more after its dialog
        // has closed; while it holds, the painted offset is that `top`, not scrollY (a frame between the
        // close and the unlock read 0, 2026-10-18).
        const pinned = document.body.style.position === 'fixed';
        if (document.querySelector('dialog[open]') === null) w.list4Samples.push(pinned ? -parseFloat(document.body.style.top) : window.scrollY);
        if (!w.list4Stop) requestAnimationFrame(sample);
      }; requestAnimationFrame(sample);
    });
    await comment.getByRole('button', { name: 'Zapisz', exact: true }).click();
    await expect(comment).toHaveCount(0);
    await expect(row(page, target.label)).toContainText('Invented list4 comment');
    await expect(page.locator('main li')).toHaveCount(155);
    const samples = await page.evaluate(() => { const w = window as unknown as { list4Samples: number[]; list4Stop: boolean }; w.list4Stop = true; return w.list4Samples; });
    expect(samples.length).toBeGreaterThan(0); expect(Math.min(...samples)).toBeGreaterThan(1000);
    // A deliberate scroll to top during a later refresh must not be undone by the workaround.
    await page.evaluate(() => window.scrollTo(0, 0));
    await named(page, newest);
    // Use the actual first row: clicking an arbitrary tied-date row would auto-scroll it into view.
    await page.locator('main li').first().getByRole('button', { name: /Bez kategorii|Invented-list4/ }).click();
    await choose(categoryScreen(page), chosen); await expect(categoryScreen(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cofnij' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  });
});

// Task 01 (2026-10-19, found by the cloud e2e session): opened on the oldest month when it is short,
// the browser cannot scroll its header up to the bar, and the follow named the newer month above it
// with nobody scrolling (the address became the next month ~200 ms later; miesiac.spec.ts:101's flake).
test.describe('month follow waits for the member', () => {
  const older = '2026-01';
  const newer = '2026-02';
  test.beforeEach(async () => {
    await resetHousehold(); await sql`delete from public.transactions`;
    const marker = `Invented-follow-${crypto.randomUUID().slice(0, 8)}`;
    for (let n = 0; n < 30; n++) await bankRow(sql, `${marker}-${n}`, { date: `${newer}-${String(1 + (n % 28)).padStart(2, '0')}`, amount: 100 });
    await bankRow(sql, `${marker}-short`, { date: `${older}-12`, amount: 100 });
  });
  test.afterEach(async ({ page }) => { await page.goto('about:blank'); await resetHousehold(); });

  test('opened on a short oldest month, the address keeps it until the member scrolls, then follows', async ({ page }) => {
    const olderRows = page.waitForResponse(r => r.url().includes('/transakcje/wiersze'), { timeout: 5000 }).catch(() => null);
    await gotoHydrated(page, `/transakcje?miesiac=${older}`);
    await olderRows;
    // Asserting that something does not happen needs a window: the rewrite came ~200 ms after the
    // opening; a second covers it several times over.
    await page.waitForTimeout(1000);
    expect(new URL(page.url()).searchParams.get('miesiac')).toBe(older);
    await expect(page.locator(`[data-month-header="${older}"]`)).toBeVisible();
    // The member scrolls up into February: the follow starts.
    await scrollAsMember(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => new URL(page.url()).searchParams.get('miesiac')).toBe(newer);
  });
});

// #110: browser-only header/search display contracts. Invented fixtures restored after every test.
test.describe('list 5 header and search display', () => {
  const month = warsawToday().slice(0, 7);
  const d = new Date(`${month}-01T12:00:00Z`); d.setUTCDate(0);
  const older = d.toISOString().slice(0, 7);
  let marker: string;
  const bar = (p: Page) => p.locator('[data-pinned-bar]');
  const line = (p: Page) => p.locator('main > p').filter({ hasText: /transakcj/ });
  test.beforeEach(async () => {
    await resetHousehold(); await sql`delete from public.transactions`;
    marker = `Invented-list5-${crypto.randomUUID().slice(0, 8)}`;
    for (let n = 0; n < 65; n++) await bankRow(sql, `${marker}-${n}`, {
      date: `${n < 55 ? month : older}-12`, amount: 100,
    });
  });
  test.afterEach(async ({ page }) => { await page.goto('about:blank'); await resetHousehold(); });

  test('AC8/AC9: top header replaces chips totals toggle; opaque pinned bar returns to full header and follows at its bottom', async ({ page }) => {
    await gotoHydrated(page, `/transakcje?miesiac=${month}`);
    await expect(page.getByRole('heading', { name: 'Transakcje', exact: true })).toHaveCSS('font-size', '26px');
    await expect(page.getByRole('searchbox', { name: 'Szukaj w całej historii' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Wybór miesiąca' })).toBeVisible();
    await expect(page.locator('[data-filter-button=top]')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Sumy' })).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Widok listy' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^(Konto|Kategoria|Własne|Bez kategorii ·)/ })).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(page.locator('main li')).toHaveCount(65);
    await expect(bar(page)).toBeVisible();
    await expect(bar(page)).toHaveCSS('position', 'fixed');
    await expect(bar(page)).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(bar(page)).toHaveCSS('backdrop-filter', 'none');
    await expect(bar(page).getByRole('heading')).toHaveCSS('font-size', '17px');
    await expect(bar(page).getByRole('group', { name: 'Wybór miesiąca' })).toBeVisible();
    await expect(bar(page).locator('[data-filter-button=bar]')).toBeVisible();
    expect((await bar(page).boundingBox())!.y).toBe(0);
    const header = page.locator(`[data-month-header="${older}"]`);
    const bottom = (await bar(page).boundingBox())!.height;
    await scrollAsMember(page); // the follow starts with the member's own scroll
    await header.evaluate((el, y) => window.scrollBy(0, el.getBoundingClientRect().top - y), bottom + 10);
    await expect.poll(() => new URL(page.url()).searchParams.get('miesiac')).toBe(month);
    await header.evaluate((el, y) => window.scrollBy(0, el.getBoundingClientRect().top - y), bottom - 2);
    await expect.poll(() => new URL(page.url()).searchParams.get('miesiac')).toBe(older);
    const label = new Intl.DateTimeFormat('pl-PL', { month: 'long', year: 'numeric' }).format(new Date(`${older}-01T12:00:00Z`));
    await expect(bar(page)).toContainText(new RegExp(label, 'i'));
    expect(new URL(await bar(page).locator('[data-filter-button]').getAttribute('href') ?? '', page.url()).searchParams.get('miesiac')).toBe(older);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(bar(page)).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Transakcje', exact: true })).toHaveCSS('font-size', '26px');
    await expect(page.getByRole('searchbox')).toBeInViewport();
  });

  test('AC10: both counters count filters not search/sort/range; repeated accounts count as one', async ({ page }) => {
    for (const suffix of ['', `&q=${marker}`, '&sort=kategorie', '&zakres=miesiac']) {
      await gotoHydrated(page, `/transakcje?miesiac=${month}&bez=1&konto=${fixtures().ids.accounts!}&konto=${fixtures().ids.accounts!}${suffix}`);
      for (const where of ['top', 'bar']) {
        // Settled first: while the Suspense boundary of the link streams in (WebKit 27.2), a hidden copy (div[hidden]#S:*)
        // with the live address coexists with the fallback; the AC is about the single link left after the swap.
        await expect(page.locator(`[data-filter-button=${where}]`)).toHaveCount(1);
        await expect(page.locator(`[data-filter-button=${where}] [data-filter-count]`)).toHaveText('2');
        const href = await page.locator(`[data-filter-button=${where}]`).getAttribute('href');
        const target = new URL(href!, page.url());
        expect(target.pathname).toBe('/transakcje/filtry');
        expect(target.searchParams.getAll('konto')).toHaveLength(2);
        expect(target.searchParams.get('bez')).toBe('1');
      }
    }
    await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${marker}&sort=kategorie`);
    await expect(page.locator('[data-filter-count]')).toHaveCount(0);
  });

  // A row's bottom line starting with its date („12 lis · <account>”, spec §4.6/§4.8).
  const datedRows = (p: Page) => p.locator('main li span', { hasText: /^\d{1,2} \p{L}+ · /u });

  // #231 reverses the 2026-10-14 amendment (no day lines, a date on each row while searching): a search keeps
  // the day lines and drops the row date; a filter left after clearing the search still narrows the list.
  test('AC24 display (#231): all-history line covers unloaded matches; month sums, day lines, no row dates; clear removes q only', async ({ page }) => {
    await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${marker}&bez=1`);
    await expect(page.locator('main li')).toHaveCount(50);
    await expect(line(page)).toHaveText('65 transakcji w całej historii · −65,00 zł');
    await expect(page.locator(`[data-month-header="${month}"]`)).toContainText('−55,00 zł');
    await expect(page.locator('main section[aria-label]').first()).toBeVisible();
    await expect(datedRows(page)).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(page.locator('main li')).toHaveCount(65);
    await expect(page.locator(`[data-month-header="${older}"]`)).toContainText('−10,00 zł');
    await expect(line(page)).toHaveText('65 transakcji w całej historii · −65,00 zł');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByRole('button', { name: 'Wyczyść wyszukiwanie' }).click();
    await expect(page.getByRole('searchbox')).toHaveValue('');
    await expect.poll(() => new URL(page.url()).searchParams.has('q')).toBe(false);
    expect(new URL(page.url()).searchParams.get('bez')).toBe('1');
    // „Bez kategorii” is still on: the list is still narrowed, so the line stays (#231).
    await expect(line(page)).toHaveText('65 transakcji w całej historii · −65,00 zł');
    await expect(page.locator('main section[aria-label]').first()).toBeVisible();
    await page.getByRole('searchbox').fill('   ');
    await expect(page.locator('header')).toHaveAttribute('aria-busy', 'false');
    await expect(line(page)).toHaveText('65 transakcji w całej historii · −65,00 zł');
    await page.getByRole('searchbox').fill('Invented-pending-search');
    await page.getByRole('button', { name: 'Wyczyść wyszukiwanie' }).click();
    await page.waitForTimeout(350); // Negative assertion: cancelled debounce must not rewrite q.
    expect(new URL(page.url()).searchParams.has('q')).toBe(false);
    await expect(page.getByRole('searchbox')).toHaveValue('');
  });

  // #231 (`.ai/design/list-narrowed-unified.md`, frames L1 `YY8qD`, L5 `cVPCb`). Sums and what counts as narrowed
  // are Vitest (tests/list-narrowed-231); here only what a browser shows. The 65 invented rows are all uncategorised,
  // so `bez=1` and `q=<marker>` list exactly the same rows.
  test('#231 A1/A2/A5: a filter alone puts the month sum on the month line (15/400 ink) and the line above; the full list keeps the bare name', async ({ page }) => {
    await gotoHydrated(page, `/transakcje?miesiac=${month}&bez=1`);
    await expect(line(page)).toHaveText('65 transakcji w całej historii · −65,00 zł');
    const header = page.locator(`[data-month-header="${month}"]`);
    const sum = header.locator('span', { hasText: '−55,00 zł' });
    await expect(sum).toBeVisible();
    await expect(sum).toHaveCSS('font-size', '15px');
    await expect(sum).toHaveCSS('font-weight', '400');
    await expect(sum).toHaveCSS('color', await header.evaluate((el) => getComputedStyle(el).color));
    await expect(header).toHaveCSS('font-weight', '700'); // AC51: `t-strong` (was 800)
    await expect(line(page)).toHaveCSS('font-size', '12px');
    await expect(line(page)).toHaveCSS('font-weight', '600');
    // Day lines stay, with the day's sum over every match of the day (55 on the 12th; 50 loaded).
    await expect(page.locator('main li')).toHaveCount(50);
    await expect(page.locator('main section[aria-label]').first()).toContainText('−55,00 zł');
    await expect(datedRows(page)).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(page.locator(`[data-month-header="${older}"]`)).toContainText('−10,00 zł');

    // Nothing narrows: the bare month name, no line above.
    await gotoHydrated(page, `/transakcje?miesiac=${month}`);
    await expect(page.locator('main li').first()).toBeVisible();
    await expect(line(page)).toHaveCount(0);
    const bare = page.locator(`[data-month-header="${month}"]`);
    await expect(bare.locator('span')).toHaveCount(0);
    await expect(bare).not.toContainText('zł');
    await expect(page.locator('main section[aria-label]').first()).toContainText('−55,00 zł');
  });

  test('#231 A4: a filtered list and a search matching the same rows show the same month lines, day lines and line above', async ({ page }) => {
    const look = async (address: string) => {
      await gotoHydrated(page, address);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect(page.locator('main li')).toHaveCount(65);
      return {
        months: await page.locator('main [data-month-header]').allInnerTexts(),
        days: await page.locator('main section[aria-label] > div:first-child').allInnerTexts(),
        line: await line(page).allInnerTexts(),
        dated: await datedRows(page).count(),
      };
    };
    const filtered = await look(`/transakcje?miesiac=${month}&bez=1`);
    const searched = await look(`/transakcje?miesiac=${month}&q=${marker}`);
    expect(filtered.months).toHaveLength(2);
    expect(filtered.days.length).toBeGreaterThan(0);
    expect(filtered.line).toEqual(['65 transakcji w całej historii · −65,00 zł']);
    expect(searched).toEqual(filtered);
  });

  test('#231 A3: no row date in Po kategoriach while narrowed; sorts 3–4 keep dates and no day lines; the line shows in every sort', async ({ page }) => {
    for (const narrowing of [`q=${marker}`, 'bez=1']) {
      await gotoHydrated(page, `/transakcje?miesiac=${month}&sort=kategorie&${narrowing}`);
      await expect(page.locator('main li')).toHaveCount(55);
      await expect(datedRows(page)).toHaveCount(0);
      await expect(page.locator(`[data-month-header="${month}"]`)).toContainText('−55,00 zł');
      await expect(line(page)).toContainText('55 transakcji w ');
      await expect(line(page)).not.toContainText('w całej historii');
      for (const sort of ['kwota-malejaco', 'kwota-rosnaco']) {
        await gotoHydrated(page, `/transakcje?miesiac=${month}&sort=${sort}&${narrowing}`);
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); // the amount sorts page by 50 too
        await expect(page.locator('main li')).toHaveCount(55);
        await expect(page.locator('main section[aria-label]')).toHaveCount(0);
        await expect(datedRows(page)).toHaveCount(55);
        await expect(line(page)).toContainText('55 transakcji w ');
      }
    }
    // Po kategoriach not narrowed: no date either, no line.
    await gotoHydrated(page, `/transakcje?miesiac=${month}&sort=kategorie`);
    await expect(page.locator('main li')).toHaveCount(55);
    await expect(datedRows(page)).toHaveCount(0);
    await expect(line(page)).toHaveCount(0);
  });

  test('#231 Narrowed: zmienione on a closed month turns the extras on; on an open month it does not', async ({ page }) => {
    // Closed an hour ago: every invented row of the older month was inserted after it, so all 10 are „zmienione”.
    await sql`insert into public.closed_months (month, closed_by, closed_at)
      values (${`${older}-01`}, ${fixtures().member.id}, clock_timestamp() - interval '1 hour')`;
    await gotoHydrated(page, `/transakcje?miesiac=${older}&zmienione=1`);
    await expect(page.locator('[data-filter-button=top] [data-filter-count]')).toHaveText('1');
    await expect(line(page)).toContainText('10 transakcji w ');
    await expect(line(page)).toContainText(' · −10,00 zł');
    await expect(page.locator(`[data-month-header="${older}"]`)).toContainText('−10,00 zł');
    await expect(datedRows(page)).toHaveCount(0);
    // The current month is open: zmienione is ignored and counts nothing.
    await gotoHydrated(page, `/transakcje?miesiac=${month}&zmienione=1`);
    await expect(page.locator('main li').first()).toBeVisible();
    await expect(page.locator('[data-filter-count]')).toHaveCount(0);
    await expect(line(page)).toHaveCount(0);
    await expect(page.locator(`[data-month-header="${month}"] span`)).toHaveCount(0);
  });

  test('§4.9 pressed: filter, clear and compact arrows paint without moving', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 393, height: 852 }, storageState: STATE_PATHS.member });
    try {
      const p = await context.newPage();
      await gotoHydrated(p, `/transakcje?miesiac=${month}&q=${marker}`);
      const targets = [p.locator('[data-filter-button=top]'), p.getByRole('button', { name: 'Wyczyść wyszukiwanie' })];
      for (let n = 0; n < 2; n++) {
        if (n === 1) {
          await p.evaluate(() => window.scrollTo(0, 300));
          await expect(bar(p)).toBeVisible();
          targets.splice(0, targets.length, bar(p).locator('[data-filter-button=bar]'), bar(p).getByRole('button', { name: 'Poprzedni miesiąc' }));
        }
        for (const target of targets) {
          const box = (await target.boundingBox())!;
          await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await p.mouse.down();
          await expect(target).toHaveCSS('background-color', 'rgb(239, 235, 223)');
          expect(await target.boundingBox()).toEqual(box);
          await p.mouse.move(0, 0); await p.mouse.up(); // release outside, no navigation
        }
      }
    } finally { await context.close(); }
  });

  test('AC24 display: one-month locative, currency dash, no-match zero; typing waits then replaces address', async ({ page }) => {
    await sql`update public.transactions set currency = 'EUR' where merchant_display = ${`${marker}-0`}`;
    await gotoHydrated(page, `/transakcje?miesiac=${month}&zakres=miesiac&q=${marker}`);
    await expect(line(page)).toContainText('55 transakcji');
    await expect(line(page)).not.toContainText('w całej historii');
    await expect(line(page)).toContainText(' · —');
    await expect(page.locator(`[data-month-header="${month}"]`)).toContainText('—');
    const history = await page.evaluate(() => window.history.length);
    await page.getByRole('searchbox').fill('Invented-no-match');
    expect(new URL(page.url()).searchParams.get('q')).toBe(marker);
    await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('Invented-no-match');
    expect(await page.evaluate(() => window.history.length)).toBe(history);
    await expect(line(page)).toContainText('0 transakcji');
    await expect(page.getByText('Nic nie pasuje', { exact: true })).toBeVisible();
  });
});

// #111 verifier: browser-only wiring/history; calculations remain in Vitest.
// Dates follow today; this block owns invented fixtures and restores the snapshot.
test.describe('list-6 filters flow', () => {
  const month = warsawToday().slice(0, 7);
  const previous = new Date(`${month}-01T12:00:00Z`);
  previous.setUTCDate(0);
  const older = previous.toISOString().slice(0, 10);
  let cats: string[] = [];
  let retired = '';
  let account = '';

  test.beforeAll(async () => {
    await resetHousehold();
    cats = [];
    for (let i = 0; i < 8; i++) {
      const id = await category(sql, `Verifier category ${i}`);
      cats.push(id);
      await bankRow(sql, `VF-${i}`, { categoryId: id, amount: (i + 1) * 10000 });
    }
    retired = await category(sql, 'Verifier retired', { active: false });
    account = fixtures().ids.accounts!;
    await bankRow(sql, 'VF-OLDER', { date: older, categoryId: cats[0], amount: 15000 });
    const ancient = new Date(`${older.slice(0, 7)}-01T12:00:00Z`);
    ancient.setUTCDate(0);
    await bankRow(sql, 'VF-ANCIENT', { date: ancient.toISOString().slice(0, 10), categoryId: cats[0], amount: 500 });
    await bankRow(sql, 'VF-INCOME', { direction: 'CRDT', categoryId: cats[0], amount: 15000 });
    await bankRow(sql, 'VF-LARGE', { categoryId: cats[0], amount: 100050 });
  });
  test.afterAll(async () => { await resetHousehold(); });

  async function open(page: Page, query = `miesiac=${month}&q=VF-`) {
    await gotoHydrated(page, '/wiecej');
    await page.getByRole('link', { name: 'Transakcje', exact: true }).click();
    await expect(page).toHaveURL(/\/transakcje(?:\?|$)/);
    await expect(page.getByRole('searchbox', { name: 'Szukaj w całej historii' })).toBeVisible();
    // Establish an exact list address without adding a history entry.
    await page.evaluate(url => window.history.replaceState(null, '', url), `/transakcje?${query}`);
    await reloadHydrated(page);
    await page.locator('[data-filter-button=top]').click();
    await expect(page.getByRole('heading', { name: 'Filtry', exact: true })).toBeVisible();
  }
  async function picker(page: Page) {
    await page.getByRole('region', { name: 'Kategoria', exact: true }).getByRole('link').click();
    await expect(page.getByRole('heading', { name: 'Kategorie', exact: true })).toBeVisible();
  }

  test('AC11 current address populates every section; static route and no tabs', async ({ page }) => {
    await open(page, `miesiac=${month}&konto=${account}&konto=gotowka&kategoria=${cats[0]}&kierunek=wydatki&od=100&do=200&komentarz=1&bez=1&wlasne=1&bez-pary=1`);
    for (const name of ['Sortowanie', 'Kierunek', 'Konto · można kilka', 'Kategoria', 'Kwota (bez znaku)', 'Inne']) {
      await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('radio', { name: 'Wydatki' })).toBeChecked();
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(2);
    await expect(page.getByRole('region', { name: 'Kategoria', exact: true })).toContainText('Verifier category 0');
    await expect(page.getByRole('textbox', { name: 'Kwota od' })).toHaveValue('100');
    await expect(page.getByRole('textbox', { name: 'Kwota do' })).toHaveValue('200');
    await expect(page.getByRole('switch', { checked: true })).toHaveCount(4);
    await expect(page.getByRole('link', { name: 'Więcej', exact: true })).toHaveCount(0);
    expect(await page.getByRole('textbox', { name: 'Kwota od' }).evaluate(el => getComputedStyle(el).fontSize)).toBe('16px');
  });

  for (const back of [false, true]) test(`AC12 several filters apply across months using ${back ? 'browser Back' : 'Pokaż wyniki'}`, async ({ page }) => {
    await open(page);
    await page.getByRole('radio', { name: 'Wydatki' }).click();
    await page.getByRole('textbox', { name: 'Kwota od' }).fill('100');
    await page.getByRole('textbox', { name: 'Kwota do' }).fill('150');
    if (back) await page.goBack();
    else await page.getByRole('button', { name: 'Pokaż wyniki' }).click();
    await expect(page).toHaveURL(/\/transakcje\?/);
    await expect(page.getByText('VF-0', { exact: true })).toBeVisible();
    await expect(page.getByText('VF-OLDER', { exact: true })).toBeVisible();
    await expect(page.getByText('VF-INCOME', { exact: true })).toHaveCount(0);
    await expect(page.getByText('VF-1', { exact: true })).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/wiecej$/);
  });

  test('AC18 clear stays on screen, resets all filters but preserves sort and search', async ({ page }) => {
    await open(page, `miesiac=${month}&q=VF-&sort=kwota-rosnaco&zakres=miesiac&konto=${account}&kategoria=${cats[0]}&kierunek=wydatki&od=1&do=200&komentarz=1&bez=1&wlasne=1&bez-pary=1`);
    await page.getByRole('button', { name: 'Wyczyść' }).click();
    await expect(page.getByRole('heading', { name: 'Filtry', exact: true })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Wszystkie', exact: true })).toBeChecked();
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0);
    await expect(page.getByRole('switch', { checked: true })).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Kwota od' })).toHaveValue('');
    await expect(page.getByRole('textbox', { name: 'Kwota do' })).toHaveValue('');
    await expect(page.getByRole('region', { name: 'Kategoria', exact: true })).toContainText('Wszystkie kategorie');
    const url = new URL(page.url());
    expect(url.searchParams.get('sort')).toBe('kwota-rosnaco');
    expect(url.searchParams.get('q')).toBe('VF-');
    expect(url.searchParams.has('zakres')).toBe(false);
  });

  test('AC20/AC21 sort sheet chooses largest first in the selected month only', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'Chronologicznie', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Sortuj' });
    await expect(sheet.getByRole('radio')).toHaveCount(4);
    await expect(sheet.getByRole('radio', { checked: true })).toContainText('Chronologicznie');
    await sheet.getByRole('radio', { name: /Po kwocie — od największej/ }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Po kwocie — od największej', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Pokaż wyniki' }).click();
    await expect(page).toHaveURL(/sort=kwota-malejaco/);
    await expect(page.getByText('VF-LARGE', { exact: true })).toBeVisible();
    await expect(page.getByText('VF-OLDER', { exact: true })).toHaveCount(0);
    await expect(page.locator('main li').first()).toContainText('VF-LARGE');
    const labels = (await page.locator('main li').allTextContents()).map(text => text.match(/^VF-(?:LARGE|INCOME|[0-7])/)?.[0]);
    expect(labels).toEqual(['VF-LARGE', 'VF-7', 'VF-6', 'VF-5', 'VF-4', 'VF-3', 'VF-2', 'VF-1', 'VF-INCOME', 'VF-0']);
  });

  test('AC22/AC23 picker search, eight tiles, groups and two-category OR; no write requests', async ({ page }) => {
    await open(page);
    await picker(page);
    await expect(page.getByRole('region', { name: 'Najczęstsze' }).getByRole('checkbox')).toHaveCount(8);
    await expect(page.getByText('Zapamiętaj sprzedawcę')).toHaveCount(0);
    const writes: string[] = [];
    page.on('request', request => { if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(`${request.method()} ${new URL(request.url()).pathname}`); });
    await page.getByRole('searchbox').fill('Verifier category 0');
    await page.getByRole('checkbox', { name: 'Verifier category 0', exact: true }).click();
    await page.getByRole('searchbox').fill('Verifier category 1');
    await page.getByRole('checkbox', { name: 'Verifier category 1', exact: true }).click();
    await page.getByRole('button', { name: 'Gotowe · 2', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Kategoria', exact: true })).toContainText('Verifier category 0, Verifier category 1');
    await page.getByRole('button', { name: 'Pokaż wyniki' }).click();
    await expect(page.getByText('VF-0', { exact: true })).toBeVisible();
    await expect(page.getByText('VF-1', { exact: true })).toBeVisible();
    await expect(page.getByText('VF-2', { exact: true })).toHaveCount(0);
    expect(writes).toEqual([]);
  });

  for (const clear of [false, true]) test(`picker browser Back preserves ${clear ? 'cleared' : 'new'} selection`, async ({ page }) => {
    await open(page, `miesiac=${month}&q=VF-&kategoria=${cats[0]}`);
    await picker(page);
    if (clear) await page.getByRole('button', { name: 'Wyczyść' }).click();
    else {
      await page.getByRole('searchbox').fill('Verifier category 1');
      await page.getByRole('checkbox', { name: 'Verifier category 1', exact: true }).click();
    }
    await page.goBack();
    await expect(page.getByRole('region', { name: 'Kategoria', exact: true })).toContainText(clear ? 'Wszystkie kategorie' : 'Verifier category 0, Verifier category 1');
  });

  test('reload keeps pending amount; browser Back applies it; invalid and reversed ranges', async ({ page }) => {
    await open(page);
    await page.getByRole('textbox', { name: 'Kwota od' }).fill('1 000,5');
    await expect(page).toHaveURL(/od=1000.5/);
    await reloadHydrated(page);
    await expect(page.getByRole('textbox', { name: 'Kwota od' })).toHaveValue('1000,5');
    await page.goBack();
    await expect(page.getByText('VF-LARGE', { exact: true })).toBeVisible();
    await expect(page.getByText('VF-0', { exact: true })).toHaveCount(0);
    await page.locator('[data-filter-button=top]').click();
    await page.getByRole('textbox', { name: 'Kwota od' }).fill('abc');
    expect(new URL(page.url()).searchParams.has('od')).toBe(false);
    await page.getByRole('textbox', { name: 'Kwota od' }).fill('200');
    await page.getByRole('textbox', { name: 'Kwota do' }).fill('100');
    await page.getByRole('button', { name: 'Pokaż wyniki' }).click();
    await expect(page.getByText('Nic nie pasuje', { exact: true })).toBeVisible();
  });

  test('inactive category is first, selected, and can be removed', async ({ page }) => {
    await open(page, `miesiac=${month}&kategoria=${retired}`);
    await picker(page);
    await expect(page.getByRole('checkbox').first()).toHaveText('Verifier retired');
    await expect(page.getByRole('checkbox').first()).toBeChecked();
    await page.getByRole('checkbox').first().click();
    await page.getByRole('button', { name: 'Gotowe', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Kategoria', exact: true })).toContainText('Wszystkie kategorie');
  });

  test('AC28 switches changed/gaps off and returns to the stream', async ({ page }) => {
    await setClosed(sql, older.slice(0, 7), true);
    try {
      await open(page, `miesiac=${older.slice(0, 7)}&q=VF-&zakres=miesiac&zmienione=1&bez-pary=1`);
      await expect(page.getByRole('switch', { name: 'Zmieniono po zamknięciu' })).toBeChecked();
      await expect(page.getByRole('switch', { name: 'Bez drugiej strony' })).toBeChecked();
      await page.getByRole('switch', { name: 'Zmieniono po zamknięciu' }).click();
      await page.getByRole('switch', { name: 'Bez drugiej strony' }).click();
      await page.getByRole('button', { name: 'Pokaż wyniki' }).click();
      await expect(page.getByText('VF-ANCIENT', { exact: true })).toBeVisible();
      expect(new URL(page.url()).searchParams.has('zakres')).toBe(false);
    } finally { await setClosed(sql, older.slice(0, 7), false); }
  });

  test('direct filters URL with clean storage pushes the list', async ({ page }) => {
    await gotoHydrated(page, '/wiecej');
    await gotoHydrated(page, `/transakcje/filtry?miesiac=${month}&q=VF-`);
    await page.getByRole('radio', { name: 'Wpływy' }).click();
    await page.getByRole('button', { name: 'Pokaż wyniki' }).click();
    await expect(page).toHaveURL(/\/transakcje\?/);
    await expect(page.getByText('VF-INCOME', { exact: true })).toBeVisible();
    await expect(page.getByText('VF-0', { exact: true })).toHaveCount(0);
  });

  test('typed identical pending URL must not reuse a stale list origin', async ({ page }) => {
    await open(page);
    await page.getByRole('radio', { name: 'Wpływy' }).click();
    const pending = page.url();
    // Leave without applying, keeping the abandoned record in this tab.
    await gotoHydrated(page, '/wiecej');
    await gotoHydrated(page, pending);
    await page.getByRole('button', { name: 'Pokaż wyniki' }).click();
    await expect(page).toHaveURL(/\/transakcje\?/);
    await expect(page.getByText('VF-INCOME', { exact: true })).toBeVisible();
  });
  test('typed different URL discards abandoned filters', async ({ page }) => {
    await open(page);
    await page.getByRole('radio', { name: 'Wpływy' }).click();
    await gotoHydrated(page, '/wiecej');
    await gotoHydrated(page, `/transakcje/filtry?miesiac=${month}&q=VF-&kierunek=wydatki`);
    await page.getByRole('button', { name: 'Pokaż wyniki' }).click();
    await expect(page).toHaveURL(/kierunek=wydatki/);
    await expect(page.getByText('VF-0', { exact: true })).toBeVisible();
  });

  test('stale picker hand-back must not overwrite a different typed filters URL', async ({ page }) => {
    await gotoHydrated(page, '/wiecej');
    // A hand-back interrupted before its parent was restored; a fresh typed URL wins.
    await page.evaluate(({ month, cat }) => sessionStorage.setItem('finhub:filters-flow', JSON.stringify({
      from: `miesiac=${month}&q=VF-`, pending: `miesiac=${month}&q=VF-&kategoria=${cat}`,
      child: false, returning: true, entered: true,
    })), { month, cat: cats[0] });
    await gotoHydrated(page, `/transakcje/filtry?miesiac=${month}&q=VF-&kierunek=wplywy`);
    await expect(page.getByRole('radio', { name: 'Wpływy' })).toBeChecked();
    await expect(page.getByRole('region', { name: 'Kategoria', exact: true })).toContainText('Wszystkie kategorie');
  });

  // Standard wave B (AC50, V11/V18; Field/README „Look”): the category search is the Field primitive, which has no
  // pressed fill — a press focuses it and its border turns `accent` (#1f6f5c); it still moves nothing.
  test('§4.9 category search field answers a press (Field: accent border on focus), moving nothing', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 393, height: 852 }, storageState: STATE_PATHS.member });
    try {
      const page = await context.newPage();
      await open(page);
      await picker(page);
      const field = page.getByRole('searchbox').locator('..');
      const box = (await field.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      try {
        await expect(field).toHaveCSS('border-top-color', 'rgb(31, 111, 92)');
        await expect(page.getByRole('searchbox')).toBeFocused();
        expect(await field.boundingBox()).toEqual(box);
      } finally { await page.mouse.up(); }
    } finally { await context.close(); }
  });

});

// Package 6 C: browser-only proof of the label, selection wiring, same drawer/segments,
// the explanation's phone placement and one happy bulk categorisation. State is Vitest's job.
test.describe('Package 6 C selection', () => {
  test.beforeEach(async () => { await resetHousehold(); });
  test.afterEach(async ({page}) => { await page.goto('about:blank'); await resetHousehold(); });
  test('AC8 AC9 AC10: narrowed select-all crosses months, opens the same three modes and places the complete note above Save', async ({page}) => {
    const today=warsawToday(), current=today.slice(0,7);
    const past=new Date(Date.UTC(Number(current.slice(0,4)),Number(current.slice(5,7))-2,1)).toISOString().slice(0,7);
    const cat=await category(sql,'Invented P6 browser category');
    await bankRow(sql,'Invented P6 browser current',{date:today,categoryId:cat});
    await bankRow(sql,'Invented P6 browser past',{date:`${past}-02`});
    await bankRow(sql,'Invented not matched',{date:today});
    await gotoHydrated(page,'/transakcje?q=Invented%20P6%20browser');
    await expect(page.locator('main > p').filter({hasText:/transakcj/})).toContainText('2 transakcje');
    await longPress(row(page,'Invented P6 browser current'));
    await expect(page.getByRole('button',{name:'Wszystkie bez kategorii',exact:true})).toHaveCount(0);
    await page.getByRole('button',{name:'Zaznacz wszystkie',exact:true}).click();
    await expect(page.getByText('Zaznaczono 2',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Przypisz · 2',exact:true}).click();
    const drawer=page.getByRole('dialog',{name:'Kategoria zaznaczonych'});
    await expect(drawer).toBeVisible();
    for(const name of ['Kategoria','Pozycja','Jednorazowe']) await expect(drawer.getByRole('tab',{name,exact:true})).toBeVisible();
    await drawer.getByRole('tab',{name:'Jednorazowe',exact:true}).click();
    const flag=page.getByRole('dialog',{name:'Oznacz zaznaczone jako jednorazowe'});
    const note=flag.locator('[data-bulk-one-off-note]');
    await expect(note).toHaveText('Jednorazowy wydatek nie liczy się do planu swojej kategorii — zobaczysz go osobno pod kategorią i w „Nieplanowane”. Plan na kolejny rok go pominie.'); // #216: renamed
    await note.scrollIntoViewIfNeeded();
    const n=await note.boundingBox(), b=await flag.locator('[data-bulk-save]').boundingBox();
    expect(n).not.toBeNull();expect(b).not.toBeNull();expect(n!.y+n!.height).toBeLessThanOrEqual(b!.y);
    expect(n!.x).toBeGreaterThanOrEqual(0);expect(n!.x+n!.width).toBeLessThanOrEqual(393);expect(b!.y+b!.height).toBeLessThanOrEqual(852);
    await flag.getByRole('tab',{name:'Pozycja',exact:true}).click();
    await expect(page.locator('[data-bulk-one-off-note]')).toHaveCount(0);
    await page.getByRole('tab',{name:'Kategoria',exact:true}).click();
    await choose(page.getByRole('dialog',{name:'Kategoria zaznaczonych'}),'Invented P6 browser category');
    await expect(page.getByRole('button',{name:'Cofnij',exact:true})).toBeVisible();
    await expect(row(page,'Invented P6 browser past')).toContainText('Invented P6 browser category');
  });
  test('AC9: filter alone uses all route; no filter/search preserves old button and old route',async({page})=>{
    const today=warsawToday();await bankRow(sql,'Invented P6 legacy',{date:today});
    for(const [query,label,path] of [['?kierunek=wydatki','Zaznacz wszystkie','wszystkie'],['','Wszystkie bez kategorii','bez-kategorii']] as const) {
      await gotoHydrated(page,`/transakcje${query}`);await longPress(row(page,'Invented P6 legacy'));
      const sent=page.waitForRequest(r=>new URL(r.url()).pathname===`/transakcje/${path}`);
      await page.getByRole('button',{name:label,exact:true}).click();await sent;
      await expect(page.getByRole('button',{name:label,exact:true})).toBeEnabled();
      await page.getByRole('button',{name:'Anuluj',exact:true}).click();
    }
  });
});

test("#209: a list emptied by a pick shows the row again after Cofnij, without leaving the screen", async ({ page }) => {
  const marker = `invented-209-${crypto.randomUUID().slice(0, 8)}`;
  const chosen = `${marker}-cat`;
  await category(sql, chosen);
  const label = `${marker}-only`;
  const id = await bankRow(sql, label, { date: "2026-07-12" });
  await gotoHydrated(page, `/transakcje?miesiac=2026-07&bez=1&q=${marker}`);
  await row(page, label).getByRole("button", { name: "Bez kategorii", exact: true }).click();
  await choose(categoryScreen(page), chosen);
  await expect(row(page, label)).toHaveCount(0);
  await page.getByRole("button", { name: "Cofnij" }).click();
  await expect.poll(async () => (await sql`select category_id from public.transactions where id = ${id}`)[0]!.category_id).toBeNull();
  await expect(row(page, label)).toBeVisible();
  await expect(row(page, label).getByRole("button", { name: "Bez kategorii", exact: true })).toBeVisible();
});

test("#213 T11: selecting more rows than a bulk action takes says so and keeps the actions off", async ({ page }) => {
  const marker = `invented-213-${crypto.randomUUID().slice(0, 8)}`;
  const f = fixtures();
  // 2001 rows in one month, one statement; the shared bulk limit is 2000.
  await sql`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status, amount_minor,
     currency, direction, raw_payload_id, merchant_display)
    select ${f.ids.accounts!}, 'invented-213-' || g || '-' || ${marker}, '2026-03-10', '2026-03-10', '2026-03-10', 'BOOK',
      100 + g, 'PLN', 'DBIT', ${f.ids.raw_payloads!}, ${marker} || ' ' || g
    from generate_series(1, 2001) as g`;
  try {
    await gotoHydrated(page, `/transakcje?miesiac=2026-03&q=${marker}`);
    await longPress(page.locator("main li").filter({ hasText: marker }).first());
    await page.getByRole("button", { name: "Zaznacz wszystkie" }).click();
    // /pm-cpo's after-review split: the count alone on top, the reason above the disabled actions.
    await expect(page.getByRole("status").filter({ hasText: /^Zaznaczono 2001$/ })).toBeVisible();
    await expect(page.locator("[data-bulk-limit-note]")).toHaveText("Naraz najwyżej 2000 — zawęź filtr");
    await expect(page.getByRole("button", { name: /^Przypisz ·/ })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Oznacz jako przelew własny" })).toBeDisabled();
    const out = process.env["FINHUB_SHOT_DIR"];
    if (out) await page.screenshot({ path: `${out}/213-over-limit.png` });
    await page.getByRole("button", { name: "Odznacz wszystko" }).click();
    await expect(page.getByRole("status").filter({ hasText: /^Zaznaczono 0$/ })).toBeVisible();
    await page.locator("main li").filter({ hasText: marker }).first().getByRole("checkbox").click();
    await expect(page.getByRole("status").filter({ hasText: /^Zaznaczono 1$/ })).toBeVisible();
    await expect(page.locator("[data-bulk-limit-note]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Przypisz ·/ })).toBeEnabled();
  } finally {
    await sql`delete from public.transactions where entry_reference like ${`invented-213-%-${marker}`}`;
  }
});

// ---- HM4 #230: browser-only gesture, highlight and toast behaviour -------------------------------
// Stored state and refusals are tested directly in tests/seen-db/swipe-seen-230*.test.ts.
async function seenSwipeFixture() {
  const f = fixtures();
  const users = [f.member.id, f.homeMember.id];
  const before = await sql`select user_id,baseline::text,seen_at::text from member_seen where user_id in ${sql(users)}`;
  const label = `Invented HM4 ${crypto.randomUUID().slice(0, 8)}`;
  const id = await bankRow(sql, label);
  for (const user of users) await newSince(sql, user);
  return { id, label, async cleanup() {
    await sql`delete from transactions where id=${id}`;
    await sql`delete from activity_log where entity_id=${id}`;
    await sql`delete from member_seen where user_id in ${sql(users)}`;
    for (const old of before) await sql`insert into member_seen(user_id,baseline,seen_at) values (${old.user_id},${old.baseline}::text::timestamptz,${old.seen_at}::text::timestamptz)`;
  } };
}
const seenFailure = (page: Page) => page.getByRole('alert').filter({ hasText:'Nie udało się zapisać — spróbuj ponownie' });
const seenStatus = (page: Page) => page.getByRole('status').filter({ hasText:'Oznaczono jako widziane.' });
const actionResponse = (page: Page) => page.waitForResponse(r => r.request().method() === 'POST' && !!r.request().headers()['next-action']);

for (const surface of ['Home', 'Transakcje']) {
  test(`#230 HM4 AC1–3 ${surface}: right swipe and Cofnij change only my highlight, including after reload`, async ({ page, browser }) => {
    const f = await seenSwipeFixture();
    const other = await contextAs(browser, 'homeMember');
    const path = surface === 'Home' ? '/' : `/transakcje?miesiac=${warsawToday().slice(0,7)}&q=${encodeURIComponent(f.label)}`;
    try {
      const p = await other.newPage();
      await gotoHydrated(page, path); await gotoHydrated(p, path);
      await expect(row(page, f.label)).toHaveAttribute('data-new','true');
      await expect(row(p, f.label)).toHaveAttribute('data-new','true');
      await swipe(row(page, f.label),150,221); // just below today's 72px threshold
      await expect(row(page, f.label)).toHaveAttribute('data-new','true');
      await expect(seenStatus(page)).toHaveCount(0);
      const marked = actionResponse(page);
      await swipe(row(page, f.label),150,222); // exactly today's threshold
      await marked;
      await expect(row(page, f.label)).not.toHaveAttribute('data-new','true');
      await expect(seenStatus(page)).toContainText('Oznaczono jako widziane.');
      await expect(seenStatus(page).getByRole('button', { name:'Cofnij' })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await reloadHydrated(p);
      await expect(row(p, f.label)).toHaveAttribute('data-new','true');
      const undone = actionResponse(page);
      await seenStatus(page).getByRole('button', { name:'Cofnij' }).click();
      await undone;
      await expect(row(page, f.label)).toHaveAttribute('data-new','true');
      await expect(seenStatus(page)).toHaveCount(0);
      await reloadHydrated(page); await reloadHydrated(p);
      await expect(row(page, f.label)).toHaveAttribute('data-new','true');
      await expect(row(p, f.label)).toHaveAttribute('data-new','true');
    } finally { await other.close(); await f.cleanup(); }
  });
}

test('#230 HM4 AC4: a fresh details mark and my own cash row cannot move right; left still works', async ({ page }) => {
  const f = await seenSwipeFixture();
  const cashLabel = `${f.label} cash`;
  const cashId = await cashRow(sql,cashLabel);
  const path = `/transakcje?miesiac=${warsawToday().slice(0,7)}&q=${encodeURIComponent(f.label)}`;
  try {
    await gotoHydrated(page, `/transakcje/${f.id}`); // actual details mark, not a fabricated seen flag
    await expect(page.locator('[data-details-title]')).toHaveText(f.label);
    await gotoHydrated(page,path);
    for (const label of [f.label,cashLabel]) {
      const target = row(page,label);
      await expect(target).not.toHaveAttribute('data-new','true');
      // Observe while the finger is down, not just after the row has sprung back.
      await target.evaluate(el => {
        el.setPointerCapture = () => {};
        for (const [type,x] of [['pointerdown',150],['pointermove',250]] as const)
          el.dispatchEvent(new PointerEvent(type,{ bubbles:true,isPrimary:true,button:0,pointerId:11,pointerType:'touch',clientX:x,clientY:300 }));
      });
      await expect(target.locator('[data-swipe-panel=seen]')).toHaveCount(0);
      expect(await target.locator(':scope > div').last().evaluate(el => getComputedStyle(el).transform)).toBe('none');
      await target.dispatchEvent('pointerup',{ isPrimary:true,button:0,pointerId:11,pointerType:'touch',clientX:250,clientY:300 });
      await expect(seenStatus(page)).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await swipe(row(page,f.label),260,160);
    await expect(comment(page)).toBeVisible();
  } finally {
    await sql`delete from transactions where id=${cashId}`;
    await sql`delete from activity_log where entity_id=${cashId}`;
    await f.cleanup();
  }
});

test('#230 HM4 adversarial: failed mark restores highlight and existing failed toast', async ({ page }) => {
  const f = await seenSwipeFixture();
  try {
    await gotoHydrated(page,`/transakcje?miesiac=${warsawToday().slice(0,7)}&q=${encodeURIComponent(f.label)}`);
    await expect(row(page,f.label)).toHaveAttribute('data-new','true');
    await sql`revoke insert on transaction_cleared from authenticated`;
    await swipe(row(page,f.label),150,250);
    await expect(seenFailure(page)).toHaveText('Nie udało się zapisać — spróbuj ponownie');
    await expect(row(page,f.label)).toHaveAttribute('data-new','true');
    await expect(page.getByRole('button',{name:'Cofnij'})).toHaveCount(0);
  } finally { await sql`grant insert on transaction_cleared to authenticated`; await f.cleanup(); }
});

test('#230 HM4 adversarial: undo after another tab removed the mark shows no error and restores highlight', async ({ page }) => {
  const f = await seenSwipeFixture();
  try {
    await gotoHydrated(page,`/transakcje?miesiac=${warsawToday().slice(0,7)}&q=${encodeURIComponent(f.label)}`);
    const marked = actionResponse(page);
    await swipe(row(page,f.label),150,250);
    await marked; // the UI action finished, before the other tab's simulated undo
    await expect(seenStatus(page)).toBeVisible();
    await sql`delete from transaction_cleared where user_id=${fixtures().member.id} and transaction_id=${f.id}`;
    const undone = actionResponse(page);
    await seenStatus(page).getByRole('button',{name:'Cofnij'}).click();
    await undone;
    await expect.soft(seenFailure(page)).toHaveCount(0,{timeout:1000});
    await expect(row(page,f.label)).toHaveAttribute('data-new','true');
  } finally { await f.cleanup(); }
});

test('#230 HM4 toast offers Cofnij for four seconds and then expires; mark persists on reload', async ({ page }) => {
  const f = await seenSwipeFixture();
  try {
    await gotoHydrated(page,`/transakcje?miesiac=${warsawToday().slice(0,7)}&q=${encodeURIComponent(f.label)}`);
    const marked = actionResponse(page);
    await swipe(row(page,f.label),150,250);
    await marked;
    await expect(seenStatus(page)).toBeVisible();
    await page.waitForTimeout(3000);
    await expect(seenStatus(page).getByRole('button',{name:'Cofnij'})).toBeVisible();
    await expect(seenStatus(page)).toHaveCount(0,{timeout:2000});
    await reloadHydrated(page);
    await expect(row(page,f.label)).not.toHaveAttribute('data-new','true');
  } finally { await f.cleanup(); }
});

// ---- #230 HM4, round 1b verifier (Claude): adversarial cases the brief names -----------------------
const marksOf = (userId: string, id: string) =>
  sql<{ cleared_at: string }[]>`select cleared_at::text from transaction_cleared where user_id=${userId} and transaction_id=${id}`;

test('#230 HM4 adversarial: Cofnij tapped before the mark has been written still takes back that mark', async ({ page }) => {
  const f = await seenSwipeFixture();
  let held = 0;
  await page.route(() => true, async route => {
    const r = route.request();
    if (r.method() === 'POST' && r.headers()['next-action'] && held === 0) {
      held += 1;
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    await route.continue();
  });
  try {
    await gotoHydrated(page,`/transakcje?miesiac=${warsawToday().slice(0,7)}&q=${encodeURIComponent(f.label)}`);
    await expect(row(page,f.label)).toHaveAttribute('data-new','true');
    await swipe(row(page,f.label),150,250);
    await expect(row(page,f.label)).not.toHaveAttribute('data-new','true');
    // Tapped while the write is still held back by the route above.
    await seenStatus(page).getByRole('button',{name:'Cofnij'}).click();
    await expect(seenStatus(page)).toHaveCount(0, { timeout: 8000 });
    await expect(seenFailure(page)).toHaveCount(0);
    await expect(row(page,f.label)).toHaveAttribute('data-new','true');
    expect(held).toBe(1);
    await expect.poll(async () => (await marksOf(fixtures().member.id, f.id)).length).toBe(0);
    await reloadHydrated(page);
    await expect(row(page,f.label)).toHaveAttribute('data-new','true');
  } finally { await page.unrouteAll({ behavior: 'ignoreErrors' }); await f.cleanup(); }
});

test('#230 HM4 adversarial: Cofnij never takes back a fresh mark the swipe did not add', async ({ page }) => {
  const f = await seenSwipeFixture();
  try {
    await gotoHydrated(page,`/transakcje?miesiac=${warsawToday().slice(0,7)}&q=${encodeURIComponent(f.label)}`);
    await expect(row(page,f.label)).toHaveAttribute('data-new','true');
    // The member cleared it in another tab 5 s ago (fresh enough for the delete policy) after this list loaded.
    await sql`insert into transaction_cleared(user_id,transaction_id,cleared_at)
      values (${fixtures().member.id},${f.id},now()-interval '5 seconds')`;
    const before = await marksOf(fixtures().member.id, f.id);
    const marked = actionResponse(page);
    await swipe(row(page,f.label),150,250);
    await marked;
    await expect(seenStatus(page)).toContainText('Oznaczono jako widziane.');
    const cofnij = seenStatus(page).getByRole('button',{name:'Cofnij'});
    if (await cofnij.count() > 0) await cofnij.click({ timeout: 1000 }).catch(() => {});
    await page.waitForTimeout(1000);
    expect(await marksOf(fixtures().member.id, f.id)).toEqual(before);
  } finally { await f.cleanup(); }
});

test('#230 HM4 adversarial: a double tap on Cofnij undoes once, shows no error, and touches no other row', async ({ page }) => {
  const f = await seenSwipeFixture();
  const neighbour = `${f.label} neighbour`;
  const neighbourId = await bankRow(sql, neighbour);
  try {
    await sql`insert into transaction_cleared(user_id,transaction_id,cleared_at)
      values (${fixtures().member.id},${neighbourId},now()-interval '3 seconds')`;
    const neighbourBefore = await marksOf(fixtures().member.id, neighbourId);
    const otherBefore = await marksOf(fixtures().homeMember.id, f.id);
    await gotoHydrated(page,`/transakcje?miesiac=${warsawToday().slice(0,7)}&q=${encodeURIComponent(f.label)}`);
    const marked = actionResponse(page);
    await swipe(row(page,f.label),150,250);
    await marked;
    await seenStatus(page).getByRole('button',{name:'Cofnij'}).dblclick();
    await expect(seenStatus(page)).toHaveCount(0, { timeout: 8000 });
    await page.waitForTimeout(1000);
    await expect(seenFailure(page)).toHaveCount(0);
    await expect(row(page,f.label)).toHaveAttribute('data-new','true');
    expect(await marksOf(fixtures().member.id, f.id)).toEqual([]);
    expect(await marksOf(fixtures().member.id, neighbourId)).toEqual(neighbourBefore);
    expect(await marksOf(fixtures().homeMember.id, f.id)).toEqual(otherBefore);
  } finally {
    await sql`delete from transactions where id=${neighbourId}`;
    await sql`delete from activity_log where entity_id=${neighbourId}`;
    await f.cleanup();
  }
});

test('#230 HM4: in selection mode a right swipe on a new row marks nothing', async ({ page }) => {
  const f = await seenSwipeFixture();
  try {
    await gotoHydrated(page,`/transakcje?miesiac=${warsawToday().slice(0,7)}&q=${encodeURIComponent(f.label)}`);
    const target = row(page,f.label);
    await longPress(target);
    await swipe(target,150,250);
    await page.waitForTimeout(1000);
    await expect(seenStatus(page)).toHaveCount(0);
    expect(await marksOf(fixtures().member.id, f.id)).toEqual([]);
  } finally { await f.cleanup(); }
});

// CZĘŚCI AC68/AC78: the full list shows only the whole comment; under a category, that part's comment (the remainder's
// under its category), else the whole; a multi-category filter takes the largest matched part's non-empty comment.
test('CZĘŚCI AC78: full list only whole text; category filter uses that part, remainder and multi-match largest comment',async({page})=>{
  const f=await czSeed(sql,{comments:true,noPlan:true});
  await sql`insert into public.transaction_comments(transaction_id,body,updated_by) values(${f.id},'Whole invented comment',${fixtures().member.id})`;
  const base=`/transakcje?zakres=miesiac&miesiac=${warsawToday().slice(0,7)}`;
  await gotoHydrated(page,base);await expect(row(page,f.tag).locator('[data-comment-line]')).toHaveText('Whole invented comment');
  for(const [categories,text] of [[[f.cats[1]!],'Visible B'],[[f.cats[0]!],'Visible remainder'],[[f.cats[2]!],'Whole invented comment'],[[f.cats[1]!,f.cats[2]!],'Visible B'],[[f.cats[2]!,f.cats[1]!],'Visible B'],[[f.cats[0]!,f.cats[1]!],'Visible remainder']] as [string[],string][]){
    await gotoHydrated(page,`${base}&${categories.map(id=>`kategoria=${id}`).join('&')}`);await expect(row(page,f.tag).locator('[data-comment-line]')).toHaveText(text);
  }
  await czRpc(sql,'save_part_comment',{id:f.id,part:f.cats[2]!,body:'Extra C'});
  await gotoHydrated(page,`${base}&kategoria=${f.cats[2]}`);await expect(row(page,f.tag).locator('[data-comment-line]')).toHaveText('Extra C');
  // The largest matched part (B, 30,00) without a comment: the first non-empty among the matched is the smaller C's.
  const [stored]=await sql`select updated_at::text as v from public.transaction_part_comments where transaction_id=${f.id} and part=${f.cats[1]!}`;
  await czRpc(sql,'save_part_comment',{id:f.id,part:f.cats[1]!,body:'',version:stored!.v});
  await gotoHydrated(page,`${base}&kategoria=${f.cats[1]}&kategoria=${f.cats[2]}`);await expect(row(page,f.tag).locator('[data-comment-line]')).toHaveText('Extra C');
  // Back on the full list: still only the whole comment (AC68).
  await gotoHydrated(page,base);await expect(row(page,f.tag).locator('[data-comment-line]')).toHaveText('Whole invented comment');
});
