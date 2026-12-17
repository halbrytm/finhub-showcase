// FINHUB_BASELINE_DIR=$HOME/finhub-baseline-0 npx playwright test --config tests/e2e/standard-baseline.playwright.config.ts
import { defineConfig } from '@playwright/test';
import base from '../../playwright.config';
import { BASELINE_NOW, REPOSITORY, baselineDirectory } from './_support/standard-baseline';

const directory = baselineDirectory();
export default defineConfig({
  ...base,
  testDir: '.',
  testMatch: 'standard-baseline.shots.spec.ts',
  globalSetup: directory ? './global-setup.ts' : undefined,
  globalTeardown: directory ? './global-teardown.ts' : undefined,
  snapshotPathTemplate: `${directory ?? '/tmp/finhub-disabled-baseline'}/{projectName}/{arg}{ext}`,
  expect: { toHaveScreenshot: { animations: 'disabled', caret: 'hide', maxDiffPixels: 0, threshold: 0 } },
  timeout: 90_000,
  use: { ...base.use, actionTimeout: 10_000 },
  projects: base.projects!.map(project => ({
    ...project, testMatch: 'standard-baseline.shots.spec.ts',
    ...(project.name === 'webkit-desktop-planning' ? { grep: /B4 plan grid/ } : {}),
    use: { ...project.use, ...(project.name === 'webkit-iphone' ? { viewport: { width: 390, height: 852 } } : {}) },
  })),
  webServer: directory ? {
    ...base.webServer,
    cwd: REPOSITORY,
    command: 'npx next build && node --import ./tests/e2e/_support/fixed-server-clock.mjs ./node_modules/next/dist/bin/next start --port 3100',
    env: { FINHUB_SE2_SCREEN_NOW: BASELINE_NOW },
  } : undefined,
});
