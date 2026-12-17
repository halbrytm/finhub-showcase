// Standard A.4 demo shots: switches and segmented controls.
import { test } from '@playwright/test';
import { shot, shotsOnly } from './standard-demo/_support/shots';

shotsOnly();
test('controls page', async ({ page }) => {
  await page.goto('/login/standard/controls');
  await shot(page, 'a4-controls-page');
});
