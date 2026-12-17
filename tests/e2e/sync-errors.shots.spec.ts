// Fidelity screenshots for the sync-errors frames (SE1–SE4, SP1, SW1, AC34), for /pm-cpo to judge against
// `.ai/design/sync-errors-2026-11-06/values.md`. Opt-in: FINHUB_SHOT_DIR and the clocked config, run twice —
//   FINHUB_SE2_SCREEN_NOW=<today>T07:30:00+01:00 FINHUB_SHOT_DIR=<dir> \
//     npx playwright test --config tests/e2e/sync-shots.playwright.config.ts
// and again at <yesterday>T20:30:00+01:00 (the frames' two status-bar clocks). Each test skips at the other clock.
import { test, type Page } from '@playwright/test';
import { STATE_PATHS, bankRow, connect, fixtures, gotoHydrated, newSince, resetHousehold } from './_support';
import { clearSyncScreens, partFailure, screenBank, screenOutcome, screenRun } from './_support/sync-screens';
import type { ScreenBank } from '../support/sync-screen-fixture';

const OUT = process.env['FINHUB_SHOT_DIR'] ?? '';
const NOW = process.env['FINHUB_SE2_SCREEN_NOW'] ?? '';
test.skip(OUT === '' || NOW === '', 'set FINHUB_SHOT_DIR and FINHUB_SE2_SCREEN_NOW');
test.use({ storageState: STATE_PATHS.member });

const sql = connect();
test.afterAll(async () => { await resetHousehold(); await sql.end(); });

const morning = NOW.includes('T07:30:');
const evening = NOW.includes('T20:30:');
/** `HH:MM:SS` on the clock's own day, in its own offset. */
const at = (time: string) => NOW.replace(/T\d\d:\d\d:\d\d/, `T${time}`);
/** The same time a day earlier (the offset is the same day-to-day outside the DST weeks). */
const dayBefore = (time: string) => {
  const day = new Date(Date.parse(`${NOW.slice(0, 10)}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return `${day}${at(time).slice(10)}`;
};
const everyPart = (bank: ScreenBank, code: string) =>
  bank.accounts.flatMap((_, i) => [partFailure(bank, i, 'transactions', code), partFailure(bank, i, 'balances', code)]);

async function fresh() { await resetHousehold(); await clearSyncScreens(sql); }
async function home(page: Page, name: string, width = 390) {
  await page.setViewportSize({ width, height: 852 });
  await gotoHydrated(page, '/');
  await page.screenshot({ path: `${OUT}/${name}.png` });
}

test('SE1 h9zbK, AC34 at 320: one balance part failed', async ({ page }) => {
  test.skip(!morning, '07:30 clock');
  await fresh();
  const m = await screenBank(sql, 'Lazur', dayBefore('20:00:00'), ['current', 'current', 'card']);
  await screenRun(sql, dayBefore('20:00:00'), [screenOutcome(m)]);
  await screenRun(sql, at('07:00:10'), [screenOutcome(m, [partFailure(m, 1)])], 'failed');
  await home(page, 'SE1-h9zbK-home');
  await home(page, 'AC34-320-home', 320);
});

test('SE2 C88OH and SW1 H6LOpk: card transactions, second failure in a row', async ({ page }) => {
  test.skip(!morning, '07:30 clock');
  await fresh();
  const m = await screenBank(sql, 'Lazur', dayBefore('13:00:00'));
  await screenRun(sql, dayBefore('13:00:00'), [screenOutcome(m)]);
  await screenRun(sql, dayBefore('20:00:00'), [{ ...screenOutcome(m, [partFailure(m, 1, 'transactions')]), pages_fetched: 3 }], 'failed');
  await screenRun(sql, at('07:00:10'), [screenOutcome(m, [partFailure(m, 1, 'transactions', 'http_400')])], 'failed');
  await home(page, 'SE2-C88OH-home');
  await gotoHydrated(page, '/wiecej');
  await page.screenshot({ path: `${OUT}/SW1-H6LOpk-wiecej.png` });
});

test('SP1 D5xjS: Połączenia with a balance banner and an unknown error', async ({ page }) => {
  test.skip(!morning, '07:30 clock');
  await fresh();
  const m = await screenBank(sql, 'Lazur', dayBefore('20:00:00'), ['current', 'current', 'card']);
  const r = await screenBank(sql, 'Orbita', dayBefore('20:00:00'), ['current']);
  await screenRun(sql, dayBefore('20:00:00'), [screenOutcome(m), screenOutcome(r)]);
  await screenRun(sql, at('07:00:10'), [screenOutcome(m, [partFailure(m, 1)]), screenOutcome(r, [partFailure(r, 0, 'transactions', 'http_403')])], 'failed');
  await page.setViewportSize({ width: 390, height: 852 });
  await gotoHydrated(page, '/wiecej/polaczenia');
  await page.screenshot({ path: `${OUT}/SP1-D5xjS-polaczenia.png`, fullPage: true });
});

test('SE3 urdzM: Lazur third failure, Orbita unknown error', async ({ page }) => {
  test.skip(!evening, '20:30 clock');
  await fresh();
  const m = await screenBank(sql, 'Lazur', dayBefore('20:00:00'));
  const r = await screenBank(sql, 'Orbita', at('13:00:10'), ['current']);
  await screenRun(sql, dayBefore('20:00:00'), [screenOutcome(m), screenOutcome(r)]);
  await screenRun(sql, at('07:00:10'), [screenOutcome(m, everyPart(m, 'network_error')), screenOutcome(r)], 'failed');
  await screenRun(sql, at('13:00:10'), [screenOutcome(m, everyPart(m, 'network_error')), screenOutcome(r)], 'failed');
  await screenRun(sql, at('20:00:10'), [screenOutcome(m, everyPart(m, 'network_error')), screenOutcome(r, [partFailure(r, 0, 'transactions', 'http_403')])], 'failed');
  await home(page, 'SE3-urdzM-home');
});

test('SE4 HZi8H: Iskra without accounts, Lazur limit', async ({ page }) => {
  test.skip(!evening, '20:30 clock');
  await fresh();
  const m = await screenBank(sql, 'Lazur', at('16:00:00'));
  const iskra = await screenBank(sql, 'Iskra Bank', null, []);
  for (const time of ['07:00:10', '13:00:10', '14:00:00', '16:00:00']) await screenRun(sql, at(time), [screenOutcome(m)]);
  await screenRun(sql, at('20:00:00'), [{ connection_id: m.id, pages_fetched: 0 }, screenOutcome(iskra, [{ endpoint: '/accounts', error_code: 'no_accounts' }])], 'failed');
  await home(page, 'SE4-HZi8H-home');
});

// HM4 bVlqK (#230) and the narrowed list (#231) ride on the morning run: any clock serves them.
test('HM4 bVlqK swipe right mid-gesture; #231 L narrowed by a filter and by a search', async ({ page }) => {
  test.skip(!morning, '07:30 clock');
  await resetHousehold();
  const day = NOW.slice(0, 10);
  const back = (n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  for (const [n, label, amount] of [[0, 'Żabka', 1890], [0, 'Orlen', 23450], [1, 'Żabka', 1250], [3, 'Lidl', 18744], [40, 'Żabka', 990]] as const) {
    await bankRow(sql, label, { date: back(n), amount });
  }
  await newSince(sql, fixtures().member.id);
  await page.setViewportSize({ width: 390, height: 852 });
  await gotoHydrated(page, '/');
  const target = page.locator('main li').filter({ hasText: 'Orlen' }).first();
  await target.scrollIntoViewIfNeeded();
  await target.evaluate((el) => { el.setPointerCapture = () => {}; });
  const fire = (type: string, x: number) => target.evaluate((el, e) => el.dispatchEvent(new PointerEvent(e.type, {
    bubbles: true, isPrimary: true, button: 0, pointerId: 12, pointerType: 'touch', clientX: e.x, clientY: 300,
  })), { type, x });
  await fire('pointerdown', 80); await fire('pointermove', 130); await fire('pointermove', 180);
  await page.screenshot({ path: `${OUT}/HM4-bVlqK-swipe-right-mid.png` });
  await fire('pointerup', 180);
  await page.getByText('Oznaczono jako widziane.').waitFor();
  await page.waitForTimeout(600); // the row settles back before the shot
  await page.screenshot({ path: `${OUT}/HM4-bVlqK-swipe-right-toast.png` });
  for (const [name, path] of [['L-231-filter-bez', '/transakcje?bez=1'], ['L-231-search-zabka', '/transakcje?q=%C5%BBabka'], ['L-231-full-list', '/transakcje'],
    ['L-231-kategorie-search-zabka', '/transakcje?sort=kategorie&q=%C5%BBabka'], ['L-231-kategorie-filter-bez', '/transakcje?sort=kategorie&bez=1']] as const) {
    await gotoHydrated(page, path);
    await page.screenshot({ path: `${OUT}/${name}.png` });
  }
});
