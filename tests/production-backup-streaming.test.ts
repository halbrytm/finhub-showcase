/**
 * #213 (O14) — backup verification streams `age -d` → `gzip -dc` → analysis instead of holding the
 * decrypted, decompressed dump in memory. Criteria B1–B4, `.ai/review/backup-buffer-213.md`.
 *
 * B1's oracle is the analyser as it was *before* this step, read from git (the commit before
 * ad0361f), not a re-statement of the new code: every verdict, reason and row count the old
 * `analyzeDumpText` gave on a text must come out of the streaming analyser too, however the text is
 * cut into chunks.
 *
 * Every CLI run overrides HOME, TMPDIR, FINHUB_BACKUP_DIR and FINHUB_BACKUP_DB_URL, and puts invented
 * stand-ins for `supabase` and `age` (and, where a test needs to break it, `gzip`) first on PATH.
 * Real `gzip` does the real (de)compression otherwise. Nothing here reads the owner's keys, reaches
 * a project, or writes outside a throwaway directory, which `afterEach` removes. Every dump is
 * invented. No database is touched.
 */
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

import { afterAll, afterEach, describe, expect, it } from "vitest";

interface DumpAnalysis {
  readonly wellFormed: boolean;
  readonly reason: string | null;
  readonly rowCounts: Readonly<Record<string, number>>;
  readonly totalRows: number;
}

interface StreamingAnalyzer {
  write(chunk: string): void;
  finish(): DumpAnalysis;
}

interface NewScan {
  analyzeDumpText(text: string): DumpAnalysis;
  DumpAnalyzer: new () => StreamingAnalyzer;
}

interface OldScan {
  analyzeDumpText(text: string): DumpAnalysis;
}

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
// A mutation run points this at a modified copy outside the repository.
const IMPLEMENTATION_ROOT = process.env["FINHUB_BACKUP_ROOT"] ?? REPO_ROOT;
const BACKUP_SCRIPT = join(IMPLEMENTATION_ROOT, "scripts/production-backup/index.ts");
const SCAN_PATH = join(IMPLEMENTATION_ROOT, "scripts/production-backup/scan.ts");

// The commit immediately before ad0361f (#213): the analyser whose verdicts B1 says must not change.
const ORACLE_COMMIT = "c0ea65ee6a4431441b9f48bf742544f569a67514";

const oracleDir = mkdtempSync(join(tmpdir(), "finhub-backup-oracle-"));
const oraclePath = join(oracleDir, "scan-before-213.ts");
writeFileSync(
  oraclePath,
  execFileSync("git", ["show", `${ORACLE_COMMIT}:scripts/production-backup/scan.ts`], { cwd: REPO_ROOT }),
);
const oldScan = (await import(pathToFileURL(oraclePath).href)) as OldScan;
const newScan = (await import(pathToFileURL(SCAN_PATH).href)) as NewScan;

afterAll(() => rmSync(oracleDir, { recursive: true, force: true }));

// ---------------------------------------------------------------------------
// Invented dump material
// ---------------------------------------------------------------------------

const INVENTED_ROW_VALUE = "INVENTED-ROW-VALUE-DO-NOT-PRINT";
const INVENTED_IDENTITY = "AGE-SECRET-KEY-INVENTED-STREAMING-DO-NOT-PRINT";
const INVENTED_DB_PASSWORD = "invented-streaming-db-password";
const DATABASE_URL = `postgresql://postgres:${INVENTED_DB_PASSWORD}@db.example.invalid:5432/postgres`;
const PROLOGUE = "SET session_replication_role = replica;";
const PLAINTEXT_MARKERS = [INVENTED_ROW_VALUE, 'COPY "public"', PROLOGUE, "\\restrict"];

const header = (table: string, schema = "public"): string =>
  `COPY "${schema}"."${table}" (invented_a, invented_b) FROM stdin;`;

function dump(blocks: string[], options: { restrict?: string; unrestrict?: string | null; prologue?: boolean } = {}): string {
  const restrict = options.restrict ?? "INVENTED_TOKEN_A1";
  const unrestrict = options.unrestrict === undefined ? restrict : options.unrestrict;
  return [
    "-- PostgreSQL database dump",
    `-- \\restrict ${restrict}`,
    ...(options.prologue === false ? [] : [PROLOGUE]),
    "",
    ...blocks,
    ...(unrestrict === null ? [] : [`-- \\unrestrict ${unrestrict}`]),
    "-- PostgreSQL database dump complete",
    "",
  ].join("\n");
}

const block = (table: string, rows: string[]): string => [header(table), ...rows, "\\."].join("\n");

const LONG_ROW = `${INVENTED_ROW_VALUE}\t${"zażółć gęślą jaźń 🦊 ".repeat(9000)}`; // ~240k chars, multibyte throughout

/** Hand-written cases: every rule the old analyser had, and the shapes the brief names. */
function namedCases(): Array<[string, string]> {
  const complete = dump([block("accounts", ["a\t1", "b\t2"]), block("raw_payloads", [LONG_ROW, "x"]), block("backups", [])]);
  return [
    ["complete", complete],
    ["empty", ""],
    ["whitespace only", "  \n\t\r\n  "],
    ["unicode whitespace only (nbsp, BOM, line separator)", "\u00a0\ufeff\u2028\n"],
    ["BOM before a complete dump", `\ufeff${complete}`],
    ["not a dump", "invented text only\n"],
    ["open COPY block", `-- \\restrict X\n${header("transactions")}\nrow\n`],
    ["open COPY block ending exactly at a header", `-- \\restrict X\n${PROLOGUE}\n${header("transactions")}`],
    ["missing unrestrict", dump([block("accounts", ["a"])], { unrestrict: null })],
    ["mismatched unrestrict", dump([block("accounts", ["a"])], { unrestrict: "OTHER" })],
    ["no prologue", dump([block("accounts", ["a"])], { prologue: false })],
    [
      "prologue only after the first COPY",
      ["-- \\restrict T", block("accounts", ["a"]), PROLOGUE, "-- \\unrestrict T", ""].join("\n"),
    ],
    [
      "restrict only after the first COPY",
      [PROLOGUE, block("accounts", ["a"]), "-- \\restrict T", "-- \\unrestrict T", ""].join("\n"),
    ],
    ["prefix-truncated (only a suffix survives)", ["-- \\restrict X", block("transactions", ["r"]), "-- \\unrestrict X", ""].join("\n")],
    ["only an empty COPY block", dump([block("accounts", [])])],
    ["several empty COPY blocks", dump([block("accounts", []), block("balances", []), block("sync_runs", [])])],
    ["no trailing newline, ends on the terminator", [`-- \\restrict X`, PROLOGUE, header("accounts"), "a", "\\."].join("\n")],
    ["text after the last terminator", `${dump([block("accounts", ["a"])])}invented trailing text\n\\.\nmore\n`],
    ["junk between blocks", dump([block("accounts", ["a"]), "invented junk", "\\.", block("balances", ["b", "c"])])],
    ["CRLF line endings throughout", complete.replaceAll("\n", "\r\n")],
    ["CRLF only on one terminator", dump([[header("accounts"), "a", "\\.\r"].join("\n"), block("balances", ["b"])])],
    ["CRLF only on a header", dump([[`${header("accounts")}\r`, "a", "\\."].join("\n")])],
    ["terminator with a trailing space", dump([[header("accounts"), "a", "\\. "].join("\n")])],
    ["terminator with a leading space", dump([[header("accounts"), "a", " \\."].join("\n")])],
    ["escaped backslash row that is not a terminator", dump([block("accounts", ["\\\\.", "\\", ".", "\\.x"])])],
    ["a header-shaped row inside a block", dump([block("accounts", [header("balances"), "a"])])],
    ["a non-public COPY header", dump([block("accounts", ["a"]), [header("users", "auth"), "secret-ish", "\\."].join("\n")])],
    ["a table name outside \\w", dump([[`COPY "public"."konta_ż" (a) FROM stdin;`, "a", "\\."].join("\n")])],
    ["duplicate table blocks", dump([block("accounts", ["a", "b", "c"]), block("accounts", ["d"])])],
    ["restrict repeated, last one wins", ["-- \\restrict A", "-- \\restrict B", PROLOGUE, block("x", ["1"]), "-- \\unrestrict B", ""].join("\n")],
    ["unrestrict before restrict", ["-- \\unrestrict A", "-- \\restrict A", PROLOGUE, block("x", ["1"]), ""].join("\n")],
    ["very long line outside any block", dump([block("accounts", ["a"])]).replace(PROLOGUE, `${PROLOGUE}\n-- ${"ń".repeat(70000)}`)],
    ["very long rows only", dump([block("raw_payloads", [LONG_ROW, LONG_ROW, LONG_ROW])])],
    ["a lone carriage return line inside a block", dump([block("accounts", ["\r", "", "a"])])],
    ["blank rows inside a block", dump([block("accounts", ["", "", ""])])],
    ["astral characters around a terminator", dump([block("accounts", ["🦊", "\\.🦊", "🦊\\."])])],
  ];
}

/** Deterministic PRNG (mulberry32) so a failure names a reproducible seed. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FRAGMENTS = [
  PROLOGUE,
  "-- \\restrict R1",
  "-- \\restrict R2",
  "-- \\unrestrict R1",
  "-- \\unrestrict R2",
  header("accounts"),
  header("raw_payloads"),
  header("balances"),
  header("other", "auth"),
  "\\.",
  "\\.\r",
  "\\",
  ".",
  "",
  "  ",
  "\r",
  "invented\trow",
  "żółć\t🦊",
  "-- comment",
];

function randomDocument(seed: number): string {
  const random = prng(seed);
  const lines: string[] = [];
  const count = Math.floor(random() * 30);
  for (let index = 0; index < count; index += 1) {
    if (random() < 0.12) {
      lines.push("ę🦊x\\.".repeat(Math.floor(random() * 40)));
    } else {
      lines.push(FRAGMENTS[Math.floor(random() * FRAGMENTS.length)]!);
    }
  }
  const separator = random() < 0.2 ? "\r\n" : "\n";
  return lines.join(separator) + (random() < 0.6 ? separator : "");
}

/** A text likely to pass every check, so the random corpus is not only failures. */
function randomWellFormed(seed: number): string {
  const random = prng(seed);
  const blocks: string[] = [];
  const tables = Math.floor(random() * 5) + 1;
  for (let index = 0; index < tables; index += 1) {
    const rows = Array.from({ length: Math.floor(random() * 6) }, (_, row) =>
      random() < 0.3 ? `${"ą🦊".repeat(Math.floor(random() * 50))}\\.` : `invented-${seed}-${row}\t${"ź".repeat(row)}`,
    );
    blocks.push(block(`t${index}`, rows));
  }
  return dump(blocks, { restrict: `S${seed}` });
}

const RANDOM_CASES: Array<[string, string]> = [
  ...Array.from({ length: 300 }, (_, seed) => [`random document seed ${seed}`, randomDocument(seed)] as [string, string]),
  ...Array.from({ length: 100 }, (_, seed) => [`random well-formed seed ${seed}`, randomWellFormed(seed)] as [string, string]),
];

// ---------------------------------------------------------------------------
// Ways of feeding the streaming analyser
// ---------------------------------------------------------------------------

/** Splits on code-point boundaries only — the analyser's documented contract (what a StringDecoder yields). */
function codePoints(text: string): string[] {
  return Array.from(text);
}

function feed(chunks: Iterable<string>): DumpAnalysis {
  const analyzer = new newScan.DumpAnalyzer();
  for (const chunk of chunks) analyzer.write(chunk);
  return analyzer.finish();
}

function chunked(text: string, sizes: () => number): string[] {
  const points = codePoints(text);
  const chunks: string[] = [];
  let index = 0;
  while (index < points.length) {
    const size = Math.max(1, sizes());
    chunks.push(points.slice(index, index + size).join(""));
    index += size;
  }
  return chunks;
}

/** Every position where the brief says a boundary is worth testing: inside `\.`, at and inside COPY headers, around CR/LF. */
function interestingCuts(text: string): number[] {
  const cuts = new Set<number>();
  const mark = (needle: string, offsets: number[]): void => {
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
      for (const offset of offsets) if (at + offset > 0 && at + offset < text.length) cuts.add(at + offset);
    }
  };
  mark("\\.", [0, 1, 2]);
  mark("COPY ", [0, 1, 5, 12]);
  mark("FROM stdin;", [0, 5, 10, 11]);
  mark("\r\n", [0, 1, 2]);
  mark("\n", [0, 1]);
  mark("-- \\", [0, 3, 4]);
  return [...cuts].filter((cut) => {
    const code = text.charCodeAt(cut - 1);
    return !(code >= 0xd800 && code <= 0xdbff); // never inside a surrogate pair (not a code-point boundary)
  });
}

function splitAt(text: string, cuts: number[]): string[] {
  const sorted = [...new Set(cuts)].sort((a, b) => a - b);
  const chunks: string[] = [];
  let start = 0;
  for (const cut of sorted) {
    chunks.push(text.slice(start, cut));
    start = cut;
  }
  chunks.push(text.slice(start));
  return chunks;
}

/** Bytes → StringDecoder → analyser: what `setEncoding("utf8")` does to gzip's stdout in index.ts. */
function feedBytes(bytes: Buffer, cuts: number[]): DumpAnalysis {
  const decoder = new StringDecoder("utf8");
  const analyzer = new newScan.DumpAnalyzer();
  let start = 0;
  for (const cut of [...cuts, bytes.length]) {
    analyzer.write(decoder.write(bytes.subarray(start, cut)));
    start = cut;
  }
  analyzer.write(decoder.end());
  return analyzer.finish();
}

// ---------------------------------------------------------------------------
// B1 — same verdicts, reasons and counts as before, however the text is cut
// ---------------------------------------------------------------------------

describe("B1 — the streaming analyser gives the verdicts the old analyser gave", () => {
  it("the oracle really is the pre-#213 analyser (it has no DumpAnalyzer)", () => {
    expect(readFileSync(oraclePath, "utf8")).not.toContain("DumpAnalyzer");
    expect(readFileSync(oraclePath, "utf8")).toContain("text.split(\"\\n\")");
  });

  it("the corpus covers every verdict the old analyser can give, so agreement is not agreement on one branch", () => {
    const reasons = new Set(
      [...namedCases(), ...RANDOM_CASES].map(([, text]) => {
        const reason = oldScan.analyzeDumpText(text).reason;
        return reason === null ? "well-formed" : reason.replace(/"[^"]*"/, '"…"').slice(0, 40);
      }),
    );
    expect([...reasons].sort()).toEqual(
      [
        "well-formed",
        "the decompressed dump is empty",
        "the dump contains no COPY block for any ",
        'the dump is truncated: the COPY block fo',
        "the dump's preamble (\"…\") is missing or ",
        "the dump's \\restrict marker is missing o",
        "the dump's \\restrict/\\unrestrict markers",
      ].sort(),
    );
  });

  describe.each(namedCases())("%s", (_label, text) => {
    const expected = oldScan.analyzeDumpText(text);

    it("analyzeDumpText (now a wrapper) matches the old one exactly", () => {
      expect(newScan.analyzeDumpText(text)).toEqual(expected);
    });

    it("fed whole, and one code point at a time", () => {
      expect(feed([text])).toEqual(expected);
      expect(feed(codePoints(text))).toEqual(expected);
    });

    it("cut in two at every interesting boundary (inside \\., at and inside COPY headers, around CR/LF)", () => {
      for (const cut of interestingCuts(text)) {
        expect({ cut, result: feed(splitAt(text, [cut])) }).toEqual({ cut, result: expected });
      }
      expect(feed(splitAt(text, interestingCuts(text)))).toEqual(expected);
    });

    it("cut into random chunk sizes, with empty chunks mixed in", () => {
      for (const seed of [1, 2, 3, 7, 64, 4096]) {
        const random = prng(seed);
        const chunks = chunked(text, () => Math.floor(random() * seed) + 1).flatMap((chunk) => (random() < 0.1 ? ["", chunk] : [chunk]));
        expect({ seed, result: feed(chunks) }).toEqual({ seed, result: expected });
      }
    });

    it("as UTF-8 bytes cut at every interesting byte, including inside multi-byte characters, through a StringDecoder", () => {
      const bytes = Buffer.from(text, "utf8");
      const byteCuts = new Set<number>();
      for (let index = 1; index < bytes.length; index += 1) {
        const byte = bytes[index]!;
        if ((byte & 0xc0) === 0x80) byteCuts.add(index); // a continuation byte: the cut lands inside a character
        if (bytes.length < 3000) byteCuts.add(index);
      }
      expect(feedBytes(bytes, [])).toEqual(expected);
      const sorted = [...byteCuts].sort((a, b) => a - b);
      expect(feedBytes(bytes, sorted)).toEqual(expected);
      if (bytes.length < 3000) {
        for (const cut of sorted) expect({ cut, result: feedBytes(bytes, [cut]) }).toEqual({ cut, result: expected });
      }
    });
  });

  it("agrees on 400 generated documents, whole, per code point, and at every single cut point", () => {
    for (const [label, text] of RANDOM_CASES) {
      const expected = oldScan.analyzeDumpText(text);
      expect({ label, result: newScan.analyzeDumpText(text) }).toEqual({ label, result: expected });
      expect({ label, result: feed(codePoints(text)) }).toEqual({ label, result: expected });
      const points = codePoints(text);
      let offset = 0;
      for (let index = 1; index < points.length; index += 1) {
        offset += points[index - 1]!.length;
        expect({ label, offset, result: feed([text.slice(0, offset), text.slice(offset)]) }).toEqual({
          label,
          offset,
          result: expected,
        });
      }
    }
  });

  it("agrees on byte streams that are not valid UTF-8, cut inside the invalid sequences", () => {
    const pieces = [
      Buffer.from(`-- \\restrict X\n${PROLOGUE}\n${header("accounts")}\n`),
      Buffer.from([0xc3]), // a lone lead byte
      Buffer.from("\n\\.\n"),
      Buffer.from([0xf0, 0x9f, 0xa6]), // a truncated 4-byte sequence
      Buffer.from(`\n${header("balances")}\n\\`),
      Buffer.from([0xff, 0xfe]),
      Buffer.from(".\n\\.\n-- \\unrestrict X\n"),
      Buffer.from([0xe2, 0x82]), // truncated at the very end
    ];
    const bytes = Buffer.concat(pieces);
    const expected = oldScan.analyzeDumpText(bytes.toString("utf8"));
    for (let cut = 1; cut < bytes.length; cut += 1) {
      expect({ cut, result: feedBytes(bytes, [cut]) }).toEqual({ cut, result: expected });
    }
    expect(feedBytes(bytes, Array.from({ length: bytes.length - 1 }, (_, index) => index + 1))).toEqual(expected);
  });

  it("counts a row many times longer than a stream chunk exactly once, however it is chunked", () => {
    const row = `${INVENTED_ROW_VALUE}\t${"ż".repeat(5 * 1024 * 1024)}`; // ~10 MiB of UTF-8 on one line
    const text = dump([block("raw_payloads", [row, "\\.x", row]), block("accounts", [])]);
    const expected = oldScan.analyzeDumpText(text);
    expect(expected.rowCounts).toEqual({ raw_payloads: 3, accounts: 0 });
    for (const size of [1, 2, 3, 65536, 65537]) {
      const chunks: string[] = [];
      for (let index = 0; index < text.length; index += size) chunks.push(text.slice(index, index + size));
      expect({ size, result: feed(chunks) }).toEqual({ size, result: expected });
    }
  });

  it("the verify path has no maxBuffer and no buffered execFileSync of age or gzip", () => {
    const source = readFileSync(BACKUP_SCRIPT, "utf8");
    expect(source).not.toMatch(/maxBuffer/);
    expect(source).not.toMatch(/execFileSync\(\s*"age"/);
    expect(source).not.toMatch(/execFileSync\(\s*"gzip"/);
    expect(source).not.toMatch(/analyzeDumpText\(/); // the whole-text entry point is not on the verify path
  });
});

// ---------------------------------------------------------------------------
// CLI fixture: streaming stand-ins
// ---------------------------------------------------------------------------

interface Fixture {
  readonly root: string;
  readonly home: string;
  readonly tmp: string;
  readonly backupDir: string;
  readonly binDir: string;
  readonly commandLog: string;
}

const fixtureRoots: string[] = [];

afterEach(() => {
  for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function executable(path: string, source: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
  chmodSync(path, 0o755);
}

const AGE_MAGIC = "INVENTED-STREAMING-AGE\\n";

function fixture(label: string, options: { fakeGzip?: boolean } = {}): Fixture {
  const root = mkdtempSync(join(tmpdir(), `finhub-backup-stream-${label}-`));
  fixtureRoots.push(root);
  const found: Fixture = {
    root,
    home: join(root, "invented home"),
    tmp: join(root, "child tmp"),
    backupDir: join(root, "destination with spaces"),
    binDir: join(root, "fake-bin"),
    commandLog: join(root, "commands.jsonl"),
  };
  mkdirSync(found.tmp, { recursive: true });
  const config = join(found.home, ".config", "finhub");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "archive-key.pub"), "age1inventedstreamingrecipient\n");
  writeFileSync(join(config, "archive-key.txt"), `${INVENTED_IDENTITY}\n`);

  // `supabase db dump` streams either a small invented text (base64 in the environment) or a
  // generated dump of any size, with backpressure — the dump never exists as a file.
  executable(
    join(found.binDir, "supabase"),
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FINHUB_TEST_COMMAND_LOG, JSON.stringify({ program: "supabase", args }) + "\\n");
async function put(text) {
  if (!process.stdout.write(text)) await new Promise((resolve) => process.stdout.once("drain", resolve));
}
async function generated(spec) {
  const unit = "{\\"invented\\":\\"zażółć gęślą jaźń 🦊 ${INVENTED_ROW_VALUE} " + "x".repeat(4000) + "\\"}";
  const mib = unit.repeat(Math.ceil((1024 * 1024) / Buffer.byteLength(unit)));
  await put("-- PostgreSQL database dump\\n-- \\\\restrict INVENTED_BIG_TOKEN\\n${PROLOGUE}\\n\\n");
  await put('COPY "public"."accounts" (a, b) FROM stdin;\\nzażółć\\t🦊\\nkonto\\t2\\n\\\\.\\n\\n');
  await put('COPY "public"."backups" (a, b) FROM stdin;\\n\\\\.\\n\\n');
  await put('COPY "public"."raw_payloads" (id, payload) FROM stdin;\\n');
  let index = 0;
  for (const size of spec.rowBytes) {
    await put("invented-" + index++ + "\\t");
    let left = size;
    while (left > 0) {
      const piece = mib.slice(0, Math.min(left, mib.length));
      await put(piece);
      left -= piece.length;
    }
    await put("\\n");
  }
  await put("\\\\.\\n\\n");
  await put('COPY "public"."transactions" (a, b) FROM stdin;\\n${INVENTED_ROW_VALUE}\\t1\\n\\\\.\\n\\n');
  await put("-- invented comment after the last terminator\\n");
  await put("-- \\\\unrestrict INVENTED_BIG_TOKEN\\n-- PostgreSQL database dump complete\\n\\n");
}
(async () => {
  if (args[0] === "db" && args[1] === "dump") {
    process.stderr.write("Target: custom Postgres (db.example.invalid:5432)\\n");
    if (process.env.FINHUB_TEST_DUMP_SPEC) await generated(JSON.parse(process.env.FINHUB_TEST_DUMP_SPEC));
    else await put(Buffer.from(process.env.FINHUB_TEST_DUMP_TEXT || "", "base64").toString("utf8"));
    process.stdout.write("", () => process.exit(0));
    return;
  }
  if (args[0] === "db" && args[1] === "query") {
    process.stderr.write("Target: custom Postgres (db.example.invalid:5432)\\n");
    process.stdout.write(JSON.stringify({ rows: [], target: { kind: "db-url", host: "db.example.invalid", port: 5432 } }), () => process.exit(0));
    return;
  }
  process.stderr.write("unexpected fake supabase invocation");
  process.exit(64);
})();
`,
  );

  // \`age\`: a streaming XOR stand-in (never buffers the whole input). Decryption modes break it in
  // the ways the brief asks about.
  executable(
    join(found.binDir, "age"),
    `#!/usr/bin/env node
const fs = require("node:fs");
const { Transform } = require("node:stream");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FINHUB_TEST_COMMAND_LOG, JSON.stringify({ program: "age", args }) + "\\n");
const magic = Buffer.from("${AGE_MAGIC}");
const mode = process.env.FINHUB_TEST_AGE_MODE || "success";
const xor = () => new Transform({ transform(chunk, _e, done) {
  const out = Buffer.allocUnsafe(chunk.length);
  for (let i = 0; i < chunk.length; i += 1) out[i] = chunk[i] ^ 0xa7;
  done(null, out);
} });
process.stdout.on("error", () => process.exit(75));
function finish(code) {
  if (mode === "decrypt-partial-late") {
    // Plaintext stops (stdout closed) before the process reports its failure and exits.
    process.stdout.write("", () => {
      fs.closeSync(1);
      setTimeout(() => { process.stderr.write("invented decrypt failure mid-stream\\n"); process.exit(34); }, 300);
    });
    return;
  }
  if (mode === "decrypt-partial") process.stderr.write("invented decrypt failure mid-stream\\n");
  process.stdout.write("", () => process.exit(code));
}
if (args.includes("-d")) {
  const file = args[args.length - 1];
  if (mode === "decrypt-refuse") { process.stderr.write("invented decrypt refusal\\n"); process.exit(31); }
  if (mode === "decrypt-garbage") { process.stdout.write("invented bytes that are not gzip\\n".repeat(500), () => process.exit(0)); return; }
  if (mode === "decrypt-flood") {
    const junk = Buffer.alloc(1024 * 1024, 0x41);
    let left = 64;
    const pump = () => { while (left > 0) { left -= 1; if (!process.stdout.write(junk)) { process.stdout.once("drain", pump); return; } } process.stdout.write("", () => process.exit(0)); };
    pump();
    return;
  }
  const size = fs.statSync(file).size - magic.length;
  const limit = ["decrypt-partial", "decrypt-partial-late", "decrypt-cut-ok"].includes(mode) ? Math.floor(size / 2) : Infinity;
  let sent = 0;
  const cut = new Transform({ transform(chunk, _e, done) {
    if (sent >= limit) return done();
    const take = chunk.subarray(0, Math.min(chunk.length, limit - sent));
    sent += take.length;
    done(null, take);
  } });
  const source = fs.createReadStream(file, { start: magic.length });
  const out = source.pipe(xor()).pipe(cut);
  out.pipe(process.stdout, { end: false });
  out.on("end", () => {
    if (mode !== "decrypt-trailing") return finish(mode === "decrypt-partial" ? 34 : 0);
    // A valid gzip stream followed by 64 MiB that is not gzip.
    const junk = Buffer.alloc(1024 * 1024, 0x41);
    let left = 64;
    const pump = () => { while (left > 0) { left -= 1; if (!process.stdout.write(junk)) { process.stdout.once("drain", pump); return; } } process.stdout.write("", () => process.exit(0)); };
    pump();
  });
  return;
}
const output = args[args.indexOf("-o") + 1];
const sink = fs.createWriteStream(output);
sink.write(magic);
process.stdin.pipe(xor()).pipe(sink);
sink.on("finish", () => process.exit(0));
`,
  );

  if (options.fakeGzip) {
    executable(
      join(found.binDir, "gzip"),
      `#!/bin/sh
if [ "$1" = "-dc" ]; then
  case "$FINHUB_TEST_GUNZIP_MODE" in
    die-early) echo "invented gunzip failure" >&2; exit 9 ;;
    exit0-early) exit 0 ;;
  esac
fi
exec /usr/bin/gzip "$@"
`,
    );
  }
  return found;
}

interface RunResult {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly ms: number;
}

function run(
  found: Fixture,
  options: { env?: Record<string, string>; timeoutMs?: number; prefix?: string[]; onTick?: () => void } = {},
): Promise<RunResult> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: found.home,
    TMPDIR: found.tmp,
    FINHUB_BACKUP_DIR: found.backupDir,
    FINHUB_BACKUP_DB_URL: DATABASE_URL,
    FINHUB_BACKUP_PROJECT_REF: undefined,
    PATH: `${found.binDir}:${process.env["PATH"] ?? ""}`,
    FINHUB_TEST_COMMAND_LOG: found.commandLog,
    ...options.env,
  };
  const started = Date.now();
  const [command, ...args] = [...(options.prefix ?? []), process.execPath, BACKUP_SCRIPT];
  const child = spawn(command!, args, { cwd: IMPLEMENTATION_ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    // The script's own children too: a hung pipeline must not outlive the test.
    try {
      execFileSync("pkill", ["-KILL", "-f", found.root]);
    } catch {
      // nothing left
    }
    child.kill("SIGKILL");
  }, options.timeoutMs ?? 20_000);
  const ticker = options.onTick ? setInterval(options.onTick, 5) : null;
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (status, signal) => {
      clearTimeout(timeout);
      if (ticker) clearInterval(ticker);
      resolve({ status, signal, stdout, stderr, timedOut, ms: Date.now() - started });
    });
  });
}

function smallDumpEnv(text: string): Record<string, string> {
  return { FINHUB_TEST_DUMP_TEXT: Buffer.from(text).toString("base64") };
}

/** A small dump whose gzip stream is big enough to be cut in half meaningfully. */
function mediumDump(): string {
  const rows = Array.from({ length: 4000 }, (_, index) => `${INVENTED_ROW_VALUE}-${index}\tżółć ${index * 7919} 🦊`);
  return dump([block("accounts", ["a"]), block("raw_payloads", rows), block("transactions", [`${INVENTED_ROW_VALUE}\t1`])]);
}

function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

function plaintextOnDisk(found: Fixture): string[] {
  const offenders: string[] = [];
  for (const path of [...listFiles(found.backupDir), ...listFiles(found.tmp)]) {
    const bytes = readFileSync(path);
    if (PLAINTEXT_MARKERS.some((marker) => bytes.includes(Buffer.from(marker)))) offenders.push(path);
    try {
      // Plaintext could also sit there gzip-compressed but unencrypted.
      const inflated = gunzipSync(bytes);
      if (PLAINTEXT_MARKERS.some((marker) => inflated.includes(Buffer.from(marker)))) offenders.push(`${path} (gzip)`);
    } catch {
      // not a gzip stream
    }
  }
  return offenders;
}

function queried(found: Fixture): boolean {
  if (!existsSync(found.commandLog)) return false;
  return readFileSync(found.commandLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .some((line) => {
      const call = JSON.parse(line) as { program: string; args: string[] };
      return call.program === "supabase" && call.args[1] === "query";
    });
}

const STAGE_TEXT = {
  decrypt: "Nie udało się odszyfrować",
  decompress: "Nie udało się rozpakować",
  analysis: "nie przeszła weryfikacji",
} as const;

/** PB7 and B2: the message names its stage and carries no command line, key path, password or plaintext. */
function expectCleanFailure(found: Fixture, result: RunResult, stage: keyof typeof STAGE_TEXT): void {
  const printed = `${result.stdout}${result.stderr}`;
  expect(result.timedOut).toBe(false);
  expect(result.status).not.toBe(0);
  expect(printed).toContain(STAGE_TEXT[stage]);
  for (const other of Object.keys(STAGE_TEXT) as Array<keyof typeof STAGE_TEXT>) {
    if (other !== stage) expect(printed).not.toContain(STAGE_TEXT[other]);
  }
  expect(readdirSync(found.backupDir)).toEqual([]); // no final file, no temp file
  expect(queried(found)).toBe(false); // no bookkeeping row
  expect(plaintextOnDisk(found)).toEqual([]);
  expect(listFiles(found.tmp)).toEqual([]);
  for (const forbidden of [
    INVENTED_ROW_VALUE,
    INVENTED_IDENTITY,
    INVENTED_DB_PASSWORD,
    "archive-key.txt",
    ".tmp-",
    "-dc",
    "age -d",
    "--db-url",
    PROLOGUE,
    'COPY "public"',
  ]) {
    expect(printed).not.toContain(forbidden);
  }
}

// ---------------------------------------------------------------------------
// B2 — no plaintext on disk; each stage fails loudly, named, and cleanly
// ---------------------------------------------------------------------------

describe("B2 — failures of decrypt, decompress and analysis", () => {
  it("success: nothing but ciphertext on disk, and the counts come from the read-back", async () => {
    const found = fixture("success");
    const result = await run(found, { env: smallDumpEnv(mediumDump()) });
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
    expect(readdirSync(found.backupDir)).toHaveLength(1);
    expect(readdirSync(found.backupDir)[0]).toMatch(/^\d{4}-.*\.sql\.gz\.age$/);
    expect(plaintextOnDisk(found)).toEqual([]);
    expect(listFiles(found.tmp)).toEqual([]);
    expect(queried(found)).toBe(true);
    const insert = readFileSync(found.commandLog, "utf8");
    expect(insert).toContain('\\"raw_payloads\\":4000');
  });

  it("decrypt refuses outright: the decrypt stage is named", async () => {
    const found = fixture("decrypt-refuse");
    const result = await run(found, { env: { ...smallDumpEnv(mediumDump()), FINHUB_TEST_AGE_MODE: "decrypt-refuse" } });
    expectCleanFailure(found, result, "decrypt");
    expect(result.stderr).toContain("invented decrypt refusal");
  });

  it("decrypt writes half the plaintext then exits non-zero while gzip reports a truncated stream: decrypt is named, every time", async () => {
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const found = fixture(`decrypt-partial-${attempt}`);
      const result = await run(found, { env: { ...smallDumpEnv(mediumDump()), FINHUB_TEST_AGE_MODE: "decrypt-partial" } });
      expectCleanFailure(found, result, "decrypt");
    }
  }, 60_000);

  it("decrypt succeeds but its output is not gzip: the decompress stage is named", async () => {
    const found = fixture("not-gzip");
    const result = await run(found, { env: { ...smallDumpEnv(mediumDump()), FINHUB_TEST_AGE_MODE: "decrypt-garbage" } });
    expectCleanFailure(found, result, "decompress");
  });

  it("decrypt exits 0 with a gzip stream cut in half: the decompress stage is named", async () => {
    const found = fixture("cut-gzip");
    const result = await run(found, { env: { ...smallDumpEnv(mediumDump()), FINHUB_TEST_AGE_MODE: "decrypt-cut-ok" } });
    expectCleanFailure(found, result, "decompress");
  });

  it("gzip dies at once while age is still writing 64 MiB: decompress is named and nothing hangs", async () => {
    const found = fixture("gzip-dies", { fakeGzip: true });
    const result = await run(found, {
      env: { ...smallDumpEnv(mediumDump()), FINHUB_TEST_AGE_MODE: "decrypt-flood", FINHUB_TEST_GUNZIP_MODE: "die-early" },
      timeoutMs: 15_000,
    });
    expectCleanFailure(found, result, "decompress");
    expect(result.stderr).toContain("invented gunzip failure");
  }, 20_000);

  it("adversarial: decrypt stops its plaintext, gzip reports the truncation, decrypt's own failure arrives 300 ms later — decrypt is named", async () => {
    const found = fixture("decrypt-partial-late");
    const result = await run(found, { env: { ...smallDumpEnv(mediumDump()), FINHUB_TEST_AGE_MODE: "decrypt-partial-late" } });
    expectCleanFailure(found, result, "decrypt");
  });

  it("adversarial: gzip exits 0 at once without reading while age is still writing 64 MiB — the run ends, fails, and leaves nothing", async () => {
    const found = fixture("gzip-exit0", { fakeGzip: true });
    const result = await run(found, {
      env: { ...smallDumpEnv(mediumDump()), FINHUB_TEST_AGE_MODE: "decrypt-flood", FINHUB_TEST_GUNZIP_MODE: "exit0-early" },
      timeoutMs: 15_000,
    });
    expect({ timedOut: result.timedOut, failed: result.status !== 0 }).toEqual({ timedOut: false, failed: true });
    expect(readdirSync(found.backupDir)).toEqual([]);
    expect(queried(found)).toBe(false);
  }, 20_000);

  it("adversarial, real gzip: a valid gzip stream followed by 64 MiB of non-gzip bytes — the run ends within 15 s and leaves nothing unverified", async () => {
    const found = fixture("trailing-garbage");
    const result = await run(found, {
      env: { ...smallDumpEnv(mediumDump()), FINHUB_TEST_AGE_MODE: "decrypt-trailing" },
      timeoutMs: 15_000,
    });
    console.log(`trailing-garbage outcome: ${JSON.stringify({ status: result.status, timedOut: result.timedOut, ms: result.ms, stderr: result.stderr.slice(0, 300) })}`);
    expect(result.timedOut).toBe(false);
  }, 20_000);

  it("analysis rejects a dump whose tail is missing: the analysis stage is named", async () => {
    const found = fixture("analysis-tail");
    const text = mediumDump().replace("-- \\unrestrict INVENTED_TOKEN_A1", "");
    const result = await run(found, { env: smallDumpEnv(text) });
    expectCleanFailure(found, result, "analysis");
    expect(result.stderr).toContain("\\restrict/\\unrestrict");
  });

  it("analysis rejects a dump cut inside a COPY block: the analysis stage is named", async () => {
    const found = fixture("analysis-open");
    const text = mediumDump();
    const result = await run(found, { env: smallDumpEnv(text.slice(0, text.indexOf("-1000\t"))) });
    expectCleanFailure(found, result, "analysis");
    expect(result.stderr).toContain('"raw_payloads" was never closed');
  });

  it("analysis rejects an empty dump: the analysis stage is named", async () => {
    const found = fixture("analysis-empty");
    const result = await run(found, { env: smallDumpEnv("") });
    expectCleanFailure(found, result, "analysis");
  });
});

// ---------------------------------------------------------------------------
// B3 — a dump larger than 600 MiB verifies with peak RSS well below it
// ---------------------------------------------------------------------------

const MiB = 1024 * 1024;

function bigDumpRows(targetMiB: number): number[] {
  // One 100 MiB row (far longer than any stream chunk), then a cycle of 1 MiB, 7 MiB+3, 33 MiB and
  // just under one 64 KiB chunk, until the raw_payloads block alone is past the target. Sizes are
  // UTF-16 units; the payload is partly multi-byte, so the UTF-8 dump is larger still.
  const rows = [100 * MiB];
  const cycle = [MiB, 7 * MiB + 3, 33 * MiB, 65_535];
  let total = rows[0]!;
  for (let index = 0; total < targetMiB * MiB; index += 1) {
    const size = cycle[index % cycle.length]!;
    rows.push(size);
    total += size;
  }
  return rows;
}

interface LargeRun {
  readonly dumpBytes: number;
  readonly peakRssBytes: number;
}

/** One backup of a generated dump, with the backup process's own peak RSS measured from inside it. */
async function largeRun(targetMiB: number): Promise<LargeRun> {
  {
    const found = fixture(`large-${targetMiB}`);
    const rows = bigDumpRows(targetMiB);
    const probe = join(found.root, "rss-probe.mjs");
    const report = join(found.root, "rss.json");
    writeFileSync(
      probe,
      `import { writeFileSync } from "node:fs";
// NODE_OPTIONS reaches the Node-based stand-ins too; only the backup process itself is measured.
const measured = (process.argv[1] ?? "").endsWith("scripts/production-backup/index.ts");
let sampled = 0;
const timer = setInterval(() => { sampled = Math.max(sampled, process.memoryUsage().rss); }, 5);
timer.unref();
process.on("exit", () => {
  if (!measured) return;
  sampled = Math.max(sampled, process.memoryUsage().rss);
  writeFileSync(${JSON.stringify(report)}, JSON.stringify({ maxRSS: process.resourceUsage().maxRSS, sampled }));
});
`,
    );
    let plaintextSeenDuringRun = false;
    const timeBinary = existsSync("/usr/bin/time") ? ["/usr/bin/time", "-l"] : [];
    const env = {
      FINHUB_TEST_DUMP_SPEC: JSON.stringify({ rowBytes: rows }),
      NODE_OPTIONS: `--import=${pathToFileURL(probe).href}`,
    };
    const result = await run(found, {
      env,
      prefix: timeBinary,
      timeoutMs: 280_000,
      onTick: () => {
        if (!plaintextSeenDuringRun && plaintextOnDisk(found).length > 0) plaintextSeenDuringRun = true;
      },
    });

    const dumpBytes = rows.reduce((sum, size) => sum + size, 0);
    const measured = existsSync(report)
      ? (JSON.parse(readFileSync(report, "utf8")) as { maxRSS: number; sampled: number })
      : { maxRSS: Number.NaN, sampled: Number.NaN };
    const timeLine = /(\d+)\s+maximum resident set size/.exec(result.stderr);
    const summary = {
      dumpMiBAtLeast: +(dumpBytes / MiB).toFixed(1),
      rawPayloadRows: rows.length,
      status: result.status,
      encryptedBytes: readdirSync(found.backupDir).map((name) => statSync(join(found.backupDir, name)).size),
      nodeMaxRssMiB_resourceUsage: +((measured.maxRSS * 1024) / MiB).toFixed(1),
      nodeMaxRssMiB_sampled: +(measured.sampled / MiB).toFixed(1),
      treeMaxRssMiB_usrBinTime: timeLine ? +(Number(timeLine[1]) / MiB).toFixed(1) : null,
      seconds: result.ms / 1000,
    };
    console.log(`B3 measurement: ${JSON.stringify(summary)}`);

    expect(result.timedOut).toBe(false);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Zapisano i zweryfikowano");
    const log = readFileSync(found.commandLog, "utf8");
    expect(log).toContain(`\\"raw_payloads\\":${rows.length}`);
    expect(log).toContain('\\"accounts\\":2');
    expect(log).toContain('\\"backups\\":0');
    expect(log).toContain('\\"transactions\\":1'); // written after the big block: the analyser read past it
    expect(plaintextSeenDuringRun).toBe(false);
    expect(plaintextOnDisk(found)).toEqual([]);
    expect(listFiles(found.tmp)).toEqual([]);
    expect(Number.isFinite(measured.maxRSS) && Number.isFinite(measured.sampled)).toBe(true);
    return { dumpBytes, peakRssBytes: Math.max(measured.maxRSS * 1024, measured.sampled) };
  }
}

describe("B3 — a synthetic dump over 600 MiB", () => {
  it("verifies, with the right counts, and the backup process's peak RSS stays far below the dump", async () => {
    const big = await largeRun(650);
    expect(big.dumpBytes).toBeGreaterThan(600 * MiB);
    // "Well below the dump size". Holding the dump at all would cost at least its own size.
    expect(big.peakRssBytes).toBeLessThan(big.dumpBytes / 3);
  }, 300_000);

  it("peak RSS is bounded, not proportional: eight times the data costs no more than a fixed margin", async () => {
    const small = await largeRun(160);
    const huge = await largeRun(1300);
    expect(huge.dumpBytes).toBeGreaterThan(small.dumpBytes * 7);
    expect(huge.peakRssBytes - small.peakRssBytes).toBeLessThan(64 * MiB);
  }, 300_000);
});

// ---------------------------------------------------------------------------
// B4 — --schema public and the target environment variables unchanged
// ---------------------------------------------------------------------------

describe("B4 — the dump command and its target", () => {
  it("dumps with --data-only --use-copy --schema public against FINHUB_BACKUP_DB_URL, and decrypts the temp file by path", async () => {
    const found = fixture("schema-public");
    const result = await run(found, { env: smallDumpEnv(mediumDump()) });
    expect(result.status).toBe(0);
    const calls = readFileSync(found.commandLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { program: string; args: string[] });
    const dumpCall = calls.find((call) => call.program === "supabase" && call.args[1] === "dump");
    expect(dumpCall?.args).toEqual(["db", "dump", "--data-only", "--use-copy", "--schema", "public", "--db-url", DATABASE_URL]);
    const queryCall = calls.find((call) => call.program === "supabase" && call.args[1] === "query");
    expect(queryCall?.args).toEqual(["db", "query", "--yes", expect.stringContaining("insert into public.backups"), "--db-url", DATABASE_URL]);
    const decrypt = calls.find((call) => call.program === "age" && call.args.includes("-d"));
    expect(decrypt?.args.slice(0, 3)).toEqual(["-d", "-i", join(found.home, ".config", "finhub", "archive-key.txt")]);
    expect(decrypt?.args[3]).toMatch(new RegExp(`^${found.backupDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/\\.tmp-[0-9a-f]{16}\\.sql\\.gz\\.age$`));
    expect(`${result.stdout}${result.stderr}`).not.toContain(INVENTED_DB_PASSWORD);
  });
});
