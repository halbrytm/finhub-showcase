/**
 * The usage-events spec only (#120 part B), against a production build made with a dummy, invented PostHog
 * project key, so `track` is live in the build: `npx playwright test -c tests/e2e/usage.playwright.config.ts`.
 *
 * Only `usage-events.spec.ts` runs under it: that spec answers every `/ingest/**` request itself, so nothing reaches
 * the app's relay or PostHog. No other spec does, which is why no other spec may run against this build.
 * Everything else is the main configuration (`playwright.config.ts`), with its paths re-anchored to the repository root.
 */
import { resolve } from "node:path";
import base from "../../playwright.config";

const root = process.cwd();
process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test_invented";
// #148 P2: the invented VAPID public key of push.playwright.config.ts, so `notifications_enable` can be sent
// (Powiadomienia's button is disabled in a build without a key). The page's pushManager is a stand-in.
const VAPID = `BAcH${"BwcH".repeat(20)}Bwc`;
process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = VAPID;

const config = {
  ...base,
  testDir: resolve(root, "tests/e2e"),
  testMatch: "usage-events.spec.ts",
  globalSetup: resolve(root, "tests/e2e/global-setup.ts"),
  globalTeardown: resolve(root, "tests/e2e/global-teardown.ts"),
  webServer: { ...(base.webServer as object), cwd: root, env: { ...process.env, NEXT_PUBLIC_POSTHOG_KEY: "phc_test_invented", NEXT_PUBLIC_VAPID_PUBLIC_KEY: VAPID } },
  // #148 P2 added a real service worker (public/sw.js). Once it controls a page, WebKit sends that page's requests
  // through it and `page.route` no longer sees them — so `/ingest/**` would reach the app's relay instead of this
  // spec's interception. Blocked here; the worker itself is tested in isolation (tests/push-p2/service-worker.test.ts).
  use: { ...base.use, serviceWorkers: "block" as const },
  // #229 verifier (2026-11-06): only the phone project. The base's `webkit-desktop-planning` project carries its own
  // `testMatch` (plan-*.spec.ts), which overrides the one above, so `plan-*.spec.ts` ran against this dummy-key build
  // with no `/ingest` interception — the very thing the comment above forbids.
  projects: (base.projects ?? []).filter((project) => project.name === "webkit-iphone"),
};
export default config;
