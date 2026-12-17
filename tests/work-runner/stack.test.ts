import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { getPriority, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// scripts/work/run.sh (owner 2026-10-30, Ewa's laptop; #178): the local stack runs only while there is a task —
// started before a task, stopped as soon as the queue is empty and on exit; Codex runs under `nice`; a verifier task
// starts from `db:reset` + preflight and a refused preflight fails the task without running Codex. Driven in a
// throwaway repository with stand-ins for orbctl, npm, caffeinate and codex that log every call. Invented values only.

const RUNNER = resolve("scripts/work/run.sh");
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function sh(cwd: string, args: string[], env: NodeJS.ProcessEnv) {
  return execFileSync("git", args, { cwd, env, encoding: "utf8" });
}

function setup(tasks: { slug: string; role?: "verifier" }[], options: { preflightFails?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "finhub-work-runner-"));
  roots.push(root);
  const home = join(root, "home");
  const bin = join(root, "bin");
  const log = join(root, "calls.log");
  mkdirSync(join(home, ".config", "finhub"), { recursive: true });
  // The runner insists on exactly the throwaway denylist entry; built in two parts so this file never holds it.
  writeFileSync(join(home, ".config", "finhub", "redact.txt"), `${"NEVER_MATCHES"}_zzz\n`);
  mkdirSync(bin);
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub("orbctl", `echo "orbctl $*" >> "${log}"; if [ "$1" = status ]; then cat "${root}/orb-state" 2>/dev/null || echo Stopped; fi
[ "$1" = start ] && echo Running > "${root}/orb-state"; [ "$1" = stop ] && echo Stopped > "${root}/orb-state"; exit 0`);
  stub("npm", `echo "npm $*" >> "${log}"; exit 0`);
  stub("caffeinate", `shift; exec "$@"`);
  stub("codex", `echo "codex nice=$(ps -o nice= -p $$ | tr -d ' ')" >> "${log}"
while [ $# -gt 0 ]; do if [ "$1" = -o ]; then echo "invented report" > "$2"; fi; shift; done; cat > /dev/null; exit 0`);
  const env = {
    PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, GIT_AUTHOR_NAME: "x", GIT_AUTHOR_EMAIL: "x@x",
    GIT_COMMITTER_NAME: "x", GIT_COMMITTER_EMAIL: "x@x", FINHUB_WORK_WAIT_MINUTES: "0", TMPDIR: root,
  } as unknown as NodeJS.ProcessEnv;
  const remote = join(root, "finhub-work.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote], { env });
  const repo = join(root, "clone");
  execFileSync("git", ["init", "-q", "-b", "main", repo], { env });
  mkdirSync(join(repo, "scripts", "work"), { recursive: true });
  mkdirSync(join(repo, "scripts", "verify"), { recursive: true });
  mkdirSync(join(repo, ".claude", "agents"), { recursive: true });
  mkdirSync(join(repo, ".ai", "review"), { recursive: true });
  writeFileSync(join(repo, "scripts", "work", "run.sh"), readFileSync(RUNNER));
  writeFileSync(join(repo, "scripts", "verify", "preflight.sh"),
    `#!/bin/bash\necho "preflight" >> "${log}"\n${options.preflightFails ? "echo refused; exit 1" : "exit 0"}\n`);
  chmodSync(join(repo, "scripts", "verify", "preflight.sh"), 0o755);
  writeFileSync(join(repo, ".claude", "agents", "finhub-implementer.md"), "---\nname: x\n---\nImplementer contract.\n");
  writeFileSync(join(repo, ".ai", "review", "verifier-contract.md"), "Verifier contract.\n");
  sh(repo, ["add", "-A"], env);
  sh(repo, ["commit", "-qm", "base"], env);
  sh(repo, ["remote", "add", "origin", remote], env);
  sh(repo, ["push", "-q", "origin", "main"], env);
  for (const task of tasks) {
    sh(repo, ["checkout", "-qb", `q-${task.slug}`, "main"], env);
    mkdirSync(join(repo, ".ai", "work"), { recursive: true });
    writeFileSync(join(repo, ".ai", "work", `${task.slug}.md`), `${task.role ? `Role: ${task.role}\n` : ""}# Invented task\n`);
    sh(repo, ["add", "-A"], env);
    sh(repo, ["commit", "-qm", `queue ${task.slug}`], env);
    sh(repo, ["push", "-q", "origin", `HEAD:refs/heads/queue/${task.slug}`], env);
    sh(repo, ["checkout", "-q", "main"], env);
  }
  return { repo, env, log, remote, run: () => spawnSync("bash", ["scripts/work/run.sh"], { cwd: repo, env, encoding: "utf8" }) };
}

const calls = (log: string) => readFileSync(log, "utf8").trim().split("\n");

describe("work runner: the stack runs only while there is a task", () => {
  it("an empty queue never starts OrbStack or the database", () => {
    const f = setup([]);
    const out = f.run();
    expect(out.status).toBe(0);
    let logged = "";
    try { logged = readFileSync(f.log, "utf8"); } catch { /* nothing called */ }
    expect(logged).not.toMatch(/orbctl start|db:start/);
  });

  it("a task starts OrbStack and the database first, runs Codex under nice, then stops both when the queue is empty", () => {
    const f = setup([{ slug: "01-invented" }]);
    const out = f.run();
    expect(out.status, out.stderr).toBe(0);
    const log = calls(f.log);
    const at = (needle: string) => log.findIndex((line) => line.startsWith(needle));
    expect(at("orbctl start")).toBeGreaterThanOrEqual(0);
    expect(at("orbctl start")).toBeLessThan(at("npm run db:start"));
    expect(at("npm run db:start")).toBeLessThan(at("codex"));
    // `nice -n 10` adds 10 to the runner's own niceness (capped at 20); the runner may itself start lowered
    // (Devid's run started at 10, 2026-10-30).
    expect(log.find((line) => line.startsWith("codex"))).toBe(`codex nice=${Math.min(20, getPriority() + 10)}`);
    expect(at("npm run db:stop")).toBeGreaterThan(at("codex"));
    expect(at("orbctl stop")).toBeGreaterThan(at("npm run db:stop"));
    expect(log.filter((line) => line === "orbctl stop")).toHaveLength(1);
    expect(execFileSync("git", ["ls-remote", f.remote, "refs/heads/done/01-invented"], { env: f.env, encoding: "utf8" })).not.toBe("");
  });

  it("two tasks in a row share one start and one stop", () => {
    const f = setup([{ slug: "01-a" }, { slug: "02-b" }]);
    expect(f.run().status).toBe(0);
    const log = calls(f.log);
    expect(log.filter((line) => line === "npm run db:start")).toHaveLength(1);
    expect(log.filter((line) => line.startsWith("codex"))).toHaveLength(2);
    expect(log.filter((line) => line === "orbctl stop")).toHaveLength(1);
  });
});

describe("work runner #178: a verification starts like verify.sh", () => {
  it("a verifier task resets the database and runs the preflight before Codex", () => {
    const f = setup([{ slug: "01-verify", role: "verifier" }]);
    expect(f.run().status).toBe(0);
    const log = calls(f.log);
    const at = (needle: string) => log.findIndex((line) => line.startsWith(needle));
    expect(at("npm run db:reset")).toBeGreaterThanOrEqual(0);
    expect(at("npm run db:reset")).toBeLessThan(at("preflight"));
    expect(at("preflight")).toBeLessThan(at("codex"));
  });

  it("a refused preflight fails the task without running Codex, and the stack still stops", () => {
    const f = setup([{ slug: "01-verify", role: "verifier" }], { preflightFails: true });
    expect(f.run().status).toBe(0);
    const log = calls(f.log);
    expect(log.some((line) => line.startsWith("codex"))).toBe(false);
    expect(log).toContain("orbctl stop");
    const report = execFileSync("git", ["--git-dir", f.remote, "show", "done/01-verify:.ai/work/01-verify.report.md"],
      { env: f.env, encoding: "utf8" });
    expect(report).toContain("Codex exit status: 3");
  });

  it("an implementer task runs no preflight", () => {
    const f = setup([{ slug: "01-impl" }]);
    expect(f.run().status).toBe(0);
    expect(calls(f.log)).not.toContain("preflight");
  });
});
