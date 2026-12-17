/** Regression tests for card #57. All names and key material are invented. */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const GUARD_ROOT = process.env["FINHUB_REDACTION_GUARD_ROOT"] ?? ROOT;
const NEEDLE = "INVENTED_ONLY_7Q9";
const temporary: string[] = [];

function temp(label: string): string {
  const path = mkdtempSync(join(tmpdir(), `finhub-${label}-`));
  temporary.push(path);
  return path;
}
afterEach(() => { for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true }); });
function write(path: string, body: string | Buffer, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  if (mode) chmodSync(path, mode);
}
function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  return spawnSync(cmd, args, { cwd, env, encoding: "utf8", timeout: 20_000 });
}
function printed(result: ReturnType<typeof run>): string { return `${result.stdout}${result.stderr}`; }

function git(repo: string, args: string[], env: NodeJS.ProcessEnv) { return run("git", args, repo, env); }
function repository() {
  const repo = temp("redaction-git");
  const list = join(repo, "denylist.txt");
  const env = { ...process.env, FINHUB_REDACT_LIST: list };
  expect(git(repo, ["init", "-q"], env).status).toBe(0);
  expect(git(repo, ["config", "user.email", "invented@example.invalid"], env).status).toBe(0);
  expect(git(repo, ["config", "user.name", "Invented Verifier"], env).status).toBe(0);
  for (const relative of ["scripts/redaction-guard/index.ts", "scripts/redaction-guard/scan.ts", "scripts/git-hooks/pre-commit", "scripts/git-hooks/commit-msg"]) {
    const target = join(repo, relative);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(GUARD_ROOT, relative), target);
    if (relative.startsWith("scripts/git-hooks/")) chmodSync(target, 0o755);
  }
  write(join(repo, "package.json"), '{"type":"module"}\n');
  write(join(repo, "baseline.txt"), "invented baseline\n");
  expect(git(repo, ["add", "."], env).status).toBe(0);
  expect(git(repo, ["commit", "-q", "--no-verify", "-m", "baseline"], env).status).toBe(0);
  write(list, `${NEEDLE}\n`);
  expect(git(repo, ["config", "core.hooksPath", "scripts/git-hooks"], env).status).toBe(0);
  return { repo, list, env };
}
function guard(f: ReturnType<typeof repository>) { return run(process.execPath, [join(f.repo, "scripts/redaction-guard/index.ts")], f.repo, f.env); }

describe("#57 O2 non-ASCII staged paths", () => {
  for (const path of ["Historia_września.csv", "folder/zażółć.xlsx", "spike/eb/raw/zażółć.json", "zażółć file.bin"]) {
    it(`refuses ${path}`, () => {
      const f = repository();
      write(join(f.repo, path), path.endsWith(".bin") ? Buffer.from([0, 1, 2]) : "invented,only\n");
      expect(git(f.repo, ["add", path], f.env).status).toBe(0);
      const result = guard(f);
      expect(result.status).not.toBe(0);
      expect(printed(result)).toContain(path);
    });
  }
  it("refuses a rename into a Polish CSV path with a space", () => {
    const f = repository();
    write(join(f.repo, "safe.txt"), "invented\n");
    git(f.repo, ["add", "safe.txt"], f.env);
    git(f.repo, ["commit", "-q", "--no-verify", "-m", "safe"], f.env);
    expect(git(f.repo, ["mv", "safe.txt", "Historia września.csv"], f.env).status).toBe(0);
    expect(printed(guard(f))).toContain("Historia września.csv");
  });
});

describe("#57 O4 commit message", () => {
  // #179 (review O11, verified): `#` lines are scanned too — git keeps them for `-m`/`-F` (re-expressed by /cto).
  it("rejects a CRLF message line without printing the entry, and a # line too", () => {
    const f = repository();
    const message = join(f.repo, "message.txt");
    write(message, `Subject\r\nBody ${NEEDLE}\r\n`);
    const denied = run(process.execPath, [join(f.repo, "scripts/redaction-guard/index.ts"), "commit-msg", message], f.repo, f.env);
    expect(denied.status).not.toBe(0);
    expect(printed(denied)).toContain("commit message:2 matches denylist entry #1");
    expect(printed(denied)).not.toContain(NEEDLE);
    write(message, `Subject\n# ${NEEDLE}\n`);
    expect(run(process.execPath, [join(f.repo, "scripts/redaction-guard/index.ts"), "commit-msg", message], f.repo, f.env).status).not.toBe(0);
    write(message, "");
    expect(run(process.execPath, [join(f.repo, "scripts/redaction-guard/index.ts"), "commit-msg", message], f.repo, f.env).status).toBe(0);
  });
  it("the installed hook rejects a commit message, and --no-verify bypasses it", () => {
    const f = repository();
    write(join(f.repo, "safe.txt"), "invented\n");
    git(f.repo, ["add", "safe.txt"], f.env);
    const rejected = git(f.repo, ["commit", "-m", `message ${NEEDLE}`], f.env);
    expect(rejected.status).not.toBe(0);
    expect(printed(rejected)).toContain("commit message:1 matches denylist entry #1");
    expect(printed(rejected)).not.toContain(NEEDLE);
    expect(git(f.repo, ["commit", "-q", "--no-verify", "-m", `message ${NEEDLE}`], f.env).status).toBe(0);
  });
});

describe("#57 O5 hunk headers", () => {
  it("scans added ++ and -- content in a second file after a prior hunk", () => {
    const f = repository();
    write(join(f.repo, "first.txt"), "safe first\n");
    write(join(f.repo, "second.txt"), `++ ${NEEDLE}\n-- ${NEEDLE}\n`);
    git(f.repo, ["add", "first.txt", "second.txt"], f.env);
    const result = guard(f);
    expect(result.status).not.toBe(0);
    expect(printed(result)).toContain("second.txt:1 matches denylist entry #1");
    expect(printed(result)).toContain("second.txt:2 matches denylist entry #1");
    expect(printed(result)).not.toContain(NEEDLE);
  });
});
