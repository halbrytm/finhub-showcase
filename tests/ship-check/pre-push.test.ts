import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// #217 (owner 2026-10-30): the pre-push hook refuses a push to main of halbrytm/finhub unless `npm run ship-check`
// stamped that commit, or one whose difference from it is documentation only. Driven against a throwaway repository
// whose remotes are local bare repos named like the real ones. Invented content only.

const HOOK = resolve("scripts/git-hooks/pre-push");
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function setup() {
  const root = mkdtempSync(join(tmpdir(), "finhub-prepush-"));
  roots.push(root);
  const env = { ...process.env, GIT_AUTHOR_NAME: "x", GIT_AUTHOR_EMAIL: "x@x", GIT_COMMITTER_NAME: "x", GIT_COMMITTER_EMAIL: "x@x" };
  const git = (args: string[]) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
  const finhub = join(root, "halbrytm", "finhub.git");
  const work = join(root, "halbrytm", "finhub-work.git");
  mkdirSync(join(root, "halbrytm"));
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", finhub]);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", work]);
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(["config", "core.hooksPath", resolve("scripts/git-hooks")]);
  git(["remote", "add", "origin", finhub]);
  git(["remote", "add", "work", work]);
  const commit = (path: string, text: string) => {
    mkdirSync(join(repo, path, ".."), { recursive: true });
    writeFileSync(join(repo, path), text);
    git(["add", path]);
    // The repository's own pre-commit/commit-msg hooks are not under test here.
    git(["-c", "core.hooksPath=/dev/null", "commit", "-qm", `change ${path}`]);
    return git(["rev-parse", "HEAD"]);
  };
  const stamp = (sha: string) => {
    const dir = join(repo, ".git", "ship-check");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, sha), "invented stamp\n");
  };
  const push = (remote: string, refspec: string) =>
    spawnSync("git", ["push", "-q", remote, refspec], { cwd: repo, env, encoding: "utf8" });
  return { commit, stamp, push, git };
}

describe("#217 pre-push: main of halbrytm/finhub needs a ship-check stamp", () => {
  it("no stamp: the push to main is refused with the command to run", () => {
    const f = setup();
    const sha = f.commit("src/a.ts", "export const a = 1;\n");
    const out = f.push("origin", "HEAD:refs/heads/main");
    expect(out.status).not.toBe(0);
    expect(out.stderr).toContain(`npm run ship-check -- ${sha}`);
  });

  it("a stamp on that commit: the push goes through", () => {
    const f = setup();
    f.stamp(f.commit("src/a.ts", "export const a = 1;\n"));
    expect(f.push("origin", "HEAD:refs/heads/main").status).toBe(0);
  });

  it("documentation-only commits on top of a stamped one go through; a code change does not", () => {
    const f = setup();
    f.stamp(f.commit("src/a.ts", "export const a = 1;\n"));
    f.commit(".ai/specs/product-log.md", "entry\n");
    f.commit("docs/decisions/x.md", "why\n");
    f.commit("token-counter.md", "n\n");
    f.commit("AGENTS.md", "rules\n");
    f.commit("CLAUDE.md", "@AGENTS.md\n");
    f.commit(".claude/agents/finhub-auditor.md", "model: x\n");
    expect(f.push("origin", "HEAD:refs/heads/main").status).toBe(0);
    const code = f.commit("src/b.ts", "export const b = 2;\n");
    const out = f.push("origin", "HEAD:refs/heads/main");
    expect(out.status).not.toBe(0);
    expect(out.stderr).toContain(code);
  });

  it("Claude settings and a nested AGENTS.md are not documentation", () => {
    for (const path of [".claude/settings.json", "src/AGENTS.md"]) {
      const f = setup();
      f.stamp(f.commit("src/a.ts", "export const a = 1;\n"));
      f.commit(path, "{}\n");
      expect(f.push("origin", "HEAD:refs/heads/main").status, path).not.toBe(0);
    }
  });

  it("a prefix push needs its own stamp, not one on a later commit", () => {
    const f = setup();
    const first = f.commit("src/a.ts", "export const a = 1;\n");
    f.stamp(f.commit("src/b.ts", "export const b = 2;\n"));
    expect(f.push("origin", `${first}:refs/heads/main`).status).not.toBe(0);
  });

  it("other branches and the finhub-work remote are not gated", () => {
    const f = setup();
    f.commit("src/a.ts", "export const a = 1;\n");
    expect(f.push("origin", "HEAD:refs/heads/feature").status).toBe(0);
    expect(f.push("work", "HEAD:refs/heads/main").status).toBe(0);
  });
});
