/**
 * Więcej → Powiadomienia's two button states (#148 P2: AC1 „Włącz powiadomienia”, AC5b), which need a build
 * with a VAPID public key: `npx playwright test -c tests/e2e/push.playwright.config.ts`. The key is invented —
 * 65 octets, 0x04 then 64 × 0x07: the shape `applicationServerKey` accepts, not a point on any curve and not
 * anyone's key. The page's `pushManager` is a stand-in (tests/e2e/_support/push.ts), so nothing is ever
 * subscribed or sent. Only `wiecej.spec.ts` runs: it is the screen's spec, and it sends no usage events (no
 * PostHog key in this build). Everything else is the main configuration, re-anchored to the repository root.
 */
import { resolve } from "node:path";
import base from "../../playwright.config";

const root = process.cwd();
export const INVENTED_VAPID_PUBLIC_KEY = `BAcH${"BwcH".repeat(20)}Bwc`;
process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = INVENTED_VAPID_PUBLIC_KEY;

const config = {
  ...base,
  testDir: resolve(root, "tests/e2e"),
  testMatch: "wiecej.spec.ts",
  globalSetup: resolve(root, "tests/e2e/global-setup.ts"),
  globalTeardown: resolve(root, "tests/e2e/global-teardown.ts"),
  webServer: { ...(base.webServer as object), cwd: root, env: { ...process.env, NEXT_PUBLIC_VAPID_PUBLIC_KEY: INVENTED_VAPID_PUBLIC_KEY } },
};
export default config;
