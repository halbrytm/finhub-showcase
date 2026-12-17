/**
 * PB1-PB8 — production backup verification.
 *
 * Every CLI invocation overrides HOME, FINHUB_BACKUP_DIR and the database
 * target, and puts invented stand-ins for `supabase` and `age` first on PATH.
 * No test reads the owner's key material, reaches a remote project, or writes
 * outside a throwaway directory. Database checks use the disposable local
 * stack and roll their changes back.
 */
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";

import {
  attempt,
  become,
  becomeOwner,
  connect,
  createUser,
  inRolledBackTransaction,
  provision,
} from "./rls/support.ts";

interface BackupFileInfo {
  readonly name: string;
  readonly date: Date;
}

interface DumpAnalysis {
  readonly wellFormed: boolean;
  readonly reason: string | null;
  readonly rowCounts: Readonly<Record<string, number>>;
  readonly totalRows: number;
}

interface ScanModule {
  readonly BACKUP_FILE_SUFFIX: string;
  backupFileName(date: Date, disambiguator?: number): string;
  parseBackupTimestamp(name: string): Date | null;
  planRotation(entries: readonly BackupFileInfo[]): {
    readonly keep: readonly string[];
    readonly remove: readonly string[];
  };
  analyzeDumpText(text: string): DumpAnalysis;
  buildBackupInsertSql(row: {
    ranAt: Date;
    fileName: string;
    encryptedSizeBytes: number;
    rowCounts: Readonly<Record<string, number>>;
  }): string;
}

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
const IMPLEMENTATION_ROOT = process.env["FINHUB_BACKUP_ROOT"] ?? REPO_ROOT;
const BACKUP_SCRIPT = join(IMPLEMENTATION_ROOT, "scripts/production-backup/index.ts");
const SCAN_PATH = join(IMPLEMENTATION_ROOT, "scripts/production-backup/scan.ts");
const scan = (await import(pathToFileURL(SCAN_PATH).href)) as ScanModule;

const INVENTED_ROW_VALUE = "INVENTED-ROW-VALUE-DO-NOT-PRINT";
const INVENTED_IDENTITY = "AGE-SECRET-KEY-INVENTED-DO-NOT-PRINT";
const INVENTED_DB_PASSWORD = "invented-db-password-do-not-print";
const PROJECT_REF = "invented-project-ref";
const DATABASE_URL = `postgresql://postgres:${INVENTED_DB_PASSWORD}@db.example.invalid:5432/postgres`;

// A complete public data dump must cover every public table created by the
// migration chain, including the backups table added by this change.
const PUBLIC_TABLES = [
  "accounts",
  "backups",
  "balances",
  "bank_connections",
  "categories",
  "connection_accesses",
  "household_members",
  "merchant_categories",
  "raw_payloads",
  "sync_runs",
  "transactions",
] as const;

interface Fixture {
  readonly root: string;
  readonly home: string;
  readonly backupDir: string;
  readonly binDir: string;
  readonly commandLog: string;
}

const fixtureRoots: string[] = [];

function fixture(label = "default"): Fixture {
  const root = mkdtempSync(join(tmpdir(), `finhub-production-backup-${label}-`));
  fixtureRoots.push(root);
  const found = {
    root,
    home: join(root, "invented home"),
    backupDir: join(root, "destination with spaces"),
    binDir: join(root, "fake-bin"),
    commandLog: join(root, "commands.jsonl"),
  };
  mkdirSync(found.home, { recursive: true });
  installFakeTools(found);
  installInventedKeys(found);
  return found;
}

afterEach(() => {
  for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function installInventedKeys(found: Fixture): void {
  const config = join(found.home, ".config", "finhub");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "archive-key.pub"), "age1inventedpublicrecipient\n");
  writeFileSync(join(config, "archive-key.txt"), `${INVENTED_IDENTITY}\n`);
}

function executable(path: string, source: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
  chmodSync(path, 0o755);
}

function completeDump(): string {
  const blocks = PUBLIC_TABLES.map((table) => {
    const rows = table === "transactions" ? `${INVENTED_ROW_VALUE}\t12345\n` : "";
    return `COPY "public"."${table}" (invented_text, invented_count) FROM stdin;\n${rows}\\.\n`;
  }).join("\n");
  return [
    "-- PostgreSQL database dump",
    "-- \\restrict INVENTED_TOKEN_7Q9",
    "SET session_replication_role = replica;",
    blocks,
    "-- \\unrestrict INVENTED_TOKEN_7Q9",
    "-- PostgreSQL database dump complete",
    "",
  ].join("\n");
}

function installFakeTools(found: Fixture): void {
  executable(
    join(found.binDir, "supabase"),
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FINHUB_TEST_COMMAND_LOG, JSON.stringify({ program: "supabase", args }) + "\\n");
if (args[0] === "db" && args[1] === "dump") {
  process.stderr.write("Target: project invented-project-ref\\n");
  const mode = process.env.FINHUB_TEST_DUMP_MODE || "success";
  const full = Buffer.from(process.env.FINHUB_TEST_DUMP_TEXT || "", "base64").toString("utf8");
  if (mode === "empty") process.exit(0);
  if (mode === "prefix-truncated") {
    const marker = 'COPY "public"."transactions"';
    process.stdout.write("-- \\\\restrict INVENTED_TOKEN_7Q9\\n" + full.slice(full.indexOf(marker)));
    process.exit(0);
  }
  if (mode === "tail-truncated") {
    process.stdout.write(full.slice(0, full.indexOf("-- \\\\unrestrict")));
    process.exit(0);
  }
  if (mode === "fail-partway") {
    process.stdout.write(full.slice(0, Math.floor(full.length / 2)));
    process.stderr.write("invented dump failure");
    process.exit(42);
  }
  process.stdout.write(full);
  process.exit(0);
}
if (args[0] === "db" && args[1] === "query") {
  if (process.env.FINHUB_TEST_INSERT_MODE === "fail") {
    process.stderr.write("invented insert refusal");
    process.exit(23);
  }
  process.stderr.write("Target: project invented-project-ref\\n");
  process.stdout.write(JSON.stringify({ rows: [], target: { kind: "linked", project_ref: "invented-project-ref", environment: "unverified" } }));
  process.exit(0);
}
process.stderr.write("unexpected fake supabase invocation");
process.exit(64);
`,
  );

  executable(
    join(found.binDir, "age"),
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FINHUB_TEST_COMMAND_LOG, JSON.stringify({ program: "age", args }) + "\\n");
const magic = Buffer.from("INVENTED-AGE-CIPHERTEXT\\n");
const transform = (input) => Buffer.from(input.map((byte) => byte ^ 0xa7));
if (args.includes("-d")) {
  if (process.env.FINHUB_TEST_AGE_MODE === "decrypt-fail") process.exit(31);
  const input = fs.readFileSync(args[args.length - 1]);
  if (!input.subarray(0, magic.length).equals(magic)) process.exit(32);
  process.stdout.write(transform(input.subarray(magic.length)));
  process.exit(0);
}
const output = args[args.indexOf("-o") + 1];
const chunks = [];
process.stdin.on("data", (chunk) => chunks.push(chunk));
process.stdin.on("end", () => {
  const encoded = Buffer.concat([magic, transform(Buffer.concat(chunks))]);
  if (process.env.FINHUB_TEST_AGE_MODE === "encrypt-fail") {
    fs.writeFileSync(output, encoded.subarray(0, Math.max(1, Math.floor(encoded.length / 2))));
    process.exit(33);
  }
  const delay = Number(process.env.FINHUB_TEST_AGE_DELAY_MS || "0");
  if (delay > 0) {
    const split = Math.floor(encoded.length / 2);
    fs.writeFileSync(output, encoded.subarray(0, split));
    setTimeout(() => { fs.appendFileSync(output, encoded.subarray(split)); process.exit(0); }, delay);
    return;
  }
  fs.writeFileSync(output, encoded);
});
`,
  );
}

interface RunOptions {
  readonly dumpMode?: "success" | "empty" | "prefix-truncated" | "tail-truncated" | "fail-partway";
  readonly ageMode?: "success" | "encrypt-fail" | "decrypt-fail";
  readonly insertMode?: "success" | "fail";
  readonly target?: "project-ref" | "db-url";
  readonly extraEnv?: Readonly<Record<string, string | undefined>>;
}

function environment(found: Fixture, options: RunOptions = {}): NodeJS.ProcessEnv {
  const target =
    options.target === "db-url"
      ? { FINHUB_BACKUP_DB_URL: DATABASE_URL, FINHUB_BACKUP_PROJECT_REF: undefined }
      : { FINHUB_BACKUP_PROJECT_REF: PROJECT_REF, FINHUB_BACKUP_DB_URL: undefined };
  return {
    ...process.env,
    ...target,
    HOME: found.home,
    FINHUB_BACKUP_DIR: found.backupDir,
    PATH: `${found.binDir}:${process.env["PATH"] ?? ""}`,
    FINHUB_TEST_COMMAND_LOG: found.commandLog,
    FINHUB_TEST_DUMP_TEXT: Buffer.from(completeDump()).toString("base64"),
    FINHUB_TEST_DUMP_MODE: options.dumpMode ?? "success",
    FINHUB_TEST_AGE_MODE: options.ageMode ?? "success",
    FINHUB_TEST_INSERT_MODE: options.insertMode ?? "success",
    ...options.extraEnv,
  };
}

function runBackup(found: Fixture, options: RunOptions = {}): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [BACKUP_SCRIPT], {
    cwd: IMPLEMENTATION_ROOT,
    env: environment(found, options),
    encoding: "utf8",
    timeout: 20_000,
  });
}

function output(result: SpawnSyncReturns<string>): string {
  return `${result.stdout}${result.stderr}`;
}

function calls(found: Fixture): Array<{ program: string; args: string[] }> {
  if (!existsSync(found.commandLog)) return [];
  return readFileSync(found.commandLog, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { program: string; args: string[] });
}

function backupNames(found: Fixture): string[] {
  if (!existsSync(found.backupDir)) return [];
  return readdirSync(found.backupDir).filter((name) => name.endsWith(scan.BACKUP_FILE_SUFFIX));
}

function allDestinationNames(found: Fixture): string[] {
  return existsSync(found.backupDir) ? readdirSync(found.backupDir).sort() : [];
}

function decryptInventedBackup(path: string): Buffer {
  const bytes = readFileSync(path);
  const magic = Buffer.from("INVENTED-AGE-CIPHERTEXT\n");
  expect(bytes.subarray(0, magic.length)).toEqual(magic);
  return Buffer.from(bytes.subarray(magic.length).map((byte) => byte ^ 0xa7));
}

function entry(iso: string): BackupFileInfo {
  const date = new Date(iso);
  return { date, name: scan.backupFileName(date) };
}

describe("PB1, PB2, PB4, PB6 and PB7 — a successful end-to-end backup", () => {
  it("streams public data through gzip and age, reads it back, and records counts from that file", () => {
    const found = fixture("success");
    const result = runBackup(found, { target: "project-ref" });
    expect(result.status).toBe(0);

    const names = allDestinationNames(found);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/\.sql\.gz\.age$/);
    expect(names[0]).not.toMatch(/^\.tmp-/);

    const finalPath = join(found.backupDir, names[0]!);
    const encrypted = readFileSync(finalPath);
    expect(encrypted.includes(Buffer.from(INVENTED_ROW_VALUE))).toBe(false);
    expect(encrypted.includes(Buffer.from('COPY "public"'))).toBe(false);
    expect(gunzipSync(decryptInventedBackup(finalPath)).toString("utf8")).toBe(completeDump());

    const commandCalls = calls(found);
    const dump = commandCalls.find((call) => call.program === "supabase" && call.args[1] === "dump");
    const query = commandCalls.find((call) => call.program === "supabase" && call.args[1] === "query");
    expect(dump?.args).toEqual([
      "db",
      "dump",
      "--data-only",
      "--use-copy",
      "--schema",
      "public",
      `--remote=${PROJECT_REF}`,
    ]);
    expect(dump?.args).not.toContain("--file");
    expect(dump?.args).not.toContain("-f");
    const insert = query?.args[3] ?? "";
    expect(query?.args).toEqual(["db", "query", "--yes", insert, `--remote=${PROJECT_REF}`]);
    expect(insert).toContain("insert into public.backups");
    expect(insert).toContain(names[0]!);
    expect(insert).toContain(String(statSync(finalPath).size));
    for (const table of PUBLIC_TABLES) expect(insert).toContain(`"${table}"`);
    expect(insert).toContain(`"transactions":1`);
    expect(insert).not.toContain(INVENTED_ROW_VALUE);

    const printed = output(result);
    expect(printed).not.toContain(INVENTED_ROW_VALUE);
    expect(printed).not.toContain(INVENTED_IDENTITY);
  });

  it("supports a destination path containing spaces and creates a missing destination", () => {
    const found = fixture("spaces");
    expect(existsSync(found.backupDir)).toBe(false);
    const result = runBackup(found);
    expect(result.status).toBe(0);
    expect(backupNames(found)).toHaveLength(1);
  });

  it("passes the db-url override to both database commands without printing its password", () => {
    const found = fixture("db-url");
    const result = runBackup(found, { target: "db-url" });
    expect(result.status).toBe(0);
    const databaseCalls = calls(found).filter((call) => call.program === "supabase");
    expect(databaseCalls).toHaveLength(2);
    for (const call of databaseCalls) {
      expect(call.args).toContain("--db-url");
      expect(call.args).toContain(DATABASE_URL);
      expect(call.args).not.toContain("--linked");
    }
    const dump = databaseCalls.find((call) => call.args[1] === "dump");
    const query = databaseCalls.find((call) => call.args[1] === "query");
    expect(dump?.args).toEqual(["db", "dump", "--data-only", "--use-copy", "--schema", "public", "--db-url", DATABASE_URL]);
    expect(query?.args).toEqual(["db", "query", "--yes", expect.stringContaining("insert into public.backups"), "--db-url", DATABASE_URL]);
    expect(output(result)).not.toContain(INVENTED_DB_PASSWORD);
  });

  it("uses --remote and still restricts the dump to public when no target override is set", () => {
    const found = fixture("linked-target");
    const env = environment(found);
    delete env["FINHUB_BACKUP_PROJECT_REF"];
    delete env["FINHUB_BACKUP_DB_URL"];
    const result = spawnSync(process.execPath, [BACKUP_SCRIPT], {
      cwd: IMPLEMENTATION_ROOT,
      env,
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(result.status).toBe(0);
    const databaseCalls = calls(found).filter((call) => call.program === "supabase");
    expect(databaseCalls).toHaveLength(2);
    for (const call of databaseCalls) expect(call.args.at(-1)).toBe("--remote");
    const dump = databaseCalls.find((call) => call.args[1] === "dump");
    expect(dump?.args).toEqual(["db", "dump", "--data-only", "--use-copy", "--schema", "public", "--remote"]);
    const query = databaseCalls.find((call) => call.args[1] === "query");
    expect(query?.args).toEqual(["db", "query", "--yes", expect.stringContaining("insert into public.backups"), "--remote"]);
  });

  it("defaults to ~/.local/share/finhub/backups without touching the real home", () => {
    const found = fixture("default-destination");
    const env = environment(found);
    delete env["FINHUB_BACKUP_DIR"];
    const result = spawnSync(process.execPath, [BACKUP_SCRIPT], {
      cwd: IMPLEMENTATION_ROOT,
      env,
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(result.status).toBe(0);
    const destination = join(found.home, ".local", "share", "finhub", "backups");
    expect(readdirSync(destination)).toHaveLength(1);
    expect(readdirSync(destination)[0]).toMatch(/\.sql\.gz\.age$/);
  });

  it("does not collide when two backups run in immediate succession", () => {
    const found = fixture("collision");
    expect(runBackup(found).status).toBe(0);
    expect(runBackup(found).status).toBe(0);
    const names = backupNames(found);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
  });
});

describe("PB1, PB2 and PB5 — failures are loud and clean", () => {
  for (const [label, options] of [
    ["dump fails after producing bytes", { dumpMode: "fail-partway" }],
    ["dump is empty", { dumpMode: "empty" }],
    ["dump loses its tail", { dumpMode: "tail-truncated" }],
    ["encryption fails after writing bytes", { ageMode: "encrypt-fail" }],
    ["read-back decryption fails", { ageMode: "decrypt-fail" }],
  ] as const) {
    it(`${label}: exits non-zero, inserts no row, and leaves no file`, () => {
      const found = fixture(label.replaceAll(" ", "-"));
      const result = runBackup(found, options);
      expect(result.status).not.toBe(0);
      expect(allDestinationNames(found)).toEqual([]);
      expect(calls(found).some((call) => call.program === "supabase" && call.args[1] === "query")).toBe(false);
      expect(output(result)).not.toContain(INVENTED_ROW_VALUE);
      expect(output(result)).not.toContain(INVENTED_IDENTITY);
    });
  }

  it("rejects a prefix-truncated dump even if its surviving COPY block and closing marker are valid", () => {
    const found = fixture("prefix-truncated");
    const result = runBackup(found, { dumpMode: "prefix-truncated" });
    expect(result.status).not.toBe(0);
    expect(allDestinationNames(found)).toEqual([]);
    expect(calls(found).some((call) => call.program === "supabase" && call.args[1] === "query")).toBe(false);
  });

  it("fails before any external command when the recipient file is missing", () => {
    const found = fixture("missing-recipient");
    rmSync(join(found.home, ".config", "finhub", "archive-key.pub"));
    const result = runBackup(found);
    expect(result.status).not.toBe(0);
    expect(calls(found)).toEqual([]);
    expect(allDestinationNames(found)).toEqual([]);
    expect(output(result)).toContain("1Password");
    expect(output(result)).not.toContain("npm run archive");
    expect(output(result)).not.toContain("--new-key");
  });

  it("fails before any external command when the identity file is missing", () => {
    const found = fixture("missing-identity");
    rmSync(join(found.home, ".config", "finhub", "archive-key.txt"));
    const result = runBackup(found);
    expect(result.status).not.toBe(0);
    expect(calls(found)).toEqual([]);
    expect(allDestinationNames(found)).toEqual([]);
    expect(output(result)).toContain("1Password");
    expect(output(result)).not.toContain("npm run archive");
    expect(output(result)).not.toContain("--new-key");
  });

  it("fails clearly when the destination path is not a directory", () => {
    const found = fixture("bad-destination");
    writeFileSync(found.backupDir, "invented obstruction\n");
    const result = runBackup(found);
    expect(result.status).not.toBe(0);
    expect(calls(found)).toEqual([]);
    expect(readFileSync(found.backupDir, "utf8")).toBe("invented obstruction\n");
  });

  it("keeps a verified backup but exits non-zero and says so when public.backups rejects the insert", () => {
    const found = fixture("insert-failure");
    const result = runBackup(found, { insertMode: "fail", target: "db-url" });
    expect(result.status).not.toBe(0);
    expect(backupNames(found)).toHaveLength(1);
    expect(allDestinationNames(found).some((name) => name.startsWith(".tmp-"))).toBe(false);
    expect(output(result)).toContain("NIE został usunięty");
    expect(output(result)).toContain("public.backups");
    expect(output(result)).not.toContain(INVENTED_ROW_VALUE);
    expect(output(result)).not.toContain(INVENTED_IDENTITY);
    expect(output(result)).not.toContain(INVENTED_DB_PASSWORD);
  });
});

describe("PB2 — complete and well-formed means more than non-empty", () => {
  it("accepts a complete dump and derives counts from COPY rows", () => {
    const analysis = scan.analyzeDumpText(completeDump());
    expect(analysis).toEqual({
      wellFormed: true,
      reason: null,
      rowCounts: Object.fromEntries(PUBLIC_TABLES.map((table) => [table, table === "transactions" ? 1 : 0])),
      totalRows: 1,
    });
  });

  it.each([
    ["empty", ""],
    ["not a dump", "invented text only\n"],
    ["open COPY block", '-- \\restrict X\nCOPY "public"."transactions" (x) FROM stdin;\nrow\n'],
    ["missing closing marker", completeDump().replace("-- \\unrestrict INVENTED_TOKEN_7Q9", "")],
    ["mismatched marker", completeDump().replace("-- \\unrestrict INVENTED_TOKEN_7Q9", "-- \\unrestrict OTHER")],
  ])("rejects %s", (_label, body) => {
    expect(scan.analyzeDumpText(body).wellFormed).toBe(false);
  });

  it("rejects a syntactically closed suffix that omits most public tables", () => {
    const dump = [
      "-- \\restrict X",
      'COPY "public"."transactions" (x) FROM stdin;',
      "invented-row",
      "\\.",
      "-- \\unrestrict X",
      "",
    ].join("\n");
    expect(scan.analyzeDumpText(dump).wellFormed).toBe(false);
  });
});

describe("PB3 — rotation", () => {
  it("does nothing to an empty directory and keeps the only backup", () => {
    expect(scan.planRotation([])).toEqual({ keep: [], remove: [] });
    const only = entry("2030-01-01T12:00:00.000Z");
    expect(scan.planRotation([only])).toEqual({ keep: [only.name], remove: [] });
  });

  it("keeps exactly eight recent same-month backups and removes the ninth oldest", () => {
    const entries = Array.from({ length: 9 }, (_, index) => entry(`2030-01-${String(index + 1).padStart(2, "0")}T12:00:00.000Z`));
    const plan = scan.planRotation(entries);
    expect(plan.keep).toHaveLength(8);
    expect(plan.remove).toEqual([entries[0]!.name]);
    expect(plan.keep).toContain(entries[8]!.name);
  });

  it("keeps the eight newest plus the newest representative of each of the 12 newest distinct months", () => {
    const entries: BackupFileInfo[] = [];
    for (let monthIndex = 0; monthIndex < 14; monthIndex += 1) {
      const date = new Date(Date.UTC(2029, monthIndex, 20, 12));
      entries.push({ date, name: scan.backupFileName(date) });
      const earlier = new Date(Date.UTC(2029, monthIndex, 2, 12));
      entries.push({ date: earlier, name: scan.backupFileName(earlier) });
    }
    const plan = scan.planRotation(entries);
    const sorted = [...entries].sort((a, b) => b.date.getTime() - a.date.getTime());
    const newestByMonth = new Map<string, string>();
    for (const item of sorted) {
      const key = item.date.toISOString().slice(0, 7);
      if (!newestByMonth.has(key)) newestByMonth.set(key, item.name);
    }
    const expected = new Set([
      ...sorted.slice(0, 8).map((item) => item.name),
      ...[...newestByMonth.values()].slice(0, 12),
    ]);
    expect(new Set(plan.keep)).toEqual(expected);
    expect(new Set(plan.remove)).toEqual(new Set(entries.map((item) => item.name).filter((name) => !expected.has(name))));
    expect(plan.keep).toContain(sorted[0]!.name);
    expect(plan.keep.length).toBeGreaterThan(0);
  });

  it("uses UTC month boundaries and only the supplied dates, not the current clock", () => {
    const first = entry("1999-01-31T23:59:59.999Z");
    const second = entry("1999-02-01T00:00:00.000Z");
    const distantFuture = entry("2099-12-01T00:00:00.000Z");
    const before = scan.planRotation([first, second, distantFuture]);
    const originalNow = Date.now;
    Date.now = () => {
      throw new Error("rotation read the wall clock");
    };
    try {
      expect(scan.planRotation([first, second, distantFuture])).toEqual(before);
    } finally {
      Date.now = originalNow;
    }
  });

  it("leaves unrelated files alone during real directory rotation", () => {
    const found = fixture("unknown-file");
    mkdirSync(found.backupDir, { recursive: true });
    const unrelated = "family-notes-do-not-delete.txt";
    writeFileSync(join(found.backupDir, unrelated), "invented unrelated content\n");
    for (let day = 1; day <= 9; day += 1) {
      writeFileSync(join(found.backupDir, scan.backupFileName(new Date(Date.UTC(2020, 0, day)))), "invented old ciphertext\n");
    }
    const result = runBackup(found);
    expect(result.status).toBe(0);
    expect(readFileSync(join(found.backupDir, unrelated), "utf8")).toBe("invented unrelated content\n");
    expect(backupNames(found)).toHaveLength(8);
  });

  it("does not treat an impossible calendar timestamp as one of its own backup names", () => {
    expect(scan.parseBackupTimestamp("2030-02-31T12-00-00-000Z.sql.gz.age")).toBeNull();
  });
});

describe("PB8 — atomic final placement", () => {
  it("never exposes an unreadable final-named file while encryption is still writing", async () => {
    const found = fixture("atomic");
    const child = spawn(process.execPath, [BACKUP_SCRIPT], {
      cwd: IMPLEMENTATION_ROOT,
      env: environment(found, { extraEnv: { FINHUB_TEST_AGE_DELAY_MS: "350" } }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    let unreadableFinalObserved = false;
    let plaintextObservedOnDisk = false;

    const watcher = setInterval(() => {
      if (!existsSync(found.backupDir)) return;
      for (const name of readdirSync(found.backupDir)) {
        const path = join(found.backupDir, name);
        const bytes = readFileSync(path);
        if (bytes.includes(Buffer.from(INVENTED_ROW_VALUE)) || bytes.includes(Buffer.from('COPY "public"'))) {
          plaintextObservedOnDisk = true;
        }
        if (!name.endsWith(scan.BACKUP_FILE_SUFFIX) || name.startsWith(".tmp-")) continue;
        try {
          gunzipSync(decryptInventedBackup(path));
        } catch {
          unreadableFinalObserved = true;
        }
      }
    }, 5);

    const status = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    clearInterval(watcher);

    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: expect.any(String), stderr: "" });
    expect(plaintextObservedOnDisk).toBe(false);
    expect(unreadableFinalObserved).toBe(false);
    expect(backupNames(found)).toHaveLength(1);
    expect(allDestinationNames(found).some((name) => name.startsWith(".tmp-"))).toBe(false);
  });
});

describe("PB4 — public.backups schema and privileges", () => {
  let sql: Sql;

  beforeAll(async () => {
    sql = await connect();
  }, 30_000);

  afterAll(async () => {
    if (sql) await sql.end({ timeout: 5 });
  });

  it("stores the run time, encrypted byte size and row counts in the expected types", async () => {
    const columns = await sql`
      select column_name, data_type, is_nullable
      from information_schema.columns
      where table_schema = 'public' and table_name = 'backups'
      order by ordinal_position
    `;
    expect(columns).toEqual([
      { column_name: "id", data_type: "uuid", is_nullable: "NO" },
      { column_name: "ran_at", data_type: "timestamp with time zone", is_nullable: "NO" },
      { column_name: "file_name", data_type: "text", is_nullable: "NO" },
      { column_name: "encrypted_size_bytes", data_type: "bigint", is_nullable: "NO" },
      { column_name: "row_counts", data_type: "jsonb", is_nullable: "NO" },
    ]);
  });

  it("lets a household member read backup facts but no application role write them", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const member = await createUser(tx, "backup-member");
      const outsider = await createUser(tx, "backup-outsider");
      await provision(tx, member);
      const inserted = await tx`
        insert into public.backups (ran_at, file_name, encrypted_size_bytes, row_counts)
        values ('2030-01-02T03:04:05Z', 'invented.sql.gz.age', 456, ${tx.json({ transactions: 3 })})
        returning id
      `;
      const id = String(inserted[0]?.["id"]);

      await become(tx, "authenticated", member);
      expect(await tx`select file_name from public.backups where id = ${id}`).toEqual([
        { file_name: "invented.sql.gz.age" },
      ]);
      const memberInsert = await attempt(
        tx,
        (sp) => sp`insert into public.backups (file_name, encrypted_size_bytes, row_counts) values ('no', 1, '{}'::jsonb)`,
      );
      expect(memberInsert.refused).toBe(true);

      await becomeOwner(tx);
      await become(tx, "authenticated", outsider);
      expect(await tx`select id from public.backups`).toEqual([]);
      const outsiderInsert = await attempt(
        tx,
        (sp) => sp`insert into public.backups (file_name, encrypted_size_bytes, row_counts) values ('no', 1, '{}'::jsonb)`,
      );
      expect(outsiderInsert.refused).toBe(true);

      await becomeOwner(tx);
      await become(tx, "anon", null);
      const anonRead = await attempt(tx, (sp) => sp`select id from public.backups`);
      expect(anonRead.refused).toBe(true);
      const anonInsert = await attempt(
        tx,
        (sp) => sp`insert into public.backups (file_name, encrypted_size_bytes, row_counts) values ('no', 1, '{}'::jsonb)`,
      );
      expect(anonInsert.refused).toBe(true);
    });
  });
});
