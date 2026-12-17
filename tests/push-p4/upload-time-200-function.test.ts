/**
 * #200 (notify part) verifier, N2: the real `notify-checks` Edge Function passes each uploaded
 * account's latest upload time, so its „gotowy do zamknięcia” (f) ticks the same accounts as Miesiąc.
 *
 * From the brief: "an account whose newest booking is the 18th of last month but whose latest upload
 * was after that month ended counts as ✓ for (f); with the upload inside the month it does not; same
 * answer as `buildChecklist` gives for that data."
 *
 * Every other checklist item is made ✓ (a fresh active connection, every manual item with a „Stan na”
 * on the month's last day, no row in the month), so whether (f) is sent is the uploaded accounts'
 * answer alone. Each scenario replaces the uploads, removes this test's own (f) claim, and runs the
 * evening check again.
 *
 * The function commits: invented fixtures are committed and every one is deleted in afterAll, the
 * global switch is restored to OFF, and every public table's row count is asserted unchanged
 * (explicit cleanup, not a rollback). Dates are computed from today. Never a real push service: the
 * subscription points at a local listener (scripts/test-env's NOTIFY_EXTRA_PUSH_ORIGINS).
 */
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";

import { bankDataFreshnessThreshold } from "@shared/month/checklist.ts";
import { buildChecklist } from "@/lib/miesiac/view";
import { summariseUploads, type UploadRecord } from "@/lib/sosna/accounts";

import { connect, createUser, insertConnection, provision } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";
import { authSecret, decrypt, receiverPublic } from "../push-p1/decrypt.ts";

const LISTENER_PORT = 54391;
const HOUR = 3_600_000;
const LOW = "00000000-0000-4000-8000-0000000c0200";
const HIGH = "ffffffff-ffff-4fff-8fff-fffffffc0200";

function warsawOffset(instant: number): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Warsaw", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(instant).map((p) => [p.type, p.value]));
  const local = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  return local - Math.floor(instant / 1000) * 1000;
}

/** The instant of Warsaw wall-clock `day` (`YYYY-MM-DD`) at `hour`:00, in ms. */
function warsawAt(day: string, hour: number): number {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const naive = Date.UTC(y, m - 1, d, hour);
  return naive - warsawOffset(naive - warsawOffset(naive));
}

function previousMonth(now: Date): { month: string; lastDay: string; nextFirst: string } {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit" })
    .format(now).split("-").map(Number) as [number, number];
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  const month = `${py}-${String(pm).padStart(2, "0")}`;
  return { month, lastDay: `${month}-${String(last).padStart(2, "0")}`, nextFirst: `${y}-${String(m).padStart(2, "0")}-01` };
}

const now = new Date();
const { month, lastDay, nextFirst } = previousMonth(now);
const day = (n: number) => `${month}-${String(n).padStart(2, "0")}`;
const iso = (ms: number) => new Date(ms).toISOString();
/** Warsaw midnight that ends the month, and one microsecond before it. */
const monthEndsAt = warsawAt(nextFirst, 0);
const atMidnight = iso(monthEndsAt);
const microBefore = iso(monthEndsAt - 1).replace("Z", "999Z");
const insideMonth = iso(warsawAt(day(25), 12));
const afterMonth = iso(warsawAt(`${nextFirst.slice(0, 8)}05`, 12));
/** (f) needs fresh bank data for the month; the first days of a month cannot run this. */
const bankDataReady = now.getTime() - HOUR > bankDataFreshnessThreshold(month).getTime();

let sql: Sql;
let creds: LocalEdgeCredentials;
let listener: Server;
const received: Buffer[] = [];
let countsBefore: Record<string, number>;
let A: string;
let connection: string;
const balances: string[] = [];

async function publicCounts(): Promise<Record<string, number>> {
  const tables = await sql<{ t: string }[]>`select tablename as t from pg_tables where schemaname = 'public' order by 1`;
  const out: Record<string, number> = {};
  for (const { t } of tables) out[t] = Number((await sql.unsafe(`select count(*)::int as n from public."${t}"`))[0]!.n);
  return out;
}

beforeAll(async () => {
  sql = await connect();
  creds = readLocalEdgeCredentials();
  const env = execFileSync("docker", ["exec", "supabase_edge_runtime_FinHubClaude", "env"], { encoding: "utf8" });
  const line = env.split("\n").find((l) => l.startsWith("NOTIFY_EXTRA_PUSH_ORIGINS="));
  if (!line) throw new Error("no NOTIFY_EXTRA_PUSH_ORIGINS in the local edge runtime: run npm test once");
  const origin = line.slice("NOTIFY_EXTRA_PUSH_ORIGINS=".length).trim();
  expect(origin).toMatch(new RegExp(`^http://[a-z.]+:${LISTENER_PORT}$`));

  // Preconditions of an empty local stack, so the checklist's other items are this test's alone.
  const [sw] = await sql<{ enabled: boolean }[]>`select enabled from private.notify_settings`;
  expect(sw!.enabled, "the global switch must start OFF").toBe(false);
  expect((await sql`select 1 from public.notification_sent limit 1`)).toHaveLength(0);
  expect((await sql`select 1 from public.account_uploads limit 1`)).toHaveLength(0);
  expect((await sql`select 1 from public.bank_connections limit 1`)).toHaveLength(0);
  expect((await sql`select 1 from public.transactions limit 1`)).toHaveLength(0);
  expect((await sql`select 1 from public.closed_months limit 1`)).toHaveLength(0);

  countsBefore = await publicCounts();
  listener = await new Promise<Server>((resolve) => {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        if ((req.url ?? "").startsWith("/ok/u200")) received.push(Buffer.concat(chunks));
        res.writeHead(201).end();
      });
    });
    server.listen(LISTENER_PORT, "0.0.0.0", () => resolve(server));
  });

  await sql.begin(async (tx) => {
    A = await createUser(tx, "n2-200");
    await provision(tx, A);
    await tx`insert into public.notification_settings (user_id,new_rows,broken,deadline,large_spend,month_ready,new_rows_mode,large_spend_threshold_minor)
      values (${A}, false, false, false, false, true, 'per_sync', 100000)`;
    await tx`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (${A}, ${`${origin}/ok/u200`}, ${receiverPublic}, ${authSecret})`;
    connection = await insertConnection(tx);
    await tx`update public.bank_connections set last_successful_sync_at = ${new Date(now.getTime() - HOUR)} where id = ${connection}`;
    for (const item of await tx<{ id: string }[]>`select id from public.manual_items where archived_at is null`) {
      const [b] = await tx`insert into public.manual_balances (item_id, as_of, amount_minor, entered_by) values (${item.id}, ${lastDay}, 100, ${A}) returning id`;
      balances.push(b!.id as string);
    }
    // Names in the opposite order to ids, so a mix-up of name order and id order shows.
    await tx`insert into public.accounts (id, name, currency, kind, own_number, display_name)
      values (${LOW}, 'Zeta 200', 'PLN', 'savings', 'PL00200200200200200200200201', 'Zeta 200')`;
    await tx`insert into public.accounts (id, name, currency, kind, own_number, display_name)
      values (${HIGH}, 'Alfa 200', 'PLN', 'savings', 'PL00200200200200200200200202', 'Alfa 200')`;
  });
  await sql`update private.notify_settings set enabled = true`;
}, 60_000);

afterAll(async () => {
  listener?.close();
  if (!sql) return;
  try {
    await sql.begin(async (tx) => {
      await tx`update private.notify_settings set enabled = false`;
      await tx`delete from public.notification_sent where user_id = ${A}`;
      await tx`delete from public.push_subscriptions where user_id = ${A}`;
      await tx`delete from public.notification_settings where user_id = ${A}`;
      if (balances.length) await tx`delete from public.manual_balances where id in ${tx(balances)}`;
      await tx`delete from public.account_uploads where account_id in (${LOW}, ${HIGH})`;
      await tx`delete from public.accounts where id in (${LOW}, ${HIGH})`;
      if (connection) await tx`delete from public.bank_connections where id = ${connection}`;
      // By the ids this file created, not by time: `at` is the database's clock and `startedAt` was the
      // host's, so a database clock a few ms behind (or ahead, for the delete rows) left the three
      // `manual_balance` insert rows behind. Their delete rows come from the delete a few lines up.
      if (balances.length) await tx`delete from public.activity_log
        where entity = 'manual_balance' and entity_id in ${tx(balances)}`;
      await tx`delete from public.household_members where user_id = ${A}`;
      await tx`delete from auth.users where id = ${A}`;
    });
    expect(await publicCounts()).toEqual(countsBefore);
  } finally {
    await sql.end({ timeout: 5 });
  }
}, 60_000);

type Upload = { account: string; newest: string; at: string };

/** Replaces the uploads, forgets this test's (f) claim, runs the evening check; returns whether (f)
 * was sent, and what Miesiąc's `buildChecklist` says of the uploaded accounts for the same rows. */
async function scenario(uploads: Upload[]): Promise<{ sent: boolean; miesiac: boolean; pushes: number }> {
  await sql.begin(async (tx) => {
    await tx`delete from public.account_uploads where account_id in (${LOW}, ${HIGH})`;
    for (const u of uploads) {
      await tx`insert into public.account_uploads (account_id, uploaded_by, uploaded_at, rows_added, rows_present, newest_booking_date, oldest_resolved_date, balance_minor, balance_as_of, file_name, file)
        values (${u.account}, ${A}, (${u.at}::text)::timestamptz, 1, 1, ${u.newest}, ${day(1)}, 31337, ${u.newest}, 'wymyslony-n2.csv', '\\x00'::bytea)`;
    }
    await tx`delete from public.notification_sent where user_id = ${A} and kind = 'month_ready'`;
  });
  const before = received.length;
  const r = await fetch(`${creds.functionsUrl}/notify-checks`, {
    method: "POST",
    headers: {
      apikey: creds.publishableKey,
      Authorization: `Bearer ${creds.publishableKey}`,
      "X-Finhub-Sync-Trigger": creds.syncTriggerSecret,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ evening: true }),
  });
  expect(r.status).toBe(200);
  await r.text();
  const claims = await sql`select occurrence_key from public.notification_sent where user_id = ${A} and kind = 'month_ready'`;
  const pushes = received.slice(before).map((b) => JSON.parse(decrypt(new Uint8Array(b)).toString("utf8")) as { kind?: string })
    .filter((p) => p.kind === "month_ready").length;

  // As Miesiąc reads them (src/lib/sosna/accounts.ts: summariseUploads over account_uploads rows).
  const rows = await sql<(UploadRecord & { name: string })[]>`
    select u.account_id, u.uploaded_by,
      to_char(u.uploaded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"+00:00"') as uploaded_at,
      u.newest_booking_date::text as newest_booking_date, u.balance_minor::int as balance_minor,
      u.balance_as_of::text as balance_as_of, a.display_name as name
    from public.account_uploads u join public.accounts a on a.id = u.account_id
    where u.account_id in (${LOW}, ${HIGH})`;
  const views = [LOW, HIGH].map((id) => {
    const mine = rows.filter((x) => x.account_id === id);
    return mine.length ? summariseUploads(id, mine[0]!.name, mine) : null;
  }).filter((v) => v !== null);
  const items = buildChecklist({
    connections: [], uncategorisedCount: 0, pendingHoldCount: 0, manualItems: [],
    uploadedAccounts: views, gapCount: 0, month, now,
  }).filter((i) => i.key === "upload-data");
  expect(items).toHaveLength(views.length);
  if (claims.length) expect(claims.map((c) => c.occurrence_key)).toEqual([month]);
  return { sent: claims.length === 1, miesiac: items.every((i) => i.complete), pushes };
}

describe.skipIf(!bankDataReady)("N2: (f) „Miesiąc gotowy” ticks an uploaded account by its latest upload time, as Miesiąc does", () => {
  it("newest booking the 18th, latest upload inside the month → not ✓: (f) not sent; Miesiąc agrees", async () => {
    const out = await scenario([{ account: LOW, newest: day(18), at: insideMonth }]);
    expect(out).toEqual({ sent: false, miesiac: false, pushes: 0 });
  }, 30_000);

  it("newest booking the 18th, latest upload after the month ended → ✓: (f) sent once; Miesiąc agrees", async () => {
    // Two uploads; the later one is the file reaching less far: the latest upload is the account's, not the newest file's.
    const out = await scenario([
      { account: LOW, newest: day(18), at: insideMonth },
      { account: LOW, newest: day(10), at: afterMonth },
    ]);
    expect(out).toEqual({ sent: true, miesiac: true, pushes: 1 });
    // The mirror image: the later upload is the file reaching further (the last row by booking date).
    expect(await scenario([
      { account: LOW, newest: day(10), at: insideMonth },
      { account: LOW, newest: day(18), at: afterMonth },
    ])).toEqual({ sent: true, miesiac: true, pushes: 1 });
  }, 60_000);

  it("Warsaw day boundary: one microsecond before Warsaw midnight → not ✓; Warsaw midnight → ✓ (both agree with Miesiąc)", async () => {
    expect(await scenario([{ account: LOW, newest: day(18), at: microBefore }])).toEqual({ sent: false, miesiac: false, pushes: 0 });
    expect(await scenario([{ account: LOW, newest: day(18), at: atMidnight }])).toEqual({ sent: true, miesiac: true, pushes: 1 });
  }, 60_000);

  it("two accounts: each is judged by its own latest upload (either one uncovered blocks (f))", async () => {
    // Low id covered by upload time, high id not.
    expect(await scenario([
      { account: LOW, newest: day(18), at: afterMonth },
      { account: HIGH, newest: day(18), at: insideMonth },
    ])).toEqual({ sent: false, miesiac: false, pushes: 0 });
    // The mirror image.
    expect(await scenario([
      { account: LOW, newest: day(18), at: insideMonth },
      { account: HIGH, newest: day(18), at: afterMonth },
    ])).toEqual({ sent: false, miesiac: false, pushes: 0 });
    // Both covered: one by upload time, one by „dane do” reaching the last day with an in-month upload.
    expect(await scenario([
      { account: LOW, newest: day(18), at: afterMonth },
      { account: HIGH, newest: lastDay, at: insideMonth },
    ])).toEqual({ sent: true, miesiac: true, pushes: 1 });
  }, 90_000);

  it("uploads tied to the microsecond after the month: ✓, as Miesiąc", async () => {
    expect(await scenario([
      { account: HIGH, newest: day(18), at: atMidnight.replace("Z", "") + "001Z" },
      { account: HIGH, newest: day(12), at: atMidnight.replace("Z", "") + "001Z" },
    ])).toEqual({ sent: true, miesiac: true, pushes: 1 });
  }, 30_000);
});
