/** Where the e2e suite finds the local stack, the app and its own files. Local defaults, not secrets. */
export const DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
export const API_URL = "http://127.0.0.1:54321";
/** Not 3000, so a `npm run dev` left running does not collide with the suite (playwright.config.ts). */
export const APP_URL = "http://localhost:3100";

/** The invented users, their TOTP secrets and the shared fixture's ids, written by global setup. */
export const FIXTURE_PATH = "/tmp/finhub-job1-auth-fixtures.json";

/** One signed-in (aal2) browser state per role, written once by global setup (#102). */
export const STATE_PATHS = {
  member: "/tmp/finhub-e2e-state-member.json",
  homeMember: "/tmp/finhub-e2e-state-home-member.json",
} as const;
export type Role = keyof typeof STATE_PATHS;

/** The schema global setup copies every household table into, for `resetHousehold()`. */
export const SNAPSHOT_SCHEMA = "e2e_snapshot";
