/**
 * #179 R1–R4, derived from the acceptance criteria. All content is invented.
 * Git and hooks run only in disposable repos, with disposable denylists.
 * FINHUB_REDACTION_GUARD_ROOT supports mutation runs against external copies.
 * queue.sh is copied unchanged; a git shim refuses to perform network operations.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const source = process.env["FINHUB_REDACTION_GUARD_ROOT"] ??
  fileURLToPath(new URL("../../", import.meta.url));
const realGit = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const { parseBinaryNumstat } = await import(
  pathToFileURL(join(source, "scripts/redaction-guard/scan.ts")).href
) as { parseBinaryNumstat(raw: string): string[] };
const needle = "INVENTED_179_CANARY_Q7";
const secondNeedle = "INVENTED_179_OTHER_Q8";
const temporaryRoots: string[] = [];
const binaryMessage = (path: string) =>
  `redaction guard: blocked — staged path "${path}" is binary; this guard cannot check binary content for real data.\n`;

function write(path: string, body: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}

function createRepo() {
  const root = mkdtempSync(join(tmpdir(), "finhub-guard-179-"));
  temporaryRoots.push(root);
  const repo = join(root, "repo");
  mkdirSync(repo);
  const denylist = join(root, "invented-denylist.txt");
  write(denylist, `# invented fixture\n\n${needle}\n${secondNeedle}\n`);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    FINHUB_REDACT_LIST: denylist,
  };
  const git = (...args: string[]) => execFileSync(realGit, args, {
    cwd: repo, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Invented verifier");
  git("config", "user.email", "verifier@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", "scripts/git-hooks");
  for (const path of [
    "scripts/redaction-guard/index.ts", "scripts/redaction-guard/scan.ts",
    "scripts/git-hooks/commit-msg", "scripts/work/queue.sh",
  ]) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    copyFileSync(join(source, path), join(repo, path));
  }
  write(join(repo, "package.json"), '{"type":"module"}\n');
  write(join(repo, "baseline.txt"), "invented baseline\n");
  git("add", ".");
  git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "invented baseline");
  const guard = (...args: string[]) => spawnSync(process.execPath, [
    join(repo, "scripts/redaction-guard/index.ts"), ...args,
  ], { cwd: repo, env, encoding: "utf8", timeout: 15_000 });
  const baseline = () => {
    git("add", ".");
    git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "invented fixture baseline");
  };
  return { root, repo, env, git, guard, baseline };
}

afterEach(() => {
  for (const path of temporaryRoots.splice(0)) rmSync(path, { recursive: true, force: true });
});

const oddNames = [
  ["quote", 'a"b.bin'],
  ["backslash", "a\\b.bin"],
  ["tab", "a\tb.bin"],
  ["newline", "a\nb.bin"],
  ["control byte", "a\x01b.bin"],
  ["non-ASCII", "zażółć-東京.bin"],
  ["leading space", " a.bin"],
  ["trailing space", "a.bin "],
  ["literal rename syntax", "a{old => new}.bin"],
] as const;

describe.each(["true", "false"])("R1 — core.quotePath=%s", (quotePath) => {
  it.each(oddNames)("blocks an added binary with %s in its name", (_label, path) => {
    const ctx = createRepo();
    ctx.git("config", "core.quotePath", quotePath);
    write(join(ctx.repo, path), Buffer.from([0, 1, 2, 3]));
    ctx.git("add", "--", path);
    const result = ctx.guard();
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(binaryMessage(path));
  });

  it.each(oddNames)("allows a text file with %s in its name", (_label, path) => {
    const ctx = createRepo();
    ctx.git("config", "core.quotePath", quotePath);
    write(join(ctx.repo, path), "invented plain text\n");
    ctx.git("add", "--", path);
    const result = ctx.guard();
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).toBe("");
  });

  it("blocks a modified binary with a tab in its name", () => {
    const ctx = createRepo();
    ctx.git("config", "core.quotePath", quotePath);
    const path = "modified\tfixture.bin";
    write(join(ctx.repo, path), Buffer.from([0, 1, 2, 3]));
    ctx.baseline();
    write(join(ctx.repo, path), Buffer.from([0, 1, 2, 4]));
    ctx.git("add", "--", path);
    const result = ctx.guard();
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(binaryMessage(path));
  });
});

describe("R1 — rename, copy, deletion, and record alignment", () => {
  it.each([
    ['old"name.bin', "new.bin"],
    ["old.bin", "new\tname.bin"],
    ["old\nname.bin", "new\\name.bin"],
  ])("reports rename %j → %j only under its new path", (oldPath, newPath) => {
    const ctx = createRepo();
    write(join(ctx.repo, oldPath), Buffer.from([0, 11, 12, 13]));
    ctx.baseline();
    ctx.git("mv", "--", oldPath, newPath);
    expect(ctx.git("diff", "--cached", "--name-status", "-z"))
      .toBe(`R100\0${oldPath}\0${newPath}\0`);
    const result = ctx.guard();
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(binaryMessage(newPath));
  });

  it("allows pure deletion even for a name with a newline and tab", () => {
    const ctx = createRepo();
    const path = "delete\nme\t.bin";
    write(join(ctx.repo, path), Buffer.from([0, 1, 2, 3]));
    ctx.baseline();
    ctx.git("rm", "--", path);
    const result = ctx.guard();
    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).toBe("");
  });

  it("blocks copied binary at its destination when git reports a copy", () => {
    const ctx = createRepo();
    ctx.git("config", "diff.renames", "copies");
    const oldPath = 'copy"source.bin';
    const newPath = "copy\tdestination.bin";
    const original = Buffer.concat([Buffer.from([0]), Buffer.alloc(2000, 41)]);
    write(join(ctx.repo, oldPath), original);
    ctx.baseline();
    write(join(ctx.repo, newPath), original);
    write(join(ctx.repo, oldPath), Buffer.from([0, 55, 56, 57]));
    ctx.git("add", "--", oldPath, newPath);
    expect(ctx.git("diff", "--cached", "--name-status", "-z"))
      .toContain(`C100\0${oldPath}\0${newPath}\0`);
    const result = ctx.guard();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(binaryMessage(newPath));
  });

  it("mixed rename/add/delete/text records stay aligned and only surviving binaries are blocked", () => {
    const ctx = createRepo();
    const oldPath = 'old"fixture.bin';
    const newPath = "renamed\tfixture.bin";
    const deleted = "deleted\nfixture.bin";
    write(join(ctx.repo, oldPath), Buffer.from([0, 10, 20, 30]));
    write(join(ctx.repo, deleted), Buffer.from([0, 99, 98, 97]));
    write(join(ctx.repo, "text-old.txt"), "invented safe text\n");
    ctx.baseline();
    ctx.git("mv", "--", oldPath, newPath);
    ctx.git("mv", "--", "text-old.txt", "text-new.txt");
    ctx.git("rm", "--", deleted);
    write(join(ctx.repo, "added.bin "), Buffer.from([0, 66, 67, 68]));
    write(join(ctx.repo, "text\tadded.txt"), "invented other text\n");
    ctx.git("add", ".");
    const result = ctx.guard();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.split("\n").filter(Boolean).sort()).toEqual(
      [binaryMessage(newPath).trimEnd(), binaryMessage("added.bin ").trimEnd()].sort(),
    );
  });

  it("parses raw NUL records, including tab paths, rename/copy destinations and a trailing empty record", () => {
    // Both rename and copy use the same -z record shape. A text rename must
    // consume both path fields even when those names look like binary stats.
    const raw = "1\t1\t\0-\t-\tdecoy.bin\0text\tnew.txt\0" +
      "-\t-\t\0old\".bin\0 new\t.bin \0" +
      "-\t-\tadded\n.bin\0" +
      "-\t-\t\0source.bin\0copy\\.bin\0" +
      "3\t2\tsafe.txt\0\0";
    expect(parseBinaryNumstat(raw)).toEqual([" new\t.bin ", "added\n.bin", "copy\\.bin"]);
    expect(parseBinaryNumstat("")).toEqual([]);
    expect(parseBinaryNumstat("\0")).toEqual([]);
  });
});

describe("R2 — commit message # lines are content, not skipped comments", () => {
  it.each(["\n", "\r\n"])("blocks every matching # line with %j endings without leaking values", (eol) => {
    const ctx = createRepo();
    const message = join(ctx.root, "message.txt");
    write(message, ["invented title", "", `# ${needle.toLowerCase()} ${secondNeedle}`, "# safe", `#${needle}`].join(eol));
    const result = ctx.guard("commit-msg", message);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe([
      "redaction guard: blocked — commit message:3 matches denylist entry #1",
      "redaction guard: blocked — commit message:3 matches denylist entry #2",
      "redaction guard: blocked — commit message:5 matches denylist entry #1", "",
    ].join("\n"));
    expect((result.stdout + result.stderr).toLowerCase()).not.toContain(needle.toLowerCase());
    expect(result.stderr).not.toContain(secondNeedle);
  });

  it.each(["-m", "-F"])("the installed commit-msg hook rejects git commit %s and preserves HEAD/index", (mode) => {
    const ctx = createRepo();
    const before = ctx.git("rev-parse", "HEAD");
    write(join(ctx.repo, "safe.txt"), "invented staged content\n");
    ctx.git("add", "safe.txt");
    const text = `invented title\n\n# ${needle}\n`;
    const message = join(ctx.root, "message.txt");
    write(message, text);
    const result = spawnSync(realGit, ["commit", mode, mode === "-m" ? text : message], {
      cwd: ctx.repo, env: ctx.env, encoding: "utf8", timeout: 15_000,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("redaction guard: blocked — commit message:3 matches denylist entry #1\n");
    expect(ctx.git("rev-parse", "HEAD")).toBe(before);
    expect(ctx.git("diff", "--cached", "--name-only", "-z")).toBe("safe.txt\0");
  });

  it("still allows an empty message scan and safe # lines", () => {
    const ctx = createRepo();
    const message = join(ctx.root, "message.txt");
    for (const body of ["", "invented title\r\n# invented safe comment\r\n"]) {
      write(message, body);
      const result = ctx.guard("commit-msg", message);
      expect(result.status).toBe(0);
      expect(result.stdout + result.stderr).toBe("");
    }
  });
});

describe("R3 — queue commits only the brief", () => {
  it.each(["new", "modified", "unchanged"])("leaves unrelated staged additions/modifications alone with a %s brief", (state) => {
    const ctx = createRepo();
    const brief = ".ai/work/invented-179.md";
    const oldBrief = "invented original brief\n";
    const newBrief = state === "unchanged" ? oldBrief : "invented updated brief\n";
    write(join(ctx.repo, "unrelated.txt"), "invented original sibling\n");
    if (state !== "new") write(join(ctx.repo, brief), oldBrief);
    ctx.baseline();
    const before = ctx.git("rev-parse", "HEAD");
    write(join(ctx.repo, brief), newBrief);
    write(join(ctx.repo, "unrelated.txt"), "invented staged sibling\n");
    write(join(ctx.repo, "added sibling.txt"), "invented staged addition\n");
    ctx.git("add", "--", "unrelated.txt", "added sibling.txt");
    const stagedSibling = ctx.git("diff", "--cached", "--binary");
    // A local-only URL satisfying the script's remote-name check. Both push
    // and ls-remote are stubbed, so no remote is contacted, not even locally.
    ctx.git("remote", "add", "work", join(ctx.root, "owner/finhub-work.git"));
    const bin = join(ctx.root, "bin");
    const log = join(ctx.root, "push.txt");
    write(join(bin, "git"), `#!/bin/bash
if [ "$1" = push ]; then printf '%s\\n' "$@" > "$FINHUB_179_PUSH_LOG"; exit 0; fi
if [ "$1" = ls-remote ]; then exit 2; fi
exec "$FINHUB_179_REAL_GIT" "$@"
`);
    chmodSync(join(bin, "git"), 0o755);
    const result = spawnSync("bash", [join(ctx.repo, "scripts/work/queue.sh"), "invented-179"], {
      cwd: ctx.repo,
      env: { ...ctx.env, PATH: `${bin}:${process.env["PATH"] ?? ""}`,
        FINHUB_179_REAL_GIT: realGit, FINHUB_179_PUSH_LOG: log },
      encoding: "utf8", timeout: 15_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(ctx.git("diff", "--cached", "--binary")).toBe(stagedSibling);
    expect(ctx.git("show", "HEAD:unrelated.txt")).toBe("invented original sibling\n");
    expect(ctx.git("ls-tree", "--name-only", "HEAD", "--", "added sibling.txt")).toBe("");
    expect(ctx.git("show", `HEAD:${brief}`)).toBe(newBrief);
    if (state === "unchanged") {
      expect(ctx.git("rev-parse", "HEAD")).toBe(before);
    } else {
      expect(ctx.git("diff-tree", "--no-commit-id", "--name-only", "-r", "-z", "HEAD")).toBe(`${brief}\0`);
      expect(ctx.git("rev-parse", "HEAD^")).toBe(before);
    }
    expect(ctx.git("rev-parse", "queue/invented-179")).toBe(ctx.git("rev-parse", "HEAD"));
    expect(readFileSync(log, "utf8")).toBe("push\n-q\nwork\nmain\nqueue/invented-179\n");
  });
});
