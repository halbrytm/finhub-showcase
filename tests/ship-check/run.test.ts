import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// 2026-11-20 (owner: „Zrób tę poprawkę”): ship-check stamps the commit it started on, but the suite reads the files
// on disk, so a change made while it runs would be tested in part and stamped as that commit. The stamp is withheld
// when the tree outside .ai/ or HEAD moved during the run. Driven against a throwaway repository; `node`, `npm` and
// `npx` are stand-ins on PATH that succeed and, at one chosen command, run one shell action in the repository — the
// "change made while it runs". Invented content only.

const RUN = process.env.FINHUB_TEST_SHIP_CHECK_SOURCE ?? resolve("scripts/ship-check/run.sh");
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function setup() {
  const root = mkdtempSync(join(tmpdir(), "finhub-shipcheck-"));
  roots.push(root);
  const env = { ...process.env, GIT_AUTHOR_NAME: "x", GIT_AUTHOR_EMAIL: "x@x", GIT_COMMITTER_NAME: "x", GIT_COMMITTER_EMAIL: "x@x" };
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const git = (args: string[]) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
  git(["add", "."]);
  git(["-c", "core.hooksPath=/dev/null", "commit", "-qm", "invented"]);
  const sha = git(["rev-parse", "HEAD"]);

  const bin = join(root, "bin");
  mkdirSync(bin);
  for (const name of ["node", "npm", "npx"]) {
    const path = join(bin, name);
    writeFileSync(path, `#!/usr/bin/env bash\nif [ "${name} $*" = "$STUB_AT" ]; then eval "$STUB_DO"; fi\nexit 0\n`);
    chmodSync(path, 0o755);
  }
  /** Runs ship-check; at the command `at` (e.g. "npm test") the shell action `act` runs in the repository first. */
  const run = (at = "", act = "") =>
    spawnSync("bash", [RUN], {
      cwd: repo,
      env: { ...env, PATH: `${bin}:${process.env.PATH}`, STUB_AT: at, STUB_DO: act },
      encoding: "utf8",
    });
  const stamped = () => existsSync(join(repo, ".git", "ship-check", sha));
  return { repo, git, run, stamped };
}

describe("ship-check withholds the stamp when the tree moves during the run", () => {
  it("an unchanged tree is stamped", () => {
    const f = setup();
    const out = f.run();
    expect(out.status, out.stderr).toBe(0);
    expect(out.stdout).toContain("może iść na main");
    expect(f.stamped()).toBe(true);
  });

  it("a tracked file edited during the unit tests: no stamp, and the stage is named", () => {
    const f = setup();
    const out = f.run("npm test", "echo 'export const a = 2;' > src/a.ts");
    expect(out.status).not.toBe(0);
    expect(out.stderr).toContain("drzewo zmieniło się w trakcie przebiegu (po etapie: testy jednostkowe)");
    expect(out.stderr).toContain("src/a.ts");
    expect(f.stamped()).toBe(false);
  });

  it("a new untracked file during the e2e run: no stamp", () => {
    const f = setup();
    const out = f.run("npx playwright test", "echo 'export const b = 1;' > src/b.ts");
    expect(out.status).not.toBe(0);
    expect(out.stderr).toContain("po etapie: całe e2e");
    expect(f.stamped()).toBe(false);
  });

  it("a change during the last stage is caught before the stamp", () => {
    const f = setup();
    const out = f.run("npx playwright test --config tests/e2e/standard-demo.playwright.config.ts", "rm src/a.ts");
    expect(out.status).not.toBe(0);
    expect(out.stderr).toContain("po etapie: strony pokazowe standardu");
    expect(f.stamped()).toBe(false);
  });

  // Owner, 2026-12-14: the analytics config is part of ship-check.
  const USAGE = "npx playwright test --config tests/e2e/usage.playwright.config.ts";

  it("a failing analytics run: no stamp", () => {
    const f = setup();
    const out = f.run(USAGE, "exit 1");
    expect(out.status).not.toBe(0);
    expect(out.stdout).toContain("testy analityki");
    expect(out.stdout).not.toContain("może iść na main");
    expect(f.stamped()).toBe(false);
  });

  it("a change during the analytics run: no stamp, and the stage is named", () => {
    const f = setup();
    const out = f.run(USAGE, "rm src/a.ts");
    expect(out.status).not.toBe(0);
    expect(out.stderr).toContain("po etapie: testy analityki");
    expect(f.stamped()).toBe(false);
  });

  for (const [kind, action] of [
    ["untracked", "echo invented > src/new.ts"],
    ["staged", "echo invented > src/a.ts && git add src/a.ts"],
    ["committed", "echo invented > src/a.ts && git add src/a.ts && git -c core.hooksPath=/dev/null commit -qm moved"],
  ]) {
    it(`V5: ${kind} code movement during analytics withholds the stamp`, () => {
      const f = setup();
      const out = f.run(USAGE, action);
      expect(out.status).not.toBe(0);
      expect(out.stderr).toContain("po etapie: testy analityki");
      expect(f.stamped()).toBe(false);
    });
  }

  it("V5: a failed database reset immediately before analytics prevents analytics and the stamp", () => {
    const f = setup();
    const count = join(f.repo, "..", "reset-count");
    const out = f.run("npm run db:reset", `n=$(cat '${count}' 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > '${count}'; if [ "$n" = 4 ]; then exit 1; fi`);
    expect(out.status).not.toBe(0);
    expect(readFileSync(count, "utf8").trim()).toBe("4");
    expect(f.stamped()).toBe(false);
  });

  it("the database is reset between the previous run and the analytics run", () => {
    const f = setup();
    const trace = join(f.repo, "..", "trace.log");
    for (const name of ["npm", "npx"]) {
      writeFileSync(join(f.repo, "..", "bin", name), `#!/usr/bin/env bash\necho "${name} $*" >> "${trace}"\n`);
    }
    expect(f.run().status).toBe(0);
    const commands = readFileSync(trace, "utf8").trim().split("\n");
    const at = commands.indexOf(USAGE);
    expect(at).toBeGreaterThan(0);
    expect(commands[at - 1]).toBe("npm run db:reset");
  });

  it("a commit of code made during the run (tree clean, HEAD moved): no stamp", () => {
    const f = setup();
    const out = f.run("npm test", "echo x > src/c.ts && git add src/c.ts && git -c core.hooksPath=/dev/null commit -qm moved");
    expect(out.status).not.toBe(0);
    expect(f.stamped()).toBe(false);
  });

  it("a commit touching only .ai/ during the run (/pm-cpo's notes) still gets the stamp", () => {
    const f = setup();
    const out = f.run("npm test", "mkdir -p .ai && echo note > .ai/handoff.md && git add .ai && git -c core.hooksPath=/dev/null commit -qm note");
    expect(out.status, out.stderr).toBe(0);
    expect(f.stamped()).toBe(true);
  });

  it("a change under .ai/ during the run is allowed, as at the start", () => {
    const f = setup();
    const out = f.run("npm test", "mkdir -p .ai && echo note > .ai/handoff.md");
    expect(out.status, out.stderr).toBe(0);
    expect(f.stamped()).toBe(true);
  });
});
