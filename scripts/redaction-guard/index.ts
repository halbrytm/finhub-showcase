#!/usr/bin/env node
/**
 * Redaction guard — CLI.
 *
 * Wired as the repository's pre-commit hook: `scripts/git-hooks/pre-commit`
 * calls this file directly, and `git` runs that hook because the `prepare`
 * script in package.json points `core.hooksPath` at `scripts/git-hooks`
 * (installed on every `npm install`).
 *
 * I/O only — reads the denylist from disk, asks `git` what is staged, hands
 * the raw text to the pure functions in `scan.ts`, and turns the result
 * into an exit code and a message. No decision about what counts as a
 * match is made here; see scan.ts's own header for why the pure logic
 * lives beside this CLI rather than in supabase/functions/_shared/.
 *
 * Two things follow from RG2 that are easy to miss:
 *
 *   - `runGit` pipes the child's stderr (`stdio: [..., "pipe", "pipe"]`)
 *     instead of leaving it to inherit the parent's. Node's synchronous
 *     `execFileSync` otherwise streams a failing child's stderr straight to
 *     this process's own stderr *before* any of this file's code runs —
 *     unmasked, regardless of how careful `emit()` is. Piping captures it
 *     into the thrown error instead, so it reaches `emit()` like every
 *     other message.
 *   - Neither `FINHUB_REDACT_LIST`'s value nor the resolved denylist path is
 *     ever printed directly. When the denylist has not loaded yet there is
 *     nothing loaded to mask *with*, so a masking pass would be a no-op —
 *     and an override path is caller-supplied text, exactly the kind of
 *     thing this guard exists to keep off the screen. Messages instead name
 *     the *source* ("the path in FINHUB_REDACT_LIST", or the literal
 *     default constant, which is not secret).
 *
 * A third mode, `range <from> <to>`, scans commits already in a repository's history for the
 * nightly job (`nightly.ts`); it is documented at `runRange` below.
 *
 * Every other string this file prints goes through `emit()`, which masks
 * every loaded denylist value first — a path can itself carry a denylisted
 * value, not only an added line's content, so this is not limited to the
 * obvious call sites.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import {
  findBlockedPaths,
  findDenylistMatches,
  maskDenylistValues,
  parseAddedLines,
  parseBinaryNumstat,
  parseDenylist,
  type DenylistEntry,
} from "./scan.ts";

const DEFAULT_DENYLIST_PATH = join(homedir(), ".config", "finhub", "redact.txt");
// Human-readable form of the constant above, used only in messages — never
// derived from `homedir()` at runtime, so a message naming "the default
// path" never incidentally states the local account's username either.
const DEFAULT_DENYLIST_DISPLAY_PATH = "~/.config/finhub/redact.txt";

class GuardFailure extends Error {}

function fail(message: string): never {
  throw new GuardFailure(message);
}

// Empty until the denylist has loaded successfully — nothing to mask
// against yet, and the two RG3 messages that can fire before this point are
// built without any caller-supplied text (see the module comment above).
// Non-empty for everything printed afterwards: a match's path, a blocked
// path and the pattern it matched, a binary-path refusal, or a `git`
// failure's captured stderr.
let loadedDenylist: readonly DenylistEntry[] = [];

/**
 * The one place this CLI prints — see the module comment. stderr by default; `range` mode
 * (which a job parses) prints its findings and its summary line on stdout.
 */
function emit(message: string, stream: "stderr" | "stdout" = "stderr"): void {
  const masked = maskDenylistValues(message, loadedDenylist);
  if (stream === "stdout") console.log(masked);
  else console.error(masked);
}

interface DenylistSource {
  readonly path: string;
  readonly isOverride: boolean;
}

function resolveDenylistSource(): DenylistSource {
  const override = process.env["FINHUB_REDACT_LIST"];
  if (override && override.length > 0) {
    return { path: override, isOverride: true };
  }
  return { path: DEFAULT_DENYLIST_PATH, isOverride: false };
}

/** Names where the denylist came from, never the override's own value. */
function describeDenylistSource(source: DenylistSource): string {
  return source.isOverride
    ? "the path in FINHUB_REDACT_LIST"
    : `the default path (${DEFAULT_DENYLIST_DISPLAY_PATH})`;
}

function readDenylistFile(source: DenylistSource): string {
  try {
    return readFileSync(source.path, "utf8");
  } catch {
    return fail(
      `redaction guard: could not read the denylist at ${describeDenylistSource(source)}.\n` +
        'Create it (one entry per line, blank lines and lines starting with "#" are ' +
        "ignored), or point FINHUB_REDACT_LIST at a file that exists.",
    );
  }
}

/** Pulls the child's captured stderr out of an `execFileSync` failure, if
 * any was captured — the detail `runGit` folds into its own message. */
function capturedStderr(error: unknown): string | null {
  if (error && typeof error === "object" && "stderr" in error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    if (typeof stderr === "string" && stderr.trim().length > 0) return stderr.trim();
    if (Buffer.isBuffer(stderr) && stderr.length > 0) return stderr.toString("utf8").trim();
  }
  return null;
}

function runGit(
  args: string[],
  extraGlobalArgs: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env,
): string {
  try {
    // core.quotePath=false: git otherwise octal-escapes non-ASCII bytes in every path it
    // prints (e.g. "Historia_wrzesie\305\204.csv"), and the path rules would miss them.
    return execFileSync("git", [...extraGlobalArgs, "-c", "core.quotePath=false", ...args], {
      encoding: "utf8",
      env,
      maxBuffer: 1024 * 1024 * 200,
      // Piped, not inherited: see the module comment. Stdin is ignored —
      // this CLI never needs to feed git anything on it.
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const detail = capturedStderr(error) ?? (error instanceof Error ? error.message : String(error));
    return fail(`redaction guard: \`git ${args.join(" ")}\` failed: ${detail}`);
  }
}

/**
 * Staged paths that are gaining or keeping content — added, copied,
 * modified or renamed. Excludes pure deletions: see scan.ts's
 * `findBlockedPaths` doc comment for why a commit that removes a
 * mistakenly-tracked file must be able to proceed. Reused as the deletion
 * exemption for the RG11 binary check below, for the same reason.
 */
function stagedContentPaths(): string[] {
  // -z: NUL-separated and never quoted, whatever bytes the path holds.
  const output = runGit(["diff", "--cached", "--no-color", "--name-only", "-z", "--diff-filter=ACMR"]);
  return output.split("\0").filter((path) => path.length > 0);
}

/**
 * Every staged path git itself reports as binary (RG11), excluding a pure
 * deletion of one — intersected against `contentPaths`, which already
 * carries that exemption. `parseBinaryNumstat` (reading the `-z` form) already
 * resolves a rename to its new path, so a content-identical rename lines up with `contentPaths`
 * without any special-casing here.
 */
function stagedBinaryPaths(contentPaths: readonly string[]): string[] {
  // -z: same reason as `stagedContentPaths` — without it git quotes an unusual name in
  // --numstat output and it never matches the unquoted path list.
  const numstat = runGit(["diff", "--cached", "--no-color", "--numstat", "-z"]);
  const contentPathSet = new Set(contentPaths);
  return parseBinaryNumstat(numstat).filter((path) => contentPathSet.has(path));
}

function loadDenylist(): readonly DenylistEntry[] {
  const source = resolveDenylistSource();
  const denylist = parseDenylist(readDenylistFile(source));
  if (denylist.length === 0) {
    fail(
      `redaction guard: the denylist at ${describeDenylistSource(source)} has no usable entries ` +
        '(blank lines and lines starting with "#" do not count). Add at least one entry.',
    );
  }
  loadedDenylist = denylist;
  return denylist;
}

/**
 * `commit-msg` mode: the same denylist check over the message file git hands the hook.
 * Every line is scanned, `#` lines included: with `git commit -m`/`-F` git keeps them (cleanup
 * mode `whitespace`), so skipping them would let a denylisted value through. A match inside
 * git's own comment template is an acceptable false positive. Prints only where a match is,
 * never what matched.
 */
function checkCommitMessage(messagePath: string): void {
  const denylist = loadDenylist();
  let text: string;
  try {
    text = readFileSync(messagePath, "utf8");
  } catch {
    return fail("redaction guard: could not read the commit message file passed to the hook.");
  }
  const lines = text
    .split(/\r?\n/)
    .map((line, i) => ({ path: "commit message", lineNumber: i + 1, text: line }));
  const matches = findDenylistMatches(lines, denylist);
  if (matches.length === 0) return;
  for (const match of matches) {
    emit(
      `redaction guard: blocked — ${match.path}:${match.lineNumber} matches denylist entry #${match.entryIndex}`,
    );
  }
  process.exitCode = 1;
}

function main(): void {
  const denylist = loadDenylist();

  const diffText = runGit(["diff", "--cached", "--no-color", "--unified=0"]);
  const addedLines = parseAddedLines(diffText);
  const denylistMatches = findDenylistMatches(addedLines, denylist);

  const contentPaths = stagedContentPaths();
  const blockedPaths = findBlockedPaths(contentPaths);
  const binaryPaths = stagedBinaryPaths(contentPaths);

  if (denylistMatches.length === 0 && blockedPaths.length === 0 && binaryPaths.length === 0) {
    return; // clean — let the commit proceed
  }

  for (const match of denylistMatches) {
    emit(
      `redaction guard: blocked — ${match.path}:${match.lineNumber} matches denylist entry #${match.entryIndex}`,
    );
  }
  for (const match of blockedPaths) {
    emit(
      `redaction guard: blocked — staged path "${match.path}" matches restricted pattern "${match.pattern}"`,
    );
  }
  for (const path of binaryPaths) {
    emit(
      `redaction guard: blocked — staged path "${path}" is binary; this guard cannot check binary ` +
        "content for real data.",
    );
  }
  process.exitCode = 1;
}

// ---------------------------------------------------------------------------
// `range <from> <to>` mode — every commit in `git rev-list <from>..<to>`, scanned after the fact
// (the nightly job, `nightly.ts`). Exit codes belong to this mode alone: 0 clean, 1 findings,
// 2 could not check. Every git call here switches off what a repository, the owner's own git
// configuration or an agent could use to hide a file or run a program: hooks, an external diff driver,
// textconv, global/system config (GIT_CONFIG_GLOBAL/GIT_CONFIG_NOSYSTEM), the global attributes file,
// replace refs, signature display — and `--attr-source` pointing at the empty tree makes git ignore every
// in-repository `.gitattributes`, so a file marked `-diff` is still diffed as text while git's own NUL
// detection still skips a genuine binary (binaries are out of scope: the pre-commit mode refuses them).
// ---------------------------------------------------------------------------

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const RANGE_GIT_GLOBAL_ARGS: readonly string[] = [
  "--no-replace-objects",
  `--attr-source=${EMPTY_TREE}`,
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "diff.external=",
  "-c",
  "core.attributesFile=/dev/null",
  "-c",
  "log.showSignature=false",
];

function rangeGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  for (const name of ["GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_EXTERNAL_DIFF", "GIT_ATTR_SOURCE"]) {
    delete env[name];
  }
  return env;
}

function rangeGit(args: string[]): string {
  return runGit(args, RANGE_GIT_GLOBAL_ARGS, rangeGitEnv());
}

/** Resolves a revision to a full commit sha, or fails with fixed text (never echoing the argument). */
function resolveCommit(rev: string | undefined, role: "from" | "to"): string {
  const notCommit = `redaction guard: range: the "${role}" end is not a commit.`;
  if (rev === undefined || rev.length === 0 || rev.startsWith("-")) return fail(notCommit);
  let output: string;
  try {
    output = rangeGit(["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
  } catch {
    return fail(notCommit);
  }
  const sha = output.trim();
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return fail(notCommit);
  return sha;
}

/** A path or message line printed by `range` must not be able to forge a line of its own. */
function printable(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, "?");
}

function runRange(fromArg: string | undefined, toArg: string | undefined): number {
  try {
    const denylist = loadDenylist();
    const from = resolveCommit(fromArg, "from");
    const to = resolveCommit(toArg, "to");
    const shas = rangeGit(["rev-list", "--reverse", `${from}..${to}`])
      .split("\n")
      .filter((line) => line.length > 0);

    // Transactional: nothing reaches stdout until the last commit has been scanned, so an error half-way
    // (exit 2) leaves stdout empty.
    const findingLines: string[] = [];
    const found = (text: string): void => {
      findingLines.push(`redaction guard: found — ${text}`);
    };

    for (const sha of shas) {
      const short = sha.slice(0, 12);
      const diffArgs = [
        "diff-tree",
        "-r",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-commit-id",
        "--diff-merges=first-parent",
        "--root",
      ];

      const addedLines = parseAddedLines(
        rangeGit([...diffArgs, "-p", "--unified=0", "--src-prefix=a/", "--dst-prefix=b/", sha]),
      );
      for (const match of findDenylistMatches(addedLines, denylist)) {
        found(
          `${short} ${printable(match.path)}:${match.lineNumber} matches denylist entry #${match.entryIndex}`,
        );
      }

      const paths = rangeGit([...diffArgs, "--name-only", "-z", "--diff-filter=ACMR", sha])
        .split("\0")
        .filter((path) => path.length > 0);
      for (const match of findBlockedPaths(paths)) {
        found(`${short} path "${printable(match.path)}" matches restricted pattern "${match.pattern}"`);
      }

      const message = rangeGit(["log", "-1", "--format=%B", "--no-show-signature", "--no-notes", sha]);
      const messageLines = message
        .split(/\r?\n/)
        .map((text, i) => ({ path: "commit message", lineNumber: i + 1, text }));
      for (const match of findDenylistMatches(messageLines, denylist)) {
        found(`${short} ${match.path}:${match.lineNumber} matches denylist entry #${match.entryIndex}`);
      }
    }

    for (const line of findingLines) emit(line, "stdout");
    emit(`redaction guard: range checked ${shas.length} commits, ${findingLines.length} findings`, "stdout");
    return findingLines.length > 0 ? 1 : 0;
  } catch (error) {
    // Never exit 1 from here: for this mode 1 means "found something".
    emit(
      error instanceof GuardFailure
        ? error.message
        : `redaction guard: unexpected error: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 2;
  }
}

const [mode, modeArg, modeArg2] = process.argv.slice(2);
if (mode === "range") {
  process.exitCode = runRange(modeArg, modeArg2);
} else {
  try {
    if (mode === "commit-msg") {
      if (!modeArg) fail("redaction guard: commit-msg mode needs the message file path.");
      checkCommitMessage(modeArg);
    } else {
      main();
    }
  } catch (error) {
    if (error instanceof GuardFailure) {
      emit(error.message);
    } else {
      emit(`redaction guard: unexpected error: ${error instanceof Error ? error.message : String(error)}`);
    }
    process.exitCode = 1;
  }
}
