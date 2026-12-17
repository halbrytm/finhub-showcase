/** Run with node tests/mutations/verify-claude-branch.mjs. No vendor sessions or database I/O. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const root = mkdtempSync(join(tmpdir(), "finhub-verify-claude-mutations-"));
const source = readFileSync(join(repo, "scripts/verify/verify.sh"), "utf8");
const script = join(root, "scripts/verify/verify.sh");
const routing = [
  "FINHUB_CTO_VENDOR", "FINHUB_VERIFIER_VENDOR", "FINHUB_ALLOW_SAME_MODEL_ROLES",
  "FINHUB_CLAUDE_VERIFIER_MODEL", "FINHUB_CLAUDE_VERIFIER_EFFORT",
  "FINHUB_CODEX_VERIFIER_MODEL", "FINHUB_CODEX_VERIFIER_EFFORT",
];
function replaceOnce(from, to) {
  assert.equal(source.split(from).length, 2, `Mutation anchor must occur once: ${from}`);
  return source.replace(from, to);
}
const mutations = [
  ...routing.map((name) => [`leak ${name}`, () => replaceOnce(`-u ${name}`, "")]),
  ...["codex", "claude"].map((vendor) => [
    `bypass ${vendor} environment scrub`, () => replaceOnce(`"${'${child_env[@]}'}" ${vendor}`, vendor),
  ]),
  ["remove Write allowance", () => replaceOnce("Read Edit Write\n", "Read Edit\n")],
  ["remove Write availability", () => replaceOnce("--tools Read Edit Write Bash", "--tools Read Edit Bash")],
  ...[
    "Bash(mkdir *)", "Bash(docker exec supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1 *)",
    "Bash(node tests/*)",
  ].map((rule) => [`remove ${rule}`, () => replaceOnce(`      "${rule}"\n`, "")]),
  ["broaden node", () => replaceOnce("Bash(node tests/*)", "Bash(node *)")],
  ["broaden docker", () => replaceOnce("Bash(docker exec supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1 *)", "Bash(docker *)")],
  ["admit bare Bash", () => replaceOnce("Read Edit Write\n", "Read Edit Write Bash\n")],
  ["admit shell execution", () => replaceOnce("Read Edit Write\n", 'Read Edit Write "Bash(sh *)"\n')],
  ["auto-approve edits and filesystem commands", () => replaceOnce("--permission-mode dontAsk \\", "--permission-mode acceptEdits \\")],
  ...[
    "Read(~/.config/finhub/**)", "Read(~/.local/share/finhub/**)",
    "Read(/spike/eb/raw/**)", "Read(/spike/eb/report.md)", "Read(/docs/Rachunki.xlsx)",
  ].map((rule) => [`remove ${rule} deny`, () => replaceOnce(`      "${rule}"\n`, "")]),
];

function run() {
  return spawnSync(process.execPath, [
    join(repo, "node_modules/vitest/vitest.mjs"), "run", "--root", root,
    "--config", join(root, "vitest.config.mjs"), "tests/verify-vendor-wrapper.test.ts",
  ], { cwd: root, encoding: "utf8", timeout: 30_000, maxBuffer: 1024 * 1024 });
}

try {
  // Copy only public wrapper inputs and the tests, not the repository or any data exports.
  for (const relative of [
    "scripts/verify/verify.sh", ".ai/review/verifier-contract.md", "package.json",
    "tests/verify-vendor-wrapper.test.ts",
  ]) {
    mkdirSync(dirname(join(root, relative)), { recursive: true });
    copyFileSync(join(repo, relative), join(root, relative));
  }
  symlinkSync(join(repo, "node_modules"), join(root, "node_modules"), "dir");
  writeFileSync(join(root, "vitest.config.mjs"),
    'export default { test: { include: ["tests/**/*.test.ts"], environment: "node", fileParallelism: false } };\n');
  const baseline = run();
  assert.equal(baseline.status, 0, `${baseline.stdout}${baseline.stderr}`);
  process.stdout.write("BASELINE: 23/23 passed on the unmodified external copy\n");
  for (const [name, mutate] of mutations) {
    writeFileSync(script, mutate());
    const result = run();
    const output = `${result.stdout}${result.stderr}`;
    assert.equal(result.error, undefined, output);
    assert.notEqual(result.status, 0, `SURVIVED: ${name}\n${output}`);
    assert.match(output, /AssertionError:/, `Not an assertion failure: ${name}\n${output}`);
    const failures = output.split("\n").filter((line) => line.startsWith(" FAIL "));
    assert.ok(failures.length, output);
    process.stdout.write(`CAUGHT: ${name}\n${failures.join("\n")}\n`);
  }
  process.stdout.write(`MUTATIONS: ${mutations.length}/${mutations.length} caught by assertions\n`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
