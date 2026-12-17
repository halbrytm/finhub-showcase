/** Replays every migration on the local test stack: a plain `npm run db:reset`. */
import { execFileSync } from "node:child_process";

export function resetLocalDatabase(cwd?: string): void {
  execFileSync("npm", ["run", "db:reset"], { cwd, stdio: "pipe", timeout: 5 * 60_000 });
}
