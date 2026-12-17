#!/usr/bin/env node
/**
 * Production backup — the last item on FinHub's deployment gate
 * (`.ai/review/production-backup.md`). Same machine as the owner's other
 * tools, an `age` identity kept outside the repository, a refusal-to-do-
 * something-dangerous style, and a "prove it can be read back" discipline.
 *
 * What this file does, in order:
 *
 *   1. Streams `supabase db dump --data-only --use-copy --schema
 *      public [target]` straight through `gzip` into `age -R <recipient>`, writing
 *      only to a hidden temp name inside the destination directory. The
 *      plaintext dump exists only inside OS pipe buffers between three
 *      child processes — never as a file, never fully materialised in this
 *      process's own memory (PB1). `--schema public` is deliberate and
 *      load-bearing: without it, `supabase db dump` also dumps `auth`,
 *      `storage` and `supabase_functions` — including `auth.users`' hashed
 *      passwords — which is not "the production project's data" this tool
 *      exists to protect and is a strictly worse thing to hold an
 *      off-site, long-lived copy of. Measured against the local stack,
 *      2026-09-21: omitting `--schema public` pulled in 51 tables across
 *      four schemas; with it, exactly whatever tables exist in the
 *      `public` schema — no more, no less. Deliberately not stated as a
 *      count: it was ten before this step's own migration added
 *      `backups`, and it will change again the next time a migration adds
 *      a table. The property that matters is "every table in `public`",
 *      not a number that is one more migration away from being wrong.
 *
 *   2. Decrypts and decompresses that temp file straight back — `age -d`
 *      into `gzip -dc` into scan.ts's incremental `DumpAnalyzer`, as a
 *      pipeline of streams (never to disk, never a whole-dump buffer or
 *      string: memory stays bounded however large the dump grows, #213) —
 *      before anything is reported as a success (PB2). A backup that fails
 *      this check is deleted — nothing under a final name is ever partial
 *      (PB5, PB8).
 *
 *   3. Only once verification has passed does the temp file get its real,
 *      timestamped name, via a single `renameSync` inside the same
 *      directory — the one atomic step a reader can never observe half
 *      finished (PB8).
 *
 *   4. Rotates the directory (scan.ts's `planRotation`, pure logic over
 *      file names and dates) and deletes what PB3 says to delete — nothing
 *      whose name does not match this tool's own naming scheme is ever
 *      touched.
 *
 *   5. Records the run in `public.backups` on the target project (PB4) via
 *      `supabase db query`, the one write this script makes to a live
 *      database, and the one PB-B still allows. If this step fails — most
 *      likely because the migration adding that table has not reached the
 *      target project yet, a separate, manual step — the already-written,
 *      already-verified backup file is *not* deleted: a bookkeeping
 *      failure is not a reason to destroy a good backup. The run still
 *      exits non-zero and says exactly why, rather than reporting success.
 *
 * The destination directory and the target project are both resolved from
 * environment variables before anything else runs (PB6): FINHUB_BACKUP_DIR
 * (default: ~/.local/share/finhub/backups — never inside the repository;
 * wiring the real
 * destination to an iCloud-synced folder is a deployment concern, done by
 * whatever schedules this script, not by a hardcoded guess in it), and,
 * for which Supabase project every `supabase` invocation below targets:
 * FINHUB_BACKUP_DB_URL (a raw connection string, passed as `--db-url`) if
 * set, else FINHUB_BACKUP_PROJECT_REF (passed as `--remote=<ref>`) if set,
 * else `--remote` — the real, already-authorised production project, with
 * no ref to type or get wrong. FINHUB_BACKUP_DB_URL exists so this tool's
 * `public.backups` write path can be exercised against the disposable local
 * stack without ever touching a real project; nothing in normal operation
 * needs it.
 *
 * `~/.config/finhub/` is touched in exactly two ways, both by *path* only —
 * this file never calls `readFileSync` on either: the public recipient
 * file (`archive-key.pub`) is passed to `age -R` for encryption, and the
 * private identity file (`archive-key.txt`) is passed to `age -d -i` for
 * the PB2 read-back. Both are the *existing* keypair, created once
 * on this machine (PB-A) — this tool never runs `age-keygen` and fails
 * clearly if either file is missing, rather than generating a new one.
 *
 * I/O only, `node:*` builtins plus the `age`, `gzip` and `supabase` binaries
 * already on this machine (the last one resolved via `node_modules/.bin`,
 * exactly as `npm run db:start` already relies on) — no dependency added.
 * Console output is Polish (AGENTS.md);
 * code and comments are English. No line printed here is ever a value from
 * a real row, an `age` identity, a database password or an API key (PB7) —
 * only sizes, counts, timestamps and file names.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

import {
  DumpAnalyzer,
  backupFileName,
  buildBackupInsertSql,
  parseBackupTimestamp,
  planRotation,
  type BackupFileInfo,
  type DumpAnalysis,
} from "./scan.ts";

class BackupFailure extends Error {}

function fail(message: string): never {
  throw new BackupFailure(message);
}

/** For filesystem errors only (mkdirSync, chmodSync, statSync, ...): Node's
 * `.message` on those is built from a path and an errno code, never from a
 * command line, so it is safe to print as-is. Never use this for a
 * subprocess (`execFileSync`/`spawn`) failure — see `describeSubprocessFailure`
 * below for why. */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The only safe detail to print about a failed subprocess (PB7). Never
 * `error.message`: for `execFileSync`, Node builds that from the *full
 * command line* it ran plus the captured stderr appended — and this tool's
 * command lines can contain `--db-url`, which can contain a database
 * password. Verified empirically 2026-09-21: a failing `execFileSync` call
 * with a `--db-url` argument produced a `.message` containing the password
 * in plain text; `.stderr` on the very same error did not.
 *
 * Falls back to the child's system error code (e.g. `ENOENT` when a binary
 * is missing entirely, so the process never started and wrote no stderr at
 * all) — a Node-assigned constant, never derived from this call's own
 * arguments — and, failing that, a fixed, uninformative-but-safe string.
 * Nothing this function can return depends on what this tool was invoked
 * with.
 */
function describeSubprocessFailure(error: unknown): string {
  if (error && typeof error === "object") {
    const stderr = (error as { stderr?: unknown }).stderr;
    if (typeof stderr === "string" && stderr.trim().length > 0) return stderr.trim();
    if (Buffer.isBuffer(stderr) && stderr.length > 0) return stderr.toString("utf8").trim();
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return `błąd systemowy: ${code}`;
  }
  return "(brak dodatkowych szczegółów)";
}

// ---------------------------------------------------------------------------
// Paths — the key pair and the default destination are fixed locations
// outside the repository.
// ---------------------------------------------------------------------------

const CONFIG_DIR = join(homedir(), ".config", "finhub");
const PUBLIC_KEY_PATH = join(CONFIG_DIR, "archive-key.pub");
const IDENTITY_PATH = join(CONFIG_DIR, "archive-key.txt");

// Never inside the repository. Overridable so every test and demonstration
// runs against a throwaway directory and never against the real destination
// (PB6) — see the module comment for why the default is not the iCloud
// folder itself.
const BACKUP_DIR = process.env["FINHUB_BACKUP_DIR"] ?? join(homedir(), ".local", "share", "finhub", "backups");

const TEMP_FILE_PREFIX = ".tmp-";

// ---------------------------------------------------------------------------
// Which Supabase project every `supabase` invocation targets (PB6)
// ---------------------------------------------------------------------------

/**
 * Highest priority first: an explicit connection string, then an explicit
 * project ref, then the real default — the linked (production) project,
 * with no ref to name at all. `supabase db dump` and `supabase db query`
 * both accept these target forms, so the same resolution serves
 * both call sites below.
 */
function resolveSupabaseTargetArgs(): string[] {
  const dbUrl = process.env["FINHUB_BACKUP_DB_URL"];
  if (dbUrl) return ["--db-url", dbUrl];
  const projectRef = process.env["FINHUB_BACKUP_PROJECT_REF"];
  if (projectRef) return [`--remote=${projectRef}`];
  return ["--remote"];
}

// ---------------------------------------------------------------------------
// Prerequisites
// ---------------------------------------------------------------------------

function assertKeyMaterialPresent(): void {
  // Never suggest a command that creates a key: a new key would not be the one saved in
  // 1Password, and every later backup would decrypt only on this Mac.
  if (!existsSync(PUBLIC_KEY_PATH)) {
    fail(
      `Brak pliku klucza publicznego archiwum pod ${PUBLIC_KEY_PATH}. Klucz archiwum zniknął i trzeba go ` +
        "przywrócić z 1Password do tej ścieżki — nie twórz nowego klucza, bo kopie zapasowe produkcji " +
        "muszą używać dokładnie tego, który jest zapisany w 1Password.",
    );
  }
  if (!existsSync(IDENTITY_PATH)) {
    fail(
      `Brak pliku klucza prywatnego (tożsamości) archiwum pod ${IDENTITY_PATH}, potrzebnego do ` +
        "odszyfrowania i zweryfikowania świeżo zapisanej kopii. Klucz zniknął i trzeba go przywrócić " +
        "z 1Password do tej ścieżki — nie twórz nowego klucza.",
    );
  }
}

function ensureBackupDir(): void {
  try {
    mkdirSync(BACKUP_DIR, { recursive: true });
  } catch (error) {
    fail(`Nie można utworzyć ani użyć katalogu docelowego ${BACKUP_DIR}: ${describeError(error)}`);
  }
  try {
    chmodSync(BACKUP_DIR, 0o700);
  } catch (error) {
    fail(`Katalog docelowy ${BACKUP_DIR} istnieje, ale nie jest zapisywalny: ${describeError(error)}`);
  }
}

// ---------------------------------------------------------------------------
// The dump → gzip → age pipeline (PB1)
// ---------------------------------------------------------------------------

function onExit(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? -1));
  });
}

/**
 * Streams `supabase db dump` (stdout only — its progress lines go to
 * stderr, confirmed against the local stack 2026-09-21, which is exactly
 * what makes this pipe safe: see the module comment) into `gzip`, and
 * `gzip`'s output into `age -R ... -o tempFile`. Deliberately `.pipe()`
 * chaining rather than handing one child's stdout to the next via its own
 * `stdio` array — a measured failure showed the latter can silently
 * lose the whole pipe.
 */
async function runDumpPipeline(targetArgs: readonly string[], tempFile: string): Promise<void> {
  const dumpArgs = ["db", "dump", "--data-only", "--use-copy", "--schema", "public", ...targetArgs];

  const dump = spawn("supabase", dumpArgs, { stdio: ["ignore", "pipe", "pipe"] });
  const gzip = spawn("gzip", ["-9"], { stdio: ["pipe", "pipe", "pipe"] });
  const age = spawn("age", ["-R", PUBLIC_KEY_PATH, "-o", tempFile], { stdio: ["pipe", "ignore", "pipe"] });

  dump.stdout.pipe(gzip.stdin);
  gzip.stdout.pipe(age.stdin);

  let dumpStderr = "";
  dump.stderr.on("data", (chunk: Buffer) => (dumpStderr += chunk.toString()));
  let gzipStderr = "";
  gzip.stderr.on("data", (chunk: Buffer) => (gzipStderr += chunk.toString()));
  let ageStderr = "";
  age.stderr.on("data", (chunk: Buffer) => (ageStderr += chunk.toString()));

  let dumpExit: number;
  let gzipExit: number;
  let ageExit: number;
  try {
    [dumpExit, gzipExit, ageExit] = await Promise.all([onExit(dump), onExit(gzip), onExit(age)]);
  } catch (error) {
    // A child's own `'error'` event (e.g. the binary is missing entirely) —
    // distinct from a non-zero exit, and previously unhandled here, which
    // left a possible partial tempFile uncleaned (PB5). `error.message` on
    // this specific event is Node-generated from the command *name* only,
    // never its arguments (verified 2026-09-21), so it is safe on its own —
    // but describeSubprocessFailure is used anyway, for one uniform rule
    // rather than a case-by-case judgement about which error shape is safe.
    removeIfExists(tempFile);
    fail(`Potok zrzutu (dump/gzip/age) nie uruchomił się poprawnie: ${describeSubprocessFailure(error)}`);
  }

  if (dumpExit !== 0 || gzipExit !== 0 || ageExit !== 0) {
    removeIfExists(tempFile);
    if (dumpExit !== 0) fail(`\`supabase db dump\` zakończyło się kodem ${dumpExit}: ${dumpStderr.trim()}`);
    if (gzipExit !== 0) fail(`\`gzip\` zakończyło się kodem ${gzipExit}: ${gzipStderr.trim()}`);
    fail(`\`age\` zakończyło się kodem ${ageExit}: ${ageStderr.trim()}`);
  }
}

function removeIfExists(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // nothing to clean up
  }
}

// ---------------------------------------------------------------------------
// PB2 — decrypt, decompress, analyze. Never writes plaintext to disk and never
// holds the dump: `age -d` -> `gzip -dc` -> DumpAnalyzer is a pipeline of
// streams (#213), so the only plaintext in this process at any moment is one
// stream chunk plus the analyzer's small state. A failure of either child is
// reported by stage, as before.
// ---------------------------------------------------------------------------

type VerifyStage = "age" | "gzip";

/** Enough of a child's stderr to say why it failed; a decryption error is a line or two. */
const STDERR_CAP = 64 * 1024;

function collectStderr(child: ChildProcess): () => string {
  let text = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    if (text.length < STDERR_CAP) text += chunk;
  });
  return () => text;
}

async function verifyAndAnalyze(tempFile: string): Promise<DumpAnalysis> {
  const age = spawn("age", ["-d", "-i", IDENTITY_PATH, tempFile], { stdio: ["ignore", "pipe", "pipe"] });
  const gzip = spawn("gzip", ["-dc"], { stdio: ["pipe", "pipe", "pipe"] });
  const ageStderr = collectStderr(age);
  const gzipStderr = collectStderr(gzip);

  // `.pipe()` chaining, as in runDumpPipeline. An error on either end of this pipe (EPIPE when gzip
  // exits before age has finished writing) is a consequence, not the cause: the child's own exit
  // is what gets reported.
  age.stdout?.pipe(gzip.stdin!);
  age.stdout?.on("error", () => {});
  gzip.stdin?.on("error", () => {});

  const analyzer = new DumpAnalyzer();
  gzip.stdout?.setEncoding("utf8"); // a StringDecoder underneath: never splits a multi-byte character
  gzip.stdout?.on("data", (chunk: string) => analyzer.write(chunk));
  gzip.stdout?.on("error", () => {});

  // Each stage's own outcome is kept, and the cause is chosen once both have ended (#213 round 2): decrypt's
  // failure wins whenever decrypt itself failed, whatever exit arrived first — gzip choking on a stream
  // age cut short is a consequence. Nothing is killed: when gzip ends before age's output did, age's
  // remaining output is drained so it can never block on a pipe nobody reads, and that early end is
  // itself a failure (the dump was not read whole), even when gzip exited 0. When age ends — or never
  // started — gzip's input is closed, so gzip cannot wait for more.
  let ageOutputEnded = false;
  age.stdout?.once("end", () => {
    ageOutputEnded = true;
  });
  let gzipEndedEarly = false;
  const failureOf: Record<VerifyStage, string | null> = { age: null, gzip: null };
  const settled = (stage: VerifyStage, child: ChildProcess, stderr: () => string): Promise<void> =>
    new Promise((resolve) => {
      let ended = false;
      const end = (failure: string | null): void => {
        if (ended) return;
        ended = true;
        failureOf[stage] = failure;
        if (stage === "age") {
          gzip.stdin?.end();
        } else if (!ageOutputEnded) {
          gzipEndedEarly = true;
          age.stdout?.unpipe();
          age.stdout?.resume();
        }
        resolve();
      };
      child.once("error", (error) => end(describeSubprocessFailure(error)));
      child.once("close", (code) => end(code === 0 ? null : describeSubprocessFailure({ stderr: stderr() })));
    });
  await Promise.all([settled("age", age, ageStderr), settled("gzip", gzip, gzipStderr)]);

  const failures: { stage: VerifyStage; detail: string }[] = [];
  if (failureOf.age !== null) failures.push({ stage: "age", detail: failureOf.age });
  else if (failureOf.gzip !== null) failures.push({ stage: "gzip", detail: failureOf.gzip });
  else if (gzipEndedEarly) failures.push({ stage: "gzip", detail: "rozpakowywanie zakończyło się przed końcem danych" });

  const failure = failures[0];
  if (failure) {
    removeIfExists(tempFile);
    fail(
      (failure.stage === "age"
        ? "Nie udało się odszyfrować świeżo zapisanej kopii zapasowej"
        : "Nie udało się rozpakować świeżo zapisanej kopii zapasowej") +
        ` — traktuję jako nieudaną: ${failure.detail}`,
    );
  }

  const analysis = analyzer.finish();
  if (!analysis.wellFormed) {
    removeIfExists(tempFile);
    fail(`Świeżo zapisana kopia zapasowa nie przeszła weryfikacji (nie jest kompletnym zrzutem): ${analysis.reason}`);
  }
  return analysis;
}

// ---------------------------------------------------------------------------
// Naming and atomic placement (PB8)
// ---------------------------------------------------------------------------

function reserveFinalName(now: Date): string {
  let disambiguator: number | undefined;
  for (;;) {
    const name = backupFileName(now, disambiguator);
    if (!existsSync(join(BACKUP_DIR, name))) return name;
    disambiguator = (disambiguator ?? 1) + 1;
  }
}

function tempFileName(): string {
  return `${TEMP_FILE_PREFIX}${randomBytes(8).toString("hex")}.sql.gz.age`;
}

// ---------------------------------------------------------------------------
// Rotation (PB3)
// ---------------------------------------------------------------------------

/** Every file in BACKUP_DIR whose name matches this tool's naming scheme. A name that does not
 * match is invisible here on purpose — see scan.ts's `parseBackupTimestamp`. */
function listBackupEntries(): BackupFileInfo[] {
  const names = readdirSync(BACKUP_DIR);
  const entries: BackupFileInfo[] = [];
  for (const name of names) {
    const date = parseBackupTimestamp(name);
    if (date) entries.push({ name, date });
  }
  return entries;
}

function applyRotation(): void {
  const plan = planRotation(listBackupEntries());
  for (const name of plan.remove) {
    unlinkSync(join(BACKUP_DIR, name));
  }
  if (plan.remove.length > 0) {
    console.log(`Rotacja: usunięto ${plan.remove.length} starych kopii, pozostawiono ${plan.keep.length}.`);
  }
}

// ---------------------------------------------------------------------------
// PB4 — the one write to a live database this tool makes
// ---------------------------------------------------------------------------

/**
 * Throws a plain `Error` whose `.message` is already sanitized (fixed text
 * plus `describeSubprocessFailure`) — never lets the raw `execFileSync`
 * error escape this function. That error's own `.message` embeds the full
 * command line, including `targetArgs`, which can be `["--db-url", "<url
 * with a password>"]` (PB7) — this is the exact call site that leaked one
 * during this step's own demonstration, caught in review 2026-09-21.
 */
// CLI 3 consent belongs only to this bookkeeping write, never to the dump.
// stdout is intentionally unused; target metadata and stderr banners are not dump data.
function insertBackupRow(targetArgs: readonly string[], sql: string): void {
  try {
    execFileSync("supabase", ["db", "query", "--yes", sql, ...targetArgs], { stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    throw new Error(`\`supabase db query\` zakończyło się niepowodzeniem: ${describeSubprocessFailure(error)}`);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function writeBackup(targetArgs: readonly string[]): Promise<{
  fileName: string;
  finalPath: string;
  encryptedSizeBytes: number;
  analysis: DumpAnalysis;
}> {
  const now = new Date();
  const finalName = reserveFinalName(now);
  const finalPath = join(BACKUP_DIR, finalName);
  const tempPath = join(BACKUP_DIR, tempFileName());

  await runDumpPipeline(targetArgs, tempPath);
  chmodSync(tempPath, 0o600);

  const analysis = await verifyAndAnalyze(tempPath);
  const encryptedSizeBytes = statSync(tempPath).size;

  renameSync(tempPath, finalPath); // PB8: the one atomic step that gives this backup its final name

  return { fileName: finalName, finalPath, encryptedSizeBytes, analysis };
}

async function main(): Promise<void> {
  assertKeyMaterialPresent();
  ensureBackupDir();

  const targetArgs = resolveSupabaseTargetArgs();

  const backup = await writeBackup(targetArgs);
  console.log(
    `Zapisano i zweryfikowano kopię zapasową: ${backup.fileName} ` +
      `(rozmiar zaszyfrowany: ${backup.encryptedSizeBytes} B, wiersze łącznie: ${backup.analysis.totalRows}).`,
  );

  applyRotation();

  const sql = buildBackupInsertSql({
    ranAt: new Date(),
    fileName: backup.fileName,
    encryptedSizeBytes: backup.encryptedSizeBytes,
    rowCounts: backup.analysis.rowCounts,
  });

  try {
    insertBackupRow(targetArgs, sql);
    console.log("Zapisano wiersz w public.backups.");
  } catch (error) {
    // `error.message` is safe to print here specifically because
    // insertBackupRow() never lets its own execFileSync error escape
    // unsanitized — see that function's doc comment (PB7).
    console.error(
      `Kopia zapasowa ${backup.fileName} została zapisana i zweryfikowana, ale zapis wiersza w ` +
        "public.backups nie powiódł się — sam plik kopii jest bezpieczny i NIE został usunięty. " +
        "Najczęstsza przyczyna: migracja dodająca tabelę public.backups nie dotarła jeszcze do tego " +
        `projektu (to osobny, ręczny krok). Szczegóły: ${describeError(error)}`,
    );
    process.exitCode = 1;
  }
}

main().catch((error) => {
  // Every subprocess call site above already sanitizes its own failure
  // (fail()/BackupFailure, or insertBackupRow()'s own try/catch) into a
  // message built only from fixed text plus describeSubprocessFailure,
  // before it can ever propagate this far (PB7). This branch is for a
  // genuine bug in this file, not a subprocess failure — so `.message` is
  // safe here — and the raw `error` value is deliberately never printed,
  // in case that invariant is ever wrong.
  if (error instanceof BackupFailure) {
    console.error(error.message);
  } else if (error instanceof Error) {
    console.error(`Nieoczekiwany błąd: ${error.message}`);
  } else {
    console.error("Nieoczekiwany błąd (nietypowa wartość).");
  }
  process.exitCode = 1;
});
