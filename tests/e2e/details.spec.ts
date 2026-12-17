/**
 * Transaction details (#102): getting there and back, Ignoruj, not-found and `wroc`, the pending line,
 * the comment in place and in the list's drawer, the phone fit, and what opening clears. Its texts
 * (source, provenance, sublines) are Vitest: tests/transakcje-details/details-view.test.ts.
 */
import { expect, test, type Page } from "@playwright/test";
import {
  STATE_PATHS, addDays, bankRow, category, categoryOf, choose, connect, contextAs, earlierDayOfPreviousMonth, fixtures, gotoHydrated,
  newSince, ownTransferCategory, reloadHydrated, resetHousehold, row, setClosed, swipe, warsawToday,
} from "./_support";
import { czRpc, czSeed, czSplit } from "./_support/czesci";

const sql = connect();
const today = warsawToday();
const month = today.slice(0, 7);
test.use({ storageState: STATE_PATHS.member, locale: "pl-PL", timezoneId: "Europe/Warsaw" });
test.beforeAll(resetHousehold);
test.afterAll(async () => { await sql.end(); });

const token = () => `Invented details ${crypto.randomUUID().slice(0, 8)}`;
const details = (id: string) => `/transakcje/${id}`;
const title = (page: Page) => page.locator("[data-details-title]");

test("details AC21: Home, Transakcje and Miesiąc rows open details, a badge opens the drawer, and back keeps the origin and its month", async ({ page }) => {
  const label = `${token()} navigation`;
  const id = await bankRow(sql, label);
  const previous = `${token()} month preview`;
  const previousId = await bankRow(sql, previous, { date: "2026-04-12" });
  await gotoHydrated(page, "/");
  await row(page, label).click();
  await expect(page).toHaveURL(new RegExp(`/transakcje/${id}\\?wroc=%2F`));
  await expect(title(page)).toHaveText(label);
  await page.locator("[data-back]").click();
  await expect(page).toHaveURL("/");
  await gotoHydrated(page, `/transakcje?miesiac=${month}`);
  await row(page, label).getByRole("button", { name: "Bez kategorii" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/transakcje\\?miesiac=${month}`));
  await page.getByRole("dialog").getByRole("button", { name: "Transakcje" }).click();
  await row(page, label).click();
  await expect(page).toHaveURL(new RegExp(`/transakcje/${id}`));
  await page.locator("[data-back]").click();
  await expect(page).toHaveURL(new RegExp(`/transakcje\\?miesiac=${month}`));
  await gotoHydrated(page, "/miesiac?miesiac=2026-04");
  const preview = page.getByRole("heading", { name: "Bez kategorii w tym miesiącu" }).locator("xpath=ancestor::section");
  await preview.getByText(previous, { exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/transakcje/${previousId}`));
  await page.locator("[data-back]").click();
  await expect(page).toHaveURL("/miesiac?miesiac=2026-04");
});

// Owner, 2026-10-27 (/pm-cpo handoff): the badge is frame P1's tappable pill and opens the category drawer as „Zmień”
// does; the header card has no account-colour strip (gone from the lists, gone here too). Light tier, /cto.
test("details 2026-10-27: the category badge opens the category drawer, categorised or not; the header card has no colour strip", async ({ page }) => {
  const label = `${token()} badge`;
  const cat = await category(sql, `${label} spending`);
  const named = await bankRow(sql, `${label} named`, { categoryId: cat, categorySource: "import" });
  const bare = await bankRow(sql, `${label} bare`);
  for (const [id, text] of [[named, `${label} spending`], [bare, "Bez kategorii"]] as const) {
    await gotoHydrated(page, details(id));
    const badge = page.locator("[data-category-badge]");
    await expect(badge).toHaveText(text);
    await expect(badge).toHaveJSProperty("tagName", "BUTTON");
    // Standard wave B (AC50, B1): the header card is the Card primitive (`role="region"`), whose 1 px `card-line`
    // border runs round all four sides. „No colour strip” is then: the left edge is the same as the others.
    const card = page.getByRole("region", { name: "Transakcja" });
    const edges = await card.evaluate((el) => {
      const s = getComputedStyle(el);
      return { left: [s.borderLeftWidth, s.borderLeftColor], right: [s.borderRightWidth, s.borderRightColor], top: [s.borderTopWidth, s.borderTopColor] };
    });
    expect(edges.left).toEqual(edges.right);
    expect(edges.left).toEqual(edges.top);
    expect(parseFloat(edges.left[0]!)).toBeLessThanOrEqual(1);
    await badge.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByRole("dialog").getByLabel(/Szukaj wśród/)).toBeVisible();
  }
});

test("details AC25/AC26: the Ignoruj switch takes the row out of the totals and back; a closed month's row keeps it enabled (soft close)", async ({ page }) => {
  const label = `${token()} counted`;
  const cat = await category(sql, `${label} spending`);
  const id = await bankRow(sql, label, { categoryId: cat, categorySource: "import" });
  const sums = page.locator("main > p").filter({ hasText: /transakcj/ });
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${encodeURIComponent(label)}`);
  await expect(sums).toContainText("−12,34 zł");
  await gotoHydrated(page, details(id));
  const sw = page.getByRole("switch", { name: "Ignoruj w rozliczeniach" });
  await expect(sw).toHaveAttribute("aria-checked", "false");
  await sw.click();
  await expect(sw).toHaveAttribute("aria-checked", "true");
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${encodeURIComponent(label)}`);
  await expect(sums).not.toContainText("−12,34 zł");
  await gotoHydrated(page, details(id));
  await sw.click();
  await expect(sw).toHaveAttribute("aria-checked", "false");
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${encodeURIComponent(label)}`);
  await expect(sums).toContainText("−12,34 zł");
  const old = await bankRow(sql, `${token()} closed`, { date: "2026-04-12" });
  await setClosed(sql, "2026-04", true);
  await gotoHydrated(page, details(old));
  await expect(page.getByRole("switch", { name: "Ignoruj w rozliczeniach" })).toBeEnabled();
  await setClosed(sql, "2026-04", false);
});

test("details §9/holds AC13/AC12 (#208): malformed, absent and expired ids are not found, a paired hold opens its booked row; a pending hold shows its line, fully on screen; booked rows have none; back stays local", async ({ page }) => {
  const note = "Oczekuje — kwota może się jeszcze zmienić";
  const label = token();
  const pending = await bankRow(sql, `${label} pending`, { status: "HOLD", date: "2026-04-12" });
  const expired = await bankRow(sql, `${label} expired`, { status: "HOLD", holdState: "expired", date: "2026-04-12" });
  const paired = await bankRow(sql, `${label} paired`, { status: "HOLD", holdState: "paired", date: "2026-04-12" });
  const partner = (await sql<{ partner: string }[]>`select paired_with as partner from public.transactions where id = ${paired}`)[0]!.partner;
  const booked = await bankRow(sql, `${label} booked`, { date: "2026-04-12" });
  // #208: a push for a hold carries the hold's id; once paired, the link lands on the booked row (with `wroc` kept).
  await gotoHydrated(page, `${details(paired)}?wroc=${encodeURIComponent("/")}`);
  await expect(page).toHaveURL(new RegExp(`/transakcje/${partner}\\?wroc=%2F$`));
  await expect(title(page)).toBeVisible();
  for (const path of ["/transakcje/not-a-uuid", details(crypto.randomUUID()), details(expired)]) {
    await gotoHydrated(page, path);
    await expect(page.getByRole("heading", { name: "Nie ma takiej strony" }), path).toBeVisible();
    await expect(page.locator("[data-details-amount]")).toHaveCount(0);
    await expect(page.getByText(note, { exact: true })).toHaveCount(0);
  }
  for (const id of [booked, partner]) {
    await gotoHydrated(page, details(id));
    await expect(title(page)).toBeVisible();
    await expect(page.locator("[data-details-pending]")).toHaveCount(0);
  }
  await gotoHydrated(page, details(pending));
  await expect(title(page)).toHaveText(`${label} pending`);
  await expect(page.locator("[data-details-pending]")).toHaveText(note);
  // iPhone 15 (393 pt): every line of the pending note inside the viewport, above the tab bar, legible.
  expect(page.viewportSize()?.width).toBe(393);
  const placement = await page.locator("[data-details-pending]").evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const style = getComputedStyle(element);
    return {
      lines: [...range.getClientRects()].map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })),
      width: window.innerWidth,
      navTop: document.querySelector('nav[aria-label="Nawigacja główna"]')?.getBoundingClientRect().top ?? null,
      fontSize: Number.parseFloat(style.fontSize), visibility: style.visibility, opacity: Number.parseFloat(style.opacity),
    };
  });
  expect(placement.lines.length).toBeGreaterThan(0);
  expect(placement.navTop).not.toBeNull();
  expect(placement.fontSize).toBeGreaterThanOrEqual(13);
  expect([placement.visibility, placement.opacity]).toEqual(["visible", 1]);
  for (const line of placement.lines) {
    expect(line.left).toBeGreaterThanOrEqual(0);
    expect(line.right).toBeLessThanOrEqual(placement.width);
    expect(line.top).toBeGreaterThanOrEqual(0);
    expect(line.bottom).toBeLessThan(placement.navTop!);
  }
  for (const evil of ["https://evil.example", "//evil.example", "/transakcje%0aevil"]) {
    await gotoHydrated(page, `${details(pending)}?wroc=${encodeURIComponent(evil)}`);
    await expect(page.locator("[data-back]")).toHaveAttribute("href", "/transakcje?miesiac=2026-04");
  }
});

// ---- The comment in place (#96, smooth-small-fixes §4.4) -----------------------------------------

const komentarz = (page: Page) => page.getByRole("heading", { name: "Komentarz" }).locator("xpath=ancestor::section");
const stored = async (id: string) =>
  (await sql<{ body: string }[]>`select body from public.transaction_comments where transaction_id = ${id}`)[0]?.body ?? null;
async function withComment(label: string, body: string | null) {
  const id = await bankRow(sql, label, { date: "2026-04-12" });
  if (body !== null) {
    await sql`insert into public.transaction_comments (transaction_id, body, updated_by) values (${id}, ${body}, ${fixtures().member.id})`;
  }
  return id;
}

test("comment AC9–AC12: no „Edytuj”, an empty card reads „Dodaj komentarz”; a tap opens the field focused with counter and buttons; Zapisz saves and names author and time", async ({ page }) => {
  const empty = await withComment(`${token()} empty`, null);
  await gotoHydrated(page, details(empty));
  await expect(komentarz(page).getByRole("button", { name: "Edytuj" })).toHaveCount(0);
  await expect(komentarz(page).locator("[data-comment-card]")).toHaveText("Dodaj komentarz");
  const id = await withComment(`${token()} save`, "Stary tekst");
  await gotoHydrated(page, details(id));
  await komentarz(page).locator("[data-comment-card]").click();
  const field = page.locator("[data-comment-field]");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Stary tekst");
  // CZĘŚCI AC66: the whole comment's counter reads n/2000.
  await expect(page.locator("[data-comment-counter]")).toHaveText("11/2000");
  await expect(page.getByRole("button", { name: "Anuluj" })).toBeVisible();
  await field.fill("Nowy tekst");
  await page.getByRole("button", { name: "Zapisz" }).click();
  await expect(page.locator("[data-comment-body]")).toHaveText("Nowy tekst");
  await expect(page.locator("[data-comment-author]")).toContainText("Ty · ");
  await expect(page.locator("[data-comment-field]")).toHaveCount(0);
  expect(await stored(id)).toBe("Nowy tekst");
});

// Standard wave B (AC62, V17): a refused value is `warning-ink` (#6a4e12), no longer red; the counter still changes colour.
// CZĘŚCI AC67 moved the limit to 2000: over it, Zapisz is off and nothing is sent.
test("comment AC14 / CZĘŚCI AC67: over 2000 characters the counter is warning-ink and Zapisz is off; nothing is saved", async ({ page }) => {
  const id = await withComment(`${token()} long`, null);
  await gotoHydrated(page, details(id));
  await komentarz(page).locator("[data-comment-card]").click();
  const counter = page.locator("[data-comment-counter]");
  const normal = await counter.evaluate((el) => getComputedStyle(el).color);
  await page.locator("[data-comment-field]").fill("x".repeat(2001));
  await expect(counter).toHaveText("2001/2000");
  await expect(page.getByRole("button", { name: "Zapisz" })).toBeDisabled();
  const over = await counter.evaluate((el) => getComputedStyle(el).color);
  expect(over).not.toBe(normal);
  expect(over).toBe("rgb(106, 78, 18)");
  expect(await stored(id)).toBeNull();
});

// CZĘŚCI AC66: up to 2000 characters after trimming are accepted in the details card; surrounding whitespace never counts.
test("comment CZĘŚCI AC66: in the details card 2000 characters (with whitespace around) read 2000/2000, Zapisz is on, and the trimmed text is saved", async ({ page }) => {
  const id = await withComment(`${token()} max`, null);
  await gotoHydrated(page, details(id));
  await komentarz(page).locator("[data-comment-card]").click();
  const counter = page.locator("[data-comment-counter]");
  await expect(counter).toHaveText("0/2000");
  const body = "ł".repeat(2000);
  await page.locator("[data-comment-field]").fill(`  ${body}\n\n  `);
  await expect(counter).toHaveText("2000/2000");
  const save = page.getByRole("button", { name: "Zapisz" });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.locator("[data-comment-field]")).toHaveCount(0);
  await expect(page.locator("[data-comment-body]")).toHaveText(body);
  expect(await stored(id)).toBe(body);
});

test("comment AC15: Anuluj, leaving by address and leaving by client Back all discard the draft and keep the stored comment", async ({ page }) => {
  const label = `${token()} back`;
  const id = await withComment(label, "Zostaje");
  await gotoHydrated(page, details(id));
  await komentarz(page).locator("[data-comment-card]").click();
  await page.locator("[data-comment-field]").fill("Porzucone");
  await page.getByRole("button", { name: "Anuluj" }).click();
  await expect(page.locator("[data-comment-body]")).toHaveText("Zostaje");
  await komentarz(page).locator("[data-comment-card]").click();
  await page.locator("[data-comment-field]").fill("Porzucone znowu");
  await gotoHydrated(page, "/transakcje?miesiac=2026-04");
  await page.getByText(label, { exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/transakcje/${id}`));
  await expect(page.locator("[data-comment-body]")).toHaveText("Zostaje");
  await komentarz(page).locator("[data-comment-card]").click();
  await page.locator("[data-comment-field]").fill("Porzucony szkic");
  await page.locator("[data-back]").click();
  await expect(page).toHaveURL(/\/transakcje\?miesiac=2026-04/);
  await page.getByText(label, { exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/transakcje/${id}`));
  await expect(page.locator("[data-comment-field]")).toHaveCount(0);
  await expect(page.locator("[data-comment-body]")).toHaveText("Zostaje");
  expect(await stored(id)).toBe("Zostaje");
});

// #180 S3: the card sends the version it opened. What only a browser shows: the Polish refusal under
// the field and the typed text still in it. (The refusal itself is Vitest: tests/stale-writes-180.)
test("comment #180 S3: the other member saves while the field is open; Zapisz is refused in Polish and the typed text stays", async ({ page }) => {
  const id = await withComment(`${token()} stale`, "Widziana wersja");
  await gotoHydrated(page, details(id));
  await komentarz(page).locator("[data-comment-card]").click();
  const field = page.locator("[data-comment-field]");
  await expect(field).toHaveValue("Widziana wersja");
  // The other member's save: the guard trigger stamps a new updated_at.
  await sql`update public.transaction_comments set body = 'Tekst drugiej osoby', updated_by = ${fixtures().homeMember.id} where transaction_id = ${id}`;
  await field.fill("Mój wpisany tekst");
  await page.getByRole("button", { name: "Zapisz" }).click();
  await expect(komentarz(page).getByRole("alert")).toHaveText("Ktoś zmienił ten komentarz — zamknij i otwórz ponownie");
  await expect(field).toHaveValue("Mój wpisany tekst");
  expect(await stored(id)).toBe("Tekst drugiej osoby");
  // What the message tells the member to do: close (Anuluj) and open the field again.
  await page.getByRole("button", { name: "Anuluj" }).click();
  await expect(field).toHaveCount(0);
  await komentarz(page).locator("[data-comment-card]").click();
  await expect.soft(field).toHaveValue("Tekst drugiej osoby");
  await field.fill("Po ponownym otwarciu");
  await page.getByRole("button", { name: "Zapisz" }).click();
  await expect(page.locator("[data-comment-body]")).toHaveText("Po ponownym otwarciu");
  expect(await stored(id)).toBe("Po ponownym otwarciu");
});

test("comment C2 (§4.4): with the field open, „Zapisz” and „Anuluj” are inside the viewport and above the tab bar", async ({ page }) => {
  const id = await withComment(`${token()} reach`, "Widoczne przyciski");
  await gotoHydrated(page, details(id));
  await komentarz(page).locator("[data-comment-card]").click();
  for (const name of ["Zapisz", "Anuluj"]) {
    const button = page.getByRole("button", { name });
    await expect(button).toBeVisible();
    await expect.poll(async () => {
      const box = (await button.boundingBox())!;
      const bar = (await page.getByRole("navigation").last().boundingBox())!;
      return box.y + box.height <= Math.min(bar.y, page.viewportSize()!.height);
    }, name).toBe(true);
  }
});

// ---- The comment drawer from a list (comments AC17, S3, AC2) -------------------------------------

const drawer = (page: Page) => page.getByRole("dialog", { name: "Komentarz" });
async function openComment(page: Page, label: string) {
  await swipe(row(page, label), 270, 160, 300, 302);
  await expect(drawer(page)).toBeVisible();
}

test("comments AC17/S3/AC2: Home and Transakcje show the first line; the last editor is named to both members; a comment clears only its writer's highlight", async ({ page, browser }) => {
  const f = fixtures();
  const label = `${token()} shared`;
  const id = await bankRow(sql, label);
  await sql`insert into public.member_profiles (user_id, display_name)
    values (${f.member.id}, 'Marek Testowy'), (${f.homeMember.id}, 'Ewa Testowa')`;
  for (const user of [f.member.id, f.homeMember.id]) await newSince(sql, user);
  const other = await contextAs(browser, "homeMember", { locale: "pl-PL", timezoneId: "Europe/Warsaw" });
  try {
    const otherPage = await other.newPage();
    await gotoHydrated(page, "/");
    await gotoHydrated(otherPage, "/");
    await expect(row(page, label)).toHaveAttribute("data-new", "true");
    await expect(row(otherPage, label)).toHaveAttribute("data-new", "true");
    await openComment(page, label);
    await expect(drawer(page).locator("textarea")).toHaveValue("");
    await expect(drawer(page).getByRole("button", { name: "Usuń" })).toBeDisabled();
    await drawer(page).locator("textarea").fill("Pierwsza linia\nDruga linia z treścią");
    await drawer(page).getByRole("button", { name: "Zapisz" }).click();
    await expect(drawer(page)).toHaveCount(0);
    await expect(row(page, label)).not.toHaveAttribute("data-new", "true");
    await expect(row(page, label).locator("[data-comment-line]")).toContainText("Pierwsza linia");
    await expect(row(page, label).locator("[data-comment-line]")).not.toContainText("Druga linia");
    expect(await sql`select body, updated_by from public.transaction_comments where transaction_id = ${id}`)
      .toEqual([{ body: "Pierwsza linia\nDruga linia z treścią", updated_by: f.member.id }]);
    await reloadHydrated(page);
    await expect(row(page, label)).not.toHaveAttribute("data-new", "true");
    await openComment(page, label);
    await expect(drawer(page).locator("textarea")).toHaveValue("Pierwsza linia\nDruga linia z treścią");
    await expect(drawer(page)).toContainText(/Ty · \d{1,2} [^,]+, \d{1,2}:\d{2}/);
    await drawer(page).getByRole("button", { name: "Zamknij" }).click();
    await gotoHydrated(page, `/transakcje?miesiac=${month}`);
    await expect(row(page, label).locator("[data-comment-line]")).toContainText("Pierwsza linia");
    await reloadHydrated(otherPage);
    await expect(row(otherPage, label)).toHaveAttribute("data-new", "true");
    await openComment(otherPage, label);
    await expect(drawer(otherPage).locator("textarea")).toHaveValue("Pierwsza linia\nDruga linia z treścią");
    await expect(drawer(otherPage)).toContainText(/Marek Testowy · \d{1,2} [^,]+, \d{1,2}:\d{2}/);
    await drawer(otherPage).locator("textarea").fill("Ewa poprawiła");
    await drawer(otherPage).getByRole("button", { name: "Zapisz" }).click();
    await expect(drawer(otherPage)).toHaveCount(0);
    expect(await stored(id)).toBe("Ewa poprawiła");
    await reloadHydrated(page);
    await openComment(page, label);
    await expect(drawer(page).locator("textarea")).toHaveValue("Ewa poprawiła");
    await expect(drawer(page)).toContainText("Ewa Testowa ·");
  } finally { await other.close(); }
});

test("comments phone fit: with a short viewport the field and Zapisz stay visible and the page body is pinned", async ({ page }) => {
  const label = `${token()} fit`;
  await bankRow(sql, label);
  await gotoHydrated(page, "/");
  await page.setViewportSize({ width: 393, height: 500 });
  await openComment(page, label);
  await expect(drawer(page).locator("textarea")).toBeInViewport();
  await expect(drawer(page).getByRole("button", { name: "Zapisz" })).toBeInViewport();
  expect(await page.evaluate(() => getComputedStyle(document.body).position)).toBe("fixed");
});

// ---- What opening details clears (#98, smooth-small-fixes AC20–AC22 and S5) ----------------------

const clears = async (id: string) =>
  sql<{ user_id: string }[]>`select user_id from public.transaction_cleared where transaction_id = ${id} order by user_id`;
/** Every row but `ours` already cleared for both members, so the counts below are only ours. */
async function onlyOursNew(ours: string[]) {
  const f = fixtures();
  for (const user of [f.member.id, f.homeMember.id]) {
    await newSince(sql, user);
    await sql`insert into public.transaction_cleared (user_id, transaction_id)
      select ${user}, id from public.transactions where id not in ${sql(ours)} on conflict do nothing`;
  }
}
const earlierCount = async (page: Page) => {
  const button = page.getByRole("button", { name: /^Pokaż \d+ now\S* z wcześniejszych dni$/ });
  return Number(/Pokaż (\d+)/.exec((await button.textContent()) ?? "")?.[1] ?? "0");
};

test("opening AC20/AC21: a row opened from Transakcje, Home or Miesiąc keeps its paint until details replace it, clears for the opener only, comes back by client Back without a reload, and stays cleared on every later list; the untouched row and the other member keep theirs", async ({ page, browser }) => {
  const f = fixtures();
  const fromList = await bankRow(sql, `${token()} from list`);
  const fromHome = await bankRow(sql, `${token()} from home`);
  const fromMonth = await bankRow(sql, `${token()} from month`, { date: earlierDayOfPreviousMonth() });
  const untouched = await bankRow(sql, `${token()} untouched`);
  const earlierA = await bankRow(sql, `${token()} earlier A`, { date: addDays(today, -8) });
  const earlierB = await bankRow(sql, `${token()} earlier B`, { date: addDays(today, -8) });
  const ids = [fromList, fromHome, fromMonth, untouched, earlierA, earlierB];
  const labels = Object.fromEntries(await Promise.all(ids.map(async (id) =>
    [id, (await sql`select merchant_display from public.transactions where id = ${id}`)[0]!.merchant_display as string])));
  await onlyOursNew(ids);
  const other = await contextAs(browser, "homeMember", { locale: "pl-PL", timezoneId: "Europe/Warsaw" });
  try {
    const otherPage = await other.newPage();
    await gotoHydrated(otherPage, "/");
    const otherCount = await earlierCount(otherPage);
    expect(otherCount).toBe(3); // the previous month's row and the two earlier ones

    async function openAndBack(path: string, id: string, paints: boolean, listedAfterBack = true) {
      await gotoHydrated(page, path);
      if (path === "/" && await row(page, labels[id]!).count() === 0) {
        await page.getByRole("button", { name: /Pokaż .* z wcześniejszych dni/ }).click();
      }
      if (paints) await expect(row(page, labels[id]!)).toHaveAttribute("data-new", "true");
      const navigations: string[] = [];
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url());
      });
      // Observe the tapped row before the route replaces it: it must not repaint (#98b).
      await row(page, labels[id]!).evaluate((el) => {
        (window as unknown as { openPaint: boolean[] }).openPaint = [];
        new MutationObserver(() => { (window as unknown as { openPaint: boolean[] }).openPaint.push(el.getAttribute("data-new") === "true"); })
          .observe(el, { attributes: true, attributeFilter: ["data-new"] });
      });
      await page.getByText(labels[id]!, { exact: true }).click();
      await expect(title(page)).toHaveText(labels[id]!);
      expect(await page.evaluate(() => (window as unknown as { openPaint: boolean[] }).openPaint)).not.toContain(false);
      expect(await clears(id)).toEqual([{ user_id: f.member.id }]);
      await page.goBack();
      await expect(page).toHaveURL(path);
      await expect(page.getByRole("navigation", { name: "Nawigacja główna" })).toBeVisible();
      if (listedAfterBack) await expect(row(page, labels[id]!)).toBeVisible();
      expect(navigations, "Back must be client navigation, not a document reload").toEqual([]);
      await expect(page.locator('main li[data-new="true"]').filter({ hasText: labels[id]! })).toHaveCount(0);
    }
    await openAndBack(`/transakcje?miesiac=${month}`, fromList, true);
    await openAndBack("/", fromHome, true);
    await openAndBack(`/miesiac?miesiac=${earlierDayOfPreviousMonth().slice(0, 7)}`, fromMonth, false); // the preview paints no "new"
    await openAndBack("/", earlierA, true, false); // behind the earlier button, which may fold again

    // Later renders of every list: the opened rows are not new, the untouched one is.
    for (const path of ["/", `/transakcje?miesiac=${month}`]) {
      await gotoHydrated(page, path);
      for (const id of [fromList, fromHome]) await expect(row(page, labels[id]!)).not.toHaveAttribute("data-new", "true");
      await expect(row(page, labels[untouched]!)).toHaveAttribute("data-new", "true");
    }
    await gotoHydrated(page, "/");
    expect(await earlierCount(page), "the opener's earlier count falls by the two it opened").toBe(1);
    expect(await clears(untouched)).toEqual([]);

    // The other member: nothing cleared, every highlight and the count as before.
    await reloadHydrated(otherPage);
    expect(await earlierCount(otherPage)).toBe(otherCount);
    for (const id of [fromList, fromHome, untouched]) await expect(row(otherPage, labels[id]!)).toHaveAttribute("data-new", "true");
    await gotoHydrated(otherPage, `/transakcje?miesiac=${month}`);
    await expect(row(otherPage, labels[fromList]!)).toHaveAttribute("data-new", "true");
  } finally { await other.close(); }
});

// CZĘŚCI 3.4 (AC77, §4.8): Podziel's screen is gone and `/podziel` now redirects to the details in edit mode, which is
// an open of the details (spec §4.6), so only Połącz is left of the „child screens that do not clear”.
test("opening S5: lists, hovered rows, Połącz and its Back link, and a paired partner's link do not clear before an explicit open; the tap does", async ({ page }) => {
  const f = fixtures();
  const day = earlierDayOfPreviousMonth();
  const label = `${token()} hover`;
  const id = await bankRow(sql, label, { date: day });
  // A pair of its own for the partner link (a paired row has no Podziel).
  const pairedLabel = `${token()} paired`;
  const partnerLabel = `${token()} partner`;
  const [account] = await sql<{ id: string }[]>`insert into public.accounts (connection_id, eb_account_uid, name, currency)
    values (${f.ids.bank_connections!}, ${crypto.randomUUID()}, 'Invented partner account', 'PLN') returning id`;
  const paired = await bankRow(sql, pairedLabel);
  const partner = await bankRow(sql, partnerLabel, { direction: "CRDT", accountId: account!.id });
  await sql`update public.pairing_settings set window_days = 4`;
  await sql.begin(async (tx) => {
    const [pair] = await tx`insert into public.transaction_pairs (debit_id, credit_id, evidence, formed_by)
      values (${paired}, ${partner}, 'manual', ${f.member.id}) returning id`;
    await tx`insert into public.transaction_pair_members (transaction_id, pair_id) values (${paired}, ${pair!.id}), (${partner}, ${pair!.id})`;
  });
  await onlyOursNew([id, paired, partner]);
  // Prefetches a hover may start are let finish (network idle) before the database is read.
  for (const path of ["/", `/transakcje?miesiac=${day.slice(0, 7)}`, `/miesiac?miesiac=${day.slice(0, 7)}`]) {
    await gotoHydrated(page, path);
    if (path === "/") await page.getByRole("button", { name: /Pokaż .* z wcześniejszych dni/ }).click();
    await page.getByText(label, { exact: true }).hover();
    await page.waitForLoadState("networkidle");
    expect(await clears(id), `no clear while viewing/hovering ${path}`).toHaveLength(0);
  }
  for (const child of ["polacz"]) {
    await gotoHydrated(page, `/transakcje/${id}/${child}`);
    await page.locator("[data-back]").hover();
    await page.waitForLoadState("networkidle");
    expect(await clears(id), `no clear from ${child} or its Back prefetch`).toHaveLength(0);
  }
  await page.locator("[data-back]").click();
  await expect(title(page)).toHaveText(label);
  expect(await clears(id)).toEqual([{ user_id: f.member.id }]);
  await gotoHydrated(page, details(paired));
  expect(await clears(paired)).toEqual([{ user_id: f.member.id }]);
  const link = page.locator("[data-pair-partner]");
  await expect(link).toBeVisible();
  await link.hover();
  await page.waitForLoadState("networkidle");
  expect(await clears(partner)).toHaveLength(0);
  await link.click();
  await expect(title(page)).toHaveText(partnerLabel);
  expect(await clears(partner)).toEqual([{ user_id: f.member.id }]);
});

test("C1/C2 (2026-10-15): Komentarz sits directly under Kategoria, before Opis z banku and Ustawienia", async ({ page }) => {
  const label = `Invented order ${crypto.randomUUID().slice(0, 6)}`;
  const id = await bankRow(sql, label, { description: "Invented bank description" });
  await gotoHydrated(page, `/transakcje/${id}`);
  const order = await page.locator("main section[aria-label]").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
  const at = (name: string) => order.indexOf(name);
  expect(at("Komentarz")).toBe(at("Kategoria") + 1);
  expect(at("Opis z banku")).toBeGreaterThan(at("Komentarz"));
  expect(at("Ustawienia")).toBeGreaterThan(at("Opis z banku"));
});

// ---- Budżet E3 (#134): Przypnij i Jednorazowy on the details screen (light tier, /cto) ---------------
// AC40 (the action), §4.10 (pin picker, refusal copy), AC41 (the rest of the screen as before). The bulk mode's
// counts and words are Vitest: tests/budget-e3/bulk.test.ts.

async function planFor(year: number): Promise<string> {
  const [plan] = await sql<{ id: string }[]>`insert into public.budget_plans(year, status) values (${year}, 'draft')
    on conflict (year) do update set year = excluded.year returning id`;
  return plan!.id;
}

async function itemIn(plan: string, categoryId: string, name: string, month: number): Promise<string> {
  return sql.begin(async (tx) => {
    const [item] = await tx<{ id: string }[]>`insert into public.budget_items(plan_id, name, kind, category_id)
      values (${plan}, ${name}, 'wydatek', ${categoryId}) returning id`;
    await tx`insert into public.budget_item_payments(item_id, month, amount_minor) values (${item!.id}, ${month}, 50000)`;
    return item!.id;
  });
}

test.describe("Budżet E3 on details", () => {
  const year = Number(month.slice(0, 4));

  test("§4.10/B3a: Jednorazowy in a year with no plan is unavailable, in the frame's words", async ({ page }) => {
    const past = year - 1;
    await sql`delete from public.budget_plans where year = ${past}`;
    const label = token();
    const cat = await category(sql, `${label} spending`);
    const id = await bankRow(sql, label, { categoryId: cat, categorySource: "import", date: `${past}-06-15` });
    await gotoHydrated(page, details(id));
    const section = page.locator("[data-budget-section]");
    await expect(section).toBeVisible();
    // The refusal is shown before any tap: the switch is off and disabled, with the frame's words under it.
    await expect(section.getByRole("switch", { name: "Jednorazowy" })).toBeDisabled();
    await expect(section.getByText(`Na ${past} nie ma planu`)).toBeVisible();
    expect((await sql`select 1 from public.budget_one_offs where transaction_id = ${id}`).length).toBe(0);
  });

  test("AC40/§4.10: Jednorazowy flags the piece and clears it again; the category card is unchanged (AC41)", async ({ page }) => {
    await planFor(year);
    const label = token();
    const cat = await category(sql, `${label} spending`);
    const id = await bankRow(sql, label, { categoryId: cat, categorySource: "import" });
    await gotoHydrated(page, details(id));
    const section = page.locator("[data-budget-section]");
    await expect(section).toBeVisible();
    await expect(page.locator("[data-category-badge]")).toHaveText(`${label} spending`);
    const toggle = section.getByRole("switch", { name: "Jednorazowy" });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect.poll(async () => (await sql`select 1 from public.budget_one_offs where transaction_id = ${id}`).length).toBe(1);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    expect((await sql`select 1 from public.budget_one_offs where transaction_id = ${id}`).length).toBe(0);
  });

  test("§4.10: Przypnij do pozycji opens the picker; the chosen item is pinned and named on details", async ({ page }) => {
    const plan = await planFor(year);
    const label = token();
    const cat = await category(sql, `${label} spending`);
    const itemName = `${label} item`;
    const item = await itemIn(plan, cat, itemName, Number(month.slice(5, 7)));
    const id = await bankRow(sql, label, { categoryId: cat, categorySource: "import" });
    await gotoHydrated(page, details(id));
    await page.locator("[data-budget-section]").getByText("Przypnij do pozycji").click();
    await expect(page).toHaveURL(new RegExp(`/transakcje/${id}/przypnij`));
    await page.getByText(itemName, { exact: true }).click();
    await page.locator("[data-picker-pin]").click();
    await expect(page).toHaveURL(new RegExp(`/transakcje/${id}(\\?|$)`));
    await expect(page.locator("[data-budget-section]")).toContainText(itemName);
    expect(await sql`select item_id from public.budget_pins where transaction_id = ${id}`).toEqual([{ item_id: item }]);
  });

  // Frame B5d `hWwJQ` (note `hk0Ou`, /pm-cpo 2026-10-29): an unsplit transaction with no category keeps the section,
  // with one row that opens the category drawer; after a pick the section is B5's, with no reload. A year with no
  // plan, so the picked category qualifies without a side (as the first test here).
  test("B5d: no category shows „Najpierw nadaj kategorię”, which opens the drawer; a pick turns it into B5's rows", async ({ page }) => {
    const past = year - 1;
    await sql`delete from public.budget_plans where year = ${past}`;
    const label = token();
    const name = `${label} spending`;
    await category(sql, name);
    const id = await bankRow(sql, label, { date: `${past}-06-15` });
    await gotoHydrated(page, details(id));
    const section = page.locator("[data-budget-section]");
    await expect(section).toBeVisible();
    await expect(section).toContainText(`Budżet ${past}`);
    const hint = section.getByRole("button", { name: /Najpierw nadaj kategorię/ });
    await expect(hint).toBeVisible();
    await expect(section.getByText("potem przypniesz do pozycji albo oznaczysz jednorazowo")).toBeVisible();
    await expect(section.getByText("Przypnij do pozycji")).toHaveCount(0);
    await expect(section.getByRole("switch")).toHaveCount(0);

    await hint.click();
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await choose(drawer, name);
    await expect(drawer).toBeHidden();
    await expect.poll(() => categoryOf(sql, id)).not.toBeNull();
    await expect(section.getByText("Przypnij do pozycji")).toBeVisible();
    await expect(section.getByRole("switch", { name: "Jednorazowy" })).toBeVisible();
    await expect(section.getByText("Najpierw nadaj kategorię")).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/transakcje/${id}(\\?|$)`));
  });

  test("B5d/AC34: an own transfer and an uncategorised row ignored in settlements still have no BUDŻET section, and no hint", async ({ page }) => {
    const own = token();
    const ownId = await bankRow(sql, own, { categoryId: await ownTransferCategory(sql), categorySource: "import" });
    await gotoHydrated(page, details(ownId));
    await expect(title(page)).toHaveText(own);
    await expect(page.locator("[data-budget-section]")).toHaveCount(0);
    await expect(page.getByText("Najpierw nadaj kategorię")).toHaveCount(0);
    const ignored = token();
    const ignoredId = await bankRow(sql, ignored, { excluded: true });
    await gotoHydrated(page, details(ignoredId));
    await expect(title(page)).toHaveText(ignored);
    await expect(page.locator("[data-budget-section]")).toHaveCount(0);
    await expect(page.getByText("Najpierw nadaj kategorię")).toHaveCount(0);
  });

});

test('budget E2-c picker opens prefilled B4, saves new item and returns to pinned details with confirmation',async({page})=>{
 const {seedBudgetItemFrame}=await import('./_support/budget-item');await resetHousehold();const f=await seedBudgetItemFrame(sql);
 await gotoHydrated(page,`/transakcje/${f.pickerTx}/przypnij`);await page.getByRole('link',{name:'Nowa pozycja z tej transakcji'}).click();
 await expect(page.getByRole('heading',{name:'Nowa pozycja'})).toBeVisible();await expect(page.locator('#item-category-value')).toHaveText('Zajęcia dzieci');
 const {monthLabel}=await import('../../supabase/functions/_shared/calendar.ts');await expect(page.getByLabel(`Kwota płatności: ${monthLabel(f.current).split(' ')[0]}`)).toBeVisible();
 await expect(page.getByLabel(/Kwota płatności/)).toHaveCount(1);/* #206: the form opens prefilled with the row's title and the piece's amount (3200,00); the amount is kept, the name changed. */await expect(page.getByLabel('NAZWA',{exact:true})).toHaveValue('Zajęcia dzieci');await page.getByLabel(/Kwota płatności/).focus();await expect(page.getByLabel(/Kwota płatności/)).toHaveValue('3200,00');await page.getByLabel('NAZWA',{exact:true}).fill('Obóz Zosi');
 /* #207: the save is the pinned „Zapisz pozycję” */await page.getByRole('button',{name:'Zapisz pozycję',exact:true}).click();await expect(page).toHaveURL(new RegExp(`/transakcje/${f.pickerTx}(\\?|$)`));await expect(page.getByRole('link',{name:'Przypięta do „Obóz Zosi”',exact:true})).toBeVisible();
 // B7's note GfYNk explicitly requires the return to details "z dymkiem".
 // /cto round 2 (justified change): a success toast is role=status in this app (UndoToast); alert is for failures.
 await expect(page.getByRole('status').filter({hasText:'Przypięto do nowej pozycji „Obóz Zosi”'})).toBeVisible();
});

// Package 6 D (frame B7c `k5Rcm`, note `ovKE9`): AC11 the picker's two sections and the tap; AC15 a marked item still
// takes a pin. Section order and counts are Vitest: tests/package-6-d/item-list.test.ts.
test('package 6 D AC11/AC15: B7 lists OTWARTE, then „Zrealizowane · n” collapsed; a tap opens it and a marked item takes the pin',async({page})=>{
 await resetHousehold();
 const year=Number(month.slice(0,4)),m=Number(month.slice(5,7));
 const plan=await planFor(year);const label=token();const cat=await category(sql,`${label} spending`);
 const openName=`${label} open`,markedName=`${label} marked`;
 await itemIn(plan,cat,openName,m);const marked=await itemIn(plan,cat,markedName,m);
 await sql`insert into public.budget_item_realised(item_id) values (${marked})`;
 const id=await bankRow(sql,label,{categoryId:cat,categorySource:'import'});
 await gotoHydrated(page,`/transakcje/${id}/przypnij`);
 const toggle=page.getByRole('button',{name:'Zrealizowane · 1',exact:true});
 await expect(page.getByRole('heading',{name:/^Otwarte · wydatki/i})).toBeVisible();await expect(page.getByText(openName,{exact:true})).toBeVisible();
 await expect(toggle).toBeVisible();await expect(toggle).toHaveAttribute('aria-expanded','false');await expect(page.getByText(markedName,{exact:true})).toBeHidden();
 const [o,t]=await Promise.all([page.getByText(openName,{exact:true}).boundingBox(),toggle.boundingBox()]);expect(t!.y).toBeGreaterThan(o!.y);
 await toggle.click();await expect(toggle).toHaveAttribute('aria-expanded','true');await expect(page.getByText(markedName,{exact:true})).toBeVisible();
 await page.getByText(markedName,{exact:true}).click();await page.locator('[data-picker-pin]').click();
 await expect(page).toHaveURL(new RegExp(`/transakcje/${id}(\\?|$)`));await expect(page.locator('[data-budget-section]')).toContainText(markedName);
 expect(await sql`select item_id from public.budget_pins where transaction_id = ${id}`).toEqual([{item_id:marked}]);
 expect(await sql`select item_id from public.budget_item_realised`).toEqual([{item_id:marked}]);
 await resetHousehold();
});

// #205 (owner via /pm-cpo, 2026-10-29; frames C1 `N845j`, C2 `e2oiPp`), written by /cto: the provenance shares the
// badge's row, right-aligned and 11 px, with no divider; the comment's author line is 11 px, right-aligned, 3 px under
// the body, with no divider. The texts are Vitest (tests/transakcje-details/details-view.test.ts).
test("#205: provenance in the badge row, right-aligned 11 px, no divider; comment stamp 11 px right, 3 px under, no divider", async ({ page }) => {
  const label = `${token()} compact`;
  const cat = await category(sql, `${label} spending`);
  const id = await bankRow(sql, label, { date: "2026-04-12", categoryId: cat, categorySource: "import" });
  await sql`insert into public.transaction_comments (transaction_id, body, updated_by) values (${id}, 'Jedna linia', ${fixtures().member.id})`;
  await gotoHydrated(page, details(id));
  const badge = (await page.locator("[data-category-badge]").boundingBox())!;
  const provenance = page.locator("[data-provenance]");
  await expect(provenance).toHaveText("ręcznie");
  const box = (await provenance.boundingBox())!;
  expect(Math.abs(box.y + box.height / 2 - (badge.y + badge.height / 2))).toBeLessThan(2);
  expect(box.x).toBeGreaterThan(badge.x + badge.width);
  const card = (await provenance.locator("xpath=ancestor::div[contains(@class,'rounded')][1]").boundingBox())!;
  expect(card.x + card.width - (box.x + box.width)).toBeLessThan(20);
  expect(await provenance.evaluate((el) => [getComputedStyle(el).fontSize, getComputedStyle(el).borderTopWidth])).toEqual(["11px", "0px"]);

  const body = (await page.locator("[data-comment-body]").boundingBox())!;
  const author = page.locator("[data-comment-author]");
  const stamp = (await author.boundingBox())!;
  expect(await author.evaluate((el) => [getComputedStyle(el).fontSize, getComputedStyle(el).textAlign, getComputedStyle(el).borderTopWidth]))
    .toEqual(["11px", "right", "0px"]);
  expect(Math.round(stamp.y - (body.y + body.height))).toBe(3);
});

// ---- CZĘŚCI (spec .ai/specs/2026-11-09-czesci-card-in-details.md) steps 2.1–3.4: only browser-observable behaviour;
// payload, persistence and refusal rules are Vitest (tests/czesci-ui, tests/part-comments-*). Invented data only. ----
const czRead = (page: Page) => page.locator("[data-split-card]");
const czEdit = (page: Page) => page.locator("[data-czesci-editor]");
const czPart = (page: Page, name: string) =>
  page.locator("[data-split-part]").filter({ has: page.locator("[data-part-badge]").getByText(name, { exact: true }) });
const czAmount = (page: Page, name: string) => page.getByRole("textbox", { name: `Kwota części: ${name}`, exact: true });
const czLine = (page: Page, name: string) => page.getByRole("button", { name: `Komentarz i budżet: ${name}`, exact: true });
const czPanel = (page: Page) => page.locator("[data-editor-piece-panel]");
const czDialog = (page: Page) => page.getByRole("dialog", { name: "Zachować komentarz tej części?" });
const czLeave = (page: Page) => page.getByRole("dialog", { name: "Porzucić zmiany?" });
const czSave = (page: Page) => page.locator("[data-editor-save]");
const czPicker = (page: Page) => page.getByRole("dialog", { name: "Kategoria części" });
const INK_MUTED = "rgb(110, 105, 89)";
const WARNING_INK = "rgb(106, 78, 18)";
/** The editor through „Edytuj”/„Podziel na kategorie” (AC20, AC47), or `direct` from its address (AC21). */
async function czOpenEditor(page: Page, id: string, direct = false) {
  await gotoHydrated(page, `${details(id)}${direct ? "?edycja=czesci" : ""}`);
  if (!direct) await page.locator("[data-split-edit], [data-split-entry]").click();
  await expect(czEdit(page)).toBeVisible();
}

test.describe("CZĘŚCI UI", () => {
  test.beforeEach(resetHousehold);

  test("AC1: the card's rows follow orderPartsForDisplay — amount first, ties by name — not the names' order", async ({ page }) => {
    const f = await czSeed(sql, { unsplit: true });
    // A (remainder) 45,00; C 30,00; B and D 12,50 each: amount order A, C, then the tie B before D by name.
    await czSplit(sql, f.id, 10000, f.cats[0]!, [
      { categoryId: f.cats[3]!, amountMinor: 1250 }, { categoryId: f.cats[1]!, amountMinor: 1250 }, { categoryId: f.cats[2]!, amountMinor: 3000 },
    ]);
    await gotoHydrated(page, details(f.id));
    await expect(page.locator("[data-part-badge]")).toHaveText([f.names[0]!, f.names[2]!, f.names[1]!, f.names[3]!]);
  });

  test("AC1–AC8/AC13/AC19: one ordered card, markers, full comment, exclusive panels and outside discard", async ({ page }) => {
    const f = await czSeed(sql, { comments: true });
    await sql`insert into public.budget_pins(transaction_id,part,item_id,pinned_by) values(${f.id},${f.cats[1]!},${f.item!},${fixtures().member.id})`;
    await gotoHydrated(page, details(f.id));
    await expect(czRead(page)).toHaveCount(1);
    // AC2: the per-part budget card is gone on a split.
    await expect(page.locator("[data-budget-section]")).toHaveCount(0);
    await expect(page.getByText(/każda część osobno/)).toHaveCount(0);
    await expect(page.locator("[data-part-badge]")).toHaveText(f.names.slice(0, 3));
    await expect(page.locator("[data-part-remainder]")).toHaveText("reszta");
    const b = czPart(page, f.names[1]!);
    // AC4: pin first, then the comment's first line cut with „…”.
    await expect(b.locator("[data-part-comment]")).toHaveText("Visible B…");
    await expect(b.locator("[data-part-pin],[data-part-comment]")).toHaveText([f.itemName, "Visible B…"]);
    await b.locator("[data-split-part-trigger]").click();
    await expect(b.locator("[data-part-comment-body]")).toHaveText("Visible B\nSecond line");
    await expect(b.locator("[data-part-comment-author]")).toContainText("Ty · ");
    await b.locator("[data-part-comment-card]").click();
    await page.locator("[data-part-comment-field]").fill("Discard me");
    const c = czPart(page, f.names[2]!);
    await c.locator("[data-split-part-trigger]").click();
    await expect(c.locator("[data-part-comment-empty]")).toHaveText("Dodaj komentarz do tej części");
    await expect(page.locator('[data-split-part-trigger][aria-expanded="true"]')).toHaveCount(1);
    await b.locator("[data-split-part-trigger]").click();
    await b.locator("[data-part-comment-card]").click();
    await expect(page.locator("[data-part-comment-field]")).toHaveValue("Visible B\nSecond line");
    await page.locator("[data-part-comment-field]").fill("Discard outside");
    await title(page).click();
    await expect(page.locator('[data-split-part-trigger][aria-expanded="true"]')).toHaveCount(0);
    await b.locator("[data-split-part-trigger]").click();
    await b.locator("[data-part-comment-card]").click();
    await expect(page.locator("[data-part-comment-field]")).toHaveValue("Visible B\nSecond line");
    await title(page).click();
    await czPart(page, f.names[0]!).locator("[data-split-part-trigger]").click();
    await expect(page.locator("[data-part-comment-body]:visible")).toHaveText("Visible remainder");
  });

  test("AC9–AC11: part comment focus, 500 counter and refusal, trimmed save, empty delete", async ({ page }) => {
    const f = await czSeed(sql);
    await gotoHydrated(page, details(f.id));
    const b = czPart(page, f.names[1]!);
    await b.locator("[data-split-part-trigger]").click();
    await b.locator("[data-part-comment-card]").click();
    const field = page.locator("[data-part-comment-field]");
    await expect(field).toBeFocused();
    await field.fill("x".repeat(501));
    await expect(page.locator("[data-part-comment-counter]")).toHaveText("501/500");
    await expect(page.locator("[data-part-comment-save]")).toBeDisabled();
    await field.fill("  Invented trimmed\n ");
    await page.locator("[data-part-comment-save]").click();
    await expect(b.locator("[data-part-comment-body]")).toHaveText("Invented trimmed");
    await expect(b.locator("[data-part-comment]")).toHaveText("Invented trimmed");
    await b.locator("[data-part-comment-card]").click();
    await field.fill(" \n ");
    await page.locator("[data-part-comment-save]").click();
    await expect(b.locator("[data-part-comment-empty]")).toHaveText("Dodaj komentarz do tej części");
    await expect(b.locator("[data-part-comment]")).toHaveCount(0);
  });

  test("AC12: a comment the other member changed refuses the save, keeps the typed text, then shows the stored one", async ({ page }) => {
    const f = await czSeed(sql, { comments: true });
    await gotoHydrated(page, details(f.id));
    const b = czPart(page, f.names[1]!);
    await b.locator("[data-split-part-trigger]").click();
    await b.locator("[data-part-comment-card]").click();
    const [old] = await sql`select updated_at::text as updated_at from public.transaction_part_comments where transaction_id=${f.id} and part=${f.cats[1]!}`;
    await czRpc(sql, "save_part_comment", { id: f.id, part: f.cats[1]!, body: "Member B concurrent", version: old!.updated_at, member: fixtures().homeMember.id });
    await page.locator("[data-part-comment-field]").fill("My draft");
    await page.locator("[data-part-comment-save]").click();
    await expect(b.getByRole("alert")).toHaveText("Ktoś zmienił ten komentarz — zamknij i otwórz ponownie");
    await expect(page.locator("[data-part-comment-field]")).toHaveValue("My draft");
    await page.locator("[data-part-comment-cancel]").click();
    await expect(b.locator("[data-part-comment-body]")).toHaveText("Member B concurrent");
    await b.locator("[data-part-comment-card]").click();
    await expect(page.locator("[data-part-comment-field]")).toHaveValue("Member B concurrent");
  });

  test("AC79: a part that vanished while its comment was typed: the text lands in the whole comment and the card shows what is stored", async ({ page }) => {
    const f = await czSeed(sql);
    await gotoHydrated(page, details(f.id));
    const b = czPart(page, f.names[1]!);
    await b.locator("[data-split-part-trigger]").click();
    await b.locator("[data-part-comment-card]").click();
    await page.locator("[data-part-comment-field]").fill("Typed after disappearance");
    await czRpc(sql, "save_czesci", { id: f.id, save: { structure: { expectedAmountMinor: 10000, remainderCategoryId: f.cats[0]!, parts: [] }, comments: [], budget: [], removed: [] } });
    await page.locator("[data-part-comment-save]").click();
    await expect(czRead(page)).toHaveCount(0);
    await expect(page.locator("[data-comment-body]")).toHaveText(`${f.names[1]}: Typed after disappearance`);
  });

  test("AC14–AC19: read-mode budget actions save and close; the picker returns with that panel open; set states offer only their removal", async ({ page }) => {
    const f = await czSeed(sql);
    await gotoHydrated(page, details(f.id));
    const b = czPart(page, f.names[1]!);
    await b.locator("[data-split-part-trigger]").click();
    await expect(b.getByRole("link", { name: "Przypnij do pozycji…" })).toBeVisible();
    await expect(b.locator("[data-budget-flag]")).toBeVisible();
    await b.locator("[data-budget-flag]").click();
    await expect(b.locator("[data-split-part-trigger]")).toHaveAttribute("aria-expanded", "false");
    await expect(b.locator("[data-part-one-off]")).toHaveText("jednorazowy");
    await b.locator("[data-split-part-trigger]").click();
    await expect(b.locator("[data-budget-unflag]")).toBeVisible();
    await expect(b.locator("[data-budget-pin]")).toHaveCount(0);
    await b.locator("[data-budget-unflag]").click();
    await expect(b.locator("[data-split-part-trigger]")).toHaveAttribute("aria-expanded", "false");
    await b.locator("[data-split-part-trigger]").click();
    await b.locator("[data-budget-pin]").click();
    await page.getByText(f.itemName, { exact: true }).click();
    await page.locator("[data-picker-pin]").click();
    await expect(czRead(page)).toBeVisible();
    await expect(b.locator("[data-split-part-trigger]")).toHaveAttribute("aria-expanded", "true");
    await expect(b.locator("[data-part-pin]")).toHaveText(f.itemName);
    await expect(b.locator("[data-budget-unpin]")).toBeVisible();
    await expect(b.locator("[data-budget-flag]")).toHaveCount(0);
    await expect(b.locator("[data-budget-pin]")).toHaveCount(0);
    await b.locator("[data-budget-unpin]").click();
    await expect(b.locator("[data-split-part-trigger]")).toHaveAttribute("aria-expanded", "false");
    const r = czPart(page, f.names[0]!);
    await r.locator("[data-split-part-trigger]").click();
    await expect(r.locator("[data-budget-pin]")).toBeVisible();
    await expect(r.locator("[data-budget-flag]")).toBeVisible();
  });

  test("AC18: „Nowa pozycja z tej transakcji” started in a part's panel returns with THAT panel open", async ({ page }) => {
    const f = await czSeed(sql);
    await gotoHydrated(page, details(f.id));
    const b = czPart(page, f.names[1]!);
    await b.locator("[data-split-part-trigger]").click();
    await b.locator("[data-budget-pin]").click();
    await page.getByRole("link", { name: "Nowa pozycja z tej transakcji" }).click();
    await expect(page.getByRole("heading", { name: "Nowa pozycja" })).toBeVisible();
    await page.getByLabel("NAZWA", { exact: true }).fill("Invented CZ newly created");
    await page.getByRole("button", { name: "Zapisz pozycję", exact: true }).click();
    await expect(czRead(page)).toBeVisible();
    await expect(b.locator("[data-split-part-trigger]")).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator('[data-split-part-trigger][aria-expanded="true"]')).toHaveCount(1);
    await expect(b.locator("[data-part-pin]")).toHaveText("Invented CZ newly created");
  });

  test("AC20/AC22/AC24/AC28–AC32a/AC38/AC42: Edytuj, row anatomy, focus, messages, Anuluj and the inactive controls", async ({ page }) => {
    const f = await czSeed(sql, { cash: true });
    await czOpenEditor(page, f.id);
    await expect(page).toHaveURL(/edycja=czesci/);
    await expect(page.locator("[data-split-edit]")).toHaveCount(0);
    await expect(czSave(page)).toBeDisabled();
    await expect(page.locator('[data-editor-row="remainder"] input')).toHaveCount(0);
    await expect(page.locator('[data-editor-row="remainder"] [data-editor-remove]')).toHaveCount(0);
    await expect(page.locator("[data-editor-amount]")).toHaveCount(2);
    await expect(page.locator("[data-editor-remove]")).toHaveCount(2);
    // AC42: header ⋯, whole-comment card and Ignoruj inactive and dimmed.
    await expect(page.getByRole("button", { name: "Więcej", exact: true })).toBeDisabled();
    await expect(page.locator('[data-track="detail-ignore"]')).toBeDisabled();
    await expect(page.locator("[data-comment-card]").locator("xpath=ancestor::div[@inert]")).toHaveCSS("opacity", "0.4");
    // AC24 and the P2b back label „Transakcja”.
    await page.locator("[data-editor-add]").click();
    await expect(czPicker(page).getByRole("button", { name: "Transakcja", exact: true })).toBeVisible();
    await choose(czPicker(page), f.names[3]!);
    await expect(czPicker(page)).toHaveCount(0);
    const input = czAmount(page, f.names[3]!);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("");
    await expect(czSave(page)).toBeDisabled();
    await input.fill("0");
    await expect(czSave(page)).toBeDisabled();
    // AC29 + AC32: 30 + 20 + 60 > 100: the replaced hint and „Maksymalnie 49,99 zł” (one grosz left) under this field.
    await input.fill("60");
    await expect(page.locator("[data-editor-hint]")).toHaveText("Reszta musi zostać większa od zera. Żeby przenieść całą kwotę, zmień kategorię transakcji.");
    await expect(czEdit(page).getByText("Maksymalnie 49,99 zł", { exact: true })).toBeVisible();
    await expect(czEdit(page).getByText(/^Maksymalnie/)).toHaveCount(1);
    await expect(czSave(page)).toBeDisabled();
    // AC32a.
    for (const value of ["abc", "1,234"]) {
      await input.fill(value);
      await expect(czEdit(page).getByText("Wpisz kwotę, np. 12,50", { exact: true })).toBeVisible();
      await expect(input.locator('xpath=ancestor::*[contains(@class,"standard-field")]')).toHaveCSS("border-color", WARNING_INK);
      await expect(czEdit(page).getByText(/Maksymalnie/)).toHaveCount(0);
      await expect(czSave(page)).toBeDisabled();
    }
    // AC38: Anuluj drops it all, without asking.
    await page.locator("[data-editor-cancel]").click();
    await expect(czLeave(page)).toHaveCount(0);
    await expect(czEdit(page)).toHaveCount(0);
    await expect(czRead(page)).toBeVisible();
    await expect(page.locator("[data-part-badge]")).toHaveText(f.names.slice(0, 3));
    expect((await sql`select count(*)::int as n from public.transaction_split_parts where transaction_id=${f.id}`)[0]!.n).toBe(2);
  });

  test("AC21/AC25/AC26/AC31/AC33/AC34: a refreshed edit address, one open row, the pin list, and one combined save back to read mode", async ({ page }) => {
    const f = await czSeed(sql);
    await czOpenEditor(page, f.id, true);
    await reloadHydrated(page);
    await expect(czEdit(page)).toBeVisible();
    await czLine(page, f.names[1]!).click();
    await expect(czPanel(page)).toBeVisible();
    await expect(page.locator("[data-editor-piece-counter]")).toHaveText("0/500");
    await expect(czPanel(page).locator("[data-editor-place]:checked")).toHaveCount(1);
    await czPanel(page).locator('[data-editor-place="pin"]').locator("..").click();
    await expect(page.locator("[data-editor-hint]")).toHaveText(`Wybierz pozycję dla części ${f.names[1]}.`);
    await expect(czSave(page)).toBeDisabled();
    await expect(page.locator("[data-editor-items]")).not.toContainText(f.suggestionName);
    await expect(page.locator("[data-editor-item]").last()).toContainText(f.doneName);
    await page.locator("[data-editor-item]").filter({ hasText: f.itemName }).click();
    await page.locator("[data-editor-piece-comment]").fill("Combined comment");
    await czAmount(page, f.names[1]!).fill("31");
    await czLine(page, f.names[2]!).click();
    await expect(page.locator("[data-editor-piece-panel]")).toHaveCount(1);
    await czLine(page, f.names[1]!).click();
    await expect(page.locator("[data-editor-piece-panel]")).toHaveCount(1);
    await expect(page.locator("[data-editor-piece-comment]")).toHaveValue("Combined comment");
    await czSave(page).click();
    await expect(czEdit(page)).toHaveCount(0);
    await expect(czRead(page)).toBeVisible();
    await expect(page.locator('[data-split-part-trigger][aria-expanded="true"]')).toHaveCount(0);
    const b = czPart(page, f.names[1]!);
    await expect(b.locator("[data-part-pin]")).toHaveText(f.itemName);
    await expect(b.locator("[data-part-comment]")).toHaveText("Combined comment");
    await expect(b.locator("[data-part-amount]")).toHaveText("31,00 zł");
    await expect(page.getByRole("status").filter({ hasText: "Zapisano" })).toHaveCount(0); // no toast after a save (AC34): a missing status region passes too
  });

  test("AC34 (the same save through Edytuj): one combined save goes back to read mode on the same details", async ({ page }) => {
    const f = await czSeed(sql);
    await czOpenEditor(page, f.id);
    await czAmount(page, f.names[1]!).fill("31");
    await czSave(page).click();
    await expect(czEdit(page)).toHaveCount(0);
    await expect(czRead(page)).toBeVisible();
    await expect(page).not.toHaveURL(/edycja=czesci/);
    await expect(czPart(page, f.names[1]!).locator("[data-part-amount]")).toHaveText("31,00 zł");
  });

  test("AC34 from the edit address (a refresh, a list badge, the /podziel redirect): a successful save goes back to read mode", async ({ page }) => {
    const f = await czSeed(sql);
    await czOpenEditor(page, f.id, true);
    await czAmount(page, f.names[1]!).fill("31");
    await czSave(page).click();
    await expect.poll(async () => (await sql`select amount_minor::int as a from public.transaction_split_parts where transaction_id=${f.id} and category_id=${f.cats[1]!}`)[0]?.a).toBe(3100);
    await expect(czEdit(page)).toHaveCount(0);
    await expect(czRead(page)).toBeVisible();
    await expect(page).not.toHaveURL(/edycja=czesci/);
  });

  test("AC23/AC27: a category chosen into a blocked one keeps the comment and drops the pin marker; a mark already blocked stays", async ({ page }) => {
    const f = await czSeed(sql, { comments: true });
    await sql`insert into public.budget_pins(transaction_id,part,item_id,pinned_by) values(${f.id},${f.cats[1]!},${f.item!},${fixtures().member.id})`;
    await czOpenEditor(page, f.id);
    await page.getByRole("button", { name: f.names[1]!, exact: true }).click();
    await choose(czPicker(page), f.names[4]!);
    await expect(page.locator("[data-part-pin]")).toHaveCount(0);
    await czLine(page, f.names[4]!).click();
    await expect(page.locator("[data-editor-piece-comment]")).toHaveValue("Visible B\nSecond line");
    await expect(czPanel(page).getByRole("radiogroup")).toHaveCount(0);
    await expect(page.locator("[data-editor-piece-block]")).toHaveText("Kategoria jest poza planem — nie da się jej przypiąć ani oznaczyć");
    await page.locator("[data-editor-cancel]").click();
    await expect(czRead(page)).toBeVisible();
    await sql`update public.budget_category_sides set side='poza_planem' where plan_id=${f.plan!} and category_id=${f.cats[1]!}`;
    await czOpenEditor(page, f.id, true);
    await expect(page.locator("[data-part-pin]")).toHaveText(f.itemName);
    await czLine(page, f.names[1]!).click();
    await expect(page.locator("[data-editor-piece-block]")).toBeVisible();
    await expect(czPanel(page).getByRole("radiogroup")).toHaveCount(0);
  });

  test("AC27: with no plan for the year the pin is still offered and Jednorazowy is off with the reason; a part without a category reads its own text", async ({ page }) => {
    const f = await czSeed(sql, { noPlan: true });
    await czOpenEditor(page, f.id, true);
    await czLine(page, f.names[1]!).click();
    await expect(czPanel(page).locator('[data-editor-place="one_off"]')).toBeDisabled();
    await expect(czPanel(page)).toContainText(`Na ${f.year} nie ma planu`);
    await expect(czPanel(page).locator('[data-editor-place="pin"]')).toBeEnabled();
    const id = await bankRow(sql, "Invented CZ no category", { amount: 10000 });
    await czOpenEditor(page, id, true);
    await page.locator("[data-editor-add]").click();
    await choose(czPicker(page), f.names[1]!);
    await czLine(page, "Wybierz kategorię").click();
    await expect(page.locator("[data-editor-piece-block]")).toHaveText("Część bez kategorii — najpierw wybierz kategorię");
  });

  for (const kind of ["pin", "one_off"] as const) test(`AC47–AC49: an unsplit ${kind} becomes the remainder's; B5 hidden while editing; Zapisz off until a second part`, async ({ page }) => {
    const f = await czSeed(sql, { unsplit: true });
    if (kind === "pin") await sql`insert into public.budget_pins(transaction_id,part,item_id,pinned_by) values(${f.id},null,${f.item!},${fixtures().member.id})`;
    else await sql`insert into public.budget_one_offs(transaction_id,part,flagged_by) values(${f.id},null,${fixtures().member.id})`;
    await gotoHydrated(page, details(f.id));
    await expect(page.locator("[data-budget-section]")).toBeVisible();
    await page.locator("[data-split-entry]").click();
    await expect(czEdit(page)).toBeVisible();
    await expect(page.locator("[data-budget-section]")).toHaveCount(0);
    await expect(czSave(page)).toBeDisabled();
    await expect(page.locator("[data-editor-remainder-amount]")).toHaveText("100,00 zł");
    await expect(page.locator("[data-editor-piece-line]")).toHaveCount(0);
    await page.locator("[data-editor-add]").click();
    await choose(czPicker(page), f.names[1]!);
    await czAmount(page, f.names[1]!).fill("30");
    await czLine(page, f.names[0]!).click();
    await expect(czPanel(page).locator(`[data-editor-place="${kind}"]`)).toBeChecked();
    await czSave(page).click();
    await expect(czRead(page)).toBeVisible();
    await expect(czPart(page, f.names[0]!).locator(kind === "pin" ? "[data-part-pin]" : "[data-part-one-off]")).toBeVisible();
  });

  test("AC47 / §4.2 CZ7: changing only the remainder's category of an unsplit transaction leaves Zapisz off until a second part exists", async ({ page }) => {
    const f = await czSeed(sql, { unsplit: true });
    await czOpenEditor(page, f.id);
    await page.getByRole("button", { name: f.names[0]!, exact: true }).click();
    await choose(czPicker(page), f.names[3]!);
    await expect(page.locator("[data-editor-amount]")).toHaveCount(0);
    await expect(czSave(page)).toBeDisabled();
  });

  test("AC42: the unsplit transfer's „Połącz” is visibly inactive in the editor", async ({ page }) => {
    const f = await czSeed(sql, { unsplit: true });
    const number = "PL10101010101010101010101010";
    await sql`insert into public.accounts(connection_id,eb_account_uid,name,currency,kind,own_number)
      select connection_id,${crypto.randomUUID()},'Invented CZ destination','PLN','current',${number} from public.accounts where id=${fixtures().ids.accounts!}`;
    await sql`update public.transactions set counterparty_number=${number} where id=${f.id}`;
    await gotoHydrated(page, details(f.id));
    await expect(page.locator("[data-pair-connect]")).toBeVisible();
    await expect(page.locator("[data-pair-connect]")).toBeEnabled();
    await page.locator("[data-split-entry]").click();
    await expect(czEdit(page)).toBeVisible();
    await expect(page.locator("[data-pair-connect]")).toBeDisabled();
    await expect(page.locator("[data-pair-connect]")).toHaveCSS("opacity", "0.4");
  });

  for (const via of ["direct", "Edytuj"] as const) test(`AC39/AC40 (must-cover): browser Back ${via} with changes asks CZ9; Anuluj keeps the entries; Porzuć leaves`, async ({ page }) => {
    const f = await czSeed(sql);
    await gotoHydrated(page, "/wiecej");
    await czOpenEditor(page, f.id, via === "direct");
    await czAmount(page, f.names[1]!).fill("31");
    await page.goBack();
    await expect(czLeave(page)).toBeVisible();
    await expect(czLeave(page).getByRole("button", { name: "Anuluj", exact: true })).toHaveCSS("color", INK_MUTED);
    await czLeave(page).getByRole("button", { name: "Anuluj", exact: true }).click();
    await expect(czLeave(page)).toHaveCount(0);
    await expect(czAmount(page, f.names[1]!)).toHaveValue("31");
    await page.goBack();
    await expect(czLeave(page)).toBeVisible();
    await czLeave(page).getByRole("button", { name: "Porzuć zmiany", exact: true }).click();
    if (via === "direct") await expect(page).toHaveURL("/wiecej");
    else await expect(czRead(page)).toBeVisible();
    await expect(czEdit(page)).toHaveCount(0);
    expect((await sql`select amount_minor::int as a from public.transaction_split_parts where transaction_id=${f.id} and category_id=${f.cats[1]!}`)[0]!.a).toBe(3000);
  });

  for (const via of ["direct", "Edytuj"] as const) test(`AC41: browser Back ${via} with nothing changed leaves without a sheet`, async ({ page }) => {
    const f = await czSeed(sql);
    await gotoHydrated(page, "/wiecej");
    await czOpenEditor(page, f.id, via === "direct");
    await page.goBack();
    if (via === "direct") await expect(page).toHaveURL("/wiecej");
    else await expect(czRead(page)).toBeVisible();
    await expect(czLeave(page)).toHaveCount(0);
    await expect(czEdit(page)).toHaveCount(0);
  });

  for (const via of ["tab", "back-link"] as const) test(`AC39/AC40: the ${via} with changes asks; Anuluj stays; Porzuć follows the link`, async ({ page }) => {
    const f = await czSeed(sql);
    await czOpenEditor(page, f.id, true);
    await czAmount(page, f.names[1]!).fill("31");
    const link = via === "tab"
      ? page.getByRole("navigation", { name: "Nawigacja główna" }).getByRole("link", { name: "Więcej" })
      : page.locator("[data-back]");
    await link.click();
    await expect(czLeave(page)).toBeVisible();
    await expect(czLeave(page).getByRole("button", { name: "Anuluj", exact: true })).toHaveCSS("color", INK_MUTED);
    await czLeave(page).getByRole("button", { name: "Anuluj", exact: true }).click();
    await expect(czAmount(page, f.names[1]!)).toHaveValue("31");
    await link.click();
    await czLeave(page).getByRole("button", { name: "Porzuć zmiany", exact: true }).click();
    await expect(page).toHaveURL(via === "tab" ? "/wiecej" : new RegExp(`/transakcje\\?miesiac=${month}`));
  });

  test("AC41: the tab with nothing changed leaves without a sheet", async ({ page }) => {
    const f = await czSeed(sql);
    await czOpenEditor(page, f.id);
    await page.getByRole("navigation", { name: "Nawigacja główna" }).getByRole("link", { name: "Więcej" }).click();
    await expect(page).toHaveURL("/wiecej");
    await expect(czLeave(page)).toHaveCount(0);
  });

  // CZ8 (§4.2 /pm-cpo 3.3): opened through Edytuj, so the save's return to read mode is the ordinary path.
  for (const variant of ["stored-append", "changed-append", "typed-append", "delete", "cleared", "re-add"] as const) test(`AC43–AC46 CZ8 ${variant}: the visible text is quoted, Anuluj keeps the row, the save stores what was answered`, async ({ page }) => {
    const f = await czSeed(sql, { comments: variant !== "typed-append" });
    await czOpenEditor(page, f.id);
    await czLine(page, f.names[1]!).click();
    if (["changed-append", "typed-append", "re-add"].includes(variant)) await page.locator("[data-editor-piece-comment]").fill("New visible draft");
    if (variant === "cleared") await page.locator("[data-editor-piece-comment]").fill("");
    await page.getByRole("button", { name: `Usuń część: ${f.names[1]}`, exact: true }).click();
    if (variant === "cleared") {
      await expect(czDialog(page)).toHaveCount(0);
      await expect(czAmount(page, f.names[1]!)).toHaveCount(0);
    } else {
      await expect(czDialog(page)).toBeVisible();
      for (const name of ["Dopisz do komentarza transakcji", "Usuń komentarz", "Anuluj"]) await expect(czDialog(page).getByRole("button", { name, exact: true })).toBeVisible();
      await expect(czDialog(page).getByRole("button", { name: "Anuluj", exact: true })).toHaveCSS("color", INK_MUTED);
      await expect(page.locator("[data-editor-remove-quote]")).toContainText(["stored-append", "delete"].includes(variant) ? "Visible B\nSecond line" : "New visible draft");
      await czDialog(page).getByRole("button", { name: "Anuluj", exact: true }).click();
      await expect(czAmount(page, f.names[1]!)).toBeVisible();
      await page.getByRole("button", { name: `Usuń część: ${f.names[1]}`, exact: true }).click();
      await czDialog(page).getByRole("button", { name: variant === "delete" ? "Usuń komentarz" : "Dopisz do komentarza transakcji", exact: true }).click();
      await expect(czDialog(page)).toHaveCount(0);
      await expect(czAmount(page, f.names[1]!)).toHaveCount(0);
    }
    if (variant === "re-add") {
      await page.locator("[data-editor-add]").click();
      await choose(czPicker(page), f.names[1]!);
      await czAmount(page, f.names[1]!).fill("15");
    }
    await czSave(page).click();
    await expect(czRead(page)).toBeVisible();
    if (variant === "re-add") {
      await expect(czPart(page, f.names[1]!).locator("[data-part-comment]")).toHaveText("New visible draft");
      await expect(page.locator("[data-comment-body]")).toHaveCount(0);
    } else if (variant === "delete" || variant === "cleared") {
      await expect(page.locator("[data-comment-body]")).toHaveCount(0);
      await expect(czRead(page)).not.toContainText("Visible B");
    } else {
      await expect(page.locator("[data-comment-body]")).toHaveText(`${f.names[1]}: ${variant === "stored-append" ? "Visible B\nSecond line" : "New visible draft"}`);
    }
  });

  test("§8 accepted edge (brief must-cover): × with Dopisz on a stored, unchanged comment, then the same category re-added — the text is not lost", async ({ page }) => {
    const f = await czSeed(sql, { comments: true });
    await czOpenEditor(page, f.id);
    await page.getByRole("button", { name: `Usuń część: ${f.names[1]}`, exact: true }).click();
    await czDialog(page).getByRole("button", { name: "Dopisz do komentarza transakcji", exact: true }).click();
    await page.locator("[data-editor-add]").click();
    await choose(czPicker(page), f.names[1]!);
    await czAmount(page, f.names[1]!).fill("15");
    await czSave(page).click();
    await expect(czRead(page)).toBeVisible();
    // §8 accepted edge (/pm-cpo; /cto 2026-11-09): the text must not be lost — on the new part (§8's wording) or in the
    // whole comment (what „Dopisz” means). Exactly one of the two shows it.
    const onPart = await czPart(page, f.names[1]!).locator("[data-part-comment]").filter({ hasText: "Visible B" }).count();
    const inWhole = await page.locator("[data-comment-body]").filter({ hasText: "Visible B" }).count();
    expect(onPart + inWhole).toBe(1);
  });

  test("CZ8 on a newly added row with a typed comment: „Dopisz” is a change — Zapisz turns on and Back asks CZ9", async ({ page }) => {
    const f = await czSeed(sql);
    await gotoHydrated(page, "/wiecej");
    await czOpenEditor(page, f.id);
    await page.locator("[data-editor-add]").click();
    await choose(czPicker(page), f.names[3]!);
    await czAmount(page, f.names[3]!).fill("10");
    await czLine(page, f.names[3]!).click();
    await page.locator("[data-editor-piece-comment]").fill("Only new row draft");
    await page.getByRole("button", { name: `Usuń część: ${f.names[3]}`, exact: true }).click();
    await expect(czDialog(page)).toBeVisible();
    await czDialog(page).getByRole("button", { name: "Dopisz do komentarza transakcji", exact: true }).click();
    await expect(czDialog(page)).toHaveCount(0);
    await expect(czSave(page)).toBeEnabled();
    await page.goBack();
    await expect(czLeave(page)).toBeVisible();
  });

  test("AC38 from the edit address: Anuluj undoes a pending CZ8 answer, shows read mode, and Back leaves to where the member came from", async ({ page }) => {
    const f = await czSeed(sql, { comments: true });
    await gotoHydrated(page, "/wiecej");
    await czOpenEditor(page, f.id, true);
    await page.getByRole("button", { name: `Usuń część: ${f.names[1]}`, exact: true }).click();
    await czDialog(page).getByRole("button", { name: "Dopisz do komentarza transakcji", exact: true }).click();
    await page.locator("[data-editor-cancel]").click();
    await expect(czRead(page)).toBeVisible();
    await expect(czPart(page, f.names[1]!).locator("[data-part-comment]")).toHaveText("Visible B…");
    await expect(page.locator("[data-comment-body]")).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL("/wiecej");
  });

  test("AC38 from the edit address, plain: Anuluj after an amount change returns to read mode and saves nothing", async ({ page }) => {
    const f = await czSeed(sql);
    await czOpenEditor(page, f.id, true);
    await czAmount(page, f.names[1]!).fill("31");
    await page.locator("[data-editor-cancel]").click();
    await expect(czLeave(page)).toHaveCount(0);
    await expect(czEdit(page)).toHaveCount(0);
    await expect(czRead(page)).toBeVisible();
    expect((await sql`select amount_minor::int as a from public.transaction_split_parts where transaction_id=${f.id} and category_id=${f.cats[1]!}`)[0]!.a).toBe(3000);
  });

  test("AC38 through Edytuj: Anuluj undoes a pending CZ8 answer and nothing is saved", async ({ page }) => {
    const f = await czSeed(sql, { comments: true });
    await czOpenEditor(page, f.id);
    await page.getByRole("button", { name: `Usuń część: ${f.names[1]}`, exact: true }).click();
    await czDialog(page).getByRole("button", { name: "Dopisz do komentarza transakcji", exact: true }).click();
    await page.locator("[data-editor-cancel]").click();
    await expect(czRead(page)).toBeVisible();
    await expect(czPart(page, f.names[1]!).locator("[data-part-comment]")).toHaveText("Visible B…");
    await expect(page.locator("[data-comment-body]")).toHaveCount(0);
  });

  test("AC35: the amount changed while editing: the entries stay and the message is exact", async ({ page }) => {
    const f = await czSeed(sql);
    await czOpenEditor(page, f.id, true);
    await czAmount(page, f.names[1]!).fill("31");
    await sql`update public.transactions set amount_minor=12000 where id=${f.id}`;
    await czSave(page).click();
    await expect(page.locator("[data-editor-error]")).toHaveText("Kwota transakcji się zmieniła — otwórz podział jeszcze raz");
    await expect(czAmount(page, f.names[1]!)).toHaveValue("31");
    await expect(czEdit(page)).toBeVisible();
  });

  test("AC36: a hold booked while editing: the message and „Otwórz zaksięgowaną” to the booked row", async ({ page }) => {
    const f = await czSeed(sql, { hold: true });
    await czOpenEditor(page, f.id, true);
    await czAmount(page, f.names[1]!).fill("31");
    const booked = await bankRow(sql, "Invented CZ booked", { amount: 10000 });
    await sql`update public.transactions set hold_state='paired',paired_with=${booked} where id=${f.id}`;
    await czSave(page).click();
    await expect(page.locator("[data-editor-booked]")).toContainText("Ta transakcja została właśnie zaksięgowana — podziel ją jeszcze raz.");
    await page.getByRole("link", { name: "Otwórz zaksięgowaną" }).click();
    await expect(page).toHaveURL(new RegExp(`/transakcje/${booked}`));
  });

  test("AC37: a network failure keeps the entries and the editor open", async ({ page }) => {
    const f = await czSeed(sql);
    await czOpenEditor(page, f.id, true);
    await czAmount(page, f.names[1]!).fill("31");
    await page.route(`**/transakcje/${f.id}*`, async (route) => {
      if (route.request().method() === "POST") await route.abort();
      else await route.continue();
    });
    await czSave(page).click();
    await expect(page.locator("[data-editor-error]")).toHaveText("Nie udało się zapisać — spróbuj ponownie");
    await expect(czAmount(page, f.names[1]!)).toHaveValue("31");
    await expect(czEdit(page)).toBeVisible();
  });
});

// #116 independent cache audit: unlike the cold-open/Back case above, both lists are warm before
// details writes transaction_cleared. This checks a write outside a Server Action.
test("#116: opening details from a warm list clears new on the other already-cached tab", async ({ page }) => {
  await resetHousehold();
  try {
    const label = token();
    await newSince(sql, fixtures().member.id);
    const id = await bankRow(sql, label);
    const navigation = page.getByRole('navigation', { name: 'Nawigacja główna' });
    await gotoHydrated(page, '/');
    await expect(row(page, label)).toHaveAttribute('data-new', 'true');
    await navigation.getByRole('link', { name: 'Transakcje', exact: true }).click();
    await expect(page).toHaveURL(/\/transakcje(?:\?|$)/);
    await expect(row(page, label)).toHaveAttribute('data-new', 'true');
    await page.getByText(label, { exact: true }).click();
    await expect(title(page)).toHaveText(label); // details finished the clear before drawing this title
    await expect(page).toHaveURL(new RegExp(`/transakcje/${id}`));
    await navigation.getByRole('link', { name: 'Home', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(row(page, label)).not.toHaveAttribute('data-new', 'true');
    await navigation.getByRole('link', { name: 'Transakcje', exact: true }).click();
    await expect(row(page, label)).not.toHaveAttribute('data-new', 'true');
  } finally { await resetHousehold(); }
});

// The row-level openedThisLoad bridge does not by itself update a cached server-rendered summary.
test("#116: clearing an earlier row via details also clears the cached Home earlier-count summary", async ({ page }) => {
  await resetHousehold();
  try {
    const label = token();
    const id = await bankRow(sql, label, { date: addDays(warsawToday(), -8) });
    await onlyOursNew([id]);
    await gotoHydrated(page, '/');
    const earlier = page.getByRole('button', { name: /^Pokaż \d+ now\S* z wcześniejszych dni$/ });
    await expect(earlier).toContainText('Pokaż 1');
    await earlier.click();
    await page.getByText(label, { exact: true }).click();
    await expect(title(page)).toHaveText(label);
    await page.getByRole('navigation', { name: 'Nawigacja główna' }).getByRole('link', { name: 'Home', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(earlier, 'the successful render-time clear must not leave the pre-write count cached').toHaveCount(0);
  } finally { await resetHousehold(); }
});
