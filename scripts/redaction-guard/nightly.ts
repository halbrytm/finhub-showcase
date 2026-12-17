#!/usr/bin/env node
/**
 * Redaction guard — the nightly job (#263).
 *
 * Started by launchd (`install-nightly.ts` writes the plist), never by an agent. Scans every commit that reached
 * GitHub's `main` since the last run, using the owner's real denylist, and raises an alert that stays on screen
 * when it finds something — or when it has not been able to check for more than 72 hours.
 *
 * The threat model in one line: nothing this job executes or reads may be changeable by an agent without a push,
 * and the job may never stop checking without the owner being told. So:
 *
 *   - this file and its sibling `index.ts`/`scan.ts` are run from a temp copy that the launchd one-liner extracted
 *     (`git archive`) from the private mirror's `main` — not from the working repository;
 *   - git is only ever pointed at the mirror (`<state>/mirror.git`), hooks switched off;
 *   - the job never loads the denylist, so it can mask nothing: the log and every alert hold fixed text, dates,
 *     shas, exit codes, counts and the scanner's own (already masked, validated) lines — never a child's stderr
 *     and never any other stdout.
 *
 * Settings come only from the environment: FINHUB_REDACTION_STATE_DIR (required: holds `mirror.git/`,
 * `redaction-nightly.json`, `redaction-nightly.log`), FINHUB_REDACTION_NOTIFY_CMD (an executable called with the
 * alert's title and text as two arguments; unset → a blocking `osascript` alert) and FINHUB_REDACT_LIST (read by
 * the scanner child, not by this file).
 *
 * Overlapping runs are not excluded (a run that waits on a lock cannot record the newer main a second run found);
 * instead the checkpoint never moves backwards: `advanceState` re-reads it under a short `mkdir` lock and skips the
 * write when the one on disk is already a descendant of the target.
 *
 * Exit codes — dedicated, because node's own code for a crash (a syntax error, a failed import, an uncaught throw
 * before `main()`) is 1 and the launchd one-liner must be able to tell a crash from a handled outcome: 0 —
 * checked (clean, or findings that were alerted and recorded); 3 — a handled failure or a rewritten history
 * (logged, alerted where the rules say so, state unchanged); 2 — misconfigured (no state directory), nothing
 * could be logged or alerted. The one-liner treats every other code, 1 and 2 included, as "could not run" and
 * raises its own alert.
 */
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const STATE_FILE_NAME = "redaction-nightly.json";
const LOG_FILE_NAME = "redaction-nightly.log";
const MIRROR_DIR_NAME = "mirror.git";
const STALE_AFTER_MS = 72 * 60 * 60 * 1000;
// A hung fetch or scan would be a silent stop. The alert (the notifier) deliberately has no timeout.
const FETCH_TIMEOUT_MS = 15 * 60 * 1000;
const SCANNER_TIMEOUT_MS = 60 * 60 * 1000;

const EXIT_OK = 0;
const EXIT_HANDLED_FAILURE = 3;

type FailureKind = "fetch" | "state" | "scanner" | "notify" | "log";

interface State {
  readonly lastScanned: string;
  readonly lastSuccessAt: string;
}

const stateDirEnv = process.env["FINHUB_REDACTION_STATE_DIR"];
if (!stateDirEnv) {
  console.error("nightly: FINHUB_REDACTION_STATE_DIR is not set; nothing was checked.");
  process.exit(2);
}
const stateDir: string = stateDirEnv;
const mirrorPath = join(stateDir, MIRROR_DIR_NAME);
const statePath = join(stateDir, STATE_FILE_NAME);
const logPath = join(stateDir, LOG_FILE_NAME);
const scannerPath = join(dirname(fileURLToPath(import.meta.url)), "index.ts");

// Variables that would redirect git away from the mirror; the job is started by launchd, so these are normally
// absent — scrubbed anyway so a run from any other parent cannot read a different repository.
const REDIRECTING_GIT_ENV = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_COMMON_DIR",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_EXTERNAL_DIFF",
];

// No ambient git configuration: the owner's global and system config (url rewrites, includes, helpers…) are
// unpushed input this job must not depend on. Credentials for the private mirror live in the mirror's own
// config (the installer copies them there).
function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  for (const name of REDIRECTING_GIT_ENV) delete env[name];
  return env;
}

// ---------------------------------------------------------------------------
// Log and state
// ---------------------------------------------------------------------------

/**
 * Appends lines to the log; true only when they were written. A failed write is never silent: callers refuse to
 * advance the state, and `failure()` raises its own alert. One repair is attempted: a log path that is a symlink
 * whose target directory is missing gets that directory created.
 */
function log(...lines: string[]): boolean {
  const text = `${lines.join("\n")}\n`;
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  } catch {
    // The append below reports the real outcome.
  }
  try {
    appendFileSync(logPath, text, { mode: 0o600 });
    return true;
  } catch {
    try {
      const target = readlinkSync(logPath);
      mkdirSync(dirname(isAbsolute(target) ? target : resolve(stateDir, target)), { recursive: true, mode: 0o700 });
      appendFileSync(logPath, text, { mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  }
}

function readState(): State | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(statePath, "utf8"));
    if (parsed === null || typeof parsed !== "object") return null;
    const { lastScanned, lastSuccessAt } = parsed as Record<string, unknown>;
    if (typeof lastScanned !== "string" || !/^[0-9a-f]{40,64}$/.test(lastScanned)) return null;
    if (typeof lastSuccessAt !== "string" || Number.isNaN(Date.parse(lastSuccessAt))) return null;
    return { lastScanned, lastSuccessAt };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Child processes — output is never forwarded, except the scanner's stdout, which is validated
// ---------------------------------------------------------------------------

interface ChildResult {
  /** The exit code, or a fixed token (`signal:SIGTERM`, `ETIMEDOUT`, `ENOENT`…) when there was none. */
  readonly code: number | string;
  readonly stdout: string;
}

function runChild(
  command: string,
  args: readonly string[],
  options: { cwd?: string; timeoutMs?: number; captureStdout?: boolean } = {},
): ChildResult {
  const result = spawnSync(command, [...args], {
    encoding: "utf8",
    cwd: options.cwd,
    env: childEnv(),
    stdio: ["ignore", options.captureStdout ? "pipe" : "ignore", "ignore"],
    maxBuffer: 1024 * 1024 * 100,
    ...(options.timeoutMs === undefined ? {} : { timeout: options.timeoutMs }),
  });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    return { code: typeof code === "string" ? code : "error", stdout: "" };
  }
  if (result.status === null) return { code: `signal:${result.signal ?? "unknown"}`, stdout: "" };
  return { code: result.status, stdout: typeof result.stdout === "string" ? result.stdout : "" };
}

function mirrorGit(args: readonly string[], timeoutMs?: number, captureStdout = false): ChildResult {
  return runChild("git", ["-C", mirrorPath, "-c", "core.hooksPath=/dev/null", ...args], {
    captureStdout,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

/** Calls the notifier; true only when it exited 0. Blocks until the alert is dismissed (default notifier). */
function notify(title: string, text: string): { ok: boolean; code: number | string } {
  const custom = process.env["FINHUB_REDACTION_NOTIFY_CMD"];
  const result = custom
    ? runChild(custom, [title, text])
    : runChild("/usr/bin/osascript", [
        "-e",
        "on run argv",
        "-e",
        "display alert (item 1 of argv) message (item 2 of argv)",
        "-e",
        "end run",
        title,
        text,
      ]);
  return { ok: result.code === 0, code: result.code };
}

const ALERT_TITLE = "FinHub: strażnik danych";
const ALERT_LOG_BROKEN = "FinHub: nocne sprawdzanie strażnika nie może zapisać swojego dziennika.";

function alert(text: string, nowIso: string): boolean {
  const result = notify(ALERT_TITLE, text);
  if (!result.ok) log(`${nowIso} alert nie został dostarczony: exit=${result.code}`);
  return result.ok;
}

/** Where the findings alert points. Never the real path unless it is the fixed default: a state directory is
 * caller-supplied text and the job cannot mask it. */
function logLocationText(): string {
  const defaultStateDir = resolve(homedir(), ".local", "state", "finhub");
  return resolve(stateDir) === defaultStateDir
    ? "Szczegóły: ~/.local/state/finhub/redaction-nightly.log"
    : "Szczegóły w redaction-nightly.log w katalogu stanu strażnika.";
}

// ---------------------------------------------------------------------------
// The checkpoint: never moves backwards
// ---------------------------------------------------------------------------

const WRITE_LOCK_STALE_MS = 60 * 1000;
const WRITE_LOCK_WAIT_MS = 10 * 1000;
const WRITE_LOCK_PATH = join(stateDir, "state.lock");
const WRITE_LOCK_TOKEN_PATH = join(WRITE_LOCK_PATH, "token");

/** The temp file a lock owner stages its state in; derived from its token so a taker-over can remove it. */
function stagedStatePath(token: string): string {
  return join(stateDir, `${STATE_FILE_NAME}.tmp-${token}`);
}

function lockOwnerToken(): string | null {
  try {
    return readFileSync(WRITE_LOCK_TOKEN_PATH, "utf8");
  } catch {
    return null;
  }
}

/**
 * A short critical section (`mkdir` is atomic) around "re-read the state, compare, write", fenced by a token
 * written into the lock. A lock older than a minute is taken over — and taking it over removes the old owner's
 * staged state file, so an owner that was only paused (not dead) finds nothing to rename when it wakes and cannot
 * overwrite what the new owner wrote. The lock is removed on exit only if it is still ours.
 */
function withStateWriteLock<T>(fn: (token: string) => T): T {
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const deadline = Date.now() + WRITE_LOCK_WAIT_MS;
  for (;;) {
    try {
      mkdirSync(WRITE_LOCK_PATH);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(WRITE_LOCK_PATH).mtimeMs > WRITE_LOCK_STALE_MS) {
          const previous = lockOwnerToken();
          if (previous !== null && /^[\w.-]+$/.test(previous)) rmSync(stagedStatePath(previous), { force: true });
          rmSync(WRITE_LOCK_PATH, { recursive: true, force: true });
        }
      } catch {
        // Released in the meantime; try again.
      }
      if (Date.now() > deadline) throw new Error("state lock timeout");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    writeFileSync(WRITE_LOCK_TOKEN_PATH, token);
    return fn(token);
  } finally {
    if (lockOwnerToken() === token) rmSync(WRITE_LOCK_PATH, { recursive: true, force: true });
  }
}

/** Stages the state, re-checks the token immediately before the rename, renames. False: the lock was taken over. */
function writeStateFenced(state: State, token: string): boolean {
  const stagedPath = stagedStatePath(token);
  writeFileSync(stagedPath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  if (lockOwnerToken() !== token) {
    rmSync(stagedPath, { force: true });
    return false;
  }
  try {
    renameSync(stagedPath, statePath);
    return true;
  } catch (error) {
    // The staged file is gone: a new owner took the lock over while this one was paused.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Moves the checkpoint to `target` — unless the one on disk (re-read under the lock, because another run may have
 * finished meanwhile) is already a descendant of `target`: a slower, older run must not rewind a newer one.
 */
function advanceState(target: string, nowIso: string): "advanced" | "superseded" | "taken-over" {
  return withStateWriteLock((token) => {
    const current = readState();
    if (current !== null && current.lastScanned !== target) {
      const behind = mirrorGit(["merge-base", "--is-ancestor", target, current.lastScanned]);
      if (behind.code === 0) return "superseded";
    }
    return writeStateFenced({ lastScanned: target, lastSuccessAt: nowIso }, token) ? "advanced" : "taken-over";
  });
}

// ---------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------

function failure(kind: FailureKind, code: number | string, state: State | null, now: Date): number {
  const nowIso = now.toISOString();
  const logged = log(`${nowIso} niepowodzenie: kind=${kind} exit=${code}`);
  // The owner must hear about a broken log whatever the 72-hour rule says: it is the only record there is.
  if (!logged) {
    // One alert, and it is this one: the owner has to look at the log first, whatever else is also wrong.
    alert(ALERT_LOG_BROKEN, nowIso);
    return EXIT_HANDLED_FAILURE;
  }
  if (kind === "state" || state === null) {
    alert("FinHub: nocne sprawdzanie strażnika nie ma swojego stanu. Uruchom instalator.", nowIso);
  } else if (now.getTime() - Date.parse(state.lastSuccessAt) > STALE_AFTER_MS) {
    alert(`FinHub: nocne sprawdzanie strażnika nie działa od ${state.lastSuccessAt.slice(0, 10)}.`, nowIso);
  }
  return EXIT_HANDLED_FAILURE;
}

/** A clean scan: the „czysto” line must be on disk before the checkpoint moves. */
function success(from: string, to: string, count: number, state: State, now: Date): number {
  const nowIso = now.toISOString();
  const range = `${from.slice(0, 12)}..${to.slice(0, 12)}`;
  if (!log(`${nowIso} czysto: ${range} (${count} commitów)`)) return failure("log", "write-failed", state, now);
  const outcome = advanceState(to, nowIso);
  if (outcome === "superseded") log(`${nowIso} stan nie cofnięty: nowszy punkt kontrolny zapisał inny przebieg`);
  if (outcome === "taken-over") log(`${nowIso} blokada stanu przejęta`);
  return EXIT_OK;
}

const SUMMARY_LINE = /^redaction guard: range checked (\d+) commits, (\d+) findings$/;
const FINDING_PREFIX = "redaction guard: found — ";

function main(): number {
  const now = new Date();
  const nowIso = now.toISOString();

  // Read state first, so a missing state is never hidden behind a fetch failure. Missing or unparsable is a
  // failure of kind state — never "scan everything".
  const state = readState();
  if (state === null) return failure("state", "missing-or-unreadable", null, now);

  const fetched = mirrorGit(["fetch", "--quiet", "--prune"], FETCH_TIMEOUT_MS);
  if (fetched.code !== 0) return failure("fetch", fetched.code, state, now);
  const targetResult = mirrorGit(["rev-parse", "--verify", "--quiet", "refs/heads/main^{commit}"], undefined, true);
  const target = targetResult.stdout.trim();
  if (targetResult.code !== 0 || !/^[0-9a-f]{40,64}$/.test(target)) {
    return failure("fetch", targetResult.code === 0 ? "no-main" : targetResult.code, state, now);
  }

  const ancestor = mirrorGit(["merge-base", "--is-ancestor", state.lastScanned, target]);
  if (ancestor.code === 1 || ancestor.code === 128) {
    const logged = log(
      `${nowIso} historia main przepisana: ostatnio sprawdzony ${state.lastScanned.slice(0, 12)} nie jest przodkiem ${target.slice(0, 12)}`,
    );
    if (!logged) alert(ALERT_LOG_BROKEN, nowIso);
    alert(
      "FinHub: historia main została przepisana — strażnik nie wie, co sprawdzić. Sprawdź i uruchom instalator ponownie.",
      nowIso,
    );
    return EXIT_HANDLED_FAILURE;
  }
  if (ancestor.code !== 0) return failure("scanner", ancestor.code, state, now);

  if (state.lastScanned === target) return success(state.lastScanned, target, 0, state, now);

  // The scanner that sits beside this file, in the mirror.
  const scan = runChild(process.execPath, [scannerPath, "range", state.lastScanned, target], {
    cwd: mirrorPath,
    timeoutMs: SCANNER_TIMEOUT_MS,
    captureStdout: true,
  });
  const lines = scan.stdout.split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const summary = lines.length > 0 ? SUMMARY_LINE.exec(lines[lines.length - 1] as string) : null;
  const otherLines = lines.slice(0, -1);
  const checked = summary ? Number(summary[1]) : 0;
  const found = summary ? Number(summary[2]) : 0;

  if (scan.code === 0 && summary && found === 0 && otherLines.length === 0) {
    return success(state.lastScanned, target, checked, state, now);
  }

  if (
    scan.code === 1 &&
    summary &&
    found > 0 &&
    otherLines.length === found &&
    otherLines.every((line) => line.startsWith(FINDING_PREFIX))
  ) {
    // The details the alert points to must exist before anything is acknowledged.
    const logged = log(
      `=== ${nowIso} trafienia: ${found} w ${state.lastScanned.slice(0, 12)}..${target.slice(0, 12)} ===`,
      ...otherLines,
    );
    if (!logged) return failure("log", "write-failed", state, now);
    const delivered = notify(
      ALERT_TITLE,
      `FinHub: strażnik znalazł ${found} trafień w nowych commitach. ${logLocationText()}`,
    );
    if (!delivered.ok) return failure("notify", delivered.code, state, now);
    const outcome = advanceState(target, nowIso);
    if (outcome === "superseded") {
      log(`${nowIso} trafienia: ${found}, alert dostarczony, stan nie cofnięty (nowszy punkt kontrolny)`);
    } else if (outcome === "taken-over") {
      log(`${nowIso} trafienia: ${found}, alert dostarczony, blokada stanu przejęta`);
    } else {
      log(`${nowIso} trafienia: ${found}, alert dostarczony, stan przesunięty do ${target.slice(0, 12)}`);
    }
    return EXIT_OK;
  }

  return failure("scanner", scan.code, state, now);
}

let exitCode: number;
try {
  exitCode = main();
} catch (error) {
  // Whatever it was, it is not a finding. Fixed text only: the message of an exception may hold a path.
  try {
    exitCode = failure("scanner", error instanceof Error ? error.name : "error", readState(), new Date());
  } catch {
    exitCode = EXIT_HANDLED_FAILURE;
  }
}
process.exitCode = exitCode;
