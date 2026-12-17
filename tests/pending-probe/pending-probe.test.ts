import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import postgres from "postgres";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DB_URL, testKeyPair } from "../bootstrap/support.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const script = join(root, "scripts/pending-probe/index.ts");
const stub = pathToFileURL(fileURLToPath(new URL("./fetch-stub.mjs", import.meta.url))).href;
const sentinels = ["AMOUNT_SENTINEL", "REMITTANCE_SENTINEL", "CREDITOR_SENTINEL", "DEBTOR_SENTINEL", "IBAN_SENTINEL", "account-uid-SENTINEL", "REFERENCE_SENTINEL", "SESSION_SENTINEL", "ERROR_BODY_SENTINEL", "INVENTED_CODE", "THROWN_BANK_SENTINEL"];
let db: Sql;
const created: string[] = [];

beforeAll(async () => { db = postgres(DB_URL, { max: 2, prepare: false }); await db`select 1`; });
afterAll(async () => {
  for (const id of created) {
    await db`delete from public.connection_accesses where connection_id = ${id}`;
    await db`delete from public.transactions where account_id in (select id from public.accounts where connection_id = ${id})`;
    await db`delete from public.transactions where raw_payload_id in (select id from public.raw_payloads where connection_id = ${id})`;
    await db`delete from public.raw_payloads where connection_id = ${id}`;
    await db`delete from public.accounts where connection_id = ${id}`;
    await db`delete from public.bank_connections where id = ${id}`;
  }
  await db.end({ timeout: 5 });
});

async function connection(suffix: string) {
  const [row] = await db<{ id: string }[]>`insert into public.bank_connections (institution_name, eb_session_id, consent_valid_until, status) values ('Invented Bank', ${`SESSION_SENTINEL-${suffix}-${crypto.randomUUID()}`}, '2099-01-01', 'active') returning id`;
  if (!row) throw new Error("fixture insert failed");
  created.push(row.id);
  return row.id;
}
async function account(id: string, uid: string, kind: "current" | "card") {
  const [row] = await db<{ id: string }[]>`insert into public.accounts (connection_id, eb_account_uid, name, currency, kind) values (${id}, ${uid}, 'Invented account', 'PLN', ${kind}) returning id`;
  if (!row) throw new Error("fixture insert failed");
  return row.id;
}
async function snapshot() {
  const counts: Record<string, number> = {};
  const tables = await db<{ tablename: string }[]>`select tablename from pg_tables where schemaname = 'public' order by tablename`;
  for (const { tablename: table } of tables) {
    const [row] = await db<{ n: number }[]>`select count(*)::int as n from public.${db(table)}`;
    counts[table] = row?.n ?? -1;
  }
  const accounts = await db`select id, connection_id, kind, resume_continuation_key, resume_date_from from public.accounts order by id`;
  const connections = await db`select id, status, last_error, last_error_at, last_successful_sync_at from public.bank_connections order by id`;
  return { counts, accounts, connections };
}
type Page = { text: string; status?: number; throw?: boolean; bytesBase64?: string };
type Scenario = Record<string, Page[]>;
async function run(id: string, scenario: Scenario, opts: { probeDir?: string; dbUrl?: string; home?: string; now?: string; defaultDir?: boolean; fakeCli?: boolean } = {}) {
  const home = opts.home ?? mkdtempSync(join(tmpdir(), "pending-probe-test-"));
  const config = join(home, ".config/finhub");
  mkdirSync(config, { recursive: true });
  const key = join(home, "invented-key.pem");
  writeFileSync(key, testKeyPair().privateKeyPem, { mode: 0o600 });
  writeFileSync(join(config, "eb.env"), `EB_APP_ID=invented-app\nEB_KEY_PATH=${key}\n`, { mode: 0o600 });
  const scenarioPath = join(home, "scenario.json");
  const logPath = join(home, "requests.jsonl");
  writeFileSync(scenarioPath, JSON.stringify(scenario)); writeFileSync(logPath, "");
  const probeDir = opts.defaultDir ? join(home, ".local/share/finhub/probes") : (opts.probeDir ?? join(home, "probes"));
  const cliLog = join(home, "db-argv.jsonl");
  const bin = join(home, "bin");
  if (opts.fakeCli) {
    mkdirSync(bin, { recursive: true });
    const fake = join(bin, "supabase");
    writeFileSync(fake, `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FINHUB_TEST_CLI_LOG, JSON.stringify(args) + "\\n");
const rows = args.some(v => v.includes("claim_connection_access"))
  ? [{ allowed: false, used: 4, next_allowed_at: "2099-01-01T00:00:00Z" }]
  : [{ id: "00000000-0000-4000-8000-000000000001", eb_account_uid: "invented-uid", kind: "current" }];
process.stderr.write("Target: project invented-project\\n");
process.stdout.write(JSON.stringify({ rows, target: { kind: "linked", project_ref: "invented-project", environment: "unverified" } }));
`);
    chmodSync(fake, 0o755);
  }
  const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", stub, process.env.FINHUB_TEST_SCRIPT_PATH ?? script, "--connection-id", id], {
      cwd: root, env: { ...process.env, HOME: home, FINHUB_PROBE_DB_URL: opts.fakeCli ? undefined : (opts.dbUrl ?? DB_URL), PATH: opts.fakeCli ? `${bin}:${process.env.PATH ?? ""}` : process.env.PATH, FINHUB_TEST_CLI_LOG: cliLog, FINHUB_PROBE_DIR: opts.defaultDir ? undefined : probeDir, FINHUB_TEST_SCENARIO: scenarioPath, FINHUB_TEST_REQUEST_LOG: logPath, FINHUB_TEST_CONNECTION_ID: id, FINHUB_TEST_NOW: opts.now ?? "" },
    });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("probe timed out")); }, 30000);
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", (v: string) => { stdout += v; }); child.stderr.on("data", (v: string) => { stderr += v; });
    child.on("error", reject); child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
  const logs = readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as {kind: string; url?: string; accessCount?: number});
  if (!logs.some((v) => v.kind === "loaded")) throw new Error("network stub was not loaded");
  return { ...result, cliCalls: opts.fakeCli ? readFileSync(cliLog, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]) : [], requests: logs.filter((v) => v.kind === "request"), probeDir, home };
}
function noSensitive(output: string) { for (const value of sentinels) expect(output).not.toContain(value); }
function dateThirtyDaysAgo() { const d = new Date(); d.setUTCDate(d.getUTCDate() - 30); return d.toISOString().slice(0, 10); }
function page(entries: unknown[], continuation_key?: string) { return JSON.stringify({ transactions: entries, continuation_key }); }

describe("pending-probe AC50–AC54", () => {
  it("CLI 3: targets remote last, consents only to the claim, and parses target metadata separately", async () => {
    const id = "00000000-0000-4000-8000-000000000065";
    const r = await run(id, {}, { fakeCli: true });
    try {
      expect(r.code).toBe(1); // The invented claim refuses access; no bank request is permitted.
      expect(r.requests).toEqual([]);
      expect(r.stdout).toContain("budżet PSD2 wyczerpany");
      expect(r.cliCalls).toEqual([
        ["db", "query", "--read-only", "--output-format", "json",
          `select id, eb_account_uid, kind from public.accounts where connection_id = '${id}' order by id`, "--remote"],
        ["db", "query", "--yes", "--output-format", "json",
          `select * from public.claim_connection_access('${id}')`, "--remote"],
      ]);
    } finally { rmSync(r.home, { recursive: true, force: true }); }
  });

  it("claims once before the first request, follows three pages for each account, and changes no other table", async () => {
    const id = await connection("happy");
    const uid1 = "account-uid-SENTINEL-a", uid2 = "account-uid-SENTINEL-b";
    const a1 = await account(id, uid1, "current"); await account(id, uid2, "card");
    await db`update public.accounts set resume_continuation_key = 'invented-resume-key', resume_date_from = '2026-01-01' where id = ${a1}`;
    const other = await connection("other"); await account(other, "account-uid-SENTINEL-other", "current");
    const [raw] = await db<{ id: string }[]>`insert into public.raw_payloads (connection_id, endpoint, page_index, payload, http_status) values (${id}, 'invented', 1, '{}', 200) returning id`;
    if (!raw) throw new Error("fixture insert failed");
    await db`insert into public.transactions (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction, raw_payload_id) values (${a1}, 'REFERENCE_SENTINEL-match', '2026-01-01', '2026-01-01', 'BOOK', 100, 'PLN', 'DBIT', ${raw.id})`;
    const [otherAccount] = await db<{ id: string }[]>`select id from public.accounts where connection_id = ${other}`;
    if (!otherAccount) throw new Error("fixture account missing");
    await db`insert into public.transactions (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction, raw_payload_id) values (${otherAccount.id}, 'REFERENCE_SENTINEL-new', '2026-01-01', '2026-01-01', 'BOOK', 100, 'PLN', 'DBIT', ${raw.id})`;
    const before = await snapshot();
    const entry = { status: "PDNG", entry_reference: "REFERENCE_SENTINEL-match", transaction_amount: { amount: "AMOUNT_SENTINEL" }, remittance_information: "REMITTANCE_SENTINEL", creditor: "CREDITOR_SENTINEL", debtor: "DEBTOR_SENTINEL", iban: "IBAN_SENTINEL" };
    const scenario = { [uid1]: [{ text: page([entry, { status: "BOOK" }], "next-1") }, { text: page([{ status: "PDNG", entry_reference: "" }, { booking_date: "2026-01-01" }], "next-2") }, { text: page([{ status: "PDNG", entry_reference: "REFERENCE_SENTINEL-new", extra_field: "invented" }]) }], [uid2]: [{ text: page([]) }] };
    const r = await run(id, scenario);
    try {
      expect(r.code).toBe(0); expect(r.requests).toHaveLength(4);
      expect(r.requests.every((v) => v.accessCount === 1)).toBe(true);
      const urls = r.requests.map((v) => new URL(v.url!));
      const first = urls.filter((v) => v.pathname === `/accounts/${uid1}/transactions`);
      const second = urls.filter((v) => v.pathname === `/accounts/${uid2}/transactions`);
      expect(first).toHaveLength(3); expect(second).toHaveLength(1);
      expect(first.map((v) => v.searchParams.get("continuation_key"))).toEqual([null, "next-1", "next-2"]);
      expect(second[0]?.searchParams.get("continuation_key")).toBeNull();
      for (const url of urls) { expect(url.searchParams.get("transaction_status")).toBe("PDNG"); expect(url.searchParams.get("date_from")).toBe(dateThirtyDaysAgo()); }
      const after = await snapshot();
      expect(after.accounts).toEqual(before.accounts); expect(after.connections).toEqual(before.connections);
      expect(Object.keys(after.counts)).toEqual(Object.keys(before.counts));
      for (const table of Object.keys(before.counts)) expect(after.counts[table]).toBe((before.counts[table] ?? 0) + (table === "connection_accesses" ? 1 : 0));
      const dirs = readdirSync(r.probeDir); expect(dirs).toHaveLength(1);
      const dir = join(r.probeDir, dirs[0]!); expect(statSync(dir).mode & 0o777).toBe(0o700);
      const files = readdirSync(dir).sort(); expect(files).toHaveLength(4);
      for (const file of files) expect(statSync(join(dir, file)).mode & 0o777).toBe(0o600);
      const firstNumber = urls[0]?.pathname === `/accounts/${uid1}/transactions` ? 1 : 2;
      expect(readFileSync(join(dir, `account-${firstNumber}-page-1.txt`), "utf8")).toBe(scenario[uid1]![0]!.text);
      noSensitive(r.stdout + r.stderr);
      const currentBlock = /konto [12] \(current\):([\s\S]*?)(?:\n\nkonto|\n\nWynik)/.exec(r.stdout)?.[1];
      expect(currentBlock).toBeDefined();
      expect(currentBlock).toMatch(/BOOK: 1/); expect(currentBlock).toMatch(/PDNG: 3/); expect(currentBlock).toMatch(/\(brak\): 1/);
      const fields = /wpisy PDNG — pola obecne: ([^\n]+)/.exec(currentBlock!)?.[1]?.split(", ");
      expect(fields).toEqual(["creditor", "debtor", "entry_reference", "extra_field", "iban", "remittance_information", "status", "transaction_amount"]);
      expect(currentBlock).toMatch(/niepustym entry_reference: 2/); expect(currentBlock).toMatch(/dla tego konta: 1/);
      expect(r.stdout).toMatch(/konto [12] \(current\)/); expect(r.stdout).toMatch(/konto [12] \(card\)/);
    } finally { rmSync(r.home, { recursive: true, force: true }); }
  }, 60000);

  it("refuses exhausted, unknown and non-UUID connections without a bank request", async () => {
    const id = await connection("budget"); await account(id, "account-uid-SENTINEL-budget", "current");
    const now = Date.now();
    for (let i = 0; i < 4; i++) await db`insert into public.connection_accesses (connection_id, accessed_at) values (${id}, ${new Date(now - (i + 1) * 60000).toISOString()})`;
    const before = await snapshot();
    for (const target of [id, crypto.randomUUID(), "bad-uuid'; drop table public.accounts; --"]) {
      const r = await run(target, {}, target.startsWith("bad-uuid") ? { dbUrl: "postgresql://postgres:invented@127.0.0.1:1/postgres" } : {});
      try { expect(r.code).not.toBe(0); expect(r.requests).toHaveLength(0); if (target === id) expect(r.stdout).toMatch(/Kolejny dostęp.*:/); if (target.startsWith("bad-uuid")) expect(r.stderr).toMatch(/UUID/); } finally { rmSync(r.home, { recursive: true, force: true }); }
    }
    expect(await snapshot()).toEqual(before);
  }, 60000);

  it("writes non-2xx bodies verbatim, never exposes response data, and continues after a thrown request", async () => {
    const id = await connection("failure"); const uid1 = "account-uid-SENTINEL-fail", uid2 = "account-uid-SENTINEL-later";
    await account(id, uid1, "current"); await account(id, uid2, "card");
    const before = await snapshot();
    const body = JSON.stringify({ message: "ERROR_BODY_SENTINEL", code: "INVENTED_CODE" });
    const r = await run(id, { [uid1]: [{ text: body, status: 429 }], [uid2]: [{ throw: true, text: "" }] });
    try {
      expect(r.code).not.toBe(0); expect(r.requests).toHaveLength(2);
      const number = new URL(r.requests[0]!.url!).pathname === `/accounts/${uid1}/transactions` ? 1 : 2;
      expect(readFileSync(join(r.probeDir, readdirSync(r.probeDir)[0]!, `account-${number}-page-1.txt`), "utf8")).toBe(body);
      expect(r.stdout).toContain("HTTP 429");
      expect(r.stdout).toContain(`account-${number}-page-1.txt`);
      const after = await snapshot(); expect(after.accounts).toEqual(before.accounts); expect(after.connections).toEqual(before.connections);
      expect(Object.keys(after.counts)).toEqual(Object.keys(before.counts));
      for (const table of Object.keys(before.counts)) expect(after.counts[table]).toBe((before.counts[table] ?? 0) + (table === "connection_accesses" ? 1 : 0));
      noSensitive(r.stdout + r.stderr);
    } finally { rmSync(r.home, { recursive: true, force: true }); }
  }, 60000);

  it("preserves the exact response bytes, including a non-UTF-8 error body", async () => {
    const id = await connection("raw-bytes"); const uid = "account-uid-SENTINEL-raw";
    await account(id, uid, "current");
    const rawBody = Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x7d]);
    const r = await run(id, { [uid]: [{ text: "", bytesBase64: rawBody.toString("base64"), status: 502 }] });
    try {
      expect(r.code).not.toBe(0);
      expect(r.requests).toHaveLength(1);
      const file = join(r.probeDir, readdirSync(r.probeDir)[0]!, "account-1-page-1.txt");
      expect(readFileSync(file)).toEqual(rawBody);
      noSensitive(r.stdout + r.stderr);
    } finally { rmSync(r.home, { recursive: true, force: true }); }
  }, 60000);

  it("rejects repository paths and symlink aliases before spending an access", async () => {
    const id = await connection("path"); await account(id, "account-uid-SENTINEL-path", "current");
    const before = await snapshot(); const temp = mkdtempSync(join(tmpdir(), "pending-path-"));
    symlinkSync(root, join(temp, "alias"));
    try {
      for (const probeDir of [join(root, "tests/forbidden-probe-output"), join(temp, "alias/tests/forbidden-probe-output")]) {
        const r = await run(id, {}, { probeDir });
        expect(r.code).not.toBe(0); expect(r.requests).toHaveLength(0); rmSync(r.home, { recursive: true, force: true });
      }
      expect(await snapshot()).toEqual(before);
    } finally { rmSync(temp, { recursive: true, force: true }); }
  }, 60000);

  it("uses UTC calendar dates across a month boundary", async () => {
    const id = await connection("calendar"); const uid = "account-uid-SENTINEL-date"; await account(id, uid, "current");
    const r = await run(id, { [uid]: [{ text: page([]) }] }, { now: "2026-03-01T00:30:00.000Z" });
    try { expect(r.code).toBe(0); expect(new URL(r.requests[0]!.url!).searchParams.get("date_from")).toBe("2026-01-30"); }
    finally { rmSync(r.home, { recursive: true, force: true }); }
  }, 60000);

  it("creates a distinct owner-only directory on each run", async () => {
    const id = await connection("twice"); const uid = "account-uid-SENTINEL-twice"; await account(id, uid, "current");
    const home = mkdtempSync(join(tmpdir(), "pending-probe-twice-"));
    const base = join(home, "probes");
    try {
      for (let n = 0; n < 2; n++) {
        const r = await run(id, { [uid]: [{ text: page([]) }] }, { home, probeDir: base });
        expect(r.code).toBe(0);
        expect(r.requests[0]?.accessCount).toBe(n + 1);
      }
      const dirs = readdirSync(base); expect(dirs).toHaveLength(2);
      expect(dirs[0]).not.toBe(dirs[1]);
      for (const dir of dirs) expect(statSync(join(base, dir)).mode & 0o777).toBe(0o700);
    } finally { rmSync(home, { recursive: true, force: true }); }
  }, 60000);

  it("defaults to the throwaway HOME's local-share probe directory", async () => {
    const id = await connection("default-dir"); const uid = "account-uid-SENTINEL-default"; await account(id, uid, "current");
    const r = await run(id, { [uid]: [{ text: page([]) }] }, { defaultDir: true });
    try { expect(r.code).toBe(0); expect(readdirSync(r.probeDir)).toHaveLength(1); }
    finally { rmSync(r.home, { recursive: true, force: true }); }
  }, 60000);

  it("follows a continuation chain until its actual final page", async () => {
    const id = await connection("long-chain"); const uid = "account-uid-SENTINEL-long"; await account(id, uid, "current");
    const pages = Array.from({ length: 501 }, (_, i) => ({ text: page([], i < 500 ? `invented-next-${i + 1}` : undefined) }));
    const r = await run(id, { [uid]: pages });
    try { expect(r.code).toBe(0); expect(r.requests).toHaveLength(501); }
    finally { rmSync(r.home, { recursive: true, force: true }); }
  }, 60000);

  it("stops a repeated continuation key, reports failure without printing it, and still probes the next account", async () => {
    const id = await connection("repeated-key");
    const firstUid = "account-uid-SENTINEL-repeated", secondUid = "account-uid-SENTINEL-next";
    await account(id, firstUid, "current"); await account(id, secondUid, "card");
    const before = await snapshot();
    const repeatedKey = "REFERENCE_SENTINEL-repeated-continuation";
    const firstBody = page([], repeatedKey);
    const repeatBody = page([], repeatedKey);
    const scenario = {
      [firstUid]: [{ text: firstBody }, { text: repeatBody }, { text: page([]) }],
      [secondUid]: [{ text: page([]) }],
    };
    const r = await run(id, scenario);
    try {
      expect(r.code).not.toBe(0);
      const urls = r.requests.map((request) => new URL(request.url!));
      const firstRequests = urls.filter((url) => url.pathname === `/accounts/${firstUid}/transactions`);
      const secondRequests = urls.filter((url) => url.pathname === `/accounts/${secondUid}/transactions`);
      expect(firstRequests).toHaveLength(2);
      expect(firstRequests.map((url) => url.searchParams.get("continuation_key"))).toEqual([null, repeatedKey]);
      expect(secondRequests).toHaveLength(1);
      expect(r.stdout).toMatch(/powtórzony continuation_key/);
      expect(r.stdout).toMatch(/Wynik:.*błędem/);
      noSensitive(r.stdout + r.stderr);
      const files = readdirSync(join(r.probeDir, readdirSync(r.probeDir)[0]!));
      expect(files).toHaveLength(3);
      const after = await snapshot();
      expect(after.accounts).toEqual(before.accounts); expect(after.connections).toEqual(before.connections);
      for (const table of Object.keys(before.counts)) expect(after.counts[table]).toBe((before.counts[table] ?? 0) + (table === "connection_accesses" ? 1 : 0));
    } finally { rmSync(r.home, { recursive: true, force: true }); }
  }, 60000);

  it("does not print a database password after a CLI failure", async () => {
    const id = crypto.randomUUID();
    const r = await run(id, {}, { dbUrl: "postgresql://postgres:DB_PASSWORD_SENTINEL@127.0.0.1:1/postgres" });
    try { expect(r.code).not.toBe(0); expect(r.requests).toHaveLength(0); expect(r.stdout + r.stderr).not.toContain("DB_PASSWORD_SENTINEL"); }
    finally { rmSync(r.home, { recursive: true, force: true }); }
  }, 60000);

  it("contains thrown bank errors and continues to another account", async () => {
    const id = await connection("throw"); const uid1 = "account-uid-SENTINEL-throw", uid2 = "account-uid-SENTINEL-survivor";
    await account(id, uid1, "current"); await account(id, uid2, "card");
    const r = await run(id, { [uid1]: [{ throw: true, text: "" }], [uid2]: [{ text: page([]) }] });
    try { expect(r.code).not.toBe(0); expect(r.requests).toHaveLength(2); noSensitive(r.stdout + r.stderr); }
    finally { rmSync(r.home, { recursive: true, force: true }); }
  }, 60000);
});
