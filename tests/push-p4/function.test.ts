/**
 * #150 P4 verifier: the real `notify-checks` Edge Function on the local stack, sending to a local
 * listener (the origin scripts/test-env wrote into NOTIFY_EXTRA_PUSH_ORIGINS). Never a real push
 * service: every subscription points at the listener's host, and a second listener on the next port
 * catches any send to an origin the function must refuse.
 *
 * The function commits, so this file commits invented fixtures and deletes every one of them in
 * afterAll, restores the global switch to OFF, and asserts every public table's row count is what it
 * was before (explicit cleanup, not a rollback).
 *
 * Spec: AC5a, AC6, AC11, AC12, AC13, AC14, AC17, AC18, AC20 (the function answers), AC21; §6 once.
 */
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";

import { connect, createUser, insertAccount, insertConnection, insertRawPayload, provision } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";
import { authSecret, decrypt, receiverPublic } from "../push-p1/decrypt.ts";

const LISTENER_PORT = 54391;
const DECOY_PORT = 54392;
const HOUR = 3_600_000;

/** The Warsaw UTC offset at `instant`, in milliseconds. */
function warsawOffset(instant: number): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Warsaw", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(instant).map((p) => [p.type, p.value]));
  const local = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  return local - Math.floor(instant / 1000) * 1000;
}

/** The same Warsaw wall-clock time `days` calendar days before `now`. Not `now − days × 24 h`: across a DST
 * change that lands an hour off, and between 23:00 and 24:00 on another calendar day (3 failures at 23:17 on
 * 2026-10-25). The backup check counts Warsaw calendar days. */
function warsawDaysBefore(now: number, days: number): Date {
  let then = now - days * 24 * HOUR;
  then += warsawOffset(now) - warsawOffset(then);
  return new Date(then);
}

interface Received {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

let sql: Sql;
let creds: LocalEdgeCredentials;
let origin: string;
let listener: Server;
let decoy: Server;
const received: Received[] = [];
const decoyReceived: Received[] = [];
const created = {
  users: [] as string[],
  connections: [] as string[],
  accounts: [] as string[],
  payloads: [] as string[],
  transactions: [] as string[],
  runs: [] as string[],
  backups: [] as string[],
  balances: [] as string[],
};
let countsBefore: Record<string, number>;
let startedAt: Date;
let A: string;
let B: string;

function serve(port: number, sink: Received[]): Promise<Server> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const path = req.url ?? "/";
      sink.push({ path, headers: req.headers, body: Buffer.concat(chunks) });
      const status = path.startsWith("/gone410/") ? 410 : path.startsWith("/gone404/") ? 404 : path.startsWith("/fail/") ? 500 : 201;
      res.writeHead(status).end();
    });
  });
  return new Promise((resolve) => server.listen(port, "0.0.0.0", () => resolve(server)));
}

async function publicCounts(): Promise<Record<string, number>> {
  const tables = await sql<{ t: string }[]>`select tablename as t from pg_tables where schemaname = 'public' order by 1`;
  const out: Record<string, number> = {};
  for (const { t } of tables) out[t] = Number((await sql.unsafe(`select count(*)::int as n from public."${t}"`))[0]!.n);
  return out;
}

async function call(body: string | null, headers?: Record<string, string>): Promise<Response> {
  return fetch(`${creds.functionsUrl}/notify-checks`, {
    method: "POST",
    headers: headers ?? {
      apikey: creds.publishableKey,
      Authorization: `Bearer ${creds.publishableKey}`,
      "X-Finhub-Sync-Trigger": creds.syncTriggerSecret,
      "Content-Type": "application/json",
    },
    body: body ?? undefined,
  });
}

const check = async (evening: boolean) => {
  const r = await call(JSON.stringify({ evening }));
  expect(r.status).toBe(200);
  return (await r.json()) as { outcome: string; tally?: Record<string, number> };
};

async function sent(): Promise<{ user_id: string; kind: string; occurrence_key: string }[]> {
  return sql`select user_id, kind, occurrence_key from public.notification_sent order by user_id, kind, occurrence_key` as never;
}

function payloadsAt(prefix: string): { title: string; body: string; path: string; kind?: string }[] {
  return received.filter((r) => r.path.startsWith(prefix)).map((r) => JSON.parse(decrypt(new Uint8Array(r.body)).toString("utf8")));
}

async function switchTo(on: boolean): Promise<void> {
  await sql`update private.notify_settings set enabled = ${on}`;
}

/** The previous Warsaw month and its last day, from today. */
function previousMonth(now: Date): { month: string; lastDay: string } {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit" })
    .format(now).split("-").map(Number) as [number, number];
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  const month = `${py}-${String(pm).padStart(2, "0")}`;
  return { month, lastDay: `${month}-${String(last).padStart(2, "0")}` };
}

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
  countsBefore = await publicCounts();
  startedAt = new Date();
  listener = await serve(LISTENER_PORT, received);
  decoy = await serve(DECOY_PORT, decoyReceived);

  await sql.begin(async (tx) => {
    A = await createUser(tx, "p4-member-a");
    B = await createUser(tx, "p4-member-b");
    created.users.push(A, B);
    for (const u of [A, B]) await provision(tx, u);
    // A: per-sync mode, (c) switched off. B: no row → AC8's defaults, then daily mode.
    await tx`insert into public.notification_settings (user_id,new_rows,broken,deadline,large_spend,month_ready,new_rows_mode,large_spend_threshold_minor)
      values (${A}, true, true, false, true, true, 'per_sync', 100000)`;
    await tx`insert into public.notification_settings (user_id,new_rows,broken,deadline,large_spend,month_ready,new_rows_mode,large_spend_threshold_minor)
      values (${B}, true, true, true, true, true, 'daily', 100000)`;
    const host = new URL(origin).hostname;
    const subs: [string, string][] = [
      [A, `${origin}/ok/a1`],
      [A, `${origin}/gone410/a2`],
      [A, `http://${host}:${DECOY_PORT}/decoy/a3`], // same host, another port: must be refused
      [B, `${origin}/ok/b1`],
      [B, `${origin}/gone404/b2`],
    ];
    for (const [user, endpoint] of subs) {
      await tx`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (${user}, ${endpoint}, ${receiverPublic}, ${authSecret})`;
      await tx`select pg_sleep(0.002)`; // distinct created_at, so the send order is the insertion order
    }
    // A stale bank (20 h) whose consent is 10 days away (level 14d); the schedule dead (20 h); the
    // newest backup 10 calendar days old.
    const conn = await insertConnection(tx);
    created.connections.push(conn);
    const now = Date.now();
    await tx`update public.bank_connections set institution_name = 'Lazur',
      last_successful_sync_at = ${new Date(now - 20 * HOUR)}, consent_valid_until = ${new Date(now + 10 * 24 * HOUR)} where id = ${conn}`;
    const [run] = await tx`insert into public.sync_runs (started_at, status) values (${new Date(now - 20 * HOUR)}, 'completed') returning id`;
    created.runs.push(run!.id);
    const [backup] = await tx`insert into public.backups (ran_at, file_name, encrypted_size_bytes, row_counts)
      values (${warsawDaysBefore(now, 10)}, 'wymyslony.age', 1, '{}'::jsonb) returning id`;
    created.backups.push(backup!.id);
    created.accounts.push(await insertAccount(tx, conn));
    created.payloads.push(await insertRawPayload(tx, conn));
  });
}, 60_000);

afterAll(async () => {
  listener?.close();
  decoy?.close();
  if (!sql) return;
  try {
    await sql.begin(async (tx) => {
      await tx`delete from public.notification_sent where user_id in ${tx(created.users)}`;
      await tx`delete from public.push_subscriptions where user_id in ${tx(created.users)}`;
      await tx`delete from public.notification_settings where user_id in ${tx(created.users)}`;
      if (created.balances.length) await tx`delete from public.manual_balances where id in ${tx(created.balances)}`;
      if (created.transactions.length) await tx`delete from public.transactions where id in ${tx(created.transactions)}`;
      if (created.payloads.length) await tx`delete from public.raw_payloads where id in ${tx(created.payloads)}`;
      if (created.accounts.length) await tx`delete from public.accounts where id in ${tx(created.accounts)}`;
      if (created.runs.length) await tx`delete from public.sync_runs where id in ${tx(created.runs)}`;
      if (created.backups.length) await tx`delete from public.backups where id in ${tx(created.backups)}`;
      if (created.connections.length) await tx`delete from public.bank_connections where id in ${tx(created.connections)}`;
      await tx`delete from public.activity_log where at >= ${startedAt}`;
      await tx`delete from public.household_members where user_id in ${tx(created.users)}`;
      await tx`delete from auth.users where id in ${tx(created.users)}`;
      await tx`update private.notify_settings set enabled = false`;
    });
    expect(await publicCounts()).toEqual(countsBefore);
  } finally {
    await sql.end({ timeout: 5 });
  }
}, 60_000);

describe("the function's gates", () => {
  it("no Authorization → the platform's 401; nothing reaches the listener", async () => {
    const r = await call('{"evening":false}', { "X-Finhub-Sync-Trigger": creds.syncTriggerSecret });
    expect(r.status).toBe(401);
  });
  it("no trigger header, or a wrong one → 403 Forbidden", async () => {
    const base = { apikey: creds.publishableKey, Authorization: `Bearer ${creds.publishableKey}` };
    const extras: Record<string, string>[] = [{}, { "X-Finhub-Sync-Trigger": "wrong" }, { "X-Finhub-Sync-Trigger": "" }];
    for (const extra of extras) {
      const r = await call('{"evening":false}', { ...base, ...extra });
      expect(r.status).toBe(403);
      expect(await r.text()).toBe("Forbidden");
    }
  });
  it("a malformed body after the gates → 400, never an evening run by accident", async () => {
    const r = await call('{"evening":"yes"}');
    expect(r.status).toBe(400);
  });
  it("nothing was sent or claimed by any refused call", async () => {
    expect(received).toEqual([]);
    expect(await sent()).toEqual([]);
  });
});

describe("AC21: switched off globally (the seeded state) → nothing sent", () => {
  it("both the daytime and the evening check answer 200 switched_off; nothing claimed or sent", async () => {
    expect(await check(false)).toEqual({ outcome: "switched_off" });
    expect(await check(true)).toEqual({ outcome: "switched_off" });
    expect(received).toEqual([]);
    expect(await sent()).toEqual([]);
  }, 30_000);
});

describe("switched on: (b), (c) once and only once, even from two concurrent checks", () => {
  it("two concurrent daytime checks: each member gets each occurrence once; 404/410 deleted; decoy never called", async () => {
    await switchTo(true);
    const [one, two] = await Promise.all([check(false), check(false)]);
    expect(one.outcome).toBe("delivered");
    expect(two.outcome).toBe("delivered");
    const rows = await sent();
    // A: stale bank, dead schedule, backup (deadline off — AC18). B: those three + (c).
    expect(rows.filter((r) => r.user_id === A).map((r) => r.kind)).toEqual(["broken", "broken", "broken"]);
    expect(rows.filter((r) => r.user_id === B).map((r) => r.kind)).toEqual(["broken", "broken", "broken", "deadline"]);
    expect(rows.find((r) => r.kind === "deadline")!.occurrence_key).toBe(`${created.connections[0]}:14d`);
    expect(new Set(rows.map((r) => `${r.user_id}|${r.kind}|${r.occurrence_key}`)).size).toBe(rows.length);

    // Every occurrence reached each live device exactly once.
    expect(received.filter((r) => r.path === "/ok/a1")).toHaveLength(3);
    expect(received.filter((r) => r.path === "/ok/b1")).toHaveLength(4);
    // A gone device was tried once, then deleted (AC6), and sent nothing more (AC5a).
    expect(received.filter((r) => r.path === "/gone410/a2")).toHaveLength(1);
    expect(received.filter((r) => r.path === "/gone404/b2")).toHaveLength(1);
    const left = await sql<{ endpoint: string }[]>`select endpoint from public.push_subscriptions where user_id in ${sql(created.users)} order by endpoint`;
    expect(left.map((r) => new URL(r.endpoint).pathname).sort()).toEqual(["/decoy/a3", "/ok/a1", "/ok/b1"]);
    // An endpoint on the listener's host but another port is not the allowed origin.
    expect(decoyReceived).toEqual([]);
    // 201 stamps last_success_at.
    const stamped = await sql`select 1 from public.push_subscriptions where endpoint like ${"%/ok/%"} and last_success_at is not null`;
    expect(stamped).toHaveLength(2);
  }, 60_000);

  it("the pushes are valid, decryptable, titled FinHub, carry their kind, TTL 24 h", () => {
    const b = payloadsAt("/ok/b1");
    expect(b.every((p) => p.title === "FinHub")).toBe(true);
    expect(b.map((p) => p.kind).sort()).toEqual(["broken", "broken", "broken", "deadline"]);
    const bodies = b.map((p) => p.body);
    expect(bodies).toContain("Lazur: dane nieaktualne od 20 godz.");
    expect(bodies).toContain("Synchronizacja nie działa od 20 godz.");
    expect(bodies).toContain("Kopia zapasowa: 10 dni bez kopii");
    expect(bodies.some((x) => /^Zgoda Lazur wygasa za 10 dni \(\d\d\.\d\d\)$/.test(x))).toBe(true);
    for (const r of received.filter((x) => x.path.startsWith("/ok/"))) {
      expect(r.headers["ttl"]).toBe("86400");
      expect(r.headers["content-encoding"]).toBe("aes128gcm");
      expect(String(r.headers["authorization"])).toMatch(/^vapid t=/);
    }
  });

  it("a third check of the same state sends nothing more", async () => {
    const before = received.length;
    const out = await check(false);
    expect(out.tally?.claimed).toBe(0);
    expect(received.length).toBe(before);
  }, 30_000);
});

describe("the evening check: (a) daily and (f)", () => {
  const now = new Date();
  const { month, lastDay } = previousMonth(now);
  const insertRow = async (resolvedDay: string, categoryId: string | null = null) => {
    const [row] = await sql`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status, amount_minor, currency, direction,
       description_raw, merchant_display, merchant_key, raw_payload_id, category_id)
      values (${created.accounts[0]!}, ${`p4-wpis-${crypto.randomUUID()}`}, ${resolvedDay}, ${resolvedDay}, ${resolvedDay}, 'BOOK', 4321, 'PLN', 'DBIT',
       'ZAKUP SKLEP WYMYSLONY', 'SKLEP WYMYSLONY', 'SKLEP WYMYSLONY', ${created.payloads[0]!}, ${categoryId}) returning id`;
    created.transactions.push(row!.id);
    return row!.id as string;
  };

  it("a daytime check never sends the digest, even with new rows", async () => {
    // #181 re-expression: AC17a now bounds the digest, so the row is dated today (Warsaw), not 2026-02-03.
    await insertRow(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date()));
    const before = received.length;
    await check(false);
    expect(received.length).toBe(before);
    expect((await sent()).some((r) => r.kind === "new_rows" || r.kind === "month_ready")).toBe(false);
  }, 30_000);

  it("evening: the daily (a) to the daily-mode member only, no merchant; (f) blocked by stale manual balances", async () => {
    const out = await check(true);
    expect(out.outcome).toBe("delivered");
    const rows = await sent();
    const daily = rows.filter((r) => r.kind === "new_rows");
    expect(daily.map((r) => r.user_id)).toEqual([B]);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
    expect(daily[0]!.occurrence_key).toBe(today);
    const p = payloadsAt("/ok/b1").filter((x) => x.kind === "new_rows");
    expect(p).toHaveLength(1);
    expect(p[0]!.body).toBe("Dziś 1 nowa transakcja · 1 bez kategorii");
    expect(p[0]!.body).not.toContain("SKLEP");
    expect(p[0]!.path).toBe("/"); // a new-rows push opens Home (owner 2026-11-19, #266)
    expect(payloadsAt("/ok/a1").some((x) => x.kind === "new_rows")).toBe(false);
    // The seeded manual items have no „Stan na” for the month: (f) is not sent.
    expect(rows.some((r) => r.kind === "month_ready")).toBe(false);
  }, 30_000);

  it("(f) blocked by one uncategorised row of the month alone (manual balances now up to date)", async () => {
    const [entered] = await sql`select user_id from public.household_members where user_id = ${A}`;
    const items = await sql<{ id: string }[]>`select id from public.manual_items where archived_at is null`;
    for (const item of items) {
      const [b] = await sql`insert into public.manual_balances (item_id, as_of, amount_minor, entered_by) values (${item.id}, ${lastDay}, 100, ${entered!.user_id}) returning id`;
      created.balances.push(b!.id);
    }
    await insertRow(`${month}-15`);
    await check(true);
    expect((await sent()).some((r) => r.kind === "month_ready")).toBe(false);
  }, 30_000);

  const bankDataReady = Date.now() > Date.parse(`${lastDay}T23:00:00Z`) + 2 * 24 * HOUR + 20 * HOUR + HOUR;
  it.skipIf(!bankDataReady)("every item ✓ → (f) once to each member with it on, for the previous month; the daily digest not twice", async () => {
    const septemberRow = created.transactions.at(-1)!;
    await sql`delete from public.transactions where id = ${septemberRow}`;
    created.transactions.pop();
    await check(true);
    const rows = await sent();
    const ready = rows.filter((r) => r.kind === "month_ready");
    expect(ready.map((r) => r.user_id).sort()).toEqual([A, B].sort());
    expect(ready.every((r) => r.occurrence_key === month)).toBe(true);
    expect(rows.filter((r) => r.kind === "new_rows")).toHaveLength(1);
    const f = payloadsAt("/ok/a1").filter((x) => x.kind === "month_ready");
    expect(f).toHaveLength(1);
    expect(f[0]!.path).toBe(`/miesiac?miesiac=${month}`);
    expect(f[0]!.body).toMatch(/^[A-ZŁŚŻŹ][a-ząćęłńóśźż]+ gotowy do zamknięcia$/);
    const before = received.length;
    await check(true);
    expect(received.length).toBe(before);
  }, 30_000);
});

describe("AC21 again, with a new occurrence waiting", () => {
  it("switch off → a new backup occurrence is neither claimed nor sent; switched on → sent once", async () => {
    await switchTo(false);
    const [backup] = await sql`insert into public.backups (ran_at, file_name, encrypted_size_bytes, row_counts)
      values (${warsawDaysBefore(Date.now(), 9)}, 'wymyslony-2.age', 1, '{}'::jsonb) returning id`;
    created.backups.push(backup!.id);
    const before = received.length;
    expect(await check(false)).toEqual({ outcome: "switched_off" });
    expect(received.length).toBe(before);
    expect((await sent()).some((r) => r.occurrence_key === backup!.id)).toBe(false);
    await switchTo(true);
    await check(false);
    expect((await sent()).filter((r) => r.occurrence_key === backup!.id)).toHaveLength(2);
    await switchTo(false);
  }, 30_000);
});

describe("200 after the gates whatever happens", () => {
  it("a subscription whose keys cannot be used does not break the check or the other device", async () => {
    await switchTo(true);
    // Well-formed for the column's check (87 base64url chars), but 0x04 then zeros: not a P-256 point.
    await sql`update public.push_subscriptions set p256dh = ${"B" + "A".repeat(86)} where endpoint like ${"%/ok/b1"}`;
    const [backup] = await sql`insert into public.backups (ran_at, file_name, encrypted_size_bytes, row_counts)
      values (${new Date(warsawDaysBefore(Date.now(), 9).getTime() + 60_000)}, 'wymyslony-3.age', 1, '{}'::jsonb) returning id`;
    created.backups.push(backup!.id);
    const before = received.filter((r) => r.path === "/ok/a1").length;
    const r = await call('{"evening":false}');
    expect(r.status).toBe(200);
    expect(received.filter((x) => x.path === "/ok/a1").length).toBe(before + 1);
    await switchTo(false);
  }, 30_000);
});
