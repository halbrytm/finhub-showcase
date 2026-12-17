/**
 * Production backup — pure logic.
 *
 * Same deliberate deviation from AGENTS.md's "domain logic lives in
 * supabase/functions/_shared/" as scripts/redaction-guard/scan.ts: this is
 * Node-only commit/ops tooling, not domain logic with a Deno counterpart, so
 * it lives beside its own CLI (`index.ts`) instead.
 *
 * Every function here is pure: no filesystem, no child process, no
 * `process.exit`, no clock read (rotation takes the backups it is given and
 * decides among *them* — it never asks what time it is). `index.ts` does all
 * the I/O and hands this module plain data, which is what lets a test drive
 * every rotation and parsing decision without a directory, a database or a
 * network call.
 */

// ---------------------------------------------------------------------------
// Backup file naming
// ---------------------------------------------------------------------------

/** `<name>.sql.gz.age` — plaintext SQL, gzip-compressed, age-encrypted. */
export const BACKUP_FILE_SUFFIX = ".sql.gz.age";

const TIMESTAMP_SLUG = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/;
const BACKUP_FILE_NAME = new RegExp(
  `^(\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z)(?:-(\\d+))?${BACKUP_FILE_SUFFIX.replace(/\./g, "\\.")}$`,
);

/**
 * Turns a `Date` into this tool's filename timestamp: `toISOString()` with
 * every `:` and `.` replaced by `-` (millisecond resolution, filesystem-safe). An optional
 * `disambiguator` appends `-<n>` before the suffix, for the rare case where
 * that millisecond is already taken on disk (index.ts's job to detect).
 */
export function backupFileName(date: Date, disambiguator?: number): string {
  const slug = date.toISOString().replace(/[:.]/g, "-");
  const suffix = disambiguator === undefined ? "" : `-${disambiguator}`;
  return `${slug}${suffix}${BACKUP_FILE_SUFFIX}`;
}

/**
 * The inverse of `backupFileName`: recovers the `Date` a backup's name
 * encodes, or `null` when `name` does not match this tool's naming scheme at
 * all. A name that does not match is not this tool's business — PB3 says a
 * file like that "must be left alone, not deleted", and returning `null`
 * rather than throwing is what lets `index.ts` filter such files out before
 * anything in this module ever sees them.
 *
 * Round-trips the parsed date back through `backupFileName`'s own encoding
 * and requires an exact match against the slug it came from, rather than
 * trusting that any two-digit-per-field string is a real calendar date.
 * `Date` silently *normalises* an impossible one instead of rejecting it —
 * `2030-02-31` parses as 2030-03-03 — which would otherwise let a name this
 * tool could never have written pass as one of its own and become eligible
 * for deletion. Rotation deletes things; a name it is unsure about must be
 * left alone, not guessed into validity.
 */
export function parseBackupTimestamp(name: string): Date | null {
  const match = BACKUP_FILE_NAME.exec(name);
  if (!match) return null;
  const [, slug] = match as unknown as [string, string, string | undefined];
  const slugMatch = TIMESTAMP_SLUG.exec(slug);
  if (!slugMatch) return null; // unreachable given BACKUP_FILE_NAME's own capture group, kept defensive
  const [, datePart, hh, mm, ss, ms] = slugMatch as unknown as [string, string, string, string, string, string];
  const date = new Date(`${datePart}T${hh}:${mm}:${ss}.${ms}Z`);
  if (!Number.isFinite(date.getTime())) return null;
  if (date.toISOString().replace(/[:.]/g, "-") !== slug) return null; // e.g. 2030-02-31 -> 2030-03-03, rejected
  return date;
}

// ---------------------------------------------------------------------------
// Rotation (PB3)
// ---------------------------------------------------------------------------

/** One backup file, already confirmed to match this tool's naming scheme. */
export interface BackupFileInfo {
  readonly name: string;
  readonly date: Date;
}

export interface RotationPlan {
  /** Names to keep, newest first. */
  readonly keep: readonly string[];
  /** Names to delete. Disjoint from `keep`; always a subset of the input names. */
  readonly remove: readonly string[];
}

const WEEKLY_RETENTION_COUNT = 8;
const MONTHLY_RETENTION_COUNT = 12;

/** Calendar month key in UTC — `"2026-09"` — so rotation never depends on the host's local time zone. */
function monthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * PB3: keep the 8 most recent backups (the job runs weekly, so "8 most
 * recent" and "8 most recent weekly ones" are the same set — see the
 * production-backup implementer's report for why bucketing by calendar week
 * on top of that was rejected: it would let a second same-week backup evict
 * a backup taken days ago, which is never the direction PB3's two absolute
 * rules point in), plus — independently — one representative (its most
 * recent backup) for each of the 12 most recent *distinct calendar months*
 * represented anywhere in the input, whether or not that representative
 * already sits inside the weekly window. Delete everything else.
 *
 * Pure function of the dates given, never of the current time: rotation
 * decides among the backups it is handed, not against a wall clock. A month
 * with no backup in it simply is not one of the (up to) 12 counted; there is
 * no requirement that they be consecutive.
 *
 * Two absolute invariants, both true by construction here and asserted
 * explicitly rather than left implicit:
 *   - the newest backup is always kept;
 *   - `remove` is never all of `entries` when `entries` is non-empty.
 */
export function planRotation(entries: readonly BackupFileInfo[]): RotationPlan {
  if (entries.length === 0) return { keep: [], remove: [] };

  const sorted = [...entries].sort((a, b) => b.date.getTime() - a.date.getTime()); // newest first
  const keep = new Set<string>();

  for (const entry of sorted.slice(0, WEEKLY_RETENTION_COUNT)) {
    keep.add(entry.name);
  }

  const seenMonths = new Set<string>();
  for (const entry of sorted) {
    const key = monthKey(entry.date);
    if (seenMonths.has(key)) continue; // not this month's representative — sorted newest-first, so the first hit is
    seenMonths.add(key);
    if (seenMonths.size > MONTHLY_RETENTION_COUNT) break;
    keep.add(entry.name);
  }

  // Defensive, not load-bearing: the weekly slice above already guarantees
  // this. Stated explicitly so a future change to that logic cannot silently
  // drop the one file PB3 forbids dropping.
  keep.add(sorted[0]!.name);

  return {
    keep: sorted.filter((entry) => keep.has(entry.name)).map((entry) => entry.name),
    remove: sorted.filter((entry) => !keep.has(entry.name)).map((entry) => entry.name),
  };
}

// ---------------------------------------------------------------------------
// Dump analysis (PB2) — decides whether a decrypted, decompressed dump is a
// complete, well-formed one, and derives the per-table row counts PB4 needs.
// Pure text parsing: no filesystem, no database, so a test can feed it any
// string directly.
// ---------------------------------------------------------------------------

export interface DumpAnalysis {
  readonly wellFormed: boolean;
  /** Human-readable (English; this is a diagnostic, not UI copy), set exactly when `wellFormed` is false. */
  readonly reason: string | null;
  readonly rowCounts: Readonly<Record<string, number>>;
  readonly totalRows: number;
}

// `supabase db dump --data-only --use-copy --schema public` (measured against the local stack,
// pg_dump 17.6, 2026-09-21) emits one block per table, in this exact shape, whether or not the
// table holds any rows — an empty table still gets a header immediately followed by the `\.`
// terminator, so "a COPY block exists for a table" is not itself evidence of anything; only an
// *unterminated* block is.
const COPY_HEADER = /^COPY "public"\."(\w+)"\s*\([^)]*\)\s*FROM stdin;$/;
const COPY_TERMINATOR = "\\.";
const RESTRICT_LINE = /^-- \\restrict (\S+)$/;
const UNRESTRICT_LINE = /^-- \\unrestrict (\S+)$/;

// The dump's own preamble line, verbatim — measured against the local
// stack, pg_dump 17.6, 2026-09-21, with and without `--schema public`. It is
// pg_dump's *first* line in every real dump this tool produces, but the
// check below only requires it to appear somewhere ahead of the first COPY
// block (matching the `\restrict` check's own shape) rather than at literal
// byte zero — pg_dump also writes a few comment lines around it, and their
// exact order is not this tool's contract to enforce.
const DUMP_PROLOGUE = "SET session_replication_role = replica;";

/**
 * "Well-formed", for this tool's purposes, means checkable without a
 * database — see the implementer's report for what was actually measured
 * against a real dump before this was written:
 *
 *   1. Non-empty.
 *   2. `DUMP_PROLOGUE` (pg_dump's own preamble statement) and the
 *      `-- \restrict <token>` line (see check 6) both appear somewhere
 *      before the first `COPY` block. Catches the front being cut off —
 *      added after review found that a dump missing its first tables could
 *      otherwise satisfy every other check below and be accepted as
 *      complete. Two independent markers rather than one, since realistic
 *      front-truncation can in principle remove one and not the other.
 *   3. Every `COPY "public"."<table>" (...) FROM stdin;` block this text
 *      opens is closed by a line containing exactly `\.` before the text
 *      ends. An unterminated block is exactly what a truncated stream (a
 *      crash mid-dump, a corrupted pipe) leaves behind, and it is the one
 *      failure PB1's own "stdout progress line corrupts the file" risk would
 *      actually produce.
 *   4. At least one such block exists at all — a dump with none is not
 *      evidence of an empty database, it is evidence that something upstream
 *      produced the wrong kind of output entirely.
 *   5. pg_dump 17's own `-- \restrict <token>` / `-- \unrestrict <token>`
 *      bracket (present on every dump this tool produces, measured against
 *      the local stack both with and without `--schema public`) is present
 *      and the two tokens match. This catches a truncation checks 2–4
 *      cannot: a stream cut off *after* the last `\.` but before the dump's
 *      own closing lines still passes those checks while still being an
 *      incomplete file.
 *
 * Together, check 2 catches truncation at the front, checks 3–4 catch
 * truncation inside a block, and check 5 catches truncation at the back —
 * which is the full set of ways a *stream that stopped early* can be
 * incomplete, and the only corruption shape this verification step is
 * exposed to. **What this function cannot and does not attempt to
 * detect: a chunk removed from the middle, between two otherwise-intact
 * COPY blocks**, with the file's own start and end both left alone. It does
 * not need to: the ciphertext `age -d` decrypts is authenticated, so bytes
 * cut from the middle of it fail decryption outright, before this function
 * ever runs (verified: this is what `age` does, not a property re-derived
 * here). A caller of this function is handed already-decrypted,
 * already-decompressed text specifically because the one thing it cannot
 * have suffered by that point is a silently-corrupted middle.
 *
 * Row counts are derived as a side effect of check 3 and are meaningful only
 * when `wellFormed` is true; a caller must not read them otherwise.
 */
export function analyzeDumpText(text: string): DumpAnalysis {
  const analyzer = new DumpAnalyzer();
  analyzer.write(text);
  return analyzer.finish();
}

/**
 * The incremental form of `analyzeDumpText` (#213 / O14): fed the decoded dump chunk by chunk, in
 * order, and asked for its verdict once at the end. `analyzeDumpText` is now a one-chunk wrapper
 * around it, so both paths share one set of rules and one set of reasons (PB2) — the verdicts
 * documented above are unchanged.
 *
 * Memory is bounded by the largest chunk plus the longest line *outside* a COPY block, never by the
 * size of the dump. Inside an open COPY block the only line that matters is exactly `\.` (two
 * characters); every other line is a data row and is merely counted. So a partial line inside a block
 * is held only while it is still short enough to be `\.`, and once it is longer it is reduced to a
 * flag — a `raw_payloads` row of any size costs a counter increment, not its length. Outside a block
 * lines (preamble, comments, `COPY` headers) are short and are held whole, exactly as before.
 *
 * Chunks must be strings split on character boundaries (a `StringDecoder`, or a stream with
 * `setEncoding("utf8")`, does that) — a chunk may end in the middle of a line, but not in the middle
 * of a multi-byte character.
 */
export class DumpAnalyzer {
  private readonly rowCounts: Record<string, number> = {};
  private openTable: string | null = null;
  private openCount = 0;
  private sawPrologue = false;
  private restrictToken: string | null = null;
  private unrestrictToken: string | null = null;
  private sawAnyCopyBlock = false;
  private prologueSeenBeforeFirstCopy = false;
  private restrictSeenBeforeFirstCopy = false;
  private sawNonWhitespace = false;

  /** The unfinished line at the end of the chunks so far. */
  private carry = "";
  /** The unfinished line is inside a COPY block and already too long to be `\.` — it is a data row. */
  private carryIsDataRow = false;

  write(chunk: string): void {
    if (!this.sawNonWhitespace && chunk.trim().length > 0) this.sawNonWhitespace = true;

    let start = 0;
    for (;;) {
      const newline = chunk.indexOf("\n", start);
      if (newline < 0) break;
      this.completeLine(chunk.slice(start, newline));
      start = newline + 1;
    }
    if (start >= chunk.length) return;

    const rest = start === 0 ? chunk : chunk.slice(start);
    if (this.carryIsDataRow) return; // already known to be a data row; the rest of it is irrelevant
    const candidate = this.carry + rest;
    if (this.openTable !== null && candidate.length > COPY_TERMINATOR.length) {
      this.carry = "";
      this.carryIsDataRow = true;
    } else {
      this.carry = candidate;
    }
  }

  /** Ends the input and returns the verdict. Call once. */
  finish(): DumpAnalysis {
    // `text.split("\n")` always yields a last element — the (possibly empty) remainder after the final
    // newline — and the original loop processed it like any other line.
    this.completeLine("");

    const empty = { rowCounts: {} as Record<string, number>, totalRows: 0 };
    if (!this.sawNonWhitespace) {
      return { wellFormed: false, reason: "the decompressed dump is empty", ...empty };
    }

    // A dump with no COPY block at all never reaches the "before first copy"
    // assignments in processLine; treat "prologue/restrict present anywhere" as the
    // fallback so the empty-COPY-block check below (check 4) is the one that
    // reports the failure, not a misleading "front truncated" one.
    if (!this.sawAnyCopyBlock) {
      this.prologueSeenBeforeFirstCopy = this.sawPrologue;
      this.restrictSeenBeforeFirstCopy = this.restrictToken !== null;
    }

    const rowCounts = this.rowCounts;
    const totalRows = Object.values(rowCounts).reduce((sum, count) => sum + count, 0);

    if (this.openTable !== null) {
      return {
        wellFormed: false,
        reason: `the dump is truncated: the COPY block for "${this.openTable}" was never closed`,
        rowCounts,
        totalRows,
      };
    }
    if (Object.keys(rowCounts).length === 0) {
      return { wellFormed: false, reason: "the dump contains no COPY block for any table", rowCounts, totalRows };
    }
    if (!this.prologueSeenBeforeFirstCopy) {
      return {
        wellFormed: false,
        reason: `the dump's preamble ("${DUMP_PROLOGUE}") is missing or does not appear before the first COPY block — the front of the stream is missing`,
        rowCounts,
        totalRows,
      };
    }
    if (!this.restrictSeenBeforeFirstCopy) {
      return {
        wellFormed: false,
        reason: "the dump's \\restrict marker is missing or does not appear before the first COPY block",
        rowCounts,
        totalRows,
      };
    }
    if (this.restrictToken === null || this.unrestrictToken === null || this.restrictToken !== this.unrestrictToken) {
      return {
        wellFormed: false,
        reason:
          "the dump's \\restrict/\\unrestrict markers are missing or do not match — the stream is likely truncated",
        rowCounts,
        totalRows,
      };
    }

    return { wellFormed: true, reason: null, rowCounts, totalRows };
  }

  /** The line `carry` + `tail` has just ended at a newline (or at the end of the input). */
  private completeLine(tail: string): void {
    if (this.carryIsDataRow) {
      this.carryIsDataRow = false;
      this.openCount += 1; // only reachable inside an open block, and longer than `\.`
      return;
    }
    const line = this.carry === "" ? tail : this.carry + tail;
    this.carry = "";
    this.processLine(line);
  }

  private processLine(line: string): void {
    if (this.openTable !== null) {
      if (line === COPY_TERMINATOR) {
        this.rowCounts[this.openTable] = this.openCount;
        this.openTable = null;
        this.openCount = 0;
      } else {
        this.openCount += 1;
      }
      return;
    }
    const copyMatch = COPY_HEADER.exec(line);
    if (copyMatch) {
      if (!this.sawAnyCopyBlock) {
        this.sawAnyCopyBlock = true;
        this.prologueSeenBeforeFirstCopy = this.sawPrologue;
        this.restrictSeenBeforeFirstCopy = this.restrictToken !== null;
      }
      this.openTable = (copyMatch as unknown as [string, string])[1];
      this.openCount = 0;
      return;
    }
    if (line === DUMP_PROLOGUE) this.sawPrologue = true;
    const restrictMatch = RESTRICT_LINE.exec(line);
    if (restrictMatch) this.restrictToken = (restrictMatch as unknown as [string, string])[1];
    const unrestrictMatch = UNRESTRICT_LINE.exec(line);
    if (unrestrictMatch) this.unrestrictToken = (unrestrictMatch as unknown as [string, string])[1];
  }
}

// ---------------------------------------------------------------------------
// SQL literal construction for the one INSERT this tool ever issues (PB4).
// Pure string formatting — no query execution here, see index.ts.
// ---------------------------------------------------------------------------

/** Single-quoted SQL string literal, with embedded quotes doubled. Every value this tool inserts
 * is its own computed data (a timestamp, a file name it generated, a JSON blob it built) rather
 * than anything read from a bank or a user, but literals are still built this way rather than by
 * trusting that none of them will ever contain a `'`. */
export function sqlStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export interface BackupRow {
  readonly ranAt: Date;
  readonly fileName: string;
  readonly encryptedSizeBytes: number;
  readonly rowCounts: Readonly<Record<string, number>>;
}

/** Builds the one INSERT statement PB4 requires, against `public.backups`. */
export function buildBackupInsertSql(row: BackupRow): string {
  const columns = "ran_at, file_name, encrypted_size_bytes, row_counts";
  const values = [
    sqlStringLiteral(row.ranAt.toISOString()),
    sqlStringLiteral(row.fileName),
    String(row.encryptedSizeBytes),
    `${sqlStringLiteral(JSON.stringify(row.rowCounts))}::jsonb`,
  ].join(", ");
  return `insert into public.backups (${columns}) values (${values});`;
}
