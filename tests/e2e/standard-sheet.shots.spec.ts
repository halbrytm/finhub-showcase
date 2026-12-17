// Standard A.1 demo shots: every sheet state opened. See standard-demo/_support/shots.ts.
import { test } from '@playwright/test';
import { shot, shotsOnly } from './standard-demo/_support/shots';

shotsOnly();
for (const state of ['plain', 'content', 'destructive', 'busy', 'error', 'field']) {
  test(`sheet ${state}`, async ({ page }) => {
    await page.goto('/login/standard/sheet');
    await page.locator(`[data-demo-trigger="${state}"]`).click();
    await shot(page, `a1-sheet-${state}`, false);
  });
}
