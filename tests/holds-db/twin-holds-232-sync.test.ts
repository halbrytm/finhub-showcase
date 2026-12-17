/**
 * #232 verifier, T5 against the real local sync (edge runtime + Postgres) and an invented in-process bank that
 * returns nothing, so the run's pairing step works only on the rows seeded here.
 *
 * T5 (`.ai/work/43-twin-holds-232.md`): "`readHoldPools` reads `merchant_key` for both pools and passes it as
 * `merchantKey` on `HoldCandidate` and `BookedCandidate`." Brief: an end-to-end run of the pairing step over two
 * invented twin holds and two twin bookings pairs both, and `pair_hold` carries the category and comment of each hold
 * to its booked row. Pairing order is T1's: holds by date then id, booked rows by date then id.
 *
 * Database: every row is committed and removed in `finally` (transactions, raw payloads, accesses, accounts,
 * connection, categories, this run's sync_runs); `private.carry_settings.carry` is restored to its prior value.
 */
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { connect } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";

let sql: Sql;
let server: Server;
let credentials: LocalEdgeCredentials;
const port = 54390;

function day(ago: number): string {
  const date = new Date();
  date.setUTCHours(12, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() - ago);
  return date.toISOString().slice(0, 10);
}

beforeAll(async () => {
  sql = await connect();
  credentials = readLocalEdgeCredentials();
  server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if ((request.url ?? "").includes("/balances")) response.end(JSON.stringify({ balances: [] }));
    else response.end(JSON.stringify({ transactions: [] }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", resolve);
  });
}, 30_000);
afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (sql) await sql.end({ timeout: 5 });
});

interface Seeded {
  connection: string;
  holds: { id: string; category: string; comment: string }[];
  booked: string[];
}

interface Scenario {
  holdKeys: (string | null)[];
  bookedKeys: (string | null)[];
  /** Hold index → set to `expired` (by service_role, the trigger's only allowed path) before the run. */
  expire?: number[];
}

async function seed(s: Scenario, cleanup: { connections: string[]; categories: string[] }): Promise<Seeded> {
  const uid = `invented-twin-${crypto.randomUUID()}`;
  const [conn] = await sql<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status)
    values ('Lazur', ${`invented-session-${crypto.randomUUID()}`}, '2035-01-01T00:00:00Z', 'active') returning id`;
  cleanup.connections.push(conn!.id);
  const [account] = await sql<{ id: string }[]>`insert into public.accounts (connection_id, eb_account_uid, name, currency)
    values (${conn!.id}, ${uid}, 'Invented twin account', 'PLN') returning id`;
  const [payload] = await sql<{ id: string }[]>`insert into public.raw_payloads
    (connection_id, endpoint, page_index, payload, http_status)
    values (${conn!.id}, ${`/accounts/${uid}/transactions`}, 0, ${sql.json({ transactions: [] })}, 200) returning id`;
  const holdDate = day(1);
  const bookedDate = day(0);
  const holds: Seeded["holds"] = [];
  for (const [i, key] of s.holdKeys.entries()) {
    const [cat] = await sql<{ id: string }[]>`insert into public.categories (name)
      values (${`Invented twin category ${i} ${crypto.randomUUID()}`}) returning id`;
    cleanup.categories.push(cat!.id);
    const [row] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, transaction_date, transaction_date_resolved, status, amount_minor, currency,
       direction, raw_payload_id, category_id, category_source, merchant_key)
      values (${account!.id}, ${`invented-hold-${crypto.randomUUID()}`}, ${holdDate}, ${holdDate}, 'HOLD', 2468,
        'PLN', 'DBIT', ${payload!.id}, ${cat!.id}, 'manual', ${key}) returning id`;
    const comment = `Invented twin note ${i}`;
    await sql`insert into public.transaction_comments (transaction_id, body, updated_by)
      values (${row!.id}, ${comment}, ${crypto.randomUUID()})`;
    holds.push({ id: row!.id, category: cat!.id, comment });
  }
  for (const i of s.expire ?? []) {
    await sql.begin(async tx => {
      await tx`set local role service_role`;
      await tx`update public.transactions set hold_state = 'expired' where id = ${holds[i]!.id}`;
    });
  }
  const booked: string[] = [];
  for (const key of s.bookedKeys) {
    const [row] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status, amount_minor,
       currency, direction, raw_payload_id, merchant_key)
      values (${account!.id}, ${`invented-book-${crypto.randomUUID()}`}, ${bookedDate}, ${bookedDate}, ${bookedDate},
        'BOOK', 2468, 'PLN', 'DBIT', ${payload!.id}, ${key}) returning id`;
    booked.push(row!.id);
  }
  return { connection: conn!.id, holds, booked };
}

async function runSync(connection: string): Promise<{ status?: string; connection_outcomes?: unknown }> {
  const response = await fetch(`${credentials.functionsUrl}/sync`, {
    method: "POST",
    headers: { apikey: credentials.publishableKey, "x-finhub-sync-trigger": credentials.syncTriggerSecret,
      "content-type": "application/json" },
    body: JSON.stringify({ connection_id: connection }),
  });
  expect(response.status).toBe(200);
  return await response.json() as { status?: string };
}

async function withCleanup(body: (cleanup: { connections: string[]; categories: string[] }) => Promise<void>) {
  const cleanup = { connections: [] as string[], categories: [] as string[] };
  const priorRunIds = (await sql<{ id: string }[]>`select id from public.sync_runs`).map(row => row.id);
  const [prior] = await sql<{ carry: boolean }[]>`select carry from private.carry_settings`;
  try {
    await sql`update private.carry_settings set carry = true`;
    await body(cleanup);
  } finally {
    for (const connection of cleanup.connections) {
      await sql`delete from public.transactions where account_id in (select id from public.accounts where connection_id = ${connection})`;
      await sql`delete from public.raw_payloads where connection_id = ${connection}`;
      await sql`delete from public.connection_accesses where connection_id = ${connection}`;
      await sql`delete from public.accounts where connection_id = ${connection}`;
      await sql`delete from public.bank_connections where id = ${connection}`;
    }
    await sql`delete from public.sync_runs where id <> all(${priorRunIds}::uuid[])`;
    await sql`update private.carry_settings set carry = ${prior!.carry}`;
    for (const category of cleanup.categories) await sql`delete from public.categories where id = ${category}`;
  }
}

async function holdStates(ids: string[]) {
  return sql<{ id: string; hold_state: string; paired_with: string | null }[]>`
    select id, hold_state, paired_with from public.transactions where id = any(${ids}::uuid[]) order by id`;
}

async function bookedCarries(ids: string[]) {
  return sql<{ id: string; category_id: string | null; body: string | null }[]>`
    select t.id, t.category_id, c.body from public.transactions as t
      left join public.transaction_comments as c on c.transaction_id = t.id
     where t.id = any(${ids}::uuid[]) order by t.id`;
}

describe("#232 T5 — the real sync pairs twin holds with twin bookings", () => {
  it("two same-day, same-key, same-amount holds and bookings: both pair (by id), category and comment carried", async () => {
    await withCleanup(async cleanup => {
      const s = await seed({ holdKeys: ["invented-twin-shop", "invented-twin-shop"],
        bookedKeys: ["invented-twin-shop", "invented-twin-shop"] }, cleanup);
      const result = await runSync(s.connection);
      expect(result.status).toBe("completed");

      // T1 order: same day on each side → by id.
      const holds = [...s.holds].sort((a, b) => (a.id < b.id ? -1 : 1));
      const booked = [...s.booked].sort();
      expect(await holdStates(holds.map(h => h.id))).toEqual([
        { id: holds[0]!.id, hold_state: "paired", paired_with: booked[0] },
        { id: holds[1]!.id, hold_state: "paired", paired_with: booked[1] },
      ]);
      expect(await bookedCarries(booked)).toEqual([
        { id: booked[0], category_id: holds[0]!.category, body: holds[0]!.comment },
        { id: booked[1], category_id: holds[1]!.category, body: holds[1]!.comment },
      ]);
    });
  }, 60_000);

  it("an expired hold (within its window) alongside a pending twin: both pair", async () => {
    await withCleanup(async cleanup => {
      const s = await seed({ holdKeys: ["invented-twin-shop", "invented-twin-shop"],
        bookedKeys: ["invented-twin-shop", "invented-twin-shop"], expire: [0] }, cleanup);
      const [expired] = await holdStates([s.holds[0]!.id]);
      expect(expired!.hold_state).toBe("expired");
      expect((await runSync(s.connection)).status).toBe("completed");
      const holds = [...s.holds].sort((a, b) => (a.id < b.id ? -1 : 1));
      const booked = [...s.booked].sort();
      expect(await holdStates(holds.map(h => h.id))).toEqual([
        { id: holds[0]!.id, hold_state: "paired", paired_with: booked[0] },
        { id: holds[1]!.id, hold_state: "paired", paired_with: booked[1] },
      ]);
    });
  }, 60_000);

  it("control: the same twins with one booked row's merchant_key null pair nothing (T2), and carry nothing", async () => {
    await withCleanup(async cleanup => {
      const s = await seed({ holdKeys: ["invented-twin-shop", "invented-twin-shop"],
        bookedKeys: ["invented-twin-shop", null] }, cleanup);
      expect((await runSync(s.connection)).status).toBe("completed");
      for (const row of await holdStates(s.holds.map(h => h.id))) expect(row.paired_with).toBeNull();
      for (const row of await bookedCarries(s.booked)) expect(row).toMatchObject({ category_id: null, body: null });
    });
  }, 60_000);
});
