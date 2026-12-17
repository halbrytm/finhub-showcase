/** #126: committed sessions restored by snapshotPublic; no live bank or real fixtures. */
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { Sql } from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { become, attempt } from "../rls/support.ts";
import { snapshotPublic, dropUsers } from "../support/real-household.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";
import { connection, seed, row, member, mark, pair, marks, deletes, type Fixture } from "./support.ts";

let sql: Sql, f: Fixture, restore: () => Promise<void>, carry: boolean;
beforeAll(() => { sql = connection(); });
beforeEach(async () => {
  restore = await snapshotPublic(sql);
  carry = (await sql`select carry from private.carry_settings`)[0]!.carry;
  f = await seed(sql);
});
afterEach(async () => {
  if (restore) await restore();
  if (f) await dropUsers(sql, [f.member, f.second, f.outsider]);
  await sql`update private.carry_settings set carry=${carry}`;
});
afterAll(async () => { await sql.end({ timeout: 5 }); });

it("§4.5 expiry RPC: strict purchase boundary, expired only, both tables, app log and idempotence", async () => {
  const inputs = [
    { date: "2091-12-23", state: "expired", drop: true, kind: "pin" },
    { date: "2091-12-23", state: "expired", drop: true, kind: "flag" },
    { date: "2091-12-24", state: "expired", drop: false, kind: "pin" },
    { date: "2091-12-24", state: "expired", drop: false, kind: "flag" },
    { date: "2091-12-25", state: "expired", drop: false, kind: "pin" },
    { date: "2091-12-23", state: "pending", drop: false, kind: "flag" },
    { date: "2091-12-23", state: "booked", drop: false, kind: "pin" },
  ] as const;
  const cases = [];
  for (const input of inputs) {
    const id = await row(sql, f, { date: input.date, status: input.state === "booked" ? "BOOK" : "HOLD" });
    await sql.begin(async tx => { await member(tx, f); await mark(tx, f, id, input.kind); });
    if (input.state === "expired") await sql`update transactions set hold_state='expired' where id=${id}`;
    cases.push({ ...input, id, before: await marks(sql, id) });
  }
  await sql.begin(async tx => {
    await become(tx, "service_role", null);
    await tx`select set_config('finhub.source','hold',true)`;
    expect((await tx`select budget_drop_stale_hold_marks('2091-12-24') as n`)[0]!.n).toBe(2);
    expect((await tx`select current_setting('finhub.source') as source`)[0]!.source).toBe("hold");
    expect((await tx`select budget_drop_stale_hold_marks('2091-12-24') as n`)[0]!.n).toBe(0);
    expect((await tx`select budget_drop_stale_hold_marks(null) as n`)[0]!.n).toBe(0);
  });
  for (const c of cases) {
    expect(await marks(sql, c.id)).toEqual(c.drop ? [] : c.before);
    const logs = await deletes(sql, c.before[0]!.id);
    if (c.drop) { expect(logs).toHaveLength(1); expect(logs[0]).toMatchObject({ actor: null, source: "app" }); }
    else expect(logs).toEqual([]);
  }
  // An expired candidate at the boundary can still pair, and its retained mark follows.
  const candidate = cases[2]!, booked = await row(sql, f, { categorySource: "import" });
  await pair(sql, candidate.id, booked);
  expect(await marks(sql, booked)).toEqual([{ ...candidate.before[0]!, transaction_id: booked }]);
});

function gate() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
for (const carryOn of [true, false]) it(`AC35 concurrency carry=${carryOn}: member pin waits for pair, then BU010`, async () => {
  const hold = await row(sql, f, { status: "HOLD" }), booked = await row(sql, f, { categorySource: "import" });
  await sql`update private.carry_settings set carry=${carryOn}`;
  const a = connection(), b = connection(), ready = gate(), release = gate(), started = gate();
  let waiter = 0;
  const first = a.begin(async tx => {
    await tx`set local statement_timeout='5s'`;
    await become(tx, "service_role", null);
    await tx`select pair_hold(${hold},${booked})`;
    ready.resolve(); await release.promise;
  });
  first.catch(() => ready.resolve());
  await ready.promise;
  const second = b.begin(async tx => {
    waiter = (await tx`select pg_backend_pid() as pid`)[0]!.pid;
    await tx`set local statement_timeout='5s'`;
    await member(tx, f); started.resolve();
    return attempt(tx, sp => sp`select budget_pin(${hold},null,${f.item})`);
  });
  second.catch(() => started.resolve());
  try {
    await started.promise;
    let blocked = false;
    for (let n = 0; n < 80; n++) {
      blocked = (await sql`select cardinality(pg_blocking_pids(${waiter}))>0 as blocked`)[0]!.blocked;
      if (blocked) break;
      await delay(10);
    }
    expect(blocked, "pin must actually wait for pair's transaction lock").toBe(true);
    release.resolve();
    const [, result] = await Promise.all([first, second]);
    expect(result.code).toBe("BU010");
    expect(await marks(sql, hold)).toEqual([]);
    expect(await marks(sql, booked)).toEqual([]);
  } finally {
    release.resolve(); await Promise.allSettled([first, second]);
    await a.end({ timeout: 5 }); await b.end({ timeout: 5 });
  }
}, 15_000);

// Run the deployed local entry point, with its bank I/O served in process.
// Mutation runs use only the SQL file; this guard refuses to point an Edge Function at a clone.
async function withSync(body: (credentials: LocalEdgeCredentials, calls: string[]) => Promise<void>) {
  if (process.env.FINHUB_B3B_TEST_DB_URL) throw Error("HTTP sync runs only on the default local test stack");
  const env = execFileSync("docker", ["exec", "supabase_edge_runtime_FinHubClaude", "env"], { encoding: "utf8" });
  const base = env.split("\n").find(line => line.startsWith("EB_BASE_URL="))?.slice("EB_BASE_URL=".length);
  if (!base || !/^http:\/\/(host\.docker\.internal|host\.orb\.internal):54390\/?$/.test(base)) throw Error("Sync must use the in-process local bank stub");
  if (env.split("\n").includes("HOLDS_ENABLED=false")) throw Error("This contract requires holds enabled");
  const credentials = readLocalEdgeCredentials(), calls: string[] = [];
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1:54390");
    calls.push(url.pathname + url.search);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(url.pathname.endsWith("/balances") ? { balances: [] } : { transactions: [] }));
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(54390, "0.0.0.0", resolve); });
  try { await body(credentials, calls); }
  finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}
async function sync(credentials: LocalEdgeCredentials) {
  const response = await fetch(`${credentials.functionsUrl}/sync`, {
    method: "POST", headers: { apikey: credentials.publishableKey, "x-finhub-sync-trigger": credentials.syncTriggerSecret },
    body: JSON.stringify({ connection_id: f.bank.connectionId }),
  });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.status).toBe("completed");
  expect(body.connectionOutcomes).toMatchObject([{ connection_id: f.bank.connectionId, failures: [], holds: { failures: [] } }]);
  expect((await sql`select status from sync_runs order by started_at desc limit 1`)[0]!.status).toBe("completed");
}
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
async function currentYearPlan() {
  const [p] = await sql`insert into budget_plans(year) values (${new Date().getUTCFullYear()}) returning id`;
  await sql`insert into budget_category_sides(plan_id,category_id,side) values (${p!.id},${f.category},'wydatki')`;
  await sql`update bank_connections set institution_name='Lazur' where id=${f.bank.connectionId}`;
}

it("§4.5 next actual sync: old expired and newly expired marks dropped, boundary/recent marks kept", async () => {
  await currentYearPlan();
  const cases: { id: string; before: Awaited<ReturnType<typeof marks>>; age: number }[] = [];
  for (const [age, state, kind] of [[8, "expired", "pin"], [8, "expired", "flag"], [8, "pending", "pin"], [7, "expired", "pin"], [7, "expired", "flag"], [6, "expired", "flag"]] as const) {
    const id = await row(sql, f, { status: "HOLD", date: daysAgo(age) });
    await sql.begin(async tx => { await member(tx, f); await mark(tx, f, id, kind); });
    if (state === "expired") await sql`update transactions set hold_state='expired' where id=${id}`;
    cases.push({ id, age, before: await marks(sql, id) });
  }
  await withSync(async (credentials, calls) => {
    await sync(credentials);
    expect(calls.some(c => c.includes("transaction_status=HOLD"))).toBe(true);
    for (const c of cases) {
      expect(await marks(sql, c.id)).toEqual(c.age > 7 ? [] : c.before);
      const logs = await deletes(sql, c.before[0]!.id);
      if (c.age > 7) { expect(logs).toHaveLength(1); expect(logs[0]).toMatchObject({ source: "app", actor: null }); }
      else expect(logs).toEqual([]);
    }
    expect((await sql`select hold_state from transactions where id=${cases[2]!.id}`)[0]!.hold_state).toBe("expired");
  });
}, 30_000);

it("§4.5 failing cleanup RPC leaves sync completed, retains mark, next sync retries successfully", async () => {
  await currentYearPlan();
  const id = await row(sql, f, { status: "HOLD", date: daysAgo(8) });
  await sql.begin(async tx => { await member(tx, f); await mark(tx, f, id, "pin"); });
  await sql`update transactions set hold_state='expired' where id=${id}`;
  const before = await marks(sql, id);
  await withSync(async credentials => {
    await sql`revoke execute on function public.budget_drop_stale_hold_marks(date) from service_role`;
    try {
      await sync(credentials);
      expect(await marks(sql, id)).toEqual(before);
    } finally { await sql`grant execute on function public.budget_drop_stale_hold_marks(date) to service_role`; }
    await sync(credentials);
    expect(await marks(sql, id)).toEqual([]);
    expect(await deletes(sql, before[0]!.id)).toHaveLength(1);
  });
}, 30_000);
