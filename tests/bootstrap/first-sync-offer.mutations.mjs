/** Disposable implementation copies only. Run after the DB test suite finishes. */
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "finhub-bootstrap-offer-mutations-"));
const script = join(temp, "scripts/bootstrap-connection/index.ts");
const paths = execFileSync("git", ["ls-files", "supabase/functions/_shared", "scripts/bootstrap-connection", "scripts/run-sync"], { cwd: root, encoding: "utf8" }).trim().split("\n");
for (const path of [...paths, "package.json"]) {
  mkdirSync(dirname(join(temp, path)), { recursive: true });
  copyFileSync(join(root, path), join(temp, path));
}
symlinkSync(join(root, "node_modules"), join(temp, "node_modules"));
const original = readFileSync(script, "utf8");
function run(pattern) {
  const result = spawnSync(join(root, "node_modules/.bin/vitest"), ["run", "tests/bootstrap/first-sync-offer.test.ts", "-t", pattern], {
    cwd: root, encoding: "utf8", timeout: 60000,
    env: { ...process.env, FINHUB_BOOTSTRAP_FIRST_SYNC_MUTATION: script },
  });
  return { status: result.status, output: result.stdout + result.stderr };
}
function mutate(label, from, to, pattern) {
  if (!original.includes(from)) throw new Error(`mutation did not apply: ${label}`);
  writeFileSync(script, original.replace(from, to));
  const result = run(pattern);
  writeFileSync(script, original);
  if (result.status !== 1 || !result.output.includes("AssertionError")) throw new Error(`mutation not caught by assertion: ${label}\n${result.output}`);
  console.log(`${label}: CAUGHT`);
  console.log(result.output.split("\n").filter(line => /Test Files|Tests |FAIL .* >|AssertionError:/.test(line)).join("\n"));
}
try {
  const baseline = run("B1/B5 local host 127");
  if (baseline.status !== 0) throw new Error(baseline.output);
  console.log("isolated-copy IPv4 baseline: PASS");
  mutate("always offer", "if (!mayOfferFirstSync(", "if (false && !mayOfferFirstSync(", "B3/B5 non-local bootstrap-db.test");
  const localReturn = 'return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";';
  mutate("never recognise local DB", localReturn, "return false;", "B1/B5 local host 127");
  mutate("ignore explicit functions URL", 'if (functionsUrlEnv !== undefined && functionsUrlEnv.length > 0) return true;', "if (false) return true;", "B2.*bootstrap-db.test");
  mutate("substring host matching", localReturn, 'return host.includes("127.0.0.1") || host.includes("localhost");', "B3/B5 non-local (127.0.0.1.example.com|localhost.attacker.test)");
  mutate("empty functions URL treated as configured", "functionsUrlEnv !== undefined && functionsUrlEnv.length > 0", "functionsUrlEnv !== undefined", "B3/B5 non-local bootstrap-db.test");
  mutate("skip before committing the save", "const result = await sql.begin", 'if (!mayOfferFirstSync(resolveDatabaseUrl(), process.env["FINHUB_SYNC_FUNCTIONS_URL"])) { rl.close(); return; }\n    const result = await sql.begin', "B3/B5 non-local bootstrap-db.test");
  mutate("wrong scheduled time", "(7:00, 13:00 albo 20:00)", "(8:00, 13:00 albo 20:00)", "B3/B5 non-local bootstrap-db.test");

  // Distinguish an introduced regression from an old transport limitation.
  writeFileSync(script, execFileSync("git", ["show", "1dd72898^:scripts/bootstrap-connection/index.ts"], { cwd: root, encoding: "utf8" }));
  const prior = run("B1/B5 local host \\[::1\\]");
  if (prior.status !== 1 || !prior.output.includes("postgres truncated the local IPv6 URL host")) throw new Error(`prior-commit IPv6 control did not reproduce\n${prior.output}`);
  console.log("prior commit IPv6 control: SAME FAILURE before first-sync gating");
  console.log(prior.output.split("\n").filter(line => /Test Files|Tests |FAIL .* >|AssertionError:|postgres truncated/.test(line)).join("\n"));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
