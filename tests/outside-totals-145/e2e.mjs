// Use only the local stack for the production-build browser run. Never print a key.
import { execFileSync, spawnSync } from "node:child_process";
const status = execFileSync("npx", ["supabase", "status", "-o", "env"], {
  encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
});
const key = /^PUBLISHABLE_KEY="?([^"\n]+)"?$/m.exec(status)?.[1];
if (!key) throw new Error("Local publishable key unavailable");
const result = spawnSync("npx", ["playwright", "test", "tests/e2e/transakcje.spec.ts",
  "tests/e2e/miesiac.spec.ts", "tests/e2e/home.spec.ts"], {
  env: { ...process.env, SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_PUBLISHABLE_KEY: key },
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
