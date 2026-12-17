import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FIXTURE_PATH, STATE_PATHS } from "./_support/env";
import { resetLocalDatabase } from "./local-reset";

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * Runs once after the last Playwright spec, pass or fail.
 *
 * Replays every migration from zero, so nothing an e2e run wrote survives into
 * the next `npm test` (spec §7): the local database is a test environment kept
 * empty, and existing tests assert on table-wide counts. That also drops the
 * `e2e_snapshot` schema global setup made for `resetHousehold()`.
 */
export default function globalTeardown(): void {
  try {
    resetLocalDatabase(PROJECT_ROOT);
  } catch (error) {
    const { stdout, stderr } = error as { stdout?: string; stderr?: string };
    throw new Error(
      "Playwright teardown: `npm run db:reset` failed, so the local database may " +
        "still hold rows from this run and the next `npm test` can fail on them.\n" +
        `${stdout ?? ""}${stderr ?? ""}`,
    );
  } finally {
    rmSync(FIXTURE_PATH, { force: true });
    for (const path of Object.values(STATE_PATHS)) rmSync(path, { force: true });
  }
}
