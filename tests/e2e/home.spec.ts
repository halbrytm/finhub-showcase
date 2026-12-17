/**
 * Home (#102): "seen" on returning to the app, the highlight a pick clears, the seven days and the
 * earlier button, and one banner dismissal round trip. The rules behind them (who sees what as new,
 * banner order and cap, consent levels) are Vitest: tests/seen*, tests/home, tests/health.
 */
import { expect, test } from "@playwright/test";
import {
  STATE_PATHS, addDays, bankRow, category, choose, connect, contextAs, earlierDayOfPreviousMonth, fixtures, gotoHydrated, longPress,
  newSince, ownTransferCategory, reloadHydrated, resetHousehold, warsawToday,
} from "./_support";

const sql = connect();
test.use({ storageState: STATE_PATHS.member });
test.beforeAll(resetHousehold);
test.afterAll(async () => { await sql.end(); });

const today = warsawToday();
const newRow = (page: import("@playwright/test").Page, label: string) =>
  page.locator('main li[data-new="true"]').filter({ hasText: label });
const listRow = (page: import("@playwright/test").Page, label: string) => page.locator("main li").filter({ hasText: label });

async function seenNow(userId: string) {
  await sql`insert into public.member_seen (user_id, baseline, seen_at)
    values (${userId}, clock_timestamp(), clock_timestamp())
    on conflict (user_id) do update set baseline = excluded.baseline, seen_at = excluded.seen_at`;
}

test("seen: a direct Transakcje visit does not open the app; Home, returning to the foreground and Odśwież do", async ({ page }) => {
  const f = fixtures();
  await seenNow(f.member.id);
  const seen = async () => (await sql<{ seen_at: string }[]>`select seen_at::text from public.member_seen
    where user_id = ${f.member.id}`)[0]!.seen_at;
  const before = await seen();
  await gotoHydrated(page, "/transakcje");
  expect(await seen(), "a direct Transakcje visit must not call open_app").toBe(before);
  await gotoHydrated(page, "/");
  await expect.poll(seen, "opening Home opens the app").not.toBe(before);
  const opened = await seen();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(seen).not.toBe(opened);
  const foreground = await seen();
  await page.getByRole("button", { name: "Odśwież" }).click();
  await expect.poll(seen).not.toBe(foreground);
});

test("highlight: a pick, a bulk pick and an own-transfer mark clear only the editor's new rows, at once, after Cofnij and after reload", async ({ page, browser }) => {
  const f = fixtures();
  const names = ["PICK-HOME", "PICK-LIST", "BULK-A", "BULK-B", "OWN-A", "OWN-B"];
  const ids = await Promise.all(names.map((name) => bankRow(sql, name, { amount: 101 })));
  const categoryName = "Invented highlight category";
  await category(sql, categoryName);
  await ownTransferCategory(sql);
  await newSince(sql, f.member.id);
  await newSince(sql, f.homeMember.id);
  const other = await contextAs(browser, "homeMember");
  try {
    const otherPage = await other.newPage();
    await gotoHydrated(page, "/");
    await gotoHydrated(otherPage, "/");
    for (const label of names) {
      await expect(newRow(page, label)).toBeVisible();
      await expect(newRow(otherPage, label)).toBeVisible();
    }
    // One pick on Home.
    await listRow(page, "PICK-HOME").getByRole("button", { name: "Bez kategorii" }).click();
    await choose(page.getByRole("dialog"), categoryName);
    await expect(listRow(page, "PICK-HOME")).not.toHaveAttribute("data-new", "true");
    await expect(newRow(otherPage, "PICK-HOME")).toBeVisible();
    await reloadHydrated(page);
    await expect(listRow(page, "PICK-HOME")).not.toHaveAttribute("data-new", "true");

    // One pick, a bulk pick (and its Cofnij) and an own-transfer mark on Transakcje.
    const path = `/transakcje?miesiac=${today.slice(0, 7)}`;
    await gotoHydrated(page, path);
    await gotoHydrated(otherPage, path);
    await expect(listRow(page, "PICK-LIST")).toHaveAttribute("data-new", "true");
    await listRow(page, "PICK-LIST").getByRole("button", { name: "Bez kategorii" }).click();
    await choose(page.getByRole("dialog"), categoryName);
    await expect(listRow(page, "PICK-LIST")).not.toHaveAttribute("data-new", "true");
    await longPress(listRow(page, "BULK-A"));
    await listRow(page, "BULK-B").click();
    await page.getByRole("button", { name: /^Przypisz ·/ }).click();
    await choose(page.getByRole("dialog", { name: "Kategoria zaznaczonych" }), categoryName);
    for (const name of ["BULK-A", "BULK-B"]) await expect(listRow(page, name)).not.toHaveAttribute("data-new", "true");
    await page.getByRole("button", { name: "Cofnij" }).click();
    await expect(listRow(page, "BULK-A").getByRole("button", { name: "Bez kategorii" })).toBeVisible();
    for (const name of ["BULK-A", "BULK-B"]) await expect(listRow(page, name)).not.toHaveAttribute("data-new", "true");
    await longPress(listRow(page, "OWN-A"));
    await listRow(page, "OWN-B").click();
    await page.getByRole("button", { name: "Oznacz jako przelew własny" }).click();
    for (const name of ["OWN-A", "OWN-B"]) await expect(listRow(page, name)).not.toHaveAttribute("data-new", "true");
    await reloadHydrated(page);
    for (const name of names) await expect(listRow(page, name)).not.toHaveAttribute("data-new", "true");
    // The other member's highlights are their own: still all new on their next render.
    await reloadHydrated(otherPage);
    for (const name of names) await expect(newRow(otherPage, name)).toBeVisible();
    const cleared = await sql<{ user_id: string }[]>`select user_id from public.transaction_cleared
      where transaction_id in ${sql(ids)}`;
    expect(cleared).toHaveLength(names.length);
    expect(cleared.every((record) => record.user_id === f.member.id)).toBe(true);
  } finally { await other.close(); }
});

test("days: Dziś above the 852 pt fold, every day of the week in full, only earlier new rows behind the button, and Odśwież reads without a sync", async ({ page }) => {
  const f = fixtures();
  await seenNow(f.member.id);
  const threeHoursAgo = new Date(Date.now() - 3 * 3_600_000);
  const firstToday = await bankRow(sql, "TODAY-ROW", { amount: 101 });
  const secondToday = await bankRow(sql, "TODAY-ROW-2", { amount: 101 });
  await bankRow(sql, "YESTERDAY-ROW", { date: addDays(today, -1), amount: 101 });
  await bankRow(sql, "EARLIER-NEW", { date: addDays(today, -8), amount: 101 });
  await bankRow(sql, "EARLIER-OLD", { date: addDays(today, -8), amount: 101, insertedAt: threeHoursAgo });
  await bankRow(sql, "WEEK-OLD", { date: addDays(today, -3), amount: 101, insertedAt: threeHoursAgo });
  await gotoHydrated(page, "/");
  await expect(page.getByRole("heading", { name: /^Dziś/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Wczoraj/ })).toBeVisible();
  const fold = await page.getByRole("heading", { name: /^Dziś/ }).boundingBox();
  expect(fold!.y, "the start of Dziś must be above the 852 pt fold").toBeLessThan(852);
  for (const label of ["TODAY-ROW", "TODAY-ROW-2", "YESTERDAY-ROW"]) await expect(page.getByText(label, { exact: true })).toBeVisible();
  const todayLabels = await page.locator(`section[data-day="${today}"] li`).filter({ hasText: "TODAY-ROW" }).allTextContents();
  const expectedToday = [firstToday, secondToday].sort().reverse().map((id) => id === firstToday ? "TODAY-ROW" : "TODAY-ROW-2");
  expect(todayLabels.map((line) => line.includes("TODAY-ROW-2") ? "TODAY-ROW-2" : "TODAY-ROW")).toEqual(expectedToday);
  await expect(page.getByText("EARLIER-NEW", { exact: true })).toHaveCount(0);
  await expect(page.getByText("EARLIER-OLD", { exact: true })).toHaveCount(0);
  // #97 AC17: a row within the last seven days is listed in full, new or not, under its own day header.
  await expect(page.locator(`section[data-day="${addDays(today, -3)}"]`).getByText("WEEK-OLD", { exact: true })).toBeVisible();
  const expand = page.getByRole("button", { name: "Pokaż 1 nową z wcześniejszych dni" });
  await expand.click();
  await expect(page.getByText("EARLIER-NEW", { exact: true })).toBeVisible();
  await expect(page.getByText("EARLIER-OLD", { exact: true })).toHaveCount(0);
  await expand.click();
  await expect(page.getByText("EARLIER-NEW", { exact: true })).toHaveCount(0);

  const counts = async () => (await sql<{ runs: string; accesses: string }[]>`select
    (select count(*) from public.sync_runs)::text as runs,
    (select count(*) from public.connection_accesses)::text as accesses`)[0];
  const before = await counts();
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await bankRow(sql, "REFRESH-ROW", { amount: 101 });
  await page.getByRole("button", { name: "Odśwież" }).click();
  await expect(page.getByText("REFRESH-ROW", { exact: true })).toBeVisible();
  expect(await counts()).toEqual(before);
  expect(requests.some((url) => url.includes("/functions/v1/"))).toBe(false);
});

test("banners: a red banner has no dismiss; a consent banner dismissed at its level stays away until a worse level, and a renewal does not bring it back", async ({ page }) => {
  const f = fixtures();
  const consentAt = (days: number) => new Date(`${addDays(today, days)}T12:00:00Z`);
  await sql`insert into public.sync_runs (started_at, status) values (clock_timestamp() - interval '1 hour', 'completed')`;
  const [consentBank] = await sql<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status, created_at, last_successful_sync_at)
    values ('Invented Consent Bank', ${`invented-${crypto.randomUUID()}`}, ${consentAt(14)}, 'active',
      clock_timestamp() - interval '30 days', clock_timestamp() - interval '1 hour') returning id`;
  const id = consentBank!.id;
  const banners = page.locator('[data-slot="home-banners"] > div');
  const consent = page.getByTestId(`banner-consent:${id}`);
  const dismissed = async () => (await sql<{ level: string }[]>`select level from public.banner_dismissals
    where user_id = ${f.member.id} and banner_key = ${`consent:${id}`}`).map((r) => r.level);
  async function dismiss(level: string) {
    await consent.getByTestId("banner-dismiss").click();
    await expect(consent).toHaveCount(0);
    await expect.poll(dismissed).toEqual([level]);
  }
  // The shared fixture's bank has never synced: a red banner, first, with no dismiss and no renew.
  await gotoHydrated(page, "/");
  await expect(banners.first()).toHaveAttribute("data-banner-key", f.ids.bank_connections!);
  await expect(banners.first().getByTestId("banner-dismiss")).toHaveCount(0);
  await expect(banners.first().getByTestId("banner-renew")).toHaveCount(0);
  await expect(consent.getByTestId("banner-text")).toHaveText("Zgoda Invented Consent Bank wygasa za 14 dni");
  await expect(consent.getByTestId("banner-renew")).toHaveText("Odnów");
  await consent.getByTestId("banner-renew").click();
  await expect(page).toHaveURL(/\/wiecej\/polaczenia$/);
  await gotoHydrated(page, "/");
  await dismiss("14d");
  await reloadHydrated(page);
  await expect(consent).toHaveCount(0);
  await sql`update public.bank_connections set consent_valid_until = ${consentAt(3)} where id = ${id}`;
  await reloadHydrated(page);
  await expect(consent.getByTestId("banner-text")).toHaveText("Zgoda Invented Consent Bank wygasa za 3 dni — odnów na laptopie");
  await dismiss("3d");
  await reloadHydrated(page);
  await expect(consent).toHaveCount(0);
  await sql`update public.bank_connections set consent_valid_until = ${consentAt(-1)} where id = ${id}`;
  await reloadHydrated(page);
  await expect(consent.getByTestId("banner-text")).toHaveText("Zgoda Invented Consent Bank wygasła — dane z tego banku nie spływają");
  await dismiss("expired");
  await sql`update public.bank_connections set consent_valid_until = ${consentAt(14)} where id = ${id}`;
  await reloadHydrated(page);
  await expect(consent).toHaveCount(0);
});

test("#52: Home's bulk pick sends the months of the rows it holds and writes only the selected new rows; select-all on a day with none uncategorised adds nothing; Transakcje sends the selected rows’ months", async ({ page }) => {
  // Kept in e2e (the audit said Vitest): the months come from the rows Home holds, computed by the client
  // in the selection provider (`bulkMonths`, not exported); only a browser exercises it.
  // Home's "Wszystkie bez kategorii" reaches every uncategorised row Home holds: start from the shared
  // fixture alone, not from what the tests above left on today.
  await resetHousehold();
  const f = fixtures();
  const marker = `invented-52-${crypto.randomUUID().slice(0, 8)}`;
  const day = earlierDayOfPreviousMonth();
  const chosen = `${marker}-bulk`;
  const chosenId = await category(sql, chosen);
  const [olderA, olderB, hidden, todayLabel] = ["older-A", "older-B", "hidden", "today"].map((x) => `${marker}-${x}`) as [string, string, string, string];
  await newSince(sql, f.member.id);
  const olderAId = await bankRow(sql, olderA, { date: day });
  const olderBId = await bankRow(sql, olderB, { date: day });
  const hiddenId = await bankRow(sql, hidden, { date: day, insertedAt: new Date(Date.now() - 4 * 3_600_000) });
  const todayId = await bankRow(sql, todayLabel, { categoryId: chosenId });
  await gotoHydrated(page, "/");
  await page.getByRole("button", { name: /Pokaż .* z wcześniejszych dni/ }).click();
  await expect(listRow(page, olderA)).toBeVisible();
  await expect(listRow(page, hidden)).toHaveCount(0);
  await longPress(listRow(page, olderA));
  await page.getByRole("button", { name: "Wszystkie bez kategorii" }).click();
  // #185 (audit F3, /cto 2026-10-29, justified): one selection across all of Home, so select-all now also takes the
  // shared fixture's uncategorised row on another day (it was day-local before): 3, not 2.
  await expect(page.getByText("Zaznaczono 3")).toBeVisible();
  const bodies: unknown[] = [];
  page.on("request", (request) => { if (request.url().includes("/transakcje/zbiorcza")) bodies.push(JSON.parse(request.postData() ?? "null")); });
  await page.getByRole("button", { name: /^Przypisz ·/ }).click();
  const drawer = page.getByRole("dialog", { name: "Kategoria zaznaczonych" });
  await expect(drawer).toContainText(olderA);
  await expect(drawer).toContainText(olderB);
  await expect(drawer).not.toContainText(hidden);
  expect(bodies).toEqual([{ ids: expect.arrayContaining([olderAId, olderBId]), months: expect.arrayContaining([day.slice(0, 7)]) }]);
  await choose(drawer, chosen);
  await expect(drawer).toHaveCount(0);
  await expect.poll(async () => (await sql`select category_id from public.transactions where id in (${olderAId}, ${olderBId})`).map((r) => r.category_id))
    .toEqual([chosenId, chosenId]);
  expect((await sql`select category_id from public.transactions where id = ${hiddenId}`)[0]!.category_id).toBeNull();
  await reloadHydrated(page);
  await longPress(listRow(page, todayLabel));
  await page.getByRole("button", { name: "Odznacz wszystko" }).click();
  await page.getByRole("button", { name: "Wszystkie bez kategorii" }).click();
  await expect(page.getByText("Zaznaczono 0")).toBeVisible();
  await page.getByRole("button", { name: "Anuluj" }).click();

  await gotoHydrated(page, `/transakcje?miesiac=${day.slice(0, 7)}&q=${marker}`);
  await longPress(listRow(page, olderA));
  const listBodies: unknown[] = [];
  page.on("request", (request) => { if (request.url().includes("/transakcje/zbiorcza")) listBodies.push(JSON.parse(request.postData() ?? "null")); });
  await page.getByRole("button", { name: /^Przypisz ·/ }).click();
  await expect(page.getByRole("dialog", { name: "Kategoria zaznaczonych" })).toContainText(olderA);
  expect(listBodies.at(-1)).toEqual({ ids: [olderAId], months: [day.slice(0, 7)] });
  expect((await sql`select category_id from public.transactions where id = ${todayId}`)[0]!.category_id).toBe(chosenId);
});

// Audit F3: a single selection, not one selection provider per day. UI-only assertions; database rules stay in Vitest.
test('audit-f3 H1 H2 H3: cross-day selection, one set of bars, select-all and one bulk category drawer', async ({ page }) => {
  const { seedAuditHome } = await import('./_support/audit-f3-f11-f27');
  await resetHousehold();
  const f = await seedAuditHome(sql);
  try {
    await gotoHydrated(page, '/');
    await expect(page.getByRole('heading', { name: /^Dziś/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /^Wczoraj/ })).toBeVisible();
    const a = listRow(page, 'Audyt · sklep dziś'), b = listRow(page, 'Audyt · sklep wczoraj');
    await longPress(a);
    await b.click();
    await expect(page).toHaveURL('/');
    for (const r of [a, b]) await expect(r.getByRole('checkbox')).toBeChecked();
    await expect(page.getByText('Zaznaczono 2', { exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Anuluj', exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: /^Przypisz · 2$/ })).toHaveCount(1);
    // Unchecking yesterday must leave today's selection intact.
    await b.click();
    await expect(a.getByRole('checkbox')).toBeChecked();
    await expect(b.getByRole('checkbox')).not.toBeChecked();
    await page.getByRole('button', { name: 'Wszystkie bez kategorii' }).click();
    for (const label of ['Audyt · sklep dziś', 'Audyt · sklep wczoraj', 'Audyt · apteka dziś']) {
      await expect(listRow(page, label).getByRole('checkbox')).toBeChecked();
    }
    await expect(listRow(page, 'Audyt · już opisane').getByRole('checkbox')).not.toBeChecked();
    await expect(page.getByText('Zaznaczono 3', { exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: /^Przypisz · 3$/ })).toHaveCount(1);
    await page.getByRole('button', { name: /^Przypisz · 3$/ }).click();
    const drawer = page.getByRole('dialog', { name: 'Kategoria zaznaczonych' });
    await expect(drawer).toHaveCount(1);
    for (const label of ['Audyt · sklep dziś', 'Audyt · sklep wczoraj', 'Audyt · apteka dziś']) await expect(drawer).toContainText(label);
    await expect(drawer).not.toContainText('Audyt · już opisane');
    await choose(drawer, 'Audyt · zakupy');
    await expect(drawer).toHaveCount(0);
    for (const label of ['Audyt · sklep dziś', 'Audyt · sklep wczoraj', 'Audyt · apteka dziś']) {
      await expect(listRow(page, label).getByRole('button', { name: 'Audyt · zakupy', exact: true })).toBeVisible();
    }
    await reloadHydrated(page);
    await expect(b.getByRole('button', { name: 'Audyt · zakupy', exact: true })).toBeVisible();
    // H4: outside selection the very same row still opens details.
    await b.click();
    await expect(page).toHaveURL(new RegExp(`/transakcje/${f.ids[1]}`));
  } finally { await resetHousehold(); }
});

test("#210: Home's „Wszystkie bez kategorii” leaves an ignored row unselected, as Transakcje does", async ({ page }) => {
  await resetHousehold();
  const marker = `invented-210-${crypto.randomUUID().slice(0, 8)}`;
  const plain = `${marker}-plain`;
  const ignored = `${marker}-ignored`;
  await bankRow(sql, plain, {});
  await bankRow(sql, ignored, { excluded: true });
  await gotoHydrated(page, "/");
  await longPress(listRow(page, plain));
  await page.getByRole("button", { name: "Odznacz wszystko" }).click();
  await page.getByRole("button", { name: "Wszystkie bez kategorii" }).click();
  await expect(listRow(page, plain).getByRole("checkbox")).toHaveAttribute("aria-checked", "true");
  await expect(listRow(page, ignored).getByRole("checkbox")).toHaveAttribute("aria-checked", "false");
});

// SE2 screen-only proof. Rules/totals/refusals are asserted in Vitest, not repeated here.
test('SE2 AC1,3,17,27,34: balance banner ink, two-line hierarchy, note on the debt row and unbroken tier at phone widths', async ({ page }) => {
  const { clearSyncScreens, screenBank, screenOutcome, screenRun, partFailure, screenClock, sentenceGeometry } = await import('./_support/sync-screens');
  await resetHousehold();
  try {
    await clearSyncScreens(sql);
    const clock = screenClock();
    const m = await screenBank(sql,'Lazur',clock.previous);
    await screenRun(sql,clock.previous,[screenOutcome(m)]);
    await screenRun(sql,clock.current,[screenOutcome(m,[partFailure(m,1)])],'failed');
    await gotoHydrated(page,'/');
    const banner = page.getByTestId(`banner-sync-${m.id}`);
    await expect(banner).toHaveAttribute('data-banner-kind','failure');
    await expect(banner.getByTestId('banner-title')).toHaveText('Lazur · karta: saldo nieaktualne od wczoraj od 20:00');
    await expect(banner.getByTestId('banner-detail')).toHaveText(`Bank nie odpowiedział. Kolejna próba ${clock.next}. Nic nie musisz robić.`);
    await expect(page.locator('[data-slot="home-banners"] > div')).toHaveCount(1);
    await expect(banner.getByRole('button')).toHaveCount(0);
    expect(await banner.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(244, 222, 219)');
    expect(await banner.getByTestId('banner-title').evaluate(el=>({weight:getComputedStyle(el).fontWeight,ink:getComputedStyle(el).color}))).toEqual({weight:'700',ink:'rgb(163, 52, 42)'});
    expect(await banner.getByTestId('banner-detail').evaluate(el=>getComputedStyle(el).fontWeight)).toBe('400');
    const debt = page.locator('[data-card="zobowiazania"]');
    await debt.scrollIntoViewIfNeeded();
    const note = debt.locator('[data-expired-note]');
    await expect(note).toHaveText('stan z wczoraj 20:00');
    const figure = debt.locator('[data-line]').first().locator(':scope > span').last();
    expect(await figure.evaluate(el=>getComputedStyle(el).color)).toBe('rgb(110, 105, 89)');
    for (const width of [320,390,430]) {
      await page.setViewportSize({width,height:852});
      const geometry = await sentenceGeometry(banner.getByTestId('banner-detail'),'Nic nie musisz robić.');
      expect(geometry.detailLines).toBeGreaterThan(1);
      expect(geometry.sentenceLines).toBe(1);
    }
    const r = await screenBank(sql,'Orbita',clock.previous,['current']);
    await screenRun(sql,clock.previous,[screenOutcome(r)]);
    const later = new Date(clock.now.getTime()-30_000).toISOString();
    await screenRun(sql,later,[screenOutcome(m,[partFailure(m,1)]),screenOutcome(r,[partFailure(r,0,'transactions','http_403')])],'failed');
    await gotoHydrated(page,'/');
    const check = page.getByTestId(`banner-sync-${r.id}`).getByTestId('banner-detail');
    for (const width of [320,390,430]) {
      await page.setViewportSize({width,height:852});
      expect((await sentenceGeometry(check,'Zgłoś do sprawdzenia.')).sentenceLines).toBe(1);
    }
    await screenRun(sql,new Date(clock.now.getTime()-10_000).toISOString(),[screenOutcome(m),screenOutcome(r)]);
    // The sync also advances last_successful_sync_at on a successful connection.
    await sql`update public.bank_connections set last_successful_sync_at=${new Date(clock.now.getTime()-10_000).toISOString()} where id in ${sql([m.id,r.id])}`;
    await gotoHydrated(page,'/');
    await expect(page.locator('[data-slot="home-banners"]')).toHaveCount(0);
    await expect(page.locator('[data-expired-note]')).toHaveCount(0);
  } finally { await resetHousehold(); }
});

test('SE2 AC16,29,33: dead schedule is first, P6 act keeps Odnów, consent is last and only two banners render', async ({ page }) => {
  const { clearSyncScreens, screenBank, screenOutcome, screenRun, partFailure, screenClock } = await import('./_support/sync-screens');
  await resetHousehold();
  try {
    await clearSyncScreens(sql);
    const clock = screenClock();
    const old = new Date(clock.now.getTime()-14*3_600_000).toISOString();
    const m = await screenBank(sql,'Lazur',clock.previous);
    const r = await screenBank(sql,'Orbita',clock.previous,['current']);
    const iskra = await screenBank(sql,'Iskra Bank',null,[]);
    await screenRun(sql,old,[screenOutcome(m,[partFailure(m,0)]),screenOutcome(r,[partFailure(r,0,'transactions','http_403')]),screenOutcome(iskra,[{endpoint:'/accounts',error_code:'no_accounts'}])],'failed');
    await gotoHydrated(page,'/');
    const banners = page.locator('[data-slot="home-banners"] > div');
    await expect(banners).toHaveCount(2);
    await expect(banners.nth(0)).toHaveAttribute('data-banner-kind','schedule');
    await expect(banners.nth(1).getByTestId('banner-title')).toHaveText('Iskra: brak nowych danych');
    await expect(banners.nth(1).getByTestId('banner-detail')).toHaveText('Bank nie udostępnił żadnych kont. Połącz konta w panelu Enable Banking, potem odnów zgodę na laptopie.');
    await expect(page.locator('main')).toContainText(/Iskra: jeszcze nie zsynchronizowano · następna \d{1,2}:00/);
    await banners.nth(1).getByRole('link',{name:'Odnów'}).click();
    await expect(page).toHaveURL('/wiecej/polaczenia');
    const card = page.getByTestId('connection-card').filter({has:page.getByTestId('connection-bank').getByText('Iskra',{exact:true})});
    await expect(card.getByTestId('connection-badge')).toHaveText('aktywna');
    await expect(card.getByTestId('renewal-box')).toContainText('Jak odnowić zgodę');
    await expect(page.getByTestId('sync-problem')).toHaveCount(3);
    await expect(page.getByTestId('sync-problem-code')).toHaveText('Kod błędu: http_403');
  } finally { await resetHousehold(); }
});

test('SE2 clock AC28: second scheduled failed chain renders frame SE2 verbatim', async ({ page }) => {
  test.skip(!process.env.FINHUB_SE2_SCREEN_NOW?.includes('T07:30:'), 'Exact frame clock: opt-in sync-screens config at 07:30 Warsaw');
  const { clearSyncScreens, screenBank, screenOutcome, screenRun, partFailure, screenClock } = await import('./_support/sync-screens');
  await resetHousehold();
  try {
    await clearSyncScreens(sql);
    const clock = screenClock();
    const good = clock.previous.replace('T20:', 'T13:');
    const morning = process.env.FINHUB_SE2_SCREEN_NOW!.replace('T07:30:', 'T07:00:');
    const m = await screenBank(sql,'Lazur',good);
    await screenRun(sql,good,[screenOutcome(m)]);
    await screenRun(sql,clock.previous,[{...screenOutcome(m,[partFailure(m,1,'transactions')]),pages_fetched:3}],'failed');
    await screenRun(sql,morning,[screenOutcome(m,[partFailure(m,1,'transactions','http_400')])],'failed');
    await gotoHydrated(page,'/');
    await expect(page.getByTestId('banner-title')).toHaveText('Lazur · karta: brak nowych transakcji od wczoraj od 13:00');
    await expect(page.getByTestId('banner-detail')).toHaveText('Bank zgłosił błąd, 2. nieudana próba z rzędu. Kolejna próba dziś o 13:00. Nic nie musisz robić.');
  } finally { await resetHousehold(); }
});

test('SE2 clock AC12,32: limit banner renders frame SE4 verbatim', async ({ page }) => {
  test.skip(!process.env.FINHUB_SE2_SCREEN_NOW?.includes('T20:30:'), 'Exact frame clock: opt-in sync-screens config at 20:30 Warsaw');
  const { clearSyncScreens, screenBank, screenOutcome, screenRun } = await import('./_support/sync-screens');
  const todayAt = (time: string) => process.env.FINHUB_SE2_SCREEN_NOW!.replace('T20:30:00', `T${time}`);
  await resetHousehold();
  try {
    await clearSyncScreens(sql);
    const m = await screenBank(sql,'Lazur',todayAt('16:00:00'));
    for (const time of ['07:00:10','13:00:10','14:00:00','16:00:00']) await screenRun(sql,todayAt(time),[screenOutcome(m)]);
    await screenRun(sql,todayAt('20:00:00'),[{connection_id:m.id,pages_fetched:0}],'nothing_synced');
    await gotoHydrated(page,'/');
    await expect(page.getByTestId('banner-title')).toHaveText('Lazur: brak nowych danych od dziś od 16:00');
    await expect(page.getByTestId('banner-detail')).toHaveText('Dzienny limit zapytań do banku wyczerpany. Kolejna próba jutro o 13:00. Nic nie musisz robić.');
    await expect(page.locator('[data-slot="home-banners"] > div')).toHaveCount(1);
    await expect(page.getByTestId('banner-dismiss')).toHaveCount(0);
    await gotoHydrated(page,'/wiecej/polaczenia');
    await expect(page.getByTestId('sync-state')).toHaveText('Ostatnia próba pominięta');
    await expect(page.getByTestId('sync-card')).toHaveAttribute('data-tone','red');
  } finally { await resetHousehold(); }
});

// #116 independent audit: open_app writes during rendering rather than in a Server Action.
test("#116: Home's baseline write cannot leave the already cached Transakcje tab with old new-state", async ({ page }) => {
  await resetHousehold();
  try {
    const label = `Invented baseline cache ${crypto.randomUUID().slice(0, 8)}`;
    await newSince(sql, fixtures().member.id);
    // Older than the last open (one hour), newer than the old baseline (two hours).
    await bankRow(sql, label, { insertedAt: new Date(Date.now() - 90 * 60_000) });
    await sql`update public.bank_connections set status = 'active', last_successful_sync_at = clock_timestamp()`;
    await gotoHydrated(page, '/transakcje');
    await expect(listRow(page, label)).toHaveAttribute('data-new', 'true');
    const navigation = page.getByRole('navigation', { name: 'Nawigacja główna' });
    await navigation.getByRole('link', { name: 'Home', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    // The title/list appear only after open_app moved the baseline. No DB assertion or polling.
    await expect(listRow(page, label)).toBeVisible();
    await expect(listRow(page, label)).not.toHaveAttribute('data-new', 'true');
    await navigation.getByRole('link', { name: 'Transakcje', exact: true }).click();
    await expect(page).toHaveURL(/\/transakcje(?:\?|$)/);
    await expect(listRow(page, label)).not.toHaveAttribute('data-new', 'true');
  } finally { await resetHousehold(); }
});
