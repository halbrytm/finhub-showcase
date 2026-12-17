/** Run only after other DB suites finish. Mutate disposable copies, never implementation in git. */
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../..", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "finhub-iskra-156-mutations-"));
const tracked = execFileSync("git", ["ls-files", "supabase/functions/_shared", "scripts/bootstrap-connection", "scripts/run-sync"], { cwd: root, encoding: "utf8" }).trim().split("\n");
for (const path of [...tracked, "package.json", "vitest.config.ts", "tests/iskra-1/orchestration.test.ts", "tests/iskra-1/consent-health.test.ts"]) {
  mkdirSync(dirname(join(temp, path)), { recursive: true }); copyFileSync(join(root, path), join(temp, path));
}
symlinkSync(join(root, "node_modules"), join(temp, "node_modules"));
function run(label, file, original, replacement, testPath, pattern, bootstrap = false) {
  const path = join(temp, file), before = readFileSync(path, "utf8");
  if (!before.includes(original)) throw new Error(`mutation did not apply: ${label}`);
  writeFileSync(path, before.replace(original, replacement));
  const result = spawnSync(join(root, "node_modules/.bin/vitest"), ["run", testPath, ...(pattern ? ["-t", pattern] : [])], {
    cwd: bootstrap ? root : temp, encoding: "utf8", timeout: 60000,
    env: { ...process.env, ...(bootstrap ? { FINHUB_ING_BOOTSTRAP_MUTATION: join(temp, "scripts/bootstrap-connection/index.ts") } : {}) },
  });
  writeFileSync(path, before);
  const output = result.stdout + result.stderr;
  if (result.status !== 1 || !output.includes("AssertionError")) throw new Error(`mutation not caught by assertion: ${label}\n${output}`);
  console.log(`${label}: CAUGHT`);
  console.log(output.split("\n").filter(l => /Test Files|Tests |FAIL .* >|AssertionError:/.test(l)).join("\n"));
}
try {
  const baseline = spawnSync(join(root, "node_modules/.bin/vitest"), ["run", "tests/iskra-1/orchestration.test.ts"], { cwd: temp, encoding: "utf8" });
  if (baseline.status !== 0) throw new Error(baseline.stdout + baseline.stderr);
  console.log("isolated-copy baseline: 5 passed");
  run("Iskra begins in 2025", "supabase/functions/_shared/eb/consent.ts", '"Iskra Bank": "2026-01-01"', '"Iskra Bank": "2025-01-01"', "tests/iskra-1/orchestration.test.ts");
  run("sync forgets institution", "supabase/functions/_shared/eb/syncRun.ts", 'ports.now(), connection.institutionName)', 'ports.now())', "tests/iskra-1/orchestration.test.ts");
  run("resume date overwritten", "supabase/functions/_shared/eb/syncRun.ts", 'dateFrom = account.resumeDateFrom;', 'dateFrom = "2026-01-01";', "tests/iskra-1/orchestration.test.ts");
  run("Lazur/Orbita changed to 729 days", "supabase/functions/_shared/eb/window.ts", 'FIRST_RUN_WINDOW_DAYS = 730', 'FIRST_RUN_WINDOW_DAYS = 729', "tests/iskra-1/orchestration.test.ts");
  const labels = join(temp, "supabase/functions/_shared/health/labels.ts");
  const originalLabels = readFileSync(labels, "utf8");
  const quoted = originalLabels.replace('--bank ${bank} --redirect-url', '--bank "${bank}" --redirect-url');
  if (quoted === originalLabels) throw new Error("renewal control did not apply");
  writeFileSync(labels, quoted);
  const control = spawnSync(join(root, "node_modules/.bin/vitest"), ["run", "tests/iskra-1/consent-health.test.ts"], { cwd: temp, encoding: "utf8" });
  writeFileSync(labels, originalLabels);
  if (control.status !== 0) throw new Error(control.stdout + control.stderr);
  console.log("quote full bank name, copy only: 15 passed (renewal failure cleared)");
  if (!process.argv.includes("--unit-only")) {
    run("new IBAN discarded", "scripts/bootstrap-connection/index.ts", 'account.iban !== undefined ? normaliseNumber(account.iban) : null', 'null', "tests/iskra-1/bootstrap.test.ts", "stores normalised IBAN", true);
    run("reuse overwrites own number", "scripts/bootstrap-connection/index.ts", 'set connection_id = ${connectionRow.id},', 'set own_number = ${normaliseNumber(account.iban ?? "")}, connection_id = ${connectionRow.id},', "tests/iskra-1/bootstrap.test.ts", "reused account keeps", true);
    run("sync without exact tak", "scripts/bootstrap-connection/index.ts", 'if (syncAnswer !== "tak")', 'if (false)', "tests/iskra-1/bootstrap.test.ts", "never calls sync", true);
    run("product text printed", "scripts/bootstrap-connection/index.ts", 'const ownNumber =', 'console.log(account.product); const ownNumber =', "tests/iskra-1/bootstrap.test.ts", "requests PL/180d", true);
  }
} finally { rmSync(temp, { recursive: true, force: true }); }
