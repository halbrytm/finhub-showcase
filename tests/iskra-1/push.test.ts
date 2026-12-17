/** #156 AC7: real notify-checks -> DB once-per-level claims -> local encrypted
 * push listener. Two invented members, no real push endpoint; explicit cleanup. */
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { Sql } from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";
import { connect, createUser, provision } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";
import { authSecret, decrypt, receiverPublic } from "../push-p1/decrypt.ts";

let sql: Sql, server: Server, creds: LocalEdgeCredentials;
let wasEnabled: boolean | undefined, connectionId: string | undefined;
const users: string[] = [];
const received: { path: string; body: string; kind: string }[] = [];
beforeAll(async () => {
  sql = await connect(); creds = readLocalEdgeCredentials();
  const env = execFileSync("docker", ["exec", "supabase_edge_runtime_FinHubClaude", "env"], { encoding: "utf8" });
  const origin = env.split("\n").find(l => l.startsWith("NOTIFY_EXTRA_PUSH_ORIGINS="))?.split("=").slice(1).join("=").trim();
  if (!origin || !/^http:\/\/host\.(docker|orb)\.internal:54391$/.test(origin)) throw new Error("local push listener origin not configured");
  wasEnabled = (await sql`select enabled from private.notify_settings`)[0]!.enabled as boolean;
  server = createServer((req, res) => {
    const chunks: Buffer[] = []; req.on("data", c => chunks.push(c));
    req.on("end", () => { received.push(JSON.parse(decrypt(new Uint8Array(Buffer.concat(chunks))).toString("utf8"))); res.writeHead(201).end(); });
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(54391, "0.0.0.0", resolve); });
  await sql.begin(async tx => {
    for (const tag of ["iskra-156-owner", "iskra-156-ewa"]) {
      const user = await createUser(tx, tag); users.push(user); await provision(tx, user);
      await tx`insert into notification_settings (user_id, new_rows, broken, deadline, large_spend, month_ready, new_rows_mode, large_spend_threshold_minor)
        values (${user}, false, false, true, false, false, 'daily', 100000)`;
      await tx`insert into push_subscriptions (user_id, endpoint, p256dh, auth)
        values (${user}, ${`${origin}/${tag}`}, ${receiverPublic}, ${authSecret})`;
    }
  });
  const [c] = await sql`insert into bank_connections (institution_name, eb_session_id, consent_valid_until, status)
    values ('Iskra Bank', ${`invented-iskra-push-156-${crypto.randomUUID()}`}, '2099-01-01', 'active') returning id`;
  connectionId = String(c!.id);
  await sql`update private.notify_settings set enabled=true`;
});
// Diagnostics for the afterAll timeout seen four times in full runs (handoff, 2026-11-10): each cleanup step is
// timed, a step still running after 5 s logs what the database is waiting on (or the listener's open sockets),
// and the timings are printed whenever the hook took more than 3 s. Behaviour is unchanged.
const SLOW_STEP_MS = 5000;
const timings: string[] = [];
async function timed<T>(label: string, step: () => Promise<T>, onSlow: () => Promise<string>): Promise<T> {
  const start = Date.now();
  const watchdog = setTimeout(() => {
    onSlow().then(
      detail => console.warn(`[iskra-1 afterAll] ${label} still running after ${SLOW_STEP_MS} ms: ${detail}`),
      error => console.warn(`[iskra-1 afterAll] ${label} still running after ${SLOW_STEP_MS} ms; diagnosis failed: ${error}`),
    );
  }, SLOW_STEP_MS);
  try { return await step(); } finally { clearTimeout(watchdog); timings.push(`${label} ${Date.now() - start} ms`); }
}
async function dbWaits(): Promise<string> {
  const rows = await sql`select pid, state, wait_event_type, wait_event, now() - query_start as running_for,
      pg_blocking_pids(pid) as blocked_by, left(query, 120) as query
    from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and state <> 'idle'`;
  return JSON.stringify(rows);
}
async function openSockets(): Promise<string> {
  return new Promise(resolve => server.getConnections((error, count) => resolve(error ? String(error) : `${count} open connection(s)`)));
}
afterAll(async () => {
  const hookStart = Date.now();
  if (sql) {
    const enabled = wasEnabled, id = connectionId;
    if (enabled !== undefined) await timed("restore notify_settings", () => sql`update private.notify_settings set enabled=${enabled}`, dbWaits);
    for (const [i, user] of users.entries()) {
      await timed(`user ${i} notification_sent`, () => sql`delete from notification_sent where user_id=${user}`, dbWaits);
      await timed(`user ${i} notification_settings`, () => sql`delete from notification_settings where user_id=${user}`, dbWaits);
      await timed(`user ${i} push_subscriptions`, () => sql`delete from push_subscriptions where user_id=${user}`, dbWaits);
      await timed(`user ${i} household_members`, () => sql`delete from household_members where user_id=${user}`, dbWaits);
      await timed(`user ${i} auth.users`, () => sql`delete from auth.users where id=${user}`, dbWaits);
    }
    if (id) await timed("bank_connections", () => sql`delete from bank_connections where id=${id}`, dbWaits);
    await timed("sql.end", () => sql.end({ timeout: 5 }), async () => "postgres.js still draining");
  }
  // 2026-12-05 ship-check: the timeout's named step was this one, „1 open connection(s)” — a keep-alive socket from the
  // edge runtime holds `close()` open until it idles out. Drop the idle and open sockets first; the tests are done.
  if (server) await timed("server.close", () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }), openSockets);
  const total = Date.now() - hookStart;
  if (total > 3000) console.warn(`[iskra-1 afterAll] took ${total} ms: ${timings.join(", ")}`);
});
async function check() {
  const res = await fetch(`${creds.functionsUrl}/notify-checks`, { method: "POST", headers: {
    apikey: creds.publishableKey, "X-Finhub-Sync-Trigger": creds.syncTriggerSecret, "content-type": "application/json",
  }, body: JSON.stringify({ evening: false }) });
  expect(res.status).toBe(200); expect((await res.json()).outcome).toBe("delivered");
}
it("AC7: Iskra sends push (c) once at 14d, 3d and expired, to both members, including simultaneous checks", async () => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  for (const [days, level] of [[14, "14d"], [3, "3d"], [-1, "expired"]] as const) {
    const expiry = new Date(Date.parse(`${today}T12:00:00Z`) + days * 86400000);
    await sql`update bank_connections set consent_valid_until=${expiry} where id=${connectionId!}`;
    await Promise.all([check(), check()]);
    const before = received.length; await check(); expect(received).toHaveLength(before);
    const claims = await sql`select user_id, occurrence_key from notification_sent where kind='deadline' and occurrence_key=${`${connectionId}:${level}`} order by user_id`;
    expect(claims.map(c => c.user_id).sort()).toEqual([...users].sort());
    expect(received.filter(p => p.kind === "deadline")).toHaveLength((level === "14d" ? 1 : level === "3d" ? 2 : 3) * 2);
  }
  expect(received.every(p => p.path === "/wiecej/polaczenia")).toBe(true);
  expect(received.every(p => p.body.includes("Iskra Bank"))).toBe(true);
});
