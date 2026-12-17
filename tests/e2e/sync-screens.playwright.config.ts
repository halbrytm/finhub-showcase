// Explicit opt-in only: production build and real member session; only the server's Date is pinned.
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import base from '../../playwright.config';
if (!process.env.FINHUB_SE2_SCREEN_NOW) throw new Error('Set FINHUB_SE2_SCREEN_NOW for the clocked screen verification');
export default defineConfig({
  ...base,
  testDir: '.',
  testMatch: ['home.spec.ts','wiecej.spec.ts'],
  grep: /SE2/,
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  projects: [{ name:'webkit-iphone', use:base.projects![0]!.use }],
  webServer: {
    ...base.webServer,
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    command: 'npx next build && node --import ./tests/e2e/_support/fixed-server-clock.mjs ./node_modules/next/dist/bin/next start --port 3100',
  },
});
