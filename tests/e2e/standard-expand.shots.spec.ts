// Standard A.3 demo shots: the page at rest (its open states included), and one part opened by tap.
import { test } from '@playwright/test';
import { shot, shotsOnly } from './standard-demo/_support/shots';

shotsOnly();
test('expand page', async ({ page }) => {
  await page.goto('/login/standard/expand');
  await shot(page, 'a3-expand-page');
});
test('expand one-off part opened', async ({ page }) => {
  await page.goto('/login/standard/expand');
  await page.locator('[data-demo-state="parts"] [data-demo-part="one-off"] [aria-expanded]').first().click();
  await shot(page, 'a3-expand-one-off-open', false);
});
