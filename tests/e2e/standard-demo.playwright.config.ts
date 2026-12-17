// The wave-A demo pages (spec 2026-11-08-finhub-standard-adoption, AC8) exist only in a build made with
// FINHUB_STANDARD_DEMOS=1, so their tests run under this config, never the default one (which ignores
// tests/e2e/standard-demo/ and builds without the flag, as production does). `npm run ship-check` runs both.
//   npx playwright test --config tests/e2e/standard-demo.playwright.config.ts
import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import base from '../../playwright.config';

// The demo tests, and the wave-A demo shots (opt-in by FINHUB_SHOT_DIR).
const DEMO_MATCH = ['standard-demo/**/*.spec.ts', 'standard-{sheet,toast,expand,controls,progress,button-field-card}.shots.spec.ts'];
const REPOSITORY = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  ...base,
  testDir: '.',
  testMatch: DEMO_MATCH,
  testIgnore: ['standard-baseline.shots.spec.ts'],
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  projects: [{ ...base.projects![0]!, testMatch: DEMO_MATCH }],
  webServer: { ...base.webServer, cwd: REPOSITORY, env: { FINHUB_STANDARD_DEMOS: '1' } } as typeof base.webServer,
});
