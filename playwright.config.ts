import { defineConfig, devices } from "@playwright/test";

// Screen tests for the flows the acceptance criteria name (spec
// .ai/specs/2026-09-29-job1-close-the-month.md §7): WebKit with iPhone emulation,
// against a production build (`next start`) and the local Supabase stack. Computations stay in Vitest.
//
// Specs are `tests/e2e/*.spec.ts`, outside Vitest's `tests/**/*.test.ts` glob.
// Playwright and Vitest must never run at the same time: they share one local
// database, and existing Vitest tests assert on table-wide counts.
// `tests/e2e/global-setup.ts` refuses to start while Vitest is running, and
// `tests/e2e/global-teardown.ts` resets the database afterwards.

// Not 3000, so a `npm run dev` left running does not collide with this one.
const PORT = 3100;

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "**/*.spec.ts",
  // The demo pages exist only in a build with FINHUB_STANDARD_DEMOS=1: tests/e2e/standard-demo.playwright.config.ts.
  testIgnore: ["**/standard-demo/**", "**/standard-{sheet,toast,expand,controls,progress,button-field-card}.shots.spec.ts"],
  globalSetup: "./tests/e2e/global-setup.ts",
  globalTeardown: "./tests/e2e/global-teardown.ts",
  // One live database: no parallelism, no retries that would hide a flaky test.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    // #148's service worker (public/sw.js): once it controls a page, WebKit's page.route no longer sees that
    // page's requests, which nine tests rely on. Tests of the worker itself use tests/e2e/push.playwright.config.ts.
    serviceWorkers: "block",
  },
  projects: [
    {
      name: "webkit-iphone",
      // 393 x 852 pt, the phone the fold in the spec (§12) is measured on.
      use: { ...devices["iPhone 15"] },
    },
    {
      // The planning screen only (budget spec §12, task E4): the laptop the grid is drawn for (frame W1,
      // 1440 wide). WebKit, as the phone project, so no second browser engine has to be installed.
      // Its specs are named `tests/e2e/plan-*.spec.ts`; the phone project runs them too (the same
      // screen scrolls sideways on a phone, §4.10).
      name: "webkit-desktop-planning",
      testMatch: "**/plan-*.spec.ts",
      use: { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: {
    // A production build, not `next dev`: dev overwrites Cache-Control on every rendered
    // response and renders not-found differently, so a green dev run proved something that
    // does not ship (job 1 step 1.2, second round).
    command: `npx next build && npx next start --port ${PORT}`,
    url: `http://localhost:${PORT}/login`,
    // Never adopt a server that is already there: it may be another checkout or another env.
    reuseExistingServer: false,
    timeout: 300_000,
  },
});
