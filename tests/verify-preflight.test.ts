/** verify.sh preflight brief: refusal, remediation, read-only behaviour and launch ordering.
 * Only copied scripts, invented files, a throwaway git repo and fake executables are used.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, statSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repo = fileURLToPath(new URL("../", import.meta.url));
const roots: string[] = [];
const tables = ["public.transactions", "public.categories", "public.budget_plans", "auth.users"];
const started = "2026-10-24T12:00:00.000000000Z";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "finhub-preflight-"));
  roots.push(root);
  const tree = join(root, "repo");
  const bin = join(root, "bin");
  const scratch = join(root, "tmp");
  const log = join(root, "docker.jsonl");
  const vendorLog = join(root, "vendor.log");
  for (const dir of [tree, bin, scratch, join(root, "home")]) mkdirSync(dir);
  const put = (path: string, content: string) => {
    const target = join(tree, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  for (const name of ["preflight.sh", "verify.sh"]) {
    // Optional test-only source override lets the same assertions exercise copies mutated outside the repo.
    const source = process.env[name === "preflight.sh" ? "FINHUB_TEST_PREFLIGHT_SOURCE" : "FINHUB_TEST_VERIFY_SOURCE"];
    put(`scripts/verify/${name}`, readFileSync(source ?? join(repo, "scripts/verify", name), "utf8"));
    chmodSync(join(tree, "scripts/verify", name), 0o755);
  }
  put(".ai/review/verifier-contract.md", "Invented verifier contract.\n");
  put(".ai/review/brief.md", "Invented brief.\n");
  put("supabase/functions/_shared/nested/example.ts", "// invented function\n");
  put("source.txt", "original\n");
  const functionPath = join(tree, "supabase/functions/_shared/nested/example.ts");
  utimesSync(functionPath, new Date("2026-10-24T11:59:59Z"), new Date("2026-10-24T11:59:59Z"));
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    HOME: join(root, "home"), TMPDIR: scratch, TZ: "Pacific/Honolulu",
    FINHUB_CTO_VENDOR: "claude", FINHUB_TEST_DOCKER_LOG: log,
    FINHUB_TEST_VENDOR_LOG: vendorLog, FINHUB_TEST_STARTED: started,
    FINHUB_TEST_ROWS: "{}",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
  };
  const git = (...args: string[]) => execFileSync("git", args, { cwd: tree, env, encoding: "utf8" });
  git("init", "-q");
  git("add", ".");
  git("-c", "core.hooksPath=/dev/null", "-c", "user.name=Invented", "-c", "user.email=invented@example.invalid",
    "commit", "-qm", "invented fixture");
  const executable = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!${process.execPath}\n${body}`);
    chmodSync(join(bin, name), 0o755);
  };
  // #202: preflight restarts a stale edge runtime itself; the fake npm records that call in the same log.
  executable("npm", `
require('node:fs').appendFileSync(process.env.FINHUB_TEST_DOCKER_LOG, JSON.stringify(['npm', ...process.argv.slice(2)]) + '\\n');
`);
  executable("docker", `
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FINHUB_TEST_DOCKER_LOG, JSON.stringify(args) + '\\n');
// What a real client prints when the daemon's socket is gone; every command fails with it.
if (process.env.FINHUB_TEST_DAEMON_DOWN === '1') { console.error('failed to connect to the docker API (invented)'); process.exit(1); }
if (args[0] === 'info') process.exit(0);
if (process.env.FINHUB_TEST_BOOTSTRAP_PROBE === '1') {
  if (args[0] === 'ps') { console.log('supabase_edge_runtime_FinHubClaude'); process.exit(0); }
  if (args[0] === 'exec' && args[2] === 'env') {
    console.log([
      'EB_APP_ID=invented', 'EB_PRIVATE_KEY_PEM=BEGIN PRIVATE KEY invented',
      'EB_BASE_URL=http://host.docker.internal:54390', 'SYNC_TRIGGER_SECRET=invented',
      'VAPID_PRIVATE_JWK={"kty":"EC"}', 'VAPID_SUBJECT=mailto:push-test@example.invalid',
      'NOTIFY_EXTRA_PUSH_ORIGINS=http://host.docker.internal:54391',
    ].join('\\n'));
    process.exit(0);
  }
}

if (args[0] === 'inspect') {
  if (args.includes('{{.State.StartedAt}}') && process.env.FINHUB_TEST_EDGE_START_ERROR === '1') {
    console.error('Error response from daemon: edge disappeared during inspection (invented)'); process.exit(1);
  }
  if (args.at(-1) === 'supabase_db_FinHubClaude' && process.env.FINHUB_TEST_DB_MISSING === '1') process.exit(1);
  const format = args.includes('-f') ? args[args.indexOf('-f') + 1] : '';
  const stopped = (process.env.FINHUB_TEST_STOPPED || '').split(',').includes(args.at(-1));
  if (format.includes('.State.Running')) console.log(String(!stopped));
  else if (format) console.log(process.env.FINHUB_TEST_STARTED);
  process.exit(0);
}
if (args[0] === 'exec' && args[1] === 'supabase_db_FinHubClaude' && args[2] === 'psql') {
  if ((process.env.FINHUB_TEST_STOPPED || '').split(',').includes(args[1])) { console.error('Error response from daemon: container is not running (invented)'); process.exit(1); }
  const sql = args[args.indexOf('-c') + 1] || '';
  if (!/^select\\s/i.test(sql.trim()) || /;|insert|update|delete|truncate|drop/i.test(sql)) process.exit(81);
  if (process.env.FINHUB_TEST_SQL_ERROR === '1') { console.error('invented SQL failure'); process.exit(2); }
  const rows = JSON.parse(process.env.FINHUB_TEST_ROWS);
  const names = [...sql.matchAll(/count\\(\\*\\) from ([a-z_.]+)/g)].map(m => m[1]);
  console.log(names.reduce((sum, name) => sum + (rows[name] || 0), 0));
  process.exit(0);
}
console.error('Unexpected fake Docker command'); process.exit(82);
`);
  for (const vendor of ["codex", "claude"]) executable(vendor, `
const fs = require('node:fs');
fs.appendFileSync(process.env.FINHUB_TEST_VENDOR_LOG, '${vendor}\\n');
const text = 'Does this step meet its criteria? Yes.\\n';
const args = process.argv.slice(2);
if (args.includes('-o')) fs.writeFileSync(args[args.indexOf('-o') + 1], text);
else process.stdout.write(text);
`);
  const run = (wrapper = false, extra: Record<string, string | undefined> = {}, args?: string[]) => {
    const result = spawnSync("bash", [join(tree, "scripts/verify", wrapper ? "verify.sh" : "preflight.sh"),
      ...(args ?? (wrapper ? [".ai/review/brief.md"] : []))], {
      cwd: tree, env: { ...env, ...extra }, encoding: "utf8", timeout: 10_000,
    });
    expect(result.error).toBeUndefined();
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  };
  const commands = (): string[][] => existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]) : [];
  return { root, tree, scratch, vendorLog, functionPath, env, git, put, run, commands };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// Includes file contents, mode and mtime, but not atime (reading necessarily changes it).
function snapshot(dir: string): unknown {
  return readdirSync(dir).filter(name => name !== ".git").sort().map(name => {
    const path = join(dir, name);
    const stat = statSync(path);
    return stat.isDirectory() ? [name, snapshot(path)]
      : [name, stat.mode, stat.mtimeMs, readFileSync(path).toString("base64")];
  });
}

function refused(result: { status: number | null; output: string }, fix: string) {
  expect(result.status, result.output).toBe(1);
  expect(result.output).toContain("Preflight refused");
  expect(result.output).toContain(fix);
}

describe("verify-preflight — isolated preconditions", () => {
  it("passes a clean tree, empty database and current edge, without changing anything", () => {
    const f = fixture();
    const before = snapshot(f.tree);
    const head = f.git("rev-parse", "HEAD");
    const result = f.run();
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Preflight:");
    expect(snapshot(f.tree)).toEqual(before);
    expect(f.git("status", "--porcelain")).toBe("");
    expect(f.git("rev-parse", "HEAD")).toBe(head);
    expect(readdirSync(f.scratch)).toEqual([]);
    expect(f.commands().every(args => args[0] === "inspect" || args[0] === "exec")).toBe(true);
    expect(f.commands().find(args => args[0] === "exec")).toContain("ON_ERROR_STOP=1");
  });

  for (const kind of ["unstaged", "staged", "untracked", "deleted"] as const) {
    it(`refuses ${kind} changes outside .ai with commit/stash remediation and leaves them intact`, () => {
      const f = fixture();
      if (kind === "deleted") rmSync(join(f.tree, "source.txt"));
      else f.put(kind === "untracked" ? "new file.txt" : "source.txt", "changed\n");
      if (kind === "staged") f.git("add", "source.txt");
      const before = snapshot(f.tree);
      const status = f.git("status", "--porcelain");
      refused(f.run(), "commit or stash");
      expect(snapshot(f.tree)).toEqual(before);
      expect(f.git("status", "--porcelain")).toBe(status);
      expect(readdirSync(f.scratch)).toEqual([]);
    });
  }

  it("allows staged, unstaged and untracked changes confined to .ai", () => {
    const f = fixture();
    f.put(".ai/review/brief.md", "staged\n");
    f.git("add", ".ai/review/brief.md");
    f.put(".ai/review/brief.md", "unstaged\n");
    f.put(".ai/new-note.md", "new\n");
    const before = snapshot(f.tree);
    expect(f.run().status).toBe(0);
    expect(snapshot(f.tree)).toEqual(before);
  });

  for (const table of tables) {
    it(`refuses a row in ${table} independently with db:reset remediation`, () => {
      const f = fixture();
      refused(f.run(false, { FINHUB_TEST_ROWS: JSON.stringify({ [table]: 1 }) }), "npm run db:reset");
      expect(f.commands().filter(args => args[0] === "exec")).toHaveLength(1);
    });
  }

  it("refuses a missing database with db:start remediation", () => {
    const f = fixture();
    refused(f.run(false, { FINHUB_TEST_DB_MISSING: "1" }), "npm run db:start");
    expect(f.commands().some(args => args[0] === "exec")).toBe(false);
  });

  // 2026-12-14: no raw docker or psql text reaches the reader; each refusal names its fix.
  const RAW = /Error response from daemon|failed to connect to the docker API|invented SQL failure/;
  const DB = "supabase_db_FinHubClaude";
  const EDGE = "supabase_edge_runtime_FinHubClaude";

  it("fails closed on SQL failure instead of launching a verifier, without the raw psql error", () => {
    const f = fixture();
    const result = f.run(true, { FINHUB_TEST_SQL_ERROR: "1" });
    refused(result, "npm run db:reset");
    refused(result, "npm run db:restart");
    expect(result.output).not.toMatch(RAW);
    expect(existsSync(f.vendorLog)).toBe(false);
  });

  it("an unreachable Docker daemon is named, with db:start, and nothing else is asked of it", () => {
    const f = fixture();
    const result = f.run(true, { FINHUB_TEST_DAEMON_DOWN: "1" });
    refused(result, "Docker (OrbStack) is not running");
    refused(result, "npm run db:start");
    refused(result, "orb start");
    expect(result.output).not.toMatch(RAW);
    expect(f.commands().every(args => args[0] === "inspect" || args[0] === "info")).toBe(true);
    expect(existsSync(f.vendorLog)).toBe(false);
  });

  it("V3: a dirty tree and an unreachable daemon are both reported without raw errors", () => {
    const f = fixture();
    f.put("source.txt", "dirty\n");
    const result = f.run(true, { FINHUB_TEST_DAEMON_DOWN: "1" });
    refused(result, "commit or stash");
    refused(result, "npm run db:start");
    expect(result.output).not.toMatch(RAW);
    expect(f.commands()).toHaveLength(2); // failed db inspect + daemon probe; no edge/psql
    expect(existsSync(f.vendorLog)).toBe(false);
  });

  it("V3 remediation control: the actual db:start script succeeds without checking a missing database when edge runs", () => {
    const f = fixture();
    const result = spawnSync(process.execPath, [join(repo, "scripts/test-env/index.ts")], {
      cwd: f.tree, env: { ...f.env, FINHUB_TEST_DB_MISSING: "1", FINHUB_TEST_BOOTSTRAP_PROBE: "1" },
      encoding: "utf8", timeout: 10_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(f.commands()).toEqual([
      ["info"], ["ps", "--filter", "name=^supabase_edge_runtime_FinHubClaude$", "--format", "{{.Names}}"],
      ["exec", "supabase_edge_runtime_FinHubClaude", "env"],
    ]);
  });

  it("V3: missing database while the edge runtime runs names a remedy that restarts the stack", () => {
    const f = fixture();
    const result = f.run(true, { FINHUB_TEST_DB_MISSING: "1" });
    // db:start's findEdgeRuntimeContainer returns the running edge and never checks the database.
    // stop + start is needed in this state, just as when the database alone is stopped.
    refused(result, "npm run db:restart");
    expect(result.output).not.toMatch(RAW);
    expect(existsSync(f.vendorLog)).toBe(false);
  });

  it("V3: Docker failing during the second edge inspection still refuses with a remedy and no raw error", () => {
    const f = fixture();
    const result = f.run(true, { FINHUB_TEST_EDGE_START_ERROR: "1" });
    expect(result.output).not.toMatch(RAW);
    refused(result, "npm run db:restart");
    expect(existsSync(f.vendorLog)).toBe(false);
  });

  it("a stopped database container: db:restart, psql never attempted", () => {
    const f = fixture();
    const result = f.run(true, { FINHUB_TEST_STOPPED: DB });
    refused(result, `(${DB}) is stopped: npm run db:restart`);
    expect(result.output).not.toMatch(RAW);
    expect(f.commands().some(args => args[0] === "exec")).toBe(false);
    expect(existsSync(f.vendorLog)).toBe(false);
  });

  for (const stale of [false, true]) {
    it(`a stopped ${stale ? "and stale " : ""}edge runtime is refused, never restarted by preflight`, () => {
      const f = fixture();
      if (stale) utimesSync(f.functionPath, new Date("2026-10-24T12:00:01Z"), new Date("2026-10-24T12:00:01Z"));
      const result = f.run(false, { FINHUB_TEST_STOPPED: EDGE });
      refused(result, `(${EDGE}) is stopped: npm run db:restart`);
      expect(result.output).not.toMatch(RAW);
      expect(f.commands().some(c => c[0] === "npm")).toBe(false);
      expect(f.commands().some(c => c.includes("{{.State.StartedAt}}"))).toBe(false);
    });
  }

  for (const path of ["supabase/functions/_shared/nested/example.ts", "supabase/functions/.env"]) {
    it(`#202: restarts the stack for a newer ${path}, including ignored files, and passes`, () => {
      const f = fixture();
      if (path.endsWith(".env")) {
        f.put(".gitignore", "supabase/functions/.env\n");
        f.git("add", ".gitignore");
        f.git("-c", "core.hooksPath=/dev/null", "-c", "user.name=Invented", "-c", "user.email=invented@example.invalid", "commit", "-qm", "ignore fixture env");
        f.put(path, "INVENTED=value\n");
      }
      const target = join(f.tree, path);
      utimesSync(target, new Date("2026-10-24T12:00:01Z"), new Date("2026-10-24T12:00:01Z"));
      expect(f.git("status", "--porcelain")).toBe("");
      const before = snapshot(f.tree);
      const result = f.run();
      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain(path);
      expect(f.commands()).toContainEqual(["npm", "run", "db:restart"]);
      expect(snapshot(f.tree)).toEqual(before);
      expect(readdirSync(f.scratch)).toEqual([]);
    });
  }

  it("treats StartedAt as UTC and permits a file exactly at the runtime start", () => {
    const f = fixture();
    utimesSync(f.functionPath, new Date(started), new Date(started));
    expect(f.run().status).toBe(0); // TZ is deliberately not UTC.
  });

  it("permits a file older than a fractional-second StartedAt in that same second", () => {
    const f = fixture();
    const older = new Date("2026-10-24T12:00:00.100Z");
    utimesSync(f.functionPath, older, older);
    const result = f.run(false, { FINHUB_TEST_STARTED: "2026-10-24T12:00:00.900000000Z" });
    expect(result.status, result.output).toBe(0);
  });

  it("reports all three precondition failures together", () => {
    const f = fixture();
    f.put("source.txt", "dirty\n");
    utimesSync(f.functionPath, new Date("2026-10-24T12:00:01Z"), new Date("2026-10-24T12:00:01Z"));
    const result = f.run(false, { FINHUB_TEST_ROWS: '{"auth.users":2}' });
    for (const fix of ["commit or stash", "npm run db:reset", "npm run db:restart"]) refused(result, fix);
    // #202: with anything else wrong it still only names the restart, never runs it.
    expect(f.commands().some(c => c[0] === "npm")).toBe(false);
  });
});

describe("verify-preflight — wrapper launch ordering, skip unset", () => {
  for (const vendor of ["codex", "claude"]) {
    it(`stops on the real preflight refusal before ${vendor} runs and preserves an existing verdict`, () => {
      const f = fixture();
      f.put("source.txt", "dirty\n");
      f.put(".ai/review/brief.verdict.md", "previous verdict\n");
      const before = snapshot(f.tree);
      const result = f.run(true, { FINHUB_CTO_VENDOR: vendor === "codex" ? "claude" : "codex" });
      refused(result, "commit or stash");
      expect(f.commands().length).toBeGreaterThan(0);
      expect(existsSync(f.vendorLog)).toBe(false);
      expect(snapshot(f.tree)).toEqual(before);
      expect(existsSync(join(f.tree, ".ai/review/brief.verdict.md.tmp"))).toBe(false);
    });
  }

  it("actually launches a fake verifier after preflight passes (positive control)", () => {
    const f = fixture();
    const result = f.run(true);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Preflight:");
    expect(readFileSync(f.vendorLog, "utf8")).toBe("codex\n");
  });

  for (const [env, args, reason] of [
    [{}, [], "Usage:"],
    [{}, ["absent.md"], "No such brief"],
    [{ FINHUB_CTO_VENDOR: "" }, undefined, "FINHUB_CTO_VENDOR must be set"],
    [{ FINHUB_CTO_VENDOR: "unsupported" }, undefined, "Unsupported FINHUB_CTO_VENDOR"],
    [{ FINHUB_VERIFIER_VENDOR: "unsupported" }, undefined, "Unsupported FINHUB_VERIFIER_VENDOR"],
    [{ FINHUB_CODEX_VERIFIER_MODEL: "unsupported" }, undefined, "Unsupported FINHUB_CODEX_VERIFIER_MODEL"],
    [{ FINHUB_CLAUDE_VERIFIER_EFFORT: "unsupported" }, undefined, "Unsupported FINHUB_CLAUDE_VERIFIER_EFFORT"],
    [{ FINHUB_CODEX_VERIFIER_EFFORT: "unsupported" }, undefined, "Unsupported FINHUB_CODEX_VERIFIER_EFFORT"],
    [{ FINHUB_VERIFIER_VENDOR: "claude" }, undefined, "FINHUB_ALLOW_SAME_MODEL_ROLES"],
  ] as [Record<string, string | undefined>, string[] | undefined, string][]) {
    it(`validates ${reason} before preflight without relying on the skip`, () => {
      const f = fixture();
      f.put("source.txt", "dirty\n");
      const result = f.run(true, env, args);
      expect(result.status).not.toBe(0);
      expect(result.output).toContain(reason);
      expect(f.commands()).toEqual([]);
      expect(existsSync(f.vendorLog)).toBe(false);
    });
  }
});
