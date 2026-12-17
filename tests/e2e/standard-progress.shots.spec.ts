// Standard A.4 demo shots: progress bars.
import { test } from '@playwright/test';
import { shot, shotsOnly } from './standard-demo/_support/shots';

shotsOnly();
test('progress page', async ({ page }) => {
  await page.goto('/login/standard/progress');
  await shot(page, 'a4-progress-page');
});
