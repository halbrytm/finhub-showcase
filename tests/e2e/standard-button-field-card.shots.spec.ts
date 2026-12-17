// Standard A.5 demo shots.
import { test } from '@playwright/test';
import { shot, shotsOnly } from './standard-demo/_support/shots';

shotsOnly();
test('button-field-card page', async ({ page }) => {
  await page.goto('/login/standard/button-field-card');
  await shot(page, 'a5-button-field-card-page');
});
