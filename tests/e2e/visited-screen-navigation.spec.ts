/** Independent #116 browser checks: real visited-page cache, expiry and render-time writes.
 * No totals/DB-state assertions here. Invented fixtures only; reset before/after each case.
 * Run against the normal keyless production build, not the analytics build.
 */
import { expect, test, type Page } from '@playwright/test';
import { STATE_PATHS, bankRow, connect, fixtures, gotoHydrated, newSince, resetHousehold, row } from './_support';

const sql = connect();
test.use({ storageState: STATE_PATHS.member });
test.beforeEach(resetHousehold);
test.afterEach(resetHousehold);
test.afterAll(async () => { await sql.end(); });

function requestsFor(page: Page, pathname: string) {
  const requests: string[] = [];
  page.on('request', request => {
    if (request.headers().rsc === '1' && new URL(request.url()).pathname === pathname) requests.push(request.url());
  });
  return requests;
}

test('a normal link reuses a visited screen without a background request, but fetches after five minutes', async ({ page }) => {
  await page.clock.install({ time: new Date() });
  await gotoHydrated(page, '/wiecej');
  await page.getByRole('link', { name: /Kategorie/ }).click();
  await expect(page.getByRole('heading', { name: 'Kategorie', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/wiecej$/);
  const asked = requestsFor(page, '/wiecej/kategorie');
  await page.getByRole('link', { name: /Kategorie/ }).click();
  await expect(page.getByRole('heading', { name: 'Kategorie', exact: true })).toBeVisible();
  await page.waitForTimeout(1500); // also disallow the dropped background refresh
  expect(asked).toEqual([]);
  await page.goBack();
  await expect(page).toHaveURL(/\/wiecej$/);
  await page.clock.fastForward(301_000);
  asked.length = 0;
  await page.getByRole('link', { name: /Kategorie/ }).click();
  await expect(page.getByRole('heading', { name: 'Kategorie', exact: true })).toBeVisible();
  expect(asked.length, 'expiry must issue an RSC request, not just draw the old entry').toBeGreaterThan(0);
});

test('Back and Forward reuse their entries, while Reload still makes a document request', async ({ page }) => {
  await gotoHydrated(page, '/wiecej');
  await page.getByRole('link', { name: /Kategorie/ }).click();
  await expect(page.getByRole('heading', { name: 'Kategorie', exact: true })).toBeVisible();
  const asked = requestsFor(page, '/wiecej/kategorie');
  await page.route('**/*', async route => {
    if (route.request().headers().rsc === '1' && !route.request().headers()['next-router-prefetch']) {
      await new Promise(resolve => setTimeout(resolve, 4000));
    }
    await route.fallback();
  });
  await page.goBack();
  await expect(page).toHaveURL(/\/wiecej$/, { timeout: 1000 });
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Kategorie', exact: true })).toBeVisible({ timeout: 1000 });
  expect(asked).toEqual([]);
  const document = page.waitForRequest(request => request.isNavigationRequest() && request.resourceType() === 'document');
  await page.reload();
  expect((await document).url()).toContain('/wiecej/kategorie');
});


// #116 fix: the writes made while a screen renders purge only when they change what a cached screen shows.
for (const { opened, isNew } of [{ opened: 'a row that was not new', isNew: false }, { opened: 'a new row', isNew: true }]) {
  test(`opening ${opened} ${isNew ? 'purges once' : 'purges nothing and keeps the visited screens'}`, async ({ page }) => {
    const label = `Invented purge ${crypto.randomUUID().slice(0, 8)}`;
    await newSince(sql, fixtures().member.id);
    await bankRow(sql, label, isNew ? {} : { insertedAt: new Date(Date.now() - 24 * 60 * 60_000) });
    const actions: string[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && request.headers()['next-action']) actions.push(request.url());
    });
    const navigation = page.getByRole('navigation', { name: 'Nawigacja główna' });
    const tab = async (name: string, url: RegExp) => {
      await navigation.getByRole('link', { name, exact: true }).click();
      await expect(page).toHaveURL(url);
    };
    const home = /\/$/;
    const list = /\/transakcje(?:\?|$)/;
    await gotoHydrated(page, '/');
    await tab('Transakcje', list);
    await tab('Home', home);
    await tab('Transakcje', list);
    await page.waitForTimeout(1000);
    expect(actions, 'visiting screens with an unmoved baseline asks for no purge').toEqual([]);
    await row(page, label).click();
    await expect(page.locator('[data-details-title]')).toHaveText(label);
    await page.waitForTimeout(1500);
    expect(actions).toHaveLength(isNew ? 1 : 0);
    const fetched: string[] = [];
    page.on('request', request => {
      const headers = request.headers();
      if (headers.rsc === '1' && !headers['next-router-prefetch'] && new URL(request.url()).pathname === '/') fetched.push(request.url());
    });
    await tab('Home', home);
    await page.waitForTimeout(1000);
    if (isNew) expect(fetched.length, 'the purged Home is fetched again').toBeGreaterThan(0);
    else expect(fetched, 'the visited Home is drawn from the cache').toEqual([]);
    expect(actions).toHaveLength(isNew ? 1 : 0);
  });
}
