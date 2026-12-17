/**
 * #149 P3 verifier — the real `sync` Edge Function on the local stack, against the in-process bank stub
 * (tests/sync/eb-fetch.test.ts's pattern, port 54390) and a local push listener (the origin
 * scripts/test-env wrote into NOTIFY_EXTRA_PUSH_ORIGINS, port 54391). Never Enable Banking, never a real
 * push service. Every bank row, merchant, number and member is invented.
 *
 * Spec .ai/specs/2026-10-24-push-notifications.md §4.2, §6, §7, §8; AC9, AC10, AC15, AC15a, AC16, AC17a,
 * AC17b, AC18, AC20, AC21. Expectations are the spec's words; names come from the code.
 *
 * The function commits, so this file commits invented fixtures and deletes every one of them (after each
 * test, and in afterAll), restores the global switch to OFF, every grant and trigger it touched, and
 * asserts every public table's row count is what it was before (explicit cleanup, not a rollback).
 */
import { execFileSync } from "node:child_process";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";

import type { Sql } from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { warsawDate } from "../../supabase/functions/_shared/calendar.ts";
import { deriveMerchantKey } from "../../supabase/functions/_shared/normalise/lazur.ts";
import { authSecret, decrypt, receiverPublic } from "../push-p1/decrypt.ts";
import { become, connect, createUser, provision } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";
// CZĘŚCI 3.4 (migration 20261109200600) revoked save_split and the member's split_save_requests insert: a member splits
// through save_czesci (tests/czesci-ui/split-seed.ts); the split here is a fixture, not the subject.
import { saveSplitAsMember } from "../czesci-ui/split-seed.ts";

const STUB_PORT = 54390;
const LISTENER_PORT = 54391;
const SYNC_PUSH_TIMEOUT_S = 5; // /cto's decision under attack: 5 s per send.

// ------------------------------------------------------------------------------------------------
// Bank stub
// ------------------------------------------------------------------------------------------------

type Entry = Record<string, unknown>;
let bookedPages = new Map<string, Entry[]>(); // account uid → BOOK page
let holdPages = new Map<string, Entry[]>(); // account uid → HOLD page
let bank: Server;

function uidOf(path: string): string {
  return decodeURIComponent(path.split("/")[2] ?? "");
}

// ------------------------------------------------------------------------------------------------
// Push listener
// ------------------------------------------------------------------------------------------------

interface Received {
  path: string;
  body: Buffer;
}
let listener: Server | null = null;
let listenerMode: "ok" | "hang" = "ok";
const received: Received[] = [];
const hanging = new Set<ServerResponse>();
const sockets = new Set<Socket>();

function startListener(): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        received.push({ path: req.url ?? "/", body: Buffer.concat(chunks) });
        if (listenerMode === "hang") {
          hanging.add(res);
          return;
        }
        res.writeHead(201).end();
      });
    });
    server.on("connection", (s) => {
      sockets.add(s);
      s.on("close", () => sockets.delete(s));
    });
    server.once("error", reject);
    server.listen(LISTENER_PORT, "0.0.0.0", () => {
      listener = server;
      resolve();
    });
  });
}

function stopListener(): Promise<void> {
  const server = listener;
  listener = null;
  for (const res of hanging) res.destroy();
  hanging.clear();
  for (const s of sockets) s.destroy();
  return server ? new Promise((resolve) => server.close(() => resolve())) : Promise.resolve();
}

function pushes(letter: string): { title: string; body: string; path: string; kind?: string }[] {
  return received
    .filter((r) => r.path === `/ok/${letter}`)
    .map((r) => JSON.parse(decrypt(new Uint8Array(r.body)).toString("utf8")));
}

// ------------------------------------------------------------------------------------------------
// Database and members
// ------------------------------------------------------------------------------------------------

let sql: Sql;
let creds: LocalEdgeCredentials;
let origin: string;
let countsBefore: Record<string, number>;
let switchesBefore: { carry: boolean; pairing: boolean; windowDays: number | null } | null = null;
let startedAt: Date;
const users: Record<"A" | "B" | "C" | "D", string> = { A: "", B: "", C: "", D: "" };
const letterOf = (id: string) => (Object.entries(users).find(([, v]) => v === id)?.[0] ?? "?") as string;

const created = {
  connections: new Set<string>(),
  runs: new Set<string>(),
  categories: new Set<string>(),
  merchantKeys: new Set<string>(),
  plans: new Set<string>(),
};

async function publicCounts(): Promise<Record<string, number>> {
  const tables = await sql<{ t: string }[]>`select tablename as t from pg_tables where schemaname = 'public' order by 1`;
  const out: Record<string, number> = {};
  for (const { t } of tables) out[t] = Number((await sql.unsafe(`select count(*)::int as n from public."${t}"`))[0]!.n);
  return out;
}

async function switchTo(on: boolean): Promise<void> {
  await sql`update private.notify_settings set enabled = ${on}`;
}

async function setThreshold(letter: keyof typeof users, minor: number): Promise<void> {
  await sql`update public.notification_settings set large_spend_threshold_minor = ${minor} where user_id = ${users[letter]}`;
}

interface SentRow {
  who: string;
  kind: string;
  key: string;
}
async function sent(): Promise<SentRow[]> {
  const rows = await sql<{ user_id: string; kind: string; occurrence_key: string }[]>`
    select user_id, kind, occurrence_key from public.notification_sent
     where user_id in ${sql(Object.values(users))} order by kind, occurrence_key, user_id`;
  return rows.map((r) => ({ who: letterOf(r.user_id), kind: r.kind, key: r.occurrence_key }));
}
const whoGot = (rows: SentRow[], kind: string, key: string) =>
  rows.filter((r) => r.kind === kind && r.key === key).map((r) => r.who).sort();

// ------------------------------------------------------------------------------------------------
// Fixtures: connections, rows, categories
// ------------------------------------------------------------------------------------------------

const DAY_MS = 86_400_000;
/** The Warsaw calendar day `back` days before today. */
function day(back: number): string {
  const today = warsawDate(new Date());
  return new Date(Date.parse(`${today}T12:00:00Z`) - back * DAY_MS).toISOString().slice(0, 10);
}

function card(ref: string, date: string, amount: string, merchant: string, direction: "DBIT" | "CRDT" = "DBIT"): Entry {
  return {
    entry_reference: ref,
    status: "BOOK",
    booking_date: date,
    transaction_date: date,
    transaction_amount: { amount, currency: "PLN" },
    credit_debit_indicator: direction,
    remittance_information: [merchant],
  };
}
function hold(ref: string, date: string, amount: string, merchant: string): Entry {
  return {
    entry_reference: ref,
    status: "HOLD",
    transaction_date: date,
    transaction_amount: { amount, currency: "PLN" },
    credit_debit_indicator: "DBIT",
    remittance_information: [merchant],
  };
}
/** A number as Lazur sends it (26 digits); the account's `own_number` is `PL` + the same digits. */
function number(seed: number): string {
  return String(seed).padStart(2, "0").repeat(13).slice(0, 26);
}

async function newConnection(uids: string[], ownNumbers: (string | null)[] = []): Promise<{ id: string; accounts: string[] }> {
  const [c] = await sql<{ id: string }[]>`insert into public.bank_connections (institution_name, eb_session_id, consent_valid_until, status)
    values ('Lazur', ${`p3-session-${crypto.randomUUID()}`}, '2035-01-01T00:00:00Z', 'active') returning id`;
  created.connections.add(c!.id);
  const accounts: string[] = [];
  for (const [i, uid] of uids.entries()) {
    const own = ownNumbers[i] ? `PL${ownNumbers[i]}` : null;
    const [a] = await sql<{ id: string }[]>`insert into public.accounts (connection_id, eb_account_uid, name, currency, own_number)
      values (${c!.id}, ${uid}, ${`Konto wymyślone ${i}`}, 'PLN', ${own}) returning id`;
    accounts.push(a!.id);
  }
  return { id: c!.id, accounts };
}

async function category(name: string, flags: { ownTransfer?: boolean; countsInTotals?: boolean } = {}): Promise<string> {
  // A fixed name: every test removes its categories, and the AC20 snapshots compare names.
  const [row] = await sql<{ id: string }[]>`insert into public.categories (name, is_own_transfer, counts_in_totals)
    values (${`P3 ${name}`}, ${flags.ownTransfer ?? false}, ${flags.countsInTotals ?? true}) returning id`;
  created.categories.add(row!.id);
  return row!.id;
}
async function remember(merchant: string, categoryId: string): Promise<void> {
  const key = deriveMerchantKey(merchant);
  if (!key) throw new Error("no merchant key");
  created.merchantKeys.add(key);
  await sql`insert into public.merchant_categories (merchant_key, title_key, category_id, origin) values (${key}, null, ${categoryId}, 'user')`;
}

interface SyncResult {
  status: number;
  body: Record<string, unknown>;
  runId: string;
  ms: number;
}
async function runSync(connectionId: string): Promise<SyncResult> {
  const t0 = Date.now();
  const response = await fetch(`${creds.functionsUrl}/sync`, {
    method: "POST",
    headers: {
      apikey: creds.publishableKey,
      "x-finhub-sync-trigger": creds.syncTriggerSecret,
      "content-type": "application/json",
    },
    body: JSON.stringify({ connection_id: connectionId }),
  });
  const ms = Date.now() - t0;
  const body = (await response.json()) as Record<string, unknown>;
  const [run] = await sql<{ id: string }[]>`select id from public.sync_runs order by started_at desc limit 1`;
  created.runs.add(run!.id);
  return { status: response.status, body, runId: run!.id, ms };
}

async function rowsOf(connectionId: string) {
  return sql<{
    id: string;
    entry_reference: string;
    status: string;
    hold_state: string | null;
    paired_with: string | null;
    merchant_display: string | null;
    description_raw: string | null;
    category_id: string | null;
  }[]>`select t.id, t.entry_reference, t.status, t.hold_state, t.paired_with, t.merchant_display, t.description_raw, t.category_id
        from public.transactions t join public.accounts a on a.id = t.account_id
       where a.connection_id = ${connectionId} order by t.entry_reference`;
}
async function byRef(connectionId: string) {
  return new Map((await rowsOf(connectionId)).map((r) => [r.entry_reference, r]));
}
const titleOf = (r: { merchant_display: string | null; description_raw: string | null }) =>
  r.merchant_display?.trim() || r.description_raw?.trim() || "Bez opisu";
const spaces = (text: string) => text.replace(/\s/g, " ");

async function cleanConnection(connectionId: string): Promise<void> {
  await sql.begin(async (tx) => {
    const ids = (await tx<{ id: string }[]>`select t.id from public.transactions t join public.accounts a on a.id = t.account_id
      where a.connection_id = ${connectionId}`).map((r) => r.id);
    if (ids.length) {
      await tx`delete from public.transaction_pairs where debit_id in ${tx(ids)} or credit_id in ${tx(ids)}`;
      await tx`delete from public.budget_pins where transaction_id in ${tx(ids)}`;
      await tx`delete from public.budget_one_offs where transaction_id in ${tx(ids)}`;
      await tx`delete from public.transactions where id in ${tx(ids)}`;
    }
    await tx`delete from public.balances where account_id in (select id from public.accounts where connection_id = ${connectionId})`;
    await tx`delete from public.raw_payloads where connection_id = ${connectionId}`;
    await tx`delete from public.connection_accesses where connection_id = ${connectionId}`;
    await tx`delete from public.accounts where connection_id = ${connectionId}`;
    await tx`delete from public.bank_connections where id = ${connectionId}`;
  });
  created.connections.delete(connectionId);
}

async function cleanAll(): Promise<void> {
  for (const id of [...created.connections]) await cleanConnection(id);
  const ids = Object.values(users).filter(Boolean);
  await sql.begin(async (tx) => {
    if (ids.length) await tx`delete from public.notification_sent where user_id in ${tx(ids)}`;
    if (created.runs.size) await tx`delete from public.sync_runs where id in ${tx([...created.runs])}`;
    if (created.merchantKeys.size) {
      await tx`delete from public.merchant_categories where merchant_key in ${tx([...created.merchantKeys])}`;
      await tx`delete from public.merchant_settings where merchant_key in ${tx([...created.merchantKeys])}`;
    }
    if (created.plans.size) await tx`delete from public.budget_plans where id in ${tx([...created.plans])}`;
    if (created.categories.size) await tx`delete from public.categories where id in ${tx([...created.categories])}`;
  });
  created.runs.clear();
  created.merchantKeys.clear();
  created.plans.clear();
  created.categories.clear();
}

// ------------------------------------------------------------------------------------------------
// Lifecycle
// ------------------------------------------------------------------------------------------------

beforeAll(async () => {
  sql = await connect();
  creds = readLocalEdgeCredentials();
  const env = execFileSync("docker", ["exec", "supabase_edge_runtime_FinHubClaude", "env"], { encoding: "utf8" });
  const line = env.split("\n").find((l) => l.startsWith("NOTIFY_EXTRA_PUSH_ORIGINS="));
  if (!line) throw new Error("the local edge runtime has no NOTIFY_EXTRA_PUSH_ORIGINS: run npm test once so scripts/test-env writes it");
  origin = line.slice("NOTIFY_EXTRA_PUSH_ORIGINS=".length).trim();
  expect(origin).toMatch(new RegExp(`^http://[a-z.]+:${LISTENER_PORT}$`));

  const [switchRow] = await sql<{ enabled: boolean }[]>`select enabled from private.notify_settings`;
  expect(switchRow!.enabled, "the global switch must start OFF (the seeded state)").toBe(false);
  expect((await sql`select count(*)::int as n from public.notification_sent`)[0]!.n).toBe(0);
  expect((await sql`select count(*)::int as n from public.transactions`)[0]!.n, "the local stack must be empty").toBe(0);
  // The hold carries and own-transfer pairing as production runs them; restored in afterAll.
  const [carry] = await sql<{ carry: boolean }[]>`select carry from private.carry_settings`;
  const [pairing] = await sql<{ enabled: boolean; window_days: number | null }[]>`select enabled, window_days from public.pairing_settings`;
  switchesBefore = { carry: carry!.carry, pairing: pairing!.enabled, windowDays: pairing!.window_days };
  await sql`update private.carry_settings set carry = true`;
  await sql`update public.pairing_settings set enabled = true, window_days = 3`;
  countsBefore = await publicCounts();
  startedAt = new Date();

  bank = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${STUB_PORT}`);
    const isHold = url.searchParams.get("transaction_status") === "HOLD";
    let body: unknown;
    if (url.pathname.endsWith("/balances")) body = { balances: [] };
    else body = { transactions: (isHold ? holdPages : bookedPages).get(uidOf(url.pathname)) ?? [] };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve, reject) => {
    bank.once("error", reject);
    bank.listen(STUB_PORT, "0.0.0.0", resolve);
  });
  await startListener();

  await sql.begin(async (tx) => {
    for (const letter of ["A", "B", "C", "D"] as const) {
      users[letter] = await createUser(tx, `p3-member-${letter.toLowerCase()}`);
      await provision(tx, users[letter]);
    }
    const settings: [string, boolean, boolean, string, number][] = [
      // user, new_rows, large_spend, mode, threshold
      [users.A, true, true, "per_sync", 100_000], // everything on, 1 000 zł
      [users.B, true, false, "per_sync", 100_000], // (e) switched off (AC18)
      [users.C, false, true, "per_sync", 50_000], // (a) switched off (AC18), 500 zł
      [users.D, true, true, "daily", 100_000], // (a) once a day: never per sync
    ];
    for (const [user, newRows, large, mode, threshold] of settings) {
      await tx`insert into public.notification_settings (user_id,new_rows,broken,deadline,large_spend,month_ready,new_rows_mode,large_spend_threshold_minor)
        values (${user}, ${newRows}, true, true, ${large}, true, ${mode}, ${threshold})`;
    }
    for (const letter of ["A", "B", "C", "D"] as const) {
      await tx`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
        values (${users[letter]}, ${`${origin}/ok/${letter}`}, ${receiverPublic}, ${authSecret})`;
    }
  });
}, 120_000);

afterEach(async () => {
  bookedPages = new Map();
  holdPages = new Map();
  listenerMode = "ok";
  if (listener === null) await startListener();
  received.length = 0;
  if (!sql) return;
  await switchTo(false);
  await setThreshold("A", 100_000);
  await cleanAll();
}, 60_000);

afterAll(async () => {
  await stopListener();
  if (bank) await new Promise<void>((resolve) => bank.close(() => resolve()));
  if (!sql) return;
  try {
    await cleanAll();
    await sql.begin(async (tx) => {
      const ids = Object.values(users).filter(Boolean);
      if (ids.length) {
        await tx`delete from public.notification_sent where user_id in ${tx(ids)}`;
        await tx`delete from public.push_subscriptions where user_id in ${tx(ids)}`;
        await tx`delete from public.notification_settings where user_id in ${tx(ids)}`;
        await tx`delete from public.member_seen where user_id in ${tx(ids)}`;
      }
      await tx`delete from public.activity_log where at >= ${startedAt}`;
      if (ids.length) {
        await tx`delete from public.household_members where user_id in ${tx(ids)}`;
        await tx`delete from auth.users where id in ${tx(ids)}`;
      }
      await tx`update private.notify_settings set enabled = false`;
      if (switchesBefore) {
        await tx`update private.carry_settings set carry = ${switchesBefore.carry}`;
        await tx`update public.pairing_settings set enabled = ${switchesBefore.pairing}, window_days = ${switchesBefore.windowDays}`;
      }
    });
    if (countsBefore) expect(await publicCounts()).toEqual(countsBefore);
  } finally {
    await sql.end({ timeout: 5 });
  }
}, 60_000);

// ------------------------------------------------------------------------------------------------
// AC9, AC17a, AC17b, AC18 — a run's new rows
// ------------------------------------------------------------------------------------------------

describe("AC9, AC17a, AC18: one (a) per per-sync member; (e) by each member's threshold; old rows notify nothing", () => {
  it("a first run: (a) names N, two merchants with amounts and the uncategorised count; (e) for the large recent row only", async () => {
    await switchTo(true);
    const uid = `p3-a9-${crypto.randomUUID()}`;
    const conn = await newConnection([uid]);
    const food = await category("jedzenie");
    await remember("Kawiarnia Wymyslona P3", food);
    const p = `a9-${crypto.randomUUID().slice(0, 8)}-`;
    bookedPages.set(uid, [
      card(`${p}r1`, day(0), "86.40", "Biedronka Wymyslona P3"),
      card(`${p}r2`, day(1), "250.00", "Orlen Wymyslony P3"),
      card(`${p}r3`, day(7), "12.99", "Kawiarnia Wymyslona P3"), // 7 days before: counts; categorised
      card(`${p}r4`, day(0), "1500.00", "Meblarnia Wymyslona P3"),
      card(`${p}r5`, day(8), "2000.00", "Stary Sklep Wymyslony P3"), // 8 days before: nothing (AC17a)
      card(`${p}r6`, "2026-01-15", "3000.00", "Bardzo Stary Sklep P3"), // first sync's history: nothing
    ]);

    const run = await runSync(conn.id);
    expect(run.status).toBe(200);
    expect(run.body.status).toBe("completed");
    const rows = await byRef(conn.id);
    expect(rows.size).toBe(6);
    expect(rows.get(`${p}r3`)!.category_id).toBe(food);

    const s = await sent();
    // (a): A and B; not C (switched off), not D (daily mode). Key: the run id.
    expect(whoGot(s, "new_rows", run.runId)).toEqual(["A", "B"]);
    // (e): the 1 500 zł row to A (1 000 zł), C (500 zł) and D; not B (switched off).
    expect(whoGot(s, "large_spend", rows.get(`${p}r4`)!.id)).toEqual(["A", "C", "D"]);
    // Nothing for the 8-day-old 2 000 zł row or the 400-day-old one, although C's threshold is 500 zł.
    expect(s).toHaveLength(5);

    const a = pushes("A").find((x) => x.kind === "new_rows")!;
    const t1 = titleOf(rows.get(`${p}r1`)!);
    const t2 = titleOf(rows.get(`${p}r2`)!);
    expect(spaces(a.body)).toBe(`4 nowe: ${t1} −86,40 zł, ${t2} −250,00 zł i 2 więcej · 3 bez kategorii`);
    expect(a.path).toBe("/"); // a new-rows push opens Home (owner 2026-11-19, #266)
    expect(a.title).toBe("FinHub");
    expect(pushes("B").map((x) => x.kind)).toEqual(["new_rows"]);
    const e = pushes("C");
    expect(e).toHaveLength(1);
    expect(spaces(e[0]!.body)).toBe(`Duży wydatek: −1 500,00 zł · ${titleOf(rows.get(`${p}r4`)!)}`);
    expect(e[0]!.path).toBe(`/transakcje/${rows.get(`${p}r4`)!.id}`);
    expect(pushes("D").map((x) => x.kind)).toEqual(["large_spend"]);
    expect(received).toHaveLength(5);

    // The next run re-delivers the same rows (the overlapping window): nothing is new, nothing is sent.
    received.length = 0;
    const again = await runSync(conn.id);
    expect(again.body.status).toBe("completed");
    expect(await sent()).toEqual(s);
    expect(received).toEqual([]);
  }, 90_000);
});

// ------------------------------------------------------------------------------------------------
// AC10, AC15, AC15a — holds
// ------------------------------------------------------------------------------------------------

describe("AC10, AC15, AC15a: a hold and the booked row that takes it over are one purchase", () => {
  it("AC17c: lowering A's threshold after a hold arrived never sends A (e), including at booking", async () => {
    await switchTo(true);
    await setThreshold("A", 200_000); // 1 500 zł is under A's threshold while it is a hold
    const uid = `p3-hold-${crypto.randomUUID()}`;
    const conn = await newConnection([uid]);
    const p = `h-${crypto.randomUUID().slice(0, 8)}-`;
    holdPages.set(uid, [hold(`${p}hold`, day(1), "1500.00", "Sklep RTV Wymyslony P3")]);

    const first = await runSync(conn.id);
    expect(first.body.status).toBe("completed");
    const h = (await byRef(conn.id)).get(`${p}hold`)!;
    expect(h).toMatchObject({ status: "HOLD", hold_state: "pending" });
    let s = await sent();
    expect(whoGot(s, "new_rows", first.runId)).toEqual(["A", "B"]);
    expect(whoGot(s, "large_spend", h.id)).toEqual(["C", "D"]);

    // A lowers the threshold; the purchase books (same amount, no counterparty number) and takes the hold over.
    await setThreshold("A", 100_000);
    received.length = 0;
    bookedPages.set(uid, [card(`${p}booked`, day(0), "1500.00", "SKLEP RTV WYMYSLONY P3 KARTA")]);
    const second = await runSync(conn.id);
    expect(second.body.status).toBe("completed");
    const rows = await byRef(conn.id);
    const booked = rows.get(`${p}booked`)!;
    expect(rows.get(`${p}hold`)).toMatchObject({ hold_state: "paired", paired_with: booked.id });

    s = await sent();
    // AC10: the run's only new row took over a hold → no (a) for run 2.
    expect(s.filter((r) => r.kind === "new_rows" && r.key === second.runId)).toEqual([]);
    // AC17c: A lowered its threshold after this purchase arrived; AC15a: C/D already got it.
    expect(whoGot(s, "large_spend", h.id)).toEqual(["C", "D"]);
    expect(s.filter((r) => r.kind === "large_spend" && r.key === booked.id)).toEqual([]);
    expect(received).toEqual([]);

    // A new purchase after the lowering still qualifies.
    bookedPages.set(uid, [card(`${p}fresh`, day(0), "1500.00", "NOWY SKLEP RTV P3")]);
    await runSync(conn.id);
    const fresh = (await byRef(conn.id)).get(`${p}fresh`)!;
    expect(whoGot(await sent(), "large_spend", fresh.id)).toEqual(["A", "C", "D"]);
  }, 90_000);

  it.each(["global on", "member on", "threshold lowered"])("AC17c: %s excludes an existing hold even when it grows and then books; fresh purchases still send", async (activation) => {
    await switchTo(activation !== "global on");
    if (activation === "member on") await sql`update public.notification_settings set large_spend = false where user_id = ${users.A}`;
    if (activation === "threshold lowered") await setThreshold("A", 200_000);
    try {
      const uid = `p3-since-${crypto.randomUUID()}`;
      const conn = await newConnection([uid]);
      const p = `since-${crypto.randomUUID().slice(0, 8)}-`;
      holdPages.set(uid, [hold(`${p}hold`, day(1), "900.00", "STACJA NOWA WYMYSLONA P3")]);
      expect((await runSync(conn.id)).body.status).toBe("completed");
      const h = (await byRef(conn.id)).get(`${p}hold`)!;
      expect(whoGot(await sent(), "large_spend", h.id)).not.toContain("A");
      if (activation === "global on") await switchTo(true);
      if (activation === "member on") await sql`update public.notification_settings set large_spend = true where user_id = ${users.A}`;
      if (activation === "threshold lowered") await setThreshold("A", 100_000);
      holdPages.set(uid, [hold(`${p}hold`, day(1), "1100.00", "STACJA NOWA WYMYSLONA P3")]);
      expect((await runSync(conn.id)).body.status).toBe("completed");
      expect((await sql`select amount_minor::text as amount from public.transactions where id = ${h.id}`)[0]!.amount).toBe("110000");
      expect(whoGot(await sent(), "large_spend", h.id)).not.toContain("A");
      bookedPages.set(uid, [card(`${p}booked`, day(0), "1100.00", "STACJA NOWA WYMYSLONA P3 KARTA")]);
      expect((await runSync(conn.id)).body.status).toBe("completed");
      const booked = (await byRef(conn.id)).get(`${p}booked`)!;
      expect((await byRef(conn.id)).get(`${p}hold`)).toMatchObject({ paired_with: booked.id, hold_state: "paired" });
      expect(whoGot(await sent(), "large_spend", h.id)).not.toContain("A");
      expect(whoGot(await sent(), "large_spend", booked.id)).toEqual([]);
      bookedPages.set(uid, [card(`${p}fresh`, day(0), "1100.00", "INNY SKLEP WYMYSLONY P3")]);
      expect((await runSync(conn.id)).body.status).toBe("completed");
      const fresh = (await byRef(conn.id)).get(`${p}fresh`)!;
      expect(whoGot(await sent(), "large_spend", fresh.id)).toContain("A");
    } finally {
      await sql`update public.notification_settings set large_spend = true where user_id = ${users.A}`;
    }
  }, 90_000);

  it("AC15/AC15a: a post-activation hold below threshold books above it without a setting change → (e) once, keyed by hold", async () => {
    await switchTo(true);
    const uid = `p3-book-cross-${crypto.randomUUID()}`;
    const conn = await newConnection([uid]);
    const p = `cross-${crypto.randomUUID().slice(0, 8)}-`;
    holdPages.set(uid, [hold(`${p}hold`, day(1), "990.00", "HOTEL WYMYSLONY P3")]);
    await runSync(conn.id);
    const h = (await byRef(conn.id)).get(`${p}hold`)!;
    expect(whoGot(await sent(), "large_spend", h.id)).toEqual(["C"]);
    // The carry matches equal amounts: the final bank hold page and booking agree.
    holdPages.set(uid, [hold(`${p}hold`, day(1), "1009.00", "HOTEL WYMYSLONY P3")]);
    bookedPages.set(uid, [card(`${p}booked`, day(0), "1009.00", "HOTEL WYMYSLONY P3 KARTA")]);
    expect((await runSync(conn.id)).body.status).toBe("completed");
    const booked = (await byRef(conn.id)).get(`${p}booked`)!;
    expect((await byRef(conn.id)).get(`${p}hold`)).toMatchObject({ paired_with: booked.id });
    expect(whoGot(await sent(), "large_spend", h.id)).toEqual(["A", "C", "D"]);
    expect(whoGot(await sent(), "large_spend", booked.id)).toEqual([]);
    received.length = 0;
    await runSync(conn.id);
    expect(received).toEqual([]);
  }, 90_000);

  it("hold and its booked row both arrive in one run and pair: N counts one row; one (e) per member keyed by the hold, opening the booked row", async () => {
    await switchTo(true);
    const uid = `p3-same-${crypto.randomUUID()}`;
    const conn = await newConnection([uid]);
    const p = `s-${crypto.randomUUID().slice(0, 8)}-`;
    holdPages.set(uid, [hold(`${p}hold`, day(1), "1700.00", "Sklep AGD Wymyslony P3")]);
    bookedPages.set(uid, [card(`${p}booked`, day(0), "1700.00", "SKLEP AGD WYMYSLONY P3")]);
    const run = await runSync(conn.id);
    expect(run.body.status).toBe("completed");
    const rows = await byRef(conn.id);
    const h = rows.get(`${p}hold`)!;
    const booked = rows.get(`${p}booked`)!;
    expect(h).toMatchObject({ hold_state: "paired", paired_with: booked.id });

    const s = await sent();
    expect(whoGot(s, "new_rows", run.runId)).toEqual(["A", "B"]);
    expect(spaces(pushes("A").find((x) => x.kind === "new_rows")!.body)).toMatch(/^1 nowa: .* −1 700,00 zł · 1 bez kategorii$/);
    expect(whoGot(s, "large_spend", h.id)).toEqual(["A", "C", "D"]);
    expect(s.filter((r) => r.kind === "large_spend")).toHaveLength(3);
    for (const letter of ["A", "C", "D"]) {
      expect(pushes(letter).filter((x) => x.kind === "large_spend").map((x) => x.path)).toEqual([`/transakcje/${booked.id}`]);
    }
  }, 90_000);

  it("AC15: a stored hold the bank re-sends with a higher amount first reaches A's threshold → A gets (e) then; C, already sent, not again (AC15a)", async () => {
    // The sync updates a stored hold's amount in place on re-fetch (job 5 AC2, eb-fetch.test.ts).
    await switchTo(true);
    const uid = `p3-grow-${crypto.randomUUID()}`;
    const conn = await newConnection([uid]);
    const ref = `gr-${crypto.randomUUID()}`;
    holdPages.set(uid, [hold(ref, day(1), "950.00", "Stacja Wymyslona P3")]);
    await runSync(conn.id);
    const h = (await byRef(conn.id)).get(ref)!;
    expect(whoGot(await sent(), "large_spend", h.id)).toEqual(["C"]); // 950 zł: only C's 500 zł threshold

    holdPages.set(uid, [hold(ref, day(1), "1050.00", "Stacja Wymyslona P3")]);
    const run = await runSync(conn.id);
    expect(run.body.status).toBe("completed");
    const [stored] = await sql<{ id: string; amount: string }[]>`select id, amount_minor::text as amount from public.transactions where id = ${h.id}`;
    expect(stored).toEqual({ id: h.id, amount: "105000" });
    // The purchase now reaches A's and D's 1 000 zł for the first time.
    expect(whoGot(await sent(), "large_spend", h.id)).toEqual(["A", "C", "D"]);
  }, 90_000);

  it("a hold re-sent as BOOK in place (same entry_reference) sends nothing more", async () => {
    await switchTo(true);
    const uid = `p3-inplace-${crypto.randomUUID()}`;
    const conn = await newConnection([uid]);
    const ref = `ip-${crypto.randomUUID()}`;
    holdPages.set(uid, [hold(ref, day(1), "1300.00", "Sklep Wymyslony W Miejscu P3")]);
    await runSync(conn.id);
    const before = await sent();
    expect(before.filter((r) => r.kind === "large_spend").map((r) => r.who).sort()).toEqual(["A", "C", "D"]);
    const id = (await byRef(conn.id)).get(ref)!.id;

    received.length = 0;
    holdPages.set(uid, []);
    bookedPages.set(uid, [card(ref, day(0), "1300.00", "Sklep Wymyslony W Miejscu P3")]);
    const run = await runSync(conn.id);
    expect(run.body.status).toBe("completed");
    const after = (await byRef(conn.id)).get(ref)!;
    expect(after).toMatchObject({ id, status: "BOOK" });
    expect(await sent()).toEqual(before);
    expect(received).toEqual([]);
  }, 90_000);
});

// ------------------------------------------------------------------------------------------------
// AC16, AC17b — exclusions through the real sync
// ------------------------------------------------------------------------------------------------

describe("AC16, AC17b: exclusions and the uncategorised count through the real sync", () => {
  it("cash, own-transfer category, household number, an own-transfer pair and a split with a cash part send no (e); only the plain row does", async () => {
    await switchTo(true);
    const u1 = `p3-x1-${crypto.randomUUID()}`;
    const u2 = `p3-x2-${crypto.randomUUID()}`;
    const n1 = `11${number(41).slice(2)}`;
    const n2 = `22${number(42).slice(2)}`;
    const conn = await newConnection([u1, u2], [n1, n2]);
    const cash = await category("wypłata gotówki", { countsInTotals: false });
    const own = await category("przelew własny", { ownTransfer: true });
    const food = await category("jedzenie");
    await remember("Bankomat Wymyslony P3", cash);
    await remember("Przelew Wlasny Wymyslony P3", own);

    // A pending hold already stored, split by a member: 1 200 zł, of which 900 zł cash (outside totals).
    const [payload] = await sql<{ id: string }[]>`insert into public.raw_payloads (connection_id, endpoint, page_index, payload, http_status)
      values (${conn.id}, ${`/accounts/${u1}/transactions/holds`}, 0, ${sql.json({ transactions: [] })}, 200) returning id`;
    const p = `x-${crypto.randomUUID().slice(0, 8)}-`;
    const [splitHold] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status, amount_minor, currency, direction,
       description_raw, merchant_display, raw_payload_id, category_id, category_source)
      values (${conn.accounts[0]!}, ${`${p}splithold`}, null, ${day(1)}, ${day(1)}, 'HOLD', 120000, 'PLN', 'DBIT',
       'SKLEP DZIELONY WYMYSLONY P3', 'Sklep Dzielony Wymyslony P3', ${payload!.id}, ${food}, 'manual') returning id`;
    await sql.begin(async (tx) => {
      await become(tx, "authenticated", users.A);
      await saveSplitAsMember(tx, splitHold!.id, food, [{ categoryId: cash, amountMinor: 90_000 }]);
    });
    holdPages.set(u1, [hold(`${p}splithold`, day(1), "1200.00", "Sklep Dzielony Wymyslony P3")]);

    bookedPages.set(u1, [
      card(`${p}plain`, day(0), "5001.00", "Salon Wymyslony P3"),
      card(`${p}cash`, day(0), "5002.00", "Bankomat Wymyslony P3"),
      card(`${p}owncat`, day(0), "5003.00", "Przelew Wlasny Wymyslony P3"),
      // A household account's number as counterparty, no matching credit (its pair has not formed).
      { ...card(`${p}household`, day(0), "5004.00", "Przelew Do Domu P3"), creditor_account: { other: { identification: n2 } } },
      // One side of an own transfer whose other side arrives in the same run → paired.
      { ...card(`${p}pairdebit`, day(0), "5005.00", "Przelew Miedzy Kontami P3"), creditor_account: { other: { identification: n2 } } },
      // The booked row that takes over the split hold (no counterparty number: a card booking).
      card(`${p}splitbooked`, day(0), "1200.00", "SKLEP DZIELONY WYMYSLONY P3"),
    ]);
    bookedPages.set(u2, [
      { ...card(`${p}paircredit`, day(0), "5005.00", "Przelew Miedzy Kontami P3", "CRDT"), debtor_account: { other: { identification: n1 } } },
    ]);

    const run = await runSync(conn.id);
    expect(run.body.status).toBe("completed");
    const rows = await byRef(conn.id);
    const pair = await sql`select 1 from public.transaction_pairs where debit_id = ${rows.get(`${p}pairdebit`)!.id}
      and credit_id = ${rows.get(`${p}paircredit`)!.id}`;
    expect(pair, "the fixture's own transfer must pair in the run").toHaveLength(1);
    expect(rows.get(`${p}splithold`)).toMatchObject({ hold_state: "paired", paired_with: rows.get(`${p}splitbooked`)!.id });
    const parts = await sql`select category_id, amount_minor::int as amount from public.transaction_split_parts
      where transaction_id = ${rows.get(`${p}splitbooked`)!.id}`;
    expect(parts, "the split must have moved onto the booked row").toEqual([{ category_id: cash, amount: 90_000 }]);

    const s = await sent();
    const large = s.filter((r) => r.kind === "large_spend");
    // Only the plain row; the split purchase counts 300 zł (< C's 500 zł) and is keyed by the hold anyway.
    expect([...new Set(large.map((r) => r.key))]).toEqual([rows.get(`${p}plain`)!.id]);
    expect(large.map((r) => r.who).sort()).toEqual(["A", "C", "D"]);

    // (a): N = 6 new (plain, cash, owncat, household, pairdebit, paircredit; splitbooked took over a hold).
    // Without a category and not outside totals: plain, household → 2. The paired pair is not counted (AC17b).
    const a = pushes("A").find((x) => x.kind === "new_rows")!;
    expect(spaces(a.body)).toMatch(/^6 nowych: .* i 4 więcej · 2 bez kategorii$/);
  }, 90_000);
});

describe("AC17b in the daily digest: the evening check counts „bez kategorii” by the same rule", () => {
  it("paired and excluded rows without a category are not counted in „Dziś N nowych transakcji · K bez kategorii”", async () => {
    await switchTo(true);
    const u1 = `p3-dg1-${crypto.randomUUID()}`;
    const u2 = `p3-dg2-${crypto.randomUUID()}`;
    const n1 = `55${number(61).slice(2)}`;
    const n2 = `66${number(62).slice(2)}`;
    const conn = await newConnection([u1, u2], [n1, n2]);
    const food = await category("jedzenie digest");
    await remember("Piekarnia Digest P3", food);
    const p = `dg-${crypto.randomUUID().slice(0, 8)}-`;
    bookedPages.set(u1, [
      card(`${p}plain`, day(0), "11.00", "Sklep Digest P3"),
      card(`${p}toexclude`, day(0), "12.00", "Sklep Do Wylaczenia P3"),
      card(`${p}food`, day(0), "13.00", "Piekarnia Digest P3"),
      { ...card(`${p}pairdebit`, day(0), "414.00", "Przelew Digest P3"), creditor_account: { other: { identification: n2 } } },
    ]);
    bookedPages.set(u2, [
      { ...card(`${p}paircredit`, day(0), "414.00", "Przelew Digest P3", "CRDT"), debtor_account: { other: { identification: n1 } } },
    ]);
    expect((await runSync(conn.id)).body.status).toBe("completed");
    const rows = await byRef(conn.id);
    expect(await sql`select 1 from public.transaction_pairs where debit_id = ${rows.get(`${p}pairdebit`)!.id}`).toHaveLength(1);
    // A member switches one row out of the settlements („Ignoruj w rozliczeniach”).
    await sql`update public.transactions set excluded_from_totals = true where id = ${rows.get(`${p}toexclude`)!.id}`;

    received.length = 0;
    const response = await fetch(`${creds.functionsUrl}/notify-checks`, {
      method: "POST",
      headers: {
        apikey: creds.publishableKey,
        Authorization: `Bearer ${creds.publishableKey}`,
        "X-Finhub-Sync-Trigger": creds.syncTriggerSecret,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ evening: true }),
    });
    expect(response.status).toBe(200);
    const digest = pushes("D").filter((x) => x.kind === "new_rows");
    expect(digest).toHaveLength(1);
    // 5 new rows; without a category: plain, toexclude (excluded), pairdebit, paircredit (paired) → 1 counts.
    expect(digest[0]!.body).toBe("Dziś 5 nowych transakcji · 1 bez kategorii");
    expect(digest[0]!.path).toBe("/"); // a new-rows push opens Home (owner 2026-11-19, #266)
  }, 90_000);
});

// ------------------------------------------------------------------------------------------------
// AC17a — a first sync of a new bank with old history
// ------------------------------------------------------------------------------------------------

describe("AC17a: a new bank's first sync does not notify its past", () => {
  it("130 rows of history (large ones too) and one row 7 days old: „1 nowa”, no (e)", async () => {
    await switchTo(true);
    const uid = `p3-first-${crypto.randomUUID()}`;
    const conn = await newConnection([uid]);
    const p = `f-${crypto.randomUUID().slice(0, 8)}-`;
    // The sync stores no row dated before 2026-01-01 (existing behaviour), so the history sits between
    // then and 8 days ago, spread over the months.
    const span = Math.floor((Date.parse(`${day(8)}T12:00:00Z`) - Date.parse("2026-01-02T12:00:00Z")) / DAY_MS);
    const old = Array.from({ length: 130 }, (_, i) =>
      card(`${p}old${i}`, day(8 + Math.floor((i * span) / 129)), `${1000 + i}.00`, `Sklep Historyczny ${i} P3`),
    );
    bookedPages.set(uid, [...old, card(`${p}recent`, day(7), "20.00", "Sklep Tygodniowy P3")]);
    const run = await runSync(conn.id);
    expect(run.body.status).toBe("completed");
    const rows = await byRef(conn.id);
    expect(rows.size).toBe(131);
    const s = await sent();
    expect(s.filter((r) => r.kind === "large_spend")).toEqual([]);
    expect(whoGot(s, "new_rows", run.runId)).toEqual(["A", "B"]);
    expect(spaces(pushes("A")[0]!.body)).toBe(`1 nowa: ${titleOf(rows.get(`${p}recent`)!)} −20,00 zł · 1 bez kategorii`);
  }, 90_000);

  it("only old rows → nothing claimed, nothing sent", async () => {
    await switchTo(true);
    const uid = `p3-old-${crypto.randomUUID()}`;
    const conn = await newConnection([uid]);
    bookedPages.set(uid, [card(`o-${crypto.randomUUID()}`, day(8), "9000.00", "Sklep Sprzed Tygodnia P3")]);
    expect((await runSync(conn.id)).body.status).toBe("completed");
    expect(await sent()).toEqual([]);
    expect(received).toEqual([]);
  }, 60_000);
});

// ------------------------------------------------------------------------------------------------
// AC21 — switched off globally
// ------------------------------------------------------------------------------------------------

describe("AC21: switched off globally → nothing is sent", () => {
  it("a run with new and large rows claims nothing and sends nothing; the run completes", async () => {
    const uid = `p3-off-${crypto.randomUUID()}`;
    const conn = await newConnection([uid]);
    bookedPages.set(uid, [card(`off-${crypto.randomUUID()}`, day(0), "4000.00", "Sklep Wylaczony P3")]);
    const run = await runSync(conn.id);
    expect(run.status).toBe(200);
    expect(run.body.status).toBe("completed");
    expect(await sent()).toEqual([]);
    expect(received).toEqual([]);
  }, 60_000);
});

// ------------------------------------------------------------------------------------------------
// AC20 — a failing step leaves the run exactly as with notifications off
// ------------------------------------------------------------------------------------------------

interface Scenario {
  conn: { id: string; accounts: string[] };
  prefix: string;
}

/**
 * One invented day of a household: a pending hold already stored (categorised, pinned to a budget item)
 * that today's booked row takes over; a new hold; an own transfer between the two accounts; a large and a
 * small plain row; an old row; and an expired hold from three weeks ago carrying a budget pin, which the
 * run's stale-mark cleanup drops.
 */
async function buildScenario(): Promise<Scenario> {
  const prefix = `sc-${crypto.randomUUID().slice(0, 8)}-`;
  const u1 = `${prefix}acct1`;
  const u2 = `${prefix}acct2`;
  // Fixed numbers: each scenario is removed before the next, and the snapshots compare them.
  const n1 = `33${number(57).slice(2)}`;
  const n2 = `44${number(58).slice(2)}`;
  const conn = await newConnection([u1, u2], [n1, n2]);
  const food = await category("jedzenie scenariusz");
  await remember("Piekarnia Scenariusz P3", food);

  const [plan] = await sql<{ id: string }[]>`insert into public.budget_plans(year) values (2094) returning id`;
  created.plans.add(plan!.id);
  await sql`insert into public.budget_category_sides values (${plan!.id}, ${food}, 'wydatki')`;
  const item = await sql.begin(async (tx) => {
    const [i] = await tx<{ id: string }[]>`insert into public.budget_items(plan_id,name,kind,category_id) values (${plan!.id},'Pozycja wymyślona','wydatek',${food}) returning id`;
    await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${i!.id},1,100)`;
    return i!.id;
  });

  const [payload] = await sql<{ id: string }[]>`insert into public.raw_payloads (connection_id, endpoint, page_index, payload, http_status)
    values (${conn.id}, ${`/accounts/${u1}/transactions/holds`}, 0, ${sql.json({ transactions: [] })}, 200) returning id`;
  const seedHold = async (ref: string, date: string, amountMinor: number) =>
    (await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status, amount_minor, currency, direction,
       description_raw, merchant_display, raw_payload_id, category_id, category_source)
      values (${conn.accounts[0]!}, ${ref}, null, ${date}, ${date}, 'HOLD', ${amountMinor}, 'PLN', 'DBIT',
       'PIEKARNIA SCENARIUSZ P3', 'Piekarnia Scenariusz P3', ${payload!.id}, ${food}, 'manual') returning id`)[0]!.id;
  const pendingHold = await seedHold(`${prefix}pending`, day(1), 4321);
  const staleHold = await seedHold(`${prefix}stale`, day(21), 1234);
  await sql`insert into public.budget_pins (transaction_id, item_id) values (${pendingHold}, ${item})`;
  await sql`insert into public.budget_pins (transaction_id, item_id) values (${staleHold}, ${item})`;
  await sql`update public.transactions set hold_state = 'expired' where id = ${staleHold}`;

  holdPages.set(u1, [
    hold(`${prefix}pending`, day(1), "43.21", "Piekarnia Scenariusz P3"),
    hold(`${prefix}newhold`, day(0), "66.66", "Kino Scenariusz P3"),
  ]);
  bookedPages.set(u1, [
    card(`${prefix}takeover`, day(0), "43.21", "PIEKARNIA SCENARIUSZ P3"),
    card(`${prefix}large`, day(0), "2500.00", "Salon Scenariusz P3"),
    card(`${prefix}small`, day(2), "7.77", "Piekarnia Scenariusz P3"),
    card(`${prefix}old`, day(30), "999.99", "Sklep Dawny Scenariusz P3"),
    { ...card(`${prefix}pairdebit`, day(0), "321.00", "Przelew Scenariusz P3"), creditor_account: { other: { identification: n2 } } },
  ]);
  bookedPages.set(u2, [
    { ...card(`${prefix}paircredit`, day(0), "321.00", "Przelew Scenariusz P3", "CRDT"), debtor_account: { other: { identification: n1 } } },
  ]);
  return { conn, prefix };
}

/** Everything the run records, with every id, uid, connection and instant replaced by what it means. */
async function snapshot(sc: Scenario, run: SyncResult) {
  const strip = (text: string) => text.split(sc.prefix).join("").split(sc.conn.id).join("CONNECTION");
  const [runRow] = await sql<{ started_at: Date; finished_at: Date | null }[]>`select started_at, finished_at from public.sync_runs where id = ${run.runId}`;
  const transactions = await sql`
    select t.entry_reference as ref, a.eb_account_uid as account, t.status, t.hold_state, p.entry_reference as paired_with,
           t.booking_date::text, t.transaction_date::text, t.value_date::text, t.transaction_date_resolved::text,
           t.amount_minor::text, t.currency, t.direction, t.description_raw, t.merchant_display, t.merchant_key, t.operation_type,
           c.name as category, t.category_source, t.merchant_source, t.excluded_from_totals, t.origin, t.created_by,
           t.counterparty_number, t.upload_id, (t.inserted_at >= ${runRow!.started_at}) as inserted_by_this_run,
           (select count(*)::int from public.transaction_split_parts sp where sp.transaction_id = t.id) as split_parts
      from public.transactions t
      join public.accounts a on a.id = t.account_id
      left join public.transactions p on p.id = t.paired_with
      left join public.categories c on c.id = t.category_id
     where a.connection_id = ${sc.conn.id}
     order by t.entry_reference`;
  const pairs = await sql`
    select d.entry_reference as debit, cr.entry_reference as credit, tp.evidence, tp.formed_by
      from public.transaction_pairs tp
      join public.transactions d on d.id = tp.debit_id
      join public.transactions cr on cr.id = tp.credit_id
      join public.accounts a on a.id = d.account_id
     where a.connection_id = ${sc.conn.id} order by 1`;
  const pins = await sql`
    select t.entry_reference as ref, i.name as item, bp.part, bp.pinned_by
      from public.budget_pins bp join public.transactions t on t.id = bp.transaction_id
      join public.budget_items i on i.id = bp.item_id
      join public.accounts a on a.id = t.account_id
     where a.connection_id = ${sc.conn.id} order by 1`;
  const [syncRun] = await sql`select status, pages_fetched, access_count, without_merchant_count, connection_outcomes,
      (finished_at is not null) as finished from public.sync_runs where id = ${run.runId}`;
  const [connection] = await sql`select status, last_error, last_error_at is null as no_error_at,
      (last_successful_sync_at = ${runRow!.started_at}) as synced_at_run_start from public.bank_connections where id = ${sc.conn.id}`;
  const accounts = await sql`select eb_account_uid, resume_continuation_key, resume_date_from::text from public.accounts
     where connection_id = ${sc.conn.id} order by eb_account_uid`;
  const [accesses] = await sql`select count(*)::int as n from public.connection_accesses where connection_id = ${sc.conn.id}`;
  const raw = await sql`select endpoint, page_index, http_status, payload from public.raw_payloads
     where connection_id = ${sc.conn.id} order by endpoint, page_index, fetched_at`;
  const response = { status: run.status, ...run.body };
  return inEndpointOrder(JSON.parse(
    strip(JSON.stringify({ response, syncRun, connection, accounts, accesses, raw, transactions, pairs, pins })),
  ));
}

/** Per-request lists (`{endpoint, …}` entries in the response and the run's outcomes) follow the order the sync
 * fetched the accounts in, which nothing sets (the same family as the handoff's eb-fetch item); two runs of one
 * scenario may differ only there. Sorted here so the comparison is of content (/cto, 2026-10-30, #217's first
 * ship-check failed on it). */
function inEndpointOrder(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(inEndpointOrder);
    const keyed = items.every((item) => item !== null && typeof item === "object" && "endpoint" in (item as object));
    return keyed ? [...items].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : items;
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, inEndpointOrder(v)]));
  }
  return value;
}

describe("AC20: any failure in the step leaves the run exactly as with notifications off", () => {
  let baseline: unknown;

  it("the baseline: the same day with notifications switched off", async () => {
    const sc = await buildScenario();
    const run = await runSync(sc.conn.id);
    expect(run.body.status).toBe("completed");
    baseline = await snapshot(sc, run);
    // The scenario does what it is for: a take-over, a pair, a moved pin, a dropped pin.
    const b = baseline as { transactions: { ref: string; paired_with: string | null }[]; pairs: unknown[]; pins: { ref: string }[] };
    expect(b.transactions.find((t) => t.ref === "pending")!.paired_with).toBe("takeover");
    expect(b.pairs).toHaveLength(1);
    expect(b.pins.map((x) => x.ref)).toEqual(["takeover"]);
    expect(await sent()).toEqual([]);
    expect(received).toEqual([]);
    await cleanAll();
  }, 90_000);

  const modes: { name: string; arrange: () => Promise<void>; restore: () => Promise<void>; expectSent: boolean }[] = [
    {
      name: "every send hangs past the 5 s timeout",
      arrange: async () => void (listenerMode = "hang"),
      restore: async () => void (listenerMode = "ok"),
      expectSent: true,
    },
    {
      name: "the push service refuses the connection",
      arrange: () => stopListener(),
      restore: () => startListener(),
      expectSent: true,
    },
    {
      name: "the members' settings read is refused (no grant)",
      arrange: async () => void (await sql`revoke execute on function public.notification_settings_effective() from service_role`),
      restore: async () => void (await sql`grant execute on function public.notification_settings_effective() to service_role`),
      expectSent: false,
    },
    {
      name: "the once-guard insert throws",
      arrange: async () => {
        await sql.unsafe(`create function public.p3_verifier_refuse() returns trigger language plpgsql as $$ begin raise exception 'p3 verifier: refused'; end $$`);
        await sql.unsafe(`create trigger p3_verifier_refuse before insert on public.notification_sent for each row execute function public.p3_verifier_refuse()`);
      },
      restore: async () => {
        await sql.unsafe(`drop trigger if exists p3_verifier_refuse on public.notification_sent`);
        await sql.unsafe(`drop function if exists public.p3_verifier_refuse()`);
      },
      expectSent: false,
    },
    {
      name: "the push request cannot be built (a subscription key that is not a P-256 point)",
      arrange: async () => void (await sql`update public.push_subscriptions set p256dh = ${"B" + "A".repeat(86)} where user_id in ${sql(Object.values(users))}`),
      restore: async () => void (await sql`update public.push_subscriptions set p256dh = ${receiverPublic} where user_id in ${sql(Object.values(users))}`),
      expectSent: false,
    },
  ];

  for (const mode of modes) {
    it(`${mode.name}: the run completes and records exactly what the baseline recorded`, async () => {
      expect(baseline, "the baseline test must run first").toBeDefined();
      const sc = await buildScenario();
      await switchTo(true);
      await mode.arrange();
      let run: SyncResult;
      try {
        run = await runSync(sc.conn.id);
      } finally {
        await mode.restore();
      }
      expect(run.status).toBe(200);
      expect(run.body.status).toBe("completed");
      expect(await snapshot(sc, run)).toEqual(baseline);
      if (mode.expectSent) {
        // The step did try: (a) to A and B, (e) for the 2 500 zł row to A, C and D.
        expect((await sent()).length).toBe(5);
      }
      // A hanging push service delays the response by at most 5 s per send, never indefinitely.
      expect(run.ms).toBeLessThan((SYNC_PUSH_TIMEOUT_S * 5 + 20) * 1000);
    }, 120_000);
  }

  it("the grant and the trigger are back as they were", async () => {
    const [acl] = await sql<{ acl: string }[]>`select proacl::text as acl from pg_proc where proname = 'notification_settings_effective'`;
    expect(acl!.acl).toBe("{postgres=X/postgres,service_role=X/postgres}");
    expect(await sql`select 1 from pg_trigger where tgname = 'p3_verifier_refuse'`).toHaveLength(0);
    expect(await sql`select 1 from pg_proc where proname = 'p3_verifier_refuse'`).toHaveLength(0);
  });
});
