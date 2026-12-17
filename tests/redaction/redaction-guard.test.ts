/**
 * RG1-RG10 — the redaction guard, tested from the brief rather than from its
 * implementation. Every denylist value and every file body here is invented.
 *
 * Tests that need git create their own repository below os.tmpdir(). They
 * never stage anything in the FinHub repository and remove every throwaway
 * repository in afterEach. FINHUB_REDACTION_GUARD_ROOT lets the verifier run
 * the same tests against deliberately-mutated copies outside this repository.
 */
import { execFileSync, spawnSync, type SpawnSyncReturns } from "node:child_process";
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
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

interface DenylistEntry {
  readonly index: number;
  readonly value: string;
}

interface AddedLine {
  readonly path: string;
  readonly lineNumber: number;
  readonly text: string;
}

interface DenylistMatch {
  readonly path: string;
  readonly lineNumber: number;
  readonly entryIndex: number;
}

interface BlockedPathMatch {
  readonly path: string;
  readonly pattern: string;
}

interface ScanModule {
  parseDenylist(raw: string): DenylistEntry[];
  parseAddedLines(diff: string): AddedLine[];
  findDenylistMatches(
    lines: readonly AddedLine[],
    entries: readonly DenylistEntry[],
  ): DenylistMatch[];
  findBlockedPaths(paths: readonly string[]): BlockedPathMatch[];
}

const REPOSITORY_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const IMPLEMENTATION_ROOT = process.env["FINHUB_REDACTION_GUARD_ROOT"] ?? REPOSITORY_ROOT;
const CLI = join(IMPLEMENTATION_ROOT, "scripts/redaction-guard/index.ts");
const HOOK = join(IMPLEMENTATION_ROOT, "scripts/git-hooks/pre-commit");
const PACKAGE_JSON = join(IMPLEMENTATION_ROOT, "package.json");
const SCAN = join(IMPLEMENTATION_ROOT, "scripts/redaction-guard/scan.ts");

const scan = (await import(pathToFileURL(SCAN).href)) as ScanModule;

const inventedNeedle = "INVENTED_PRIVATE_CANARY_7Q9";
const anotherNeedle = "invented.literal.needle";
const temporaryPaths: string[] = [];

function temporaryDirectory(label: string): string {
  const path = mkdtempSync(join(tmpdir(), `finhub-redaction-${label}-`));
  temporaryPaths.push(path);
  return path;
}

function run(
  executable: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv } & Record<string, unknown>,
): SpawnSyncReturns<string> {
  return spawnSync(executable, args, {
    ...options,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function git(repo: string, args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
}

function write(path: string, body: string | NodeJS.ArrayBufferView): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}

interface ThrowawayRepository {
  readonly path: string;
  readonly denylist: string;
}

function createRepository(options: { installHook?: boolean; gitignore?: string } = {}): ThrowawayRepository {
  const repo = temporaryDirectory("repo");
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.email", "verifier@example.invalid"]);
  git(repo, ["config", "user.name", "FinHub verifier"]);

  mkdirSync(join(repo, "scripts/redaction-guard"), { recursive: true });
  mkdirSync(join(repo, "scripts/git-hooks"), { recursive: true });
  copyFileSync(CLI, join(repo, "scripts/redaction-guard/index.ts"));
  copyFileSync(SCAN, join(repo, "scripts/redaction-guard/scan.ts"));
  copyFileSync(HOOK, join(repo, "scripts/git-hooks/pre-commit"));

  const sourcePackage = JSON.parse(readFileSync(PACKAGE_JSON, "utf8")) as {
    scripts?: { prepare?: string };
  };
  const prepare = sourcePackage.scripts?.prepare;
  if (!prepare) throw new Error("the source package has no prepare script");
  write(
    join(repo, "package.json"),
    `${JSON.stringify({ private: true, type: "module", scripts: { prepare } }, null, 2)}\n`,
  );
  write(join(repo, "README.md"), "invented throwaway repository\n");
  if (options.gitignore) write(join(repo, ".gitignore"), options.gitignore);

  git(repo, ["add", "."]);
  git(repo, ["commit", "-q", "--no-verify", "-m", "baseline"]);

  if (options.installHook) {
    const install = run("npm", ["install", "--package-lock=false"], { cwd: repo });
    expect({ status: install.status, stdout: install.stdout, stderr: install.stderr }).toEqual({
      status: 0,
      stdout: expect.any(String),
      stderr: expect.any(String),
    });
    expect(git(repo, ["config", "--local", "--get", "core.hooksPath"])).toBe(
      "scripts/git-hooks",
    );
  }

  const denylist = join(repo, "invented-denylist.txt");
  write(denylist, `${inventedNeedle}\n${anotherNeedle}\n`);
  return { path: repo, denylist };
}

function guard(repo: string, denylist: string): SpawnSyncReturns<string> {
  return run(process.execPath, [CLI], {
    cwd: repo,
    env: { ...process.env, FINHUB_REDACT_LIST: denylist },
  });
}

function combined(result: SpawnSyncReturns<string>): string {
  return `${result.stdout}${result.stderr}`;
}

afterEach(() => {
  while (temporaryPaths.length > 0) {
    const path = temporaryPaths.pop();
    if (path) rmSync(path, { recursive: true, force: true });
  }
});

describe("RG7 and RG10 — denylist parsing and literal substring matching", () => {
  it("ignores blanks and comments, trims entries, and accepts a final line without a newline", () => {
    expect(
      scan.parseDenylist(
        `\n  # ${inventedNeedle} is a comment\n  Alpha Token  \n\t# another comment\nBeta.Token`,
      ),
    ).toEqual([
      { index: 1, value: "Alpha Token" },
      { index: 2, value: "Beta.Token" },
    ]);
  });

  it("matches case-insensitive substrings in sentences and reports every matching entry and line", () => {
    const entries = scan.parseDenylist("GOLD-CANARY\nCANARY\nSECOND-NEEDLE");
    const lines: AddedLine[] = [
      { path: "notes.txt", lineNumber: 4, text: "Punctuation: pre-gold-canary-post!" },
      { path: "notes.txt", lineNumber: 9, text: "Here is second-needle, mid-sentence." },
    ];

    expect(scan.findDenylistMatches(lines, entries)).toEqual([
      { path: "notes.txt", lineNumber: 4, entryIndex: 1 },
      { path: "notes.txt", lineNumber: 4, entryIndex: 2 },
      { path: "notes.txt", lineNumber: 9, entryIndex: 3 },
    ]);
  });

  it("treats regex metacharacters literally rather than turning an entry into a regex", () => {
    const entries = scan.parseDenylist(anotherNeedle);

    expect(
      scan.findDenylistMatches(
        [{ path: "notes.txt", lineNumber: 1, text: "inventedXliteralXneedle" }],
        entries,
      ),
    ).toEqual([]);
    expect(
      scan.findDenylistMatches(
        [{ path: "notes.txt", lineNumber: 2, text: `around ${anotherNeedle}!` }],
        entries,
      ),
    ).toEqual([{ path: "notes.txt", lineNumber: 2, entryIndex: 1 }]);
  });
});

describe("RG4 — only added content lines are scanned", () => {
  it("allows a hunk that removes an entry and adds a redacted replacement", () => {
    const diff = [
      "diff --git a/notes.txt b/notes.txt",
      "--- a/notes.txt",
      "+++ b/notes.txt",
      "@@ -8 +8 @@",
      `-${inventedNeedle}`,
      "+[REDACTED]",
      "",
    ].join("\n");

    const added = scan.parseAddedLines(diff);
    expect(added).toEqual([{ path: "notes.txt", lineNumber: 8, text: "[REDACTED]" }]);
    expect(scan.findDenylistMatches(added, scan.parseDenylist(inventedNeedle))).toEqual([]);
  });

  it("blocks the same entry when it is an added content line", () => {
    const diff = [
      "diff --git a/notes.txt b/notes.txt",
      "--- a/notes.txt",
      "+++ b/notes.txt",
      "@@ -0,0 +1 @@",
      `+sentence containing ${inventedNeedle}.`,
      "",
    ].join("\n");

    const added = scan.parseAddedLines(diff);
    expect(scan.findDenylistMatches(added, scan.parseDenylist(inventedNeedle))).toEqual([
      { path: "notes.txt", lineNumber: 1, entryIndex: 1 },
    ]);
  });

  it("does not mistake diff headers or a filename containing an entry for content", () => {
    const path = `folder/${inventedNeedle}.txt`;
    const diff = [
      `diff --git a/${path} b/${path}`,
      `--- a/${path}`,
      `+++ b/${path}`,
      "@@ -0,0 +1 @@",
      "+entirely safe content",
      "",
    ].join("\n");

    const added = scan.parseAddedLines(diff);
    expect(added).toEqual([{ path, lineNumber: 1, text: "entirely safe content" }]);
    expect(scan.findDenylistMatches(added, scan.parseDenylist(inventedNeedle))).toEqual([]);
  });
});

describe("RG5 — restricted staged paths", () => {
  it("blocks the exact path families in every directory except tests, and not their lookalikes", () => {
    expect(
      scan.findBlockedPaths([
        "spike/eb/raw/x.json",
        "spike/eb/report.md",
        "docs/export.xlsx",
        "docs/export.csv",
        "docs/a/b.csv",
        "other/export.csv",
        "root.xlsx",
        "testsomething/x.csv",
        "spike/eb/rawish.json",
        "spike/eb/report.md.bak",
        "docs/notes.md",
        "tests/x.csv",
        "tests/fixtures/nested.xlsx",
      ]),
    ).toEqual([
      { path: "spike/eb/raw/x.json", pattern: "spike/eb/raw/" },
      { path: "spike/eb/report.md", pattern: "spike/eb/report.md" },
      { path: "docs/export.xlsx", pattern: "*.xlsx" },
      { path: "docs/export.csv", pattern: "*.csv" },
      { path: "docs/a/b.csv", pattern: "*.csv" },
      { path: "other/export.csv", pattern: "*.csv" },
      { path: "root.xlsx", pattern: "*.xlsx" },
      { path: "testsomething/x.csv", pattern: "*.csv" },
    ]);
  });

  it("blocks a gitignored restricted path staged with git add -f", () => {
    const repo = createRepository({ gitignore: "docs/*.csv\n" });
    write(join(repo.path, "docs/forced.csv"), "invented,content\n");
    git(repo.path, ["add", "-f", "docs/forced.csv"]);

    const result = guard(repo.path, repo.denylist);

    expect(result.status).not.toBe(0);
    expect(combined(result)).toContain("docs/forced.csv");
  });

  it("allows deletion of a forbidden path and a content-identical rename out of it", () => {
    const deleted = createRepository();
    write(join(deleted.path, "spike/eb/raw/old.json"), "invented cleanup\n");
    git(deleted.path, ["add", "-f", "spike/eb/raw/old.json"]);
    git(deleted.path, ["commit", "-q", "--no-verify", "-m", "old forbidden fixture"]);
    rmSync(join(deleted.path, "spike/eb/raw/old.json"));
    git(deleted.path, ["add", "-u"]);
    expect(guard(deleted.path, deleted.denylist).status).toBe(0);

    const renamed = createRepository();
    write(join(renamed.path, "spike/eb/report.md"), "invented cleanup\n");
    git(renamed.path, ["add", "-f", "spike/eb/report.md"]);
    git(renamed.path, ["commit", "-q", "--no-verify", "-m", "old forbidden fixture"]);
    mkdirSync(join(renamed.path, "archive"), { recursive: true });
    git(renamed.path, ["mv", "spike/eb/report.md", "archive/report.md"]);
    expect(guard(renamed.path, renamed.denylist).status).toBe(0);
  });
});

describe("RG1, RG2, RG9 and RG10 — installed hook behavior", () => {
  it("npm install activates the tracked hook, and a match prevents a commit without leaking it", () => {
    const repo = createRepository({ installHook: true });
    write(join(repo.path, "notes.txt"), `safe prefix ${inventedNeedle} safe suffix\n`);
    git(repo.path, ["add", "notes.txt"]);
    const before = git(repo.path, ["rev-parse", "HEAD"]);

    const commit = run("git", ["commit", "-m", "must be blocked"], {
      cwd: repo.path,
      env: { ...process.env, FINHUB_REDACT_LIST: repo.denylist },
    });

    expect(commit.status).not.toBe(0);
    expect(git(repo.path, ["rev-parse", "HEAD"])).toBe(before);
    expect(commit.stdout).not.toContain(inventedNeedle);
    expect(commit.stderr).not.toContain(inventedNeedle);
    expect(combined(commit)).toMatch(/notes\.txt:1/);
  });

  it("prints every offending line and entry in one run, but none of their values", () => {
    const repo = createRepository();
    write(
      join(repo.path, "many.txt"),
      [`prefix ${inventedNeedle}`, `both ${inventedNeedle} and ${anotherNeedle}`, "safe"].join("\n"),
    );
    git(repo.path, ["add", "many.txt"]);

    const result = guard(repo.path, repo.denylist);
    const output = combined(result);

    expect(result.status).not.toBe(0);
    expect(output).not.toContain(inventedNeedle);
    expect(output).not.toContain(anotherNeedle);
    expect(output).toContain("many.txt:1 matches denylist entry #1");
    expect(output).toContain("many.txt:2 matches denylist entry #1");
    expect(output).toContain("many.txt:2 matches denylist entry #2");
    expect(output.match(/matches denylist entry/g)).toHaveLength(3);
  });

  it("does not leak a matched value when the same value also appears in the filename", () => {
    const repo = createRepository();
    const path = join(repo.path, "folder", `${inventedNeedle}.txt`);
    write(path, `content contains ${inventedNeedle}\n`);
    git(repo.path, ["add", relative(repo.path, path)]);

    const result = guard(repo.path, repo.denylist);

    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain(inventedNeedle);
    expect(result.stderr).not.toContain(inventedNeedle);
  });

  it("masks denylist values in restricted paths, binary paths, and git error details", () => {
    const restricted = createRepository();
    const restrictedPath = `spike/eb/raw/${inventedNeedle}.json`;
    write(join(restricted.path, restrictedPath), "invented safe content\n");
    git(restricted.path, ["add", "-f", restrictedPath]);
    const restrictedResult = guard(restricted.path, restricted.denylist);
    expect(restrictedResult.status).not.toBe(0);
    expect(restrictedResult.stdout).not.toContain(inventedNeedle);
    expect(restrictedResult.stderr).not.toContain(inventedNeedle);
    expect(combined(restrictedResult)).toContain("spike/eb/raw/[redacted].json");

    const binary = createRepository();
    const binaryPath = `${inventedNeedle}.bin`;
    write(join(binary.path, binaryPath), Buffer.from([0, 1, 2, 3]));
    git(binary.path, ["add", binaryPath]);
    const binaryResult = guard(binary.path, binary.denylist);
    expect(binaryResult.status).not.toBe(0);
    expect(binaryResult.stdout).not.toContain(inventedNeedle);
    expect(binaryResult.stderr).not.toContain(inventedNeedle);
    expect(combined(binaryResult)).toContain("[redacted].bin");

    const brokenGit = createRepository();
    const bin = temporaryDirectory("git-stub");
    const fakeGit = join(bin, "git");
    write(fakeGit, `#!/usr/bin/env bash\nprintf '%s\\n' '${inventedNeedle}' >&2\nexit 1\n`);
    chmodSync(fakeGit, 0o755);
    const gitFailure = run(process.execPath, [CLI], {
      cwd: brokenGit.path,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env["PATH"] ?? ""}`,
        FINHUB_REDACT_LIST: brokenGit.denylist,
      },
    });
    expect(gitFailure.status).not.toBe(0);
    expect(gitFailure.stdout).not.toContain(inventedNeedle);
    expect(gitFailure.stderr).not.toContain(inventedNeedle);
    expect(combined(gitFailure)).toContain("[redacted]");
  });

  it("does not echo a value through the path of an unreadable denylist", () => {
    const repo = createRepository();
    const denylistPath = join(repo.path, `${inventedNeedle}.txt`);
    write(denylistPath, `${inventedNeedle}\n`);
    chmodSync(denylistPath, 0o000);

    const result = guard(repo.path, denylistPath);

    chmodSync(denylistPath, 0o600);
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain(inventedNeedle);
    expect(result.stderr).not.toContain(inventedNeedle);
    expect(combined(result)).toMatch(/could not read.*create it.*FINHUB_REDACT_LIST/is);
  });

  it("is tracked with executable mode 100755 in the implementation repository's index", () => {
    const relativeHook = relative(IMPLEMENTATION_ROOT, HOOK);
    const listed = git(IMPLEMENTATION_ROOT, ["ls-files", "-s", "--", relativeHook]);

    expect(listed).toMatch(/^100755 [0-9a-f]+ 0\tscripts\/git-hooks\/pre-commit$/);
  });
});

describe("RG3 — an unusable denylist fails closed and explains the repair", () => {
  it("fails when the override points at a missing file", () => {
    const repo = createRepository();
    const result = guard(repo.path, join(repo.path, "does-not-exist.txt"));

    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/could not read.*create it.*FINHUB_REDACT_LIST/is);
  });

  it("fails when the denylist exists but is unreadable", () => {
    const repo = createRepository();
    chmodSync(repo.denylist, 0o000);
    const result = guard(repo.path, repo.denylist);
    chmodSync(repo.denylist, 0o600);

    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/could not read.*create it.*FINHUB_REDACT_LIST/is);
  });

  it("fails when comments and blank lines leave no usable entries", () => {
    const repo = createRepository();
    write(repo.denylist, `\n  # ${inventedNeedle} is not an entry\n\t# comment only`);

    const result = guard(repo.path, repo.denylist);

    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/no usable entries.*add at least one entry/is);
  });
});

describe("RG6 — only the index is examined", () => {
  it("passes when the staged version is clean even if the working tree contains an entry", () => {
    const repo = createRepository();
    const path = join(repo.path, "notes.txt");
    write(path, "clean staged version\n");
    git(repo.path, ["add", "notes.txt"]);
    write(path, `dirty working version ${inventedNeedle}\n`);

    expect(guard(repo.path, repo.denylist).status).toBe(0);
  });

  it("blocks when the staged version contains an entry even if the working tree is clean", () => {
    const repo = createRepository();
    const path = join(repo.path, "notes.txt");
    write(path, `staged version ${inventedNeedle}\n`);
    git(repo.path, ["add", "notes.txt"]);
    write(path, "clean working version\n");

    const result = guard(repo.path, repo.denylist);
    expect(result.status).not.toBe(0);
    expect(combined(result)).not.toContain(inventedNeedle);
  });
});

describe("RG8 — denylist path", () => {
  it("defines the default as ~/.config/finhub/redact.txt without reading it", () => {
    const source = readFileSync(CLI, "utf8");

    expect(source).toMatch(
      /DEFAULT_DENYLIST_PATH\s*=\s*join\(homedir\(\),\s*["']\.config["'],\s*["']finhub["'],\s*["']redact\.txt["']\)/,
    );
  });

  it("uses FINHUB_REDACT_LIST instead of the default", () => {
    const repo = createRepository();
    write(join(repo.path, "notes.txt"), `line with ${inventedNeedle}\n`);
    git(repo.path, ["add", "notes.txt"]);

    expect(guard(repo.path, repo.denylist).status).not.toBe(0);
  });
});

describe("RG11 — staged binary content is refused except for deletion", () => {
  const expectedBinaryMessage = (path: string) =>
    `redaction guard: blocked — staged path "${path}" is binary; this guard cannot check binary content for real data.`;

  it("blocks an added binary with the exact blindness message", () => {
    const repo = createRepository();
    write(join(repo.path, "added.bin"), Buffer.from([0, 1, 2, 3]));
    git(repo.path, ["add", "added.bin"]);

    const result = guard(repo.path, repo.denylist);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).toBe(expectedBinaryMessage("added.bin"));
  });

  it("blocks a modified binary with the exact blindness message", () => {
    const repo = createRepository();
    write(join(repo.path, "modified.bin"), Buffer.from([0, 1, 2, 3]));
    git(repo.path, ["add", "modified.bin"]);
    git(repo.path, ["commit", "-q", "--no-verify", "-m", "binary baseline"]);
    write(join(repo.path, "modified.bin"), Buffer.from([0, 1, 2, 4]));
    git(repo.path, ["add", "modified.bin"]);

    const result = guard(repo.path, repo.denylist);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).toBe(expectedBinaryMessage("modified.bin"));
  });

  it("allows a staged deletion of a binary", () => {
    const repo = createRepository();
    write(join(repo.path, "deleted.bin"), Buffer.from([0, 1, 2, 3]));
    git(repo.path, ["add", "deleted.bin"]);
    git(repo.path, ["commit", "-q", "--no-verify", "-m", "binary baseline"]);
    rmSync(join(repo.path, "deleted.bin"));
    git(repo.path, ["add", "-u"]);

    expect(guard(repo.path, repo.denylist).status).toBe(0);
  });

  it("blocks a content-identical staged rename of a binary", () => {
    const repo = createRepository();
    write(join(repo.path, "old.bin"), Buffer.from([0, 1, 2, 3]));
    git(repo.path, ["add", "old.bin"]);
    git(repo.path, ["commit", "-q", "--no-verify", "-m", "binary baseline"]);
    mkdirSync(join(repo.path, "renamed"), { recursive: true });
    git(repo.path, ["mv", "old.bin", "renamed/new.bin"]);

    const result = guard(repo.path, repo.denylist);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).toBe(expectedBinaryMessage("renamed/new.bin"));
  });
});

describe("adversarial size boundary", () => {
  it("does not truncate a staged text diff before a match near the end", () => {
    const repo = createRepository();
    const safePrefix = "invented safe line\n".repeat(80_000);
    write(join(repo.path, "large.txt"), `${safePrefix}${inventedNeedle}\n`);
    git(repo.path, ["add", "large.txt"]);

    const result = guard(repo.path, repo.denylist);
    expect(result.status).not.toBe(0);
    expect(combined(result)).not.toContain(inventedNeedle);
    expect(combined(result)).toContain("large.txt:80001");
  });

  it("allows an empty staged change when the denylist is usable", () => {
    const repo = createRepository();
    expect(guard(repo.path, repo.denylist).status).toBe(0);
  });
});
