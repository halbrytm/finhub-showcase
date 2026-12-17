/** SE3: unchanged local sync and scheduled checks, invented fixtures and two local HTTP stubs.
 * Explicit cleanup (including temporary failure-injection triggers/grants); public counts checked.
 * No real bank or push service, no production paths. */
import { execFileSync, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { Sql } from "postgres";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { authSecret, decrypt, receiverPublic } from "../push-p1/decrypt.ts";
import { connect, createUser, provision } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";

let sql: Sql;
let credentials: LocalEdgeCredentials;
let bank: Server;
let push: Server;
let origin: string;
const users: string[] = [];
const connections: string[] = [];
const runs: string[] = [];
const requests: { device: string; payload: { title: string; body: string; kind: string; path: string } }[] = [];
const failing = new Set<string>();
let pushStatus = 201;
let started: Date;
let countsBefore: Record<string, number>;
let accountsAcl: string;
let initialSwitch: boolean;
async function counts() {
  const result: Record<string, number> = {};
  for (const { name } of await sql<{ name: string }[]>`select tablename name from pg_tables where schemaname='public'`) {
    result[name] = Number((await sql.unsafe(`select count(*)::int n from public."${name}"`))[0]!.n);
  }
  return result;
}
async function dropInjections() {
  await sql.unsafe("drop trigger if exists se3_inject on public.bank_connections; drop trigger if exists se3_inject on public.sync_runs; drop function if exists public.se3_inject()");
  await sql.unsafe("grant select on public.accounts to service_role");
}
async function fixture(name: string, fail = true, status = "active") {
  const uid = `se3-${crypto.randomUUID()}`;
  const [c] = await sql`insert into public.bank_connections(institution_name,eb_session_id,consent_valid_until,status,last_successful_sync_at)
    values(${name},${crypto.randomUUID()},'2035-01-01',${status},${new Date(Date.now()-20*3600000)}) returning id`;
  const id = String(c!.id);
  connections.push(id);
  await sql`insert into public.accounts(connection_id,eb_account_uid,name,currency,kind) values(${id},${uid},'Konto wymyślone','PLN','current')`;
  if (fail) failing.add(uid);
  return { id, uid };
}
async function invoke(connectionId?: string) {
  const response = await fetch(`${credentials.functionsUrl}/sync`, {
    method: "POST", headers: { apikey: credentials.publishableKey, "x-finhub-sync-trigger": credentials.syncTriggerSecret, "content-type": "application/json" },
    body: JSON.stringify(connectionId ? { connection_id: connectionId } : {}),
    signal: AbortSignal.timeout(145000),
  });
  const body = await response.text();
  const [row] = await sql`select id,status,connection_outcomes,finished_at from public.sync_runs order by started_at desc,id desc limit 1`;
  runs.push(String(row!.id));
  return { response, body, row: row! };
}
async function checks() {
  const response = await fetch(`${credentials.functionsUrl}/notify-checks`, {
    method: "POST", headers: { apikey: credentials.publishableKey, Authorization: `Bearer ${credentials.publishableKey}`, "x-finhub-sync-trigger": credentials.syncTriggerSecret, "content-type": "application/json" },
    body: '{"evening":false}',
  });
  expect(response.status).toBe(200);
  await response.text();
}
function logEvents(since: Date) {
  // Only fixed event messages, never environment or request bodies.
  const output = spawnSync("docker", ["logs", "--since", since.toISOString(), "supabase_edge_runtime_FinHubClaude"], { encoding: "utf8" });
  if (output.status !== 0) throw new Error("local runtime logs unavailable");
  return (output.stdout + output.stderr).split("\n")
    .filter((l) => /sync failure notify|sync post-run step skipped for time|notify:/.test(l)).join("\n");
}
beforeAll(async () => {
  sql = await connect();
  expect((await sql`select count(*)::int n from public.bank_connections`)[0]!.n).toBe(0);
  countsBefore = await counts();
  started = new Date();
  accountsAcl = String((await sql`select relacl::text acl from pg_class where oid='public.accounts'::regclass`)[0]!.acl);
  initialSwitch = Boolean((await sql`select enabled from private.notify_settings`)[0]!.enabled);
  credentials = readLocalEdgeCredentials();
  const env = execFileSync("docker", ["exec", "supabase_edge_runtime_FinHubClaude", "env"], { encoding: "utf8" });
  origin = env.split("\n").find((l) => l.startsWith("NOTIFY_EXTRA_PUSH_ORIGINS="))!.split("=").slice(1).join("=").trim();
  if (!/^http:\/\/host\.(docker|orb)\.internal:54391$/.test(origin)) throw new Error("local push stub not configured");
  if (!/^EB_BASE_URL=http:\/\/host\.(docker|orb)\.internal:54390$/m.test(env)) throw new Error("refusing nonlocal bank");
  bank = createServer((req, res) => {
    const url = new URL(req.url!, "http://stub");
    const uid = decodeURIComponent(url.pathname.split("/")[2] ?? "");
    if (failing.has(uid)) res.writeHead(503, { "content-type": "application/json" }).end('{"error":"invented"}');
    else res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(url.pathname.endsWith("/balances") ? { balances: [] } : { transactions: [] }));
  });
  push = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      requests.push({ device: req.url!, payload: JSON.parse(decrypt(new Uint8Array(Buffer.concat(chunks))).toString()) });
      res.writeHead(pushStatus).end();
    });
  });
  await new Promise<void>((r) => bank.listen(54390, "0.0.0.0", r));
  await new Promise<void>((r) => push.listen(54391, "0.0.0.0", r));
  await sql.begin(async (tx) => {
    for (let i = 0; i < 3; i++) {
      const id = await createUser(tx, `se3-${i}`);
      users.push(id);
      await provision(tx, id);
      if (i < 2) await tx`insert into public.notification_settings(user_id,broken,new_rows,deadline,large_spend,month_ready,new_rows_mode,large_spend_threshold_minor)
        values(${id},${i === 0},false,false,false,false,'per_sync',100000)`;
      for (let d = 0; d < (i === 0 ? 2 : 1); d++) await tx`insert into public.push_subscriptions(user_id,endpoint,p256dh,auth)
        values(${id},${`${origin}/${i}/${d}`},${receiverPublic},${authSecret})`;
    }
  });
}, 30000);

afterEach(async () => {
  if (!sql) return;
  await dropInjections();
  await sql`update private.notify_settings set enabled=false`;
  for (const id of connections.splice(0)) {
    await sql`delete from public.balances where account_id in(select id from public.accounts where connection_id=${id})`;
    await sql`delete from public.raw_payloads where connection_id=${id}`;
    await sql`delete from public.connection_accesses where connection_id=${id}`;
    await sql`delete from public.accounts where connection_id=${id}`;
    await sql`delete from public.bank_connections where id=${id}`;
  }
  if (runs.length) await sql`delete from public.sync_runs where id in ${sql(runs.splice(0))}`;
  if (users.length) await sql`delete from public.notification_sent where user_id in ${sql(users)}`;
  failing.clear(); requests.length = 0; pushStatus = 201;
});
afterAll(async () => {
  if (bank) await new Promise<void>((r) => bank.close(() => r()));
  if (push) await new Promise<void>((r) => push.close(() => r()));
  if (!sql) return;
  try {
    await dropInjections();
    for (const id of users) {
      await sql`delete from public.push_subscriptions where user_id=${id}`;
      await sql`delete from public.notification_settings where user_id=${id}`;
      await sql`delete from public.member_seen where user_id=${id}`;
      await sql`delete from public.household_members where user_id=${id}`;
      await sql`delete from auth.users where id=${id}`;
    }
    await sql`delete from public.activity_log where at >= ${started}`;
    await sql`update private.notify_settings set enabled=${initialSwitch}`;
    expect(String((await sql`select relacl::text acl from pg_class where oid='public.accounts'::regclass`)[0]!.acl)).toBe(accountsAcl);
    expect(await counts()).toEqual(countsBefore);
  } finally { await sql.end(); }
});

it("AC20/21: two banks, two enabled members (one default), two devices; repeat run sends again; checks suppress stale", async () => {
  const a = await fixture("Lazur");
  const b = await fixture("Orbita");
  await sql`update private.notify_settings set enabled=true`;
  const first = await invoke();
  expect(first.response.status).toBe(200);
  expect(first.row.status).toBe("failed");
  expect(first.row.finished_at).not.toBeNull();
  expect(requests).toHaveLength(6);
  expect(requests.map((r) => r.device).sort()).toEqual(["/0/0", "/0/0", "/0/1", "/0/1", "/2/0", "/2/0"]);
  for (const { payload } of requests) {
    expect(payload).toMatchObject({ title: "FinHub", kind: "broken", path: "/wiecej/polaczenia" });
    expect(payload.body).toMatch(/^(Lazur|Orbita): brak nowych danych.*\. Bank zgłosił błąd.*\. Nic nie musisz robić\.$/);
    expect(payload.body).not.toContain("Kolejna próba");
  }
  const claims = await sql`select occurrence_key from public.notification_sent where user_id in ${sql(users)}`;
  expect(claims.map((r) => r.occurrence_key).sort()).toEqual([a.id, a.id, b.id, b.id].map((id) => `${first.row.id}:${id}`).sort());
  const second = await invoke();
  expect(second.row.id).not.toBe(first.row.id);
  expect(requests).toHaveLength(12);
  await checks();
  expect(requests).toHaveLength(12);
  failing.clear();
  expect((await invoke()).row.status).toBe("completed");
  expect(requests).toHaveLength(12);
}, 60000);

it("AC22: budget skip, recovery and a bank not worked on send nothing", async () => {
  const a = await fixture("Lazur", false);
  await fixture("Orbita");
  await sql`update private.notify_settings set enabled=true`;
  expect((await invoke(a.id)).row.status).toBe("completed");
  expect(requests).toEqual([]);
  await sql`insert into public.connection_accesses(connection_id,accessed_at)
    select ${a.id}, now()- make_interval(secs=>n) from generate_series(1,3) n`;
  expect((await invoke(a.id)).row.status).toBe("nothing_synced");
  expect(requests).toEqual([]);
}, 30000);

it("Push AC20: 503 is logged, not retried, and the failed run remains recorded", async () => {
  await fixture("Lazur");
  await sql`update private.notify_settings set enabled=true`;
  pushStatus = 503;
  const since = new Date();
  const result = await invoke();
  expect(result.response.status).toBe(200);
  expect(result.row.status).toBe("failed");
  expect(result.row.finished_at).not.toBeNull();
  expect(requests).toHaveLength(3);
  await checks();
  expect(requests).toHaveLength(3);
  expect(logEvents(since)).toContain('"outcome":"delivered"');
  expect(logEvents(since)).toContain('"temporary":3');
}, 30000);

it("catch: recordSuccessfulSync throws after a mixed failed run; failure pushes are sent exactly once", async () => {
  await fixture("Lazur");
  await fixture("Orbita", false);
  await sql.unsafe(`create function public.se3_inject() returns trigger language plpgsql as $$
    begin if new.last_successful_sync_at is distinct from old.last_successful_sync_at then raise exception 'invented SE3 write refusal'; end if; return new; end $$;
    create trigger se3_inject before update on public.bank_connections for each row execute function public.se3_inject()`);
  await sql`update private.notify_settings set enabled=true`;
  const result = await invoke();
  expect(result.response.status).toBe(500);
  expect(result.row.status).toBe("failed");
  expect(result.row.finished_at).not.toBeNull();
  expect(requests).toHaveLength(3);
  for (const { payload } of requests) expect(payload.body).toMatch(/^Lazur:/);
}, 30000);

it("AC31: listing accounts fails before any connection; finished run still pushes every eligible counted bank", async () => {
  await fixture("Lazur");
  await fixture("Orbita");
  await fixture("Expired", false, "expired");
  // Revoke only during the sync's list; restore in the terminal write before notification reads.
  await sql.unsafe(`create function public.se3_inject() returns trigger language plpgsql security definer as $$
    begin if tg_op='INSERT' then revoke select on public.accounts from service_role;
    elsif new.status <> 'running' then grant select on public.accounts to service_role; end if; return new; end $$;
    create trigger se3_inject after insert or update on public.sync_runs for each row execute function public.se3_inject()`);
  await sql`update private.notify_settings set enabled=true`;
  const result = await invoke();
  expect(result.response.status).toBe(200);
  expect(result.row.status).toBe("failed");
  expect(result.row.connection_outcomes).toEqual([]);
  expect(requests).toHaveLength(6);
  for (const { payload } of requests) {
    expect(payload.body).toMatch(/^(Lazur|Orbita): brak nowych danych.*\. Nieznany błąd\. Zgłoś do sprawdzenia\.$/);
  }
}, 30000);

it("AC23 and push AC12: a stale bank with a limit banner stays quiet; fallback resumes one stale occurrence", async () => {
  const a = await fixture("Lazur", false);
  await sql`insert into public.connection_accesses(connection_id,accessed_at)
    select ${a.id}, now()- make_interval(secs=>n) from generate_series(1,4) n`;
  await sql`update private.notify_settings set enabled=true`;
  expect((await invoke(a.id)).row.status).toBe("nothing_synced");
  await checks();
  expect(requests).toEqual([]);
  await sql`update public.bank_connections set status='expired' where id=${a.id}`;
  await checks();
  const broken = requests.filter((r) => r.payload.kind === "broken");
  expect(broken).toHaveLength(3);
  for (const { payload } of broken) expect(payload.body).toBe("Lazur: dane nieaktualne od 20 godz.");
  await checks();
  expect(requests.filter((r) => r.payload.kind === "broken")).toHaveLength(3);
}, 30000);
