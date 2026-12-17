// Standard A.2 demo shots: the resting cards, and a live toast in place.
import { test } from '@playwright/test';
import { shot, shotsOnly } from './standard-demo/_support/shots';

shotsOnly();
test('toast page', async ({ page }) => {
  await page.goto('/login/standard/toast');
  await shot(page, 'a2-toast-page');
});
test('toast live in its stage', async ({ page }) => {
  await page.goto('/login/standard/toast');
  await page.locator('[data-demo-state="enter"]').getByRole('button', { name: 'Oznacz jako widziane' }).click();
  await page.locator('[data-demo-state="enter"]').scrollIntoViewIfNeeded();
  await shot(page, 'a2-toast-live', false);
});
