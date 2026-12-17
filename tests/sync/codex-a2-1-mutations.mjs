// #196 (Codex A2-1) verifier mutations. Only throwaway copies outside the repository are changed:
// the code under test and its tests are copied into a temporary directory (FINHUB_MUTATION_DIR, else
// the OS temp dir), each mutation is applied to the copy, the #196 tests are run there with
// `--root <copy>`, and the copy is removed at the end. The Edge Function tests cannot be mutated
// this way (the local edge runtime serves the repository's own files), so the sync is mutated
// through its unit tests, which exercise the same `runSync`.
//
// Run: node tests/sync/codex-a2-1-mutations.mjs   (needs the local stack up, like the suite)
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const repo = resolve(import.meta.dirname, "../..");
const base = process.env.FINHUB_MUTATION_DIR ?? tmpdir();
mkdirSync(base, { recursive: true });
const temp = mkdtempSync(join(base, "finhub-196-mutations-"));

const BOOT = "scripts/bootstrap-connection/index.ts";
const SYNC = "supabase/functions/_shared/eb/syncRun.ts";
const ERR = "supabase/functions/_shared/health/errorClass.ts";

const T_BOOT = "tests/bootstrap/bootstrap-end-to-end.test.ts";
const T_SYNC = "tests/sync/sync-run.test.ts";
const T_ERR = "tests/health/error-class.test.ts";

const GUARD = 'if (sessionAuthorization.status === "active" && sessionCreated.accounts.length === 0) {';
const SYNC_GUARD = "if (connection.accounts.length === 0) {";
const SYNC_GUARD_TAIL = "anyFailure = true;\n          continue;\n        }\n\n        // #154 D3";

// [name, file, from, to, test file, -t filter]
const cases = [
  ["B1 bootstrap guard removed", BOOT, GUARD, "if (false) {", T_BOOT, "196 E1|authorises"],
  ["B2 bootstrap guard on the wrong status", BOOT, GUARD,
    'if (sessionAuthorization.status !== "active" && sessionCreated.accounts.length === 0) {', T_BOOT, "196 E1|authorises"],
  ["B3 bootstrap guard too wide (blocks one account)", BOOT, GUARD,
    'if (sessionAuthorization.status === "active" && sessionCreated.accounts.length <= 1) {', T_BOOT, "196 E2"],
  ["B4 bootstrap message loses 'no accounts'", BOOT, "ale nie udostępnił żadnych kont. ", "ale coś poszło nie tak. ", T_BOOT, "196 E1"],
  ["B5 bootstrap message loses what to check", BOOT,
    '"Sprawdź w panelu Enable Banking, czy konta tego banku są połączone (tryb ograniczony, restricted mode), " +\n        "a potem uruchom skrypt ponownie."',
    '"Spróbuj później."', T_BOOT, "196 E1"],
  ["B6 bootstrap refuses but exits 0", BOOT, GUARD,
    GUARD + "\n    console.error('Bank nie udostępnił żadnych kont.'); process.exit(0);", T_BOOT, "196 E1|authorises"],
  ["S1 sync guard removed", SYNC, SYNC_GUARD, "if (false) {", T_SYNC, "196"],
  ["S2 sync guard after claiming the access", SYNC, SYNC_GUARD,
    SYNC_GUARD + "\n          await ports.claimConnectionAccess(connection.id); accessesClaimed++;", T_SYNC, "196"],
  ["S3 sync guard not a failure", SYNC, SYNC_GUARD_TAIL, "continue;\n        }\n\n        // #154 D3", T_SYNC, "196"],
  ["S4 sync guard counts the connection successful", SYNC, SYNC_GUARD_TAIL,
    "anyFailure = true;\n          successfulConnectionIds.push(connection.id);\n          continue;\n        }\n\n        // #154 D3", T_SYNC, "196"],
  ["S5 sync guard stops the whole run", SYNC, SYNC_GUARD_TAIL, "anyFailure = true;\n          break;\n        }\n\n        // #154 D3", T_SYNC, "196"],
  ["S6 sync guard ahead of the consent check", SYNC,
    "if (isConsentExpired(connection.consentValidUntil, ports.now())) {",
    "if (connection.accounts.length > 0 && isConsentExpired(connection.consentValidUntil, ports.now())) {", T_SYNC, "196"],
  ["S7 sync guard records no last_error", SYNC,
    "await ports.recordConnectionFailure({\n            connectionId: connection.id,\n            errorCode: NO_ACCOUNTS_ERROR_CODE,",
    "void ({\n            connectionId: connection.id,\n            errorCode: NO_ACCOUNTS_ERROR_CODE,", T_SYNC, "196"],
  ["E1 stored code renamed", ERR, 'export const NO_ACCOUNTS_ERROR_CODE = "no_accounts";',
    'export const NO_ACCOUNTS_ERROR_CODE = "empty_connection";', T_ERR, "196"],
  ["E2 stored code renamed (sync side)", ERR, 'export const NO_ACCOUNTS_ERROR_CODE = "no_accounts";',
    'export const NO_ACCOUNTS_ERROR_CODE = "empty_connection";', T_SYNC, "196"],
  ["E3 label mapping removed", ERR, "if (code === NO_ACCOUNTS_ERROR_CODE) return ERROR_CLASS.NO_ACCOUNTS;", "/* omitted */", T_ERR, "196"],
  ["E4 label matched as a prefix", ERR, "if (code === NO_ACCOUNTS_ERROR_CODE) return ERROR_CLASS.NO_ACCOUNTS;",
    "if (code.startsWith(NO_ACCOUNTS_ERROR_CODE)) return ERROR_CLASS.NO_ACCOUNTS;", T_ERR, "196"],
  ["E5 label text changed", ERR, 'NO_ACCOUNTS: "bank nie udostępnił żadnych kont",', 'NO_ACCOUNTS: "brak kont",', T_ERR, "196"],
];

let failed = false;
function run(testFile, filter) {
  return spawnSync(
    process.execPath,
    [join(repo, "node_modules/vitest/vitest.mjs"), "run", testFile, "--root", temp, "--config", join(repo, "vitest.config.ts"), "-t", filter],
    { cwd: temp, encoding: "utf8", maxBuffer: 2 ** 24 },
  );
}

try {
  for (const dir of ["supabase/functions/_shared", "scripts", "tests/bootstrap", "tests/rls"]) {
    cpSync(join(repo, dir), join(temp, dir), { recursive: true });
  }
  for (const file of [T_SYNC, T_ERR, "tests/sync/local-edge-credentials.ts", "supabase/config.toml"]) {
    mkdirSync(dirname(join(temp, file)), { recursive: true });
    cpSync(join(repo, file), join(temp, file));
  }
  symlinkSync(join(repo, "node_modules"), join(temp, "node_modules"));
  writeFileSync(join(temp, "package.json"), '{"type":"module"}');

  const baselines = new Map();
  for (const [name, path, from, to, testFile, filter] of cases) {
    const key = `${testFile}::${filter}`;
    if (!baselines.has(key)) {
      const baseline = run(testFile, filter);
      if (baseline.status !== 0) throw Error(`baseline failed: ${key}\n${baseline.stdout}\n${baseline.stderr}`);
      baselines.set(key, true);
    }
    const original = readFileSync(join(temp, path), "utf8");
    if (!original.includes(from)) throw Error(`mutation target missing: ${name}`);
    writeFileSync(join(temp, path), original.replace(from, to));
    const result = run(testFile, filter);
    writeFileSync(join(temp, path), original);
    const out = result.stdout + result.stderr;
    const caught = result.status === 1 && /AssertionError|expected/.test(out);
    const failedNames = [...out.matchAll(/^ FAIL .*> (.*)$/gm)].map((m) => m[1]).slice(0, 4);
    console.log(`${caught ? "CAUGHT" : "MISSED"}: ${name}${caught ? ` — by: ${failedNames.join(" | ")}` : ""}`);
    if (!caught) {
      failed = true;
      console.log(out.slice(-3000));
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
