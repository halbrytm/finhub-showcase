/**
 * Redaction guard — pure logic.
 *
 * Deliberate deviation from AGENTS.md's "domain logic lives in
 * supabase/functions/_shared/, as dependency-free TypeScript with no I/O":
 * that convention exists so one copy of *domain* logic serves both the Deno
 * Edge Function and Node. This module has no domain in it — it is Node-only
 * commit tooling with nothing for Deno to import — so it lives beside its
 * own CLI (`index.ts`) instead.
 *
 * Every function here is pure: no `git`, no filesystem, no `process.exit`.
 * `index.ts` does all the I/O (reading the denylist, running `git`) and
 * hands the raw text to these functions, which is what lets a test drive
 * every acceptance criterion without a git repository or a real denylist.
 */

/** One usable line from the denylist, numbered by its position among usable
 * entries only — blank lines and comments do not consume a number. This is
 * the number the guard's output calls "entry #N" (RG2): it identifies which
 * denylist line matched without repeating the line's own text. */
export interface DenylistEntry {
  readonly index: number;
  readonly value: string;
}

/** One added line from a staged diff, with the line number it has in the
 * new (staged) version of the file. */
export interface AddedLine {
  readonly path: string;
  readonly lineNumber: number;
  readonly text: string;
}

/** One denylist entry found as a case-insensitive substring of one added
 * line. Carries nothing about *what* matched — only where. */
export interface DenylistMatch {
  readonly path: string;
  readonly lineNumber: number;
  readonly entryIndex: number;
}

/** One staged path that falls under a blocked pattern (RG5). */
export interface BlockedPathMatch {
  readonly path: string;
  readonly pattern: string;
}

// ---------------------------------------------------------------------------
// Denylist parsing
// ---------------------------------------------------------------------------

/**
 * Parses the raw text of a denylist file into usable entries. A line is
 * dropped, not numbered, when it is blank or when its first non-whitespace
 * character is `#` (RG7). Every surviving line is trimmed and numbered in
 * file order, starting at 1.
 *
 * An empty result (RG3) means "nothing usable was found" — the caller
 * decides what to do about that; this function only reports it truthfully
 * rather than inventing an entry to avoid an empty list.
 */
export function parseDenylist(raw: string): DenylistEntry[] {
  const entries: DenylistEntry[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.startsWith("#")) continue;
    entries.push({ index: entries.length + 1, value: trimmed });
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Diff parsing — unified diff text (e.g. `git diff --cached --unified=0`)
// ---------------------------------------------------------------------------

/** Strips a leading `a/`/`b/` prefix git puts on paths in `---`/`+++`
 * headers, and reports `/dev/null` (the "this side does not exist" marker,
 * e.g. a pure deletion's `+++` side) as no path at all. */
function normalizeDiffHeaderPath(rawHeaderValue: string): string | null {
  let value = rawHeaderValue.trim();
  if (value === "/dev/null") return null;
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    value = value.slice(1, -1);
  }
  if (value.startsWith("a/") || value.startsWith("b/")) {
    value = value.slice(2);
  }
  return value;
}

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * Extracts every added line from unified diff text, with the path and line
 * number it has in the new (staged) version of its file (RG4: only added
 * lines; a removed line never appears here).
 *
 * Handles the case this guard is actually run against — `git diff --cached
 * --unified=0` — and degrades gracefully on diffs with more context: a
 * space-prefixed context line still advances the new-file line counter, it
 * is just never reported as added.
 */
export function parseAddedLines(diffText: string): AddedLine[] {
  const result: AddedLine[] = [];
  let currentPath: string | null = null;
  let newLineNumber = 0;

  // File headers (`--- `, `+++ `) exist only between a `diff --git` line and its
  // first hunk. Inside a hunk a line starting `++ ` or `-- ` is content, so
  // headers are recognised only while no hunk is open.
  let inHunk = false;

  for (const line of diffText.split("\n")) {
    if (!inHunk || line.startsWith("diff --git")) {
      if (line.startsWith("diff --git")) {
        currentPath = null;
        newLineNumber = 0;
        inHunk = false;
        continue;
      }
      if (line.startsWith("+++ ")) {
        currentPath = normalizeDiffHeaderPath(line.slice(4));
        newLineNumber = 0;
        continue;
      }
      if (line.startsWith("--- ")) {
        continue; // the old-file header; irrelevant to new-file line numbers
      }
    }
    if (line.startsWith("@@")) {
      inHunk = true;
      const match = HUNK_HEADER.exec(line);
      if (match) {
        const [, newStart] = match as unknown as [string, string];
        newLineNumber = Number(newStart);
      }
      continue;
    }
    if (currentPath === null) continue; // outside any file's hunks

    if (line.startsWith("+")) {
      result.push({ path: currentPath, lineNumber: newLineNumber, text: line.slice(1) });
      newLineNumber += 1;
      continue;
    }
    if (line.startsWith("-")) {
      continue; // removed line — does not consume a new-file line number
    }
    if (line.startsWith("\\")) {
      continue; // "\ No newline at end of file" — not a content line
    }
    if (line.startsWith(" ")) {
      newLineNumber += 1; // context line, only present with non-zero unified context
      continue;
    }
    // Anything else here (e.g. "Binary files ... differ", "index ...",
    // "new file mode ...") carries no line-level content to scan.
  }

  return result;
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/**
 * Every denylist entry that appears, case-insensitively, as a substring of
 * every added line — all matches, not only the first (RG10), so one run
 * tells the whole story.
 */
export function findDenylistMatches(
  addedLines: readonly AddedLine[],
  denylist: readonly DenylistEntry[],
): DenylistMatch[] {
  const matches: DenylistMatch[] = [];
  for (const line of addedLines) {
    const haystack = line.text.toLowerCase();
    for (const entry of denylist) {
      if (haystack.includes(entry.value.toLowerCase())) {
        matches.push({ path: line.path, lineNumber: line.lineNumber, entryIndex: entry.index });
      }
    }
  }
  return matches;
}

// ---------------------------------------------------------------------------
// Masking (RG2) — the single choke point every printed string must pass
// through, so a message added later cannot forget to redact.
// ---------------------------------------------------------------------------

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Replaces every case-insensitive occurrence of every denylist entry in
 * `text` with `[redacted]`. This is not only for the content of an added
 * line — a *path* can itself carry a denylisted value (a file named after
 * an account uid, for example), so this must run on everything the guard
 * is about to print: a match's file path, a blocked path and the pattern
 * it matched, the denylist path in a `RG3` message, and any `git` failure
 * detail. `index.ts` is expected to route every emitted string through
 * this before it reaches `console.error` — not selected call sites, all of
 * them, which is why this takes the denylist as a plain argument rather
 * than assuming some global "the current run's entries".
 */
export function maskDenylistValues(text: string, denylist: readonly DenylistEntry[]): string {
  let masked = text;
  for (const entry of denylist) {
    if (entry.value.length === 0) continue;
    const pattern = new RegExp(escapeForRegExp(entry.value), "gi");
    masked = masked.replace(pattern, "[redacted]");
  }
  return masked;
}

// ---------------------------------------------------------------------------
// Binary staged content (RG11)
// ---------------------------------------------------------------------------

/**
 * Parses `git diff --cached --numstat -z` output and returns every path git
 * itself reports as binary — both the added- and removed-line counts
 * rendered as `-` rather than a number, because there are no lines to
 * count. Byte-scanning a binary file is deliberately not attempted: a
 * value inside a compressed or encoded format is not present as plain
 * text, so a scan finding nothing there would be false confidence, not
 * safety.
 *
 * The input is the `-z` form, on purpose: without `-z` git quotes a path
 * holding `"`, `\`, a control character or (under `core.quotePath`) a
 * non-ASCII byte, and the quoted spelling never matches the unquoted `-z`
 * name list `index.ts` intersects this with. In `-z` form every record is
 * NUL-terminated and paths are raw:
 *   - ordinary file: `<added>\t<removed>\t<path>\0`
 *   - rename or copy: `<added>\t<removed>\t\0<old path>\0<new path>\0` —
 *     the path field after the second tab is empty and the two paths follow
 *     as separate NUL fields.
 *
 * A rename is reported under its **new** path, so a content-identical rename
 * of a binary file lines up with the same `--diff-filter=ACMR` name list
 * `index.ts` already uses for text paths, with no special-casing on that
 * side. `index.ts` still decides which of these paths are a pure deletion
 * (allowed, same reasoning as `findBlockedPaths`).
 */
export function parseBinaryNumstat(numstatZText: string): string[] {
  const paths: string[] = [];
  const fields = numstatZText.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i] as string;
    if (field.length === 0) continue;
    const firstTab = field.indexOf("\t");
    const secondTab = firstTab === -1 ? -1 : field.indexOf("\t", firstTab + 1);
    if (firstTab === -1 || secondTab === -1) continue;
    const added = field.slice(0, firstTab);
    const removed = field.slice(firstTab + 1, secondTab);
    let path = field.slice(secondTab + 1);
    if (path.length === 0) {
      // Rename/copy record: old path, then new path, as the next two fields.
      path = fields[i + 2] ?? "";
      i += 2;
    }
    if (added === "-" && removed === "-" && path.length > 0) paths.push(path);
  }
  return paths;
}

// ---------------------------------------------------------------------------
// Blocked paths (RG5)
// ---------------------------------------------------------------------------

interface BlockedPathRule {
  readonly pattern: string;
  test(path: string): boolean;
}

const BLOCKED_PATH_RULES: readonly BlockedPathRule[] = [
  {
    pattern: "spike/eb/raw/",
    test: (path) => path === "spike/eb/raw" || path.startsWith("spike/eb/raw/"),
  },
  {
    pattern: "spike/eb/report.md",
    test: (path) => path === "spike/eb/report.md",
  },
  // A spreadsheet export is the single richest source of real data in this
  // project (docs/Rachunki.xlsx is exactly that), and it does not become
  // safe by sitting one directory below docs/ — so this matches the
  // extension anywhere, not only under docs/.
  //
  // Exempted: tests/. AC26 (.ai/specs/2026-09-16-eb-sync-and-history-import.md)
  // already requires every test fixture to be invented, never real data, and
  // a later phase's spreadsheet import will need its own xlsx/csv fixtures
  // there. Blocking tests/ would make that untestable rather than safer.
  // This is a deliberate hole in the rule, not an oversight.
  {
    pattern: "*.xlsx",
    test: (path) => /\.xlsx$/i.test(path) && !isUnderTests(path),
  },
  {
    pattern: "*.csv",
    test: (path) => /\.csv$/i.test(path) && !isUnderTests(path),
  },
];

function isUnderTests(path: string): boolean {
  return path === "tests" || path.startsWith("tests/");
}

/**
 * Every staged path that falls under a blocked pattern, whichever rule it
 * matches. Deliberately matches these against paths gaining or keeping
 * content in the staged tree, not against a pure deletion — the same trap
 * RG4 names for line content applies to a path: a commit that removes a
 * mistakenly-tracked file under one of these patterns must be able to
 * proceed, or the only way out is `--no-verify`. `index.ts` is what decides
 * which staged paths this function ever sees (it excludes deletions before
 * calling this).
 */
export function findBlockedPaths(stagedPaths: readonly string[]): BlockedPathMatch[] {
  const matches: BlockedPathMatch[] = [];
  for (const path of stagedPaths) {
    for (const rule of BLOCKED_PATH_RULES) {
      if (rule.test(path)) {
        matches.push({ path, pattern: rule.pattern });
      }
    }
  }
  return matches;
}
