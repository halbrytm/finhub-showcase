/**
 * #181 G2 (N2) verifier, end to end: the real `notify-checks` Edge Function on the local stack picks
 * yesterday's evening run from `sync_runs` and reads `transaction_date_resolved`, so the digest a
 * daily-mode member receives obeys the decided criterion (/cto 2026-10-30):
 *
 *   lower bound = `finished_at` of the latest `sync_runs` row that started yesterday (Warsaw) at or
 *   after 20:00; none, or unfinished → 20:00 yesterday. Upper bound `now`. Rows resolved more than
 *   7 days before the run are not counted. A new bank's first sync must not produce „734 nowych”.
 *
 * Each scenario is built so that a plausible wrong reading gives a different count than the
 * criterion (noted per case). Times are computed from today's Warsaw date, never hard-coded.
 *
 * The function commits, so this file commits invented fixtures and deletes every one of them
 * (between scenarios and in afterAll), restores the global switch to OFF, and asserts every public
 * table's row count is what it was before — explicit cleanup, not a rollback. Needs
 * `npm run db:restart` after a change under supabase/functions (the edge runtime is not reloaded by
 * db:reset). Sends only to a local listener (the origin scripts/test-env wrote into
 * NOTIFY_EXTRA_PUSH_ORIGINS).
 */
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";

import { connect, createUser, insertAccount, insertConnection, insertRawPayload, provision } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";
import { authSecret, decrypt, receiverPublic } from "../push-p1/decrypt.ts";

const LISTENER_PORT = 54391;
const DAY_MS = 86_400_000;

/** Warsaw's UTC offset at `instant`, in ms. */
function warsawOffset(instant: number): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Warsaw", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(instant).map((p) => [p.type, p.value]));
  const local = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  return local - Math.floor(instant / 1000) * 1000;
}

/** A Warsaw wall-clock moment as a timestamptz string with microseconds. `time` is HH:MM:SS. */
function warsaw(day: string, time: string, micros = 0): string {
  const guess = Date.parse(`${day}T${time}Z`);
  let utc = guess - warsawOffset(guess);
  utc = guess - warsawOffset(utc);
  return `${new Date(utc).toISOString().slice(0, 19)}.${String(micros).padStart(6, "0")}+00:00`;
}

const warsawDay = (instant: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(instant);
/** The Warsaw calendar day `days` before `day`. */
const dayBefore = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10);

let sql: Sql;
let creds: LocalEdgeCredentials;
let origin: string;
let listener: Server;
const received: Buffer[] = [];
const created = { users: [] as string[], connections: [] as string[], accounts: [] as string[], payloads: [] as string[] };
let countsBefore: Record<string, number>;
let startedAt: Date;
let member: string;
let today: string;
let yesterday: string;

async function publicCounts(): Promise<Record<string, number>> {
  const tables = await sql<{ t: string }[]>`select tablename as t from pg_tables where schemaname = 'public' order by 1`;
  const out: Record<string, number> = {};
  for (const { t } of tables) out[t] = Number((await sql.unsafe(`select count(*)::int as n from public."${t}"`))[0]!.n);
  return out;
}

async function clearScenario(): Promise<void> {
  await sql`delete from public.transactions where account_id = ${created.accounts[0]!}`;
  await sql`delete from public.sync_runs where connection_outcomes = ${sql.json([{ invented: "pin-guard-digest-181" }])}`;
  await sql`delete from public.notification_sent where user_id = ${member}`;
}

async function run(started: string, finished: string | null): Promise<void> {
  await sql`insert into public.sync_runs (started_at, finished_at, status, connection_outcomes)
    values (${started}, ${finished}, ${finished === null ? "running" : "completed"}, ${sql.json([{ invented: "pin-guard-digest-181" }])})`;
}

async function bankRow(insertedAt: string, resolvedDay = today): Promise<void> {
  await sql`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status, amount_minor, currency, direction,
     description_raw, merchant_display, merchant_key, raw_payload_id, category_id, inserted_at)
    values (${created.accounts[0]!}, ${`p181-${crypto.randomUUID()}`}, ${resolvedDay}, ${resolvedDay}, ${resolvedDay}, 'BOOK', 1234, 'PLN', 'DBIT',
     'ZAKUP WYMYSLONY', 'SKLEP WYMYSLONY', 'SKLEP WYMYSLONY', ${created.payloads[0]!}, null, ${insertedAt})`;
}

/** Runs the real evening check and returns N of the daily digest the member got (0: none sent). */
async function digestCount(): Promise<number> {
  const before = received.length;
  const r = await fetch(`${creds.functionsUrl}/notify-checks`, {
    method: "POST",
    headers: {
      apikey: creds.publishableKey, Authorization: `Bearer ${creds.publishableKey}`,
      "X-Finhub-Sync-Trigger": creds.syncTriggerSecret, "Content-Type": "application/json",
    },
    body: JSON.stringify({ evening: true }),
  });
  expect(r.status).toBe(200);
  const out = (await r.json()) as { outcome: string; tally?: Record<string, number> };
  expect(out.outcome).toBe("delivered");
  const bodies = received.slice(before)
    .map((b) => JSON.parse(decrypt(new Uint8Array(b)).toString("utf8")) as { kind?: string; body: string })
    .filter((p) => p.kind === "new_rows")
    .map((p) => p.body);
  if (bodies.length === 0) return 0;
  expect(bodies).toHaveLength(1);
  const match = /^Dziś (\d+) /.exec(bodies[0]!);
  expect(match, bodies[0]).not.toBeNull();
  return Number(match![1]);
}

beforeAll(async () => {
  sql = await connect();
  creds = readLocalEdgeCredentials();
  const env = execFileSync("docker", ["exec", "supabase_edge_runtime_FinHubClaude", "env"], { encoding: "utf8" });
  const line = env.split("\n").find((l) => l.startsWith("NOTIFY_EXTRA_PUSH_ORIGINS="));
  if (!line) throw new Error("the local edge runtime has no NOTIFY_EXTRA_PUSH_ORIGINS: run npm test once so scripts/test-env writes it");
  origin = line.slice("NOTIFY_EXTRA_PUSH_ORIGINS=".length).trim();
  const [switchRow] = await sql<{ enabled: boolean }[]>`select enabled from private.notify_settings`;
  expect(switchRow!.enabled, "the global switch must start OFF (the seeded state)").toBe(false);
  expect((await sql`select count(*)::int as n from public.transactions`)[0]!.n, "the local stack must be empty").toBe(0);
  expect((await sql`select count(*)::int as n from public.sync_runs`)[0]!.n, "no sync_runs before this file").toBe(0);
  countsBefore = await publicCounts();
  startedAt = new Date();
  today = warsawDay(Date.now());
  yesterday = dayBefore(today, 1);
  listener = await new Promise<Server>((resolve) => {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => { received.push(Buffer.concat(chunks)); res.writeHead(201).end(); });
    });
    server.listen(LISTENER_PORT, "0.0.0.0", () => resolve(server));
  });
  await sql.begin(async (tx) => {
    member = await createUser(tx, "p181-daily-member");
    created.users.push(member);
    await provision(tx, member);
    // (a) only, in daily mode: no other kind can add a push.
    await tx`insert into public.notification_settings (user_id,new_rows,broken,deadline,large_spend,month_ready,new_rows_mode,large_spend_threshold_minor)
      values (${member}, true, false, false, false, false, 'daily', 100000)`;
    await tx`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (${member}, ${`${origin}/ok/p181`}, ${receiverPublic}, ${authSecret})`;
    const conn = await insertConnection(tx);
    created.connections.push(conn);
    created.accounts.push(await insertAccount(tx, conn));
    created.payloads.push(await insertRawPayload(tx, conn));
  });
  await sql`update private.notify_settings set enabled = true`;
}, 60_000);

afterAll(async () => {
  // Free port 54391 for the next file (iskra-1/push.test.ts binds it): drop keep-alive sockets, await the close.
  if (listener) {
    listener.closeAllConnections();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  }
  if (!sql) return;
  try {
    await clearScenario();
    await sql.begin(async (tx) => {
      await tx`delete from public.push_subscriptions where user_id in ${tx(created.users)}`;
      await tx`delete from public.notification_settings where user_id in ${tx(created.users)}`;
      await tx`delete from public.raw_payloads where id in ${tx(created.payloads)}`;
      await tx`delete from public.accounts where id in ${tx(created.accounts)}`;
      await tx`delete from public.bank_connections where id in ${tx(created.connections)}`;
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

describe("#181 G2 through the real notify-checks: which evening run sets the bound", () => {
  it("finished evening run: rows before its finish are out (to the µs), at/after are in; AC17a's 30 vs 7 days", async () => {
    await clearScenario();
    await run(warsaw(yesterday, "20:00:00"), warsaw(yesterday, "20:03:10", 500_000));
    await bankRow(warsaw(yesterday, "20:02:00"));                    // out: before the finish
    await bankRow(warsaw(yesterday, "20:03:10", 499_999));           // out: 1 µs before the finish
    await bankRow(warsaw(yesterday, "20:03:10", 500_000));           // in: at the finish
    await bankRow(warsaw(yesterday, "20:04:00"));                    // in
    await bankRow(new Date(Date.now() - 60_000).toISOString());     // in: a minute ago
    await bankRow(warsaw(yesterday, "20:04:00"), dayBefore(today, 30)); // out: resolved 30 days ago
    await bankRow(warsaw(yesterday, "20:04:00"), dayBefore(today, 7));  // in: resolved 7 days ago
    await bankRow(warsaw(yesterday, "20:04:00"), dayBefore(today, 8));  // out: resolved 8 days ago
    expect(await digestCount()).toBe(4);
  }, 30_000);

  it("no evening run → 20:00: a run started 19:59:59.999 and one started today are not evening runs", async () => {
    await clearScenario();
    // Wrong pick of the 19:59 run (finish 20:30) → 1; of today's run (finish today 00:10) → 0.
    await run(warsaw(yesterday, "19:59:59", 999_000), warsaw(yesterday, "20:30:00"));
    await run(warsaw(today, "00:00:00"), warsaw(today, "00:10:00"));
    await bankRow(warsaw(yesterday, "19:59:59", 999_999)); // out
    await bankRow(warsaw(yesterday, "20:00:00"));          // in: the 20:00 bound is inclusive
    await bankRow(warsaw(yesterday, "20:15:00"));          // in
    expect(await digestCount()).toBe(2);
  }, 30_000);

  it("the latest evening start never finished → 20:00, even though an earlier evening run finished", async () => {
    await clearScenario();
    // Wrong (skip the unfinished run, use the earlier finish 20:05) → 1.
    await run(warsaw(yesterday, "20:00:00"), warsaw(yesterday, "20:05:00"));
    await run(warsaw(yesterday, "21:00:00"), null);
    await bankRow(warsaw(yesterday, "20:02:00")); // in under 20:00
    await bankRow(warsaw(yesterday, "20:06:00")); // in
    expect(await digestCount()).toBe(2);
  }, 30_000);

  it("two finished evening runs → the latest START's finish, not the latest finish", async () => {
    await clearScenario();
    // R1 starts first and finishes last; R2 starts later and finishes first. Wrong (latest finish 22:30) → 1;
    // wrong (first run's finish) → same 22:30 → 1; wrong (20:00) → 3.
    await run(warsaw(yesterday, "20:00:00"), warsaw(yesterday, "22:30:00"));
    await run(warsaw(yesterday, "21:00:00"), warsaw(yesterday, "21:01:00"));
    await bankRow(warsaw(yesterday, "21:00:30")); // out
    await bankRow(warsaw(yesterday, "21:02:00")); // in
    await bankRow(warsaw(yesterday, "22:00:00")); // in
    expect(await digestCount()).toBe(2);
  }, 30_000);

  it("a run started 23:59:59 yesterday is still yesterday's evening run; its finish after midnight is the bound", async () => {
    await clearScenario();
    await run(warsaw(yesterday, "23:59:59"), warsaw(today, "00:00:30"));
    await bankRow(warsaw(yesterday, "20:30:00")); // out
    await bankRow(warsaw(today, "00:00:10"));      // out
    await bankRow(new Date(Date.now() - 60_000).toISOString()); // in
    expect(await digestCount()).toBe(1);
  }, 30_000);

  it("a new bank's first sync: 1100 old rows and 2 recent → „Dziś 2 …” (and the read pages past 1000)", async () => {
    await clearScenario();
    await run(warsaw(yesterday, "20:00:00"), warsaw(yesterday, "20:03:00"));
    const insertedOld = new Date(Date.now() - 120_000).toISOString();
    // The old rows are inserted first, the recent two last: a reader that stops at PostgREST's 1000
    // rows (ordered by inserted_at) would miss them and send nothing.
    await sql`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status, amount_minor, currency, direction,
       description_raw, merchant_display, merchant_key, raw_payload_id, category_id, inserted_at)
      select ${created.accounts[0]!}, 'p181-old-' || g, d, d, d, 'BOOK', 1234, 'PLN', 'DBIT',
             'ZAKUP WYMYSLONY', 'SKLEP WYMYSLONY', 'SKLEP WYMYSLONY', ${created.payloads[0]!}, null, ${insertedOld}::timestamptz
        from generate_series(1, 1100) as g, lateral (select (${dayBefore(today, 9)}::date - (g % 700))::date as d) as x`;
    const recent = new Date(Date.now() - 60_000).toISOString();
    await bankRow(recent, today);
    await bankRow(recent, dayBefore(today, 3));
    expect(await digestCount()).toBe(2);
  }, 60_000);
});
