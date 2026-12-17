// Wave-A live shots for /pm-cpo: the pieces wave A replaced in place (A.1 sheets, A.3 swipe).
// Opt-in: FINHUB_SHOT_DIR=<dir> npx playwright test tests/e2e/standard-live-a.shots.spec.ts
import { test, type Locator } from '@playwright/test';
import {
  STATE_PATHS, bankRow, connect, fixtures, gotoHydrated, newSince, previousMonth, resetHousehold, row, setClosed, warsawToday,
} from './_support';

const OUT = process.env['FINHUB_SHOT_DIR'] ?? '';
test.skip(OUT === '', 'set FINHUB_SHOT_DIR to take the fidelity screenshots');
const sql = connect();
const MONTH = previousMonth(warsawToday().slice(0, 7));
const CLOSED = previousMonth(MONTH);
test.use({ storageState: STATE_PATHS.member });
test.afterAll(async () => { await sql.end(); });
test.beforeAll(async () => {
  await resetHousehold();
  await newSince(sql, fixtures().member.id);
  await bankRow(sql, 'invented-shot-swipe', { date: `${MONTH}-12` });
  await setClosed(sql, CLOSED, true);
});

async function pointer(target: Locator, type: string, x: number) {
  await target.evaluate((el, e) => el.dispatchEvent(new PointerEvent(e.type, {
    bubbles: true, isPrimary: true, button: 0, pointerId: 11, pointerType: 'touch', clientX: e.x, clientY: 300,
  })), { type, x });
}

test('live unlock sheet', async ({ page }) => {
  await gotoHydrated(page, `/miesiac?miesiac=${CLOSED}`);
  await page.getByRole('button', { name: /^Odblokuj / }).click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/a1-live-unlock-sheet.png` });
});

for (const [name, dx] of [['seen', 60], ['comment', -60]] as const) {
  test(`live swipe ${name} mid-way`, async ({ page }) => {
    await gotoHydrated(page, `/transakcje?miesiac=${MONTH}&q=invented-shot-swipe`);
    const target = row(page, 'invented-shot-swipe');
    await target.evaluate((el) => { el.setPointerCapture = () => {}; });
    await pointer(target, 'pointerdown', 200);
    await pointer(target, 'pointermove', 200 + dx);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/a3-live-swipe-${name}.png` });
    await pointer(target, 'pointerup', 200 + dx);
  });
}

test('live Widziane toast', async ({ page }) => {
  await newSince(sql, fixtures().member.id);
  await gotoHydrated(page, `/transakcje?miesiac=${MONTH}&q=invented-shot-swipe`);
  const target = row(page, 'invented-shot-swipe');
  await target.evaluate((el) => { el.setPointerCapture = () => {}; });
  await pointer(target, 'pointerdown', 150);
  await pointer(target, 'pointermove', 250);
  await pointer(target, 'pointerup', 250);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/a2-live-toast-widziane.png` });
});
