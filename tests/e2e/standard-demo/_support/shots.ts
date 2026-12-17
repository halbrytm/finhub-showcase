// Wave-A demo shots for /pm-cpo's fidelity read. Opt-in: FINHUB_SHOT_DIR=<dir>, run under
// tests/e2e/standard-demo.playwright.config.ts (the demo pages need the flagged build).
import { test, type Page } from '@playwright/test';

export const OUT = process.env['FINHUB_SHOT_DIR'] ?? '';
export function shotsOnly() {
  test.skip(OUT === '', 'set FINHUB_SHOT_DIR to take the fidelity screenshots');
}
export async function shot(page: Page, name: string, fullPage = true) {
  await page.waitForTimeout(800); // every motion settled (the longest is 500 ms)
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage });
}
