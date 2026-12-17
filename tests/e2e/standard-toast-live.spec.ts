// Standard adoption A.2 — the live toast (AC18, AC21): placed 10 px above the tab bar and 14 px from the sides,
// on screen 4 s. From the criteria's words; the demo-page checks are in standard-demo/toast.spec.ts.
import { expect, test, type Locator } from '@playwright/test';
import {
  STATE_PATHS, bankRow, connect, fixtures, gotoHydrated, newSince, previousMonth, resetHousehold, row, warsawToday,
} from './_support';

const sql = connect();
const MONTH = previousMonth(warsawToday().slice(0, 7));
test.use({ storageState: STATE_PATHS.member });
test.afterAll(async () => { await sql.end(); });
test.beforeAll(async () => {
  await resetHousehold();
  await newSince(sql, fixtures().member.id);
  await bankRow(sql, 'invented-toast-live', { date: `${MONTH}-12` });
});

async function pointer(target: Locator, type: string, x: number) {
  await target.evaluate((el, e) => el.dispatchEvent(new PointerEvent(e.type, {
    bubbles: true, isPrimary: true, button: 0, pointerId: 11, pointerType: 'touch', clientX: e.x, clientY: 300,
  })), { type, x });
}

test('AC21/AC18 the Widziane toast: eye icon, 10 px above the tab bar, 14 px from the sides, gone after 4 s', async ({ page }) => {
  await gotoHydrated(page, `/transakcje?miesiac=${MONTH}&q=invented-toast-live`);
  const target = row(page, 'invented-toast-live');
  await target.evaluate((el) => { el.setPointerCapture = () => {}; });
  await pointer(target, 'pointerdown', 150);
  await pointer(target, 'pointermove', 250);
  await pointer(target, 'pointerup', 250);
  const toast = page.locator('.toast-card');
  await expect(toast).toContainText('Oznaczono jako widziane.');
  await page.waitForTimeout(500);
  const box = (await toast.boundingBox())!;
  // The tab bar's height is the --spacing-tab-bar token (70 px); its drawn box is 1 px taller today (border-t
  // on top of the token), a tab-bar.tsx matter owed by B1. The toast's own placement is measured against the token.
  const tabBar = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--spacing-tab-bar')));
  const height = page.viewportSize()!.height;
  const width = page.viewportSize()!.width;
  expect(Math.round(height - tabBar - (box.y + box.height))).toBe(10);
  // The sides are the app's 390 px column (the tab bar's box), not the 393 px viewport.
  const nav = (await page.getByRole('navigation').last().boundingBox())!;
  expect(width).toBeGreaterThanOrEqual(nav.width);
  expect(Math.round(box.x - nav.x)).toBe(14);
  expect(Math.round(nav.x + nav.width - (box.x + box.width))).toBe(14);
  expect(await toast.locator(':scope > svg').count()).toBe(1);
  const gone = await page.evaluate(async () => {
    const t0 = performance.now();
    while (document.querySelector('.toast-card') && performance.now() - t0 < 10_000) await new Promise(r => setTimeout(r, 20));
    return performance.now() - t0;
  });
  // 4 s from its arrival (0.5 s already waited), plus the 200 ms exit.
  expect(gone).toBeGreaterThan(3000);
  expect(gone).toBeLessThan(4400);
});
