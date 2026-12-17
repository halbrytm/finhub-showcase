// THROWAWAY (#153 S2 verifier): the fidelity shots with FINHUB_SHOT_DIR set by the config, for a shell that
// cannot set it. Deleted after the run. Same pattern as usage.playwright.config.ts.
import { resolve } from "node:path";
import base from "../../playwright.config";

const root = process.cwd();
process.env.FINHUB_SHOT_DIR ??= resolve(root, "test-results/savings-shots-copy");

const config = {
  ...base,
  testDir: resolve(root, "tests/e2e"),
  testMatch: "screens.shots.spec.ts",
  globalSetup: resolve(root, "tests/e2e/global-setup.ts"),
  globalTeardown: resolve(root, "tests/e2e/global-teardown.ts"),
  webServer: { ...(base.webServer as object), cwd: root },
};
export default config;
