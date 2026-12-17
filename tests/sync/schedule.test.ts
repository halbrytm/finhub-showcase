/** Steps 4.1 and 4.3: assertions come from AC46–49 and AC59. */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Sql } from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { API_URL, APP_ROLES, connect } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "./local-edge-credentials.ts";

const names = ["finhub_sync_url", "finhub_publishable_key", "finhub_sync_trigger_secret"] as const;
const migrationPath = process.env.FINHUB_SCHEDULE_MUTATION_FILE ??
  fileURLToPath(new URL("../../supabase/migrations/20260923110000_scheduled_sync.sql", import.meta.url));
const localTimeMigrationPath = process.env.FINHUB_LOCAL_SCHEDULE_MUTATION_FILE ??
  fileURLToPath(new URL("../../supabase/migrations/20260929150000_local_time_schedule.sql", import.meta.url));
const root = fileURLToPath(new URL("../..", import.meta.url));
const dueInstant = "2026-07-01T05:00:00Z";
const cronHours = [5, 6, 11, 12, 18, 19];
const warsawHour = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Warsaw", hour: "2-digit", hourCycle: "h23",
});

interface Job { jobid: string; schedule: string; command: string; username: string; active: boolean }
interface ResponseRow { id: string; status_code: number | null; error_msg: string | null }
let sql: Sql;
let credentials: LocalEdgeCredentials;
let dbReachableUrl: string;
let serviceRoleJwt: string;
let job: Job;
let initialRunIds: Set<string>;
let fixtureConnectionId: string | undefined;

async function poll<T>(read: () => Promise<T | undefined>, timeoutMs = 15000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await read();
    if (result !== undefined) return result;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("timed out waiting for local asynchronous request");
}

async function put(name: typeof names[number], value: string): Promise<void> {
  const existing = await sql<{ id: string }[]>`select id from vault.secrets where name = ${name}`;
  if (existing.length) await sql`select vault.update_secret(${existing[0]!.id}::uuid, ${value})`;
  else await sql`select vault.create_secret(${value}, ${name})`;
}

async function configure(overrides: Partial<Record<typeof names[number], string>> = {}): Promise<void> {
  await put(names[0], overrides[names[0]] ?? dbReachableUrl);
  await put(names[1], overrides[names[1]] ?? credentials.publishableKey);
  await put(names[2], overrides[names[2]] ?? credentials.syncTriggerSecret.replace(/^"(.*)"$/, "$1"));
}

async function responseAfter(id: number): Promise<ResponseRow> {
  return poll(async () => {
    const rows = await sql<ResponseRow[]>`
      select id, status_code, error_msg from net._http_response
      where id > ${id} order by id limit 1
    `;
    return rows[0];
  });
}

async function maxResponseId(): Promise<number> {
  const rows = await sql<{ id: number }[]>`select coalesce(max(id), 0)::int as id from net._http_response`;
  return rows[0]!.id;
}

async function invokeStoredCommand(): Promise<void> {
  await sql.unsafe(dueCommand());
}

function dueCommand(): string {
  // Keep testing the stored cron target, but supply its testable clock at a due firing.
  const replaced = job.command.replace(
    /private\.trigger_scheduled_sync_if_due\(\)/,
    `private.trigger_scheduled_sync_if_due('${dueInstant}'::timestamptz)`,
  );
  expect(replaced).not.toBe(job.command);
  return replaced;
}

async function counts(): Promise<{ queue: number; responses: number; runs: number; accesses: number }> {
  const rows = await sql<{ queue: number; responses: number; runs: number; accesses: number }[]>`
    select
      (select count(*)::int from net.http_request_queue) as queue,
      (select count(*)::int from net._http_response) as responses,
      (select count(*)::int from public.sync_runs) as runs,
      (select count(*)::int from public.connection_accesses) as accesses
  `;
  return rows[0]!;
}

describe("scheduled sync (AC46–49, AC59)", () => {
  beforeAll(async () => {
    sql = await connect();
    const vault = await sql<{ count: number }[]>`select count(*)::int as count from vault.secrets`;
    expect(vault[0]!.count).toBe(0);
    credentials = readLocalEdgeCredentials();
    const url = new URL(`${credentials.functionsUrl}/sync`);
    url.host = "api.supabase.internal:8000";
    dbReachableUrl = url.toString();
    const home = join(tmpdir(), "finhub-schedule-status-home");
    mkdirSync(home, { recursive: true });
    const status = JSON.parse(execFileSync(join(root, "node_modules/.bin/supabase"), ["status", "-o", "json"], {
      cwd: root, encoding: "utf8", env: { ...process.env, HOME: home },
    })) as { SERVICE_ROLE_KEY?: unknown };
    if (typeof status.SERVICE_ROLE_KEY !== "string" || !status.SERVICE_ROLE_KEY) {
      throw new Error("local status did not provide service-role key");
    }
    serviceRoleJwt = status.SERVICE_ROLE_KEY;
    const jobs = await sql<Job[]>`select jobid, schedule, command, username, active from cron.job where jobname = 'finhub-sync'`;
    expect(jobs).toHaveLength(1);
    job = jobs[0]!;
  });

  afterEach(async () => {
    // Never leave a local job live. Clean even when an assertion throws.
    await sql`delete from vault.secrets where name = any(${[...names]})`;
    if (fixtureConnectionId) {
      await sql`delete from public.raw_payloads where connection_id = ${fixtureConnectionId}`;
      await sql`delete from public.connection_accesses where connection_id = ${fixtureConnectionId}`;
      await sql`delete from public.balances where account_id in (select id from public.accounts where connection_id = ${fixtureConnectionId})`;
      await sql`delete from public.transactions where account_id in (select id from public.accounts where connection_id = ${fixtureConnectionId})`;
      await sql`delete from public.accounts where connection_id = ${fixtureConnectionId}`;
      await sql`delete from public.bank_connections where id = ${fixtureConnectionId}`;
      fixtureConnectionId = undefined;
    }
    if (initialRunIds) {
      const runs = await sql<{ id: string }[]>`select id from public.sync_runs`;
      for (const { id } of runs) if (!initialRunIds.has(id)) await sql`delete from public.sync_runs where id = ${id}`;
    }
  });

  afterAll(async () => {
    if (sql) {
      await sql`delete from vault.secrets where name = any(${[...names]})`;
      await sql.end({ timeout: 5 });
    }
  });

  it("AC46: has exactly one active UTC candidate schedule and its stored command starts a sync run at a due firing", async () => {
    expect(job.schedule).toBe("0 5,6,11,12,18,19 * * *");
    expect(job.command.trim()).toBe("select private.trigger_scheduled_sync_if_due();");
    expect(job.active).toBe(true);
    expect(job.username).toBe("postgres");
    const tz = await sql<{ setting: string }[]>`select setting from pg_settings where name = 'cron.timezone'`;
    expect(["GMT", "UTC"]).toContain(tz[0]!.setting);
    initialRunIds = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((r) => r.id));
    await configure();
    const responseId = await maxResponseId();
    await invokeStoredCommand();
    const response = await responseAfter(responseId);
    expect(response.status_code).toBe(200);
    const run = await poll(async () => {
      const rows = await sql<{ id: string; status: string }[]>`select id, status from public.sync_runs order by started_at desc`;
      return rows.find((r) => !initialRunIds.has(r.id));
    });
    expect(run.status).toBe("nothing_synced");
  });

  it("AC16 via scheduled path: a successful invented-bank fetch updates its connection sync time", async () => {
    initialRunIds = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((r) => r.id));
    const server = createServer((request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(request.url?.endsWith("/balances") ? { balances: [] } : { transactions: [] }));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(54390, "0.0.0.0", resolve);
    });
    try {
      const connection = await sql<{ id: string }[]>`
        insert into public.bank_connections
          (institution_name, eb_session_id, consent_valid_until, status, last_successful_sync_at)
        values ('Lazur', ${`invented-scheduled-${crypto.randomUUID()}`}, '2035-01-01T00:00:00Z', 'active', null)
        returning id
      `;
      const connectionId = connection[0]!.id;
      fixtureConnectionId = connectionId;
      await sql`
        insert into public.accounts (connection_id, eb_account_uid, name, currency)
        values (${connectionId}, 'invented-schedule-account', 'Invented Account', 'PLN')
      `;
      await configure();
      // Compare two database timestamps; the Node and Postgres clocks can differ by milliseconds.
      const before = (await sql<{ before: Date }[]>`select clock_timestamp() as before`)[0]!.before;
      const responseId = await maxResponseId();
      await invokeStoredCommand();
      expect((await responseAfter(responseId)).status_code).toBe(200);
      const updated = await poll(async () => {
        const rows = await sql<{ last_successful_sync_at: Date | null }[]>`
          select last_successful_sync_at from public.bank_connections where id = ${connectionId}
        `;
        return rows[0]?.last_successful_sync_at ?? undefined;
      });
      expect(updated.getTime()).toBeGreaterThanOrEqual(before.getTime());
      const runs = await sql<{ id: string; status: string }[]>`select id, status from public.sync_runs`;
      expect(runs.find((r) => !initialRunIds.has(r.id))?.status).toBe("completed");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("AC47: changes to Vault trigger secret take effect on the next stored-command invocation", async () => {
    initialRunIds = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((r) => r.id));
    await configure({ finhub_sync_trigger_secret: "invented-wrong-secret" });
    let responseId = await maxResponseId();
    await invokeStoredCommand();
    expect((await responseAfter(responseId)).status_code).toBe(403);
    expect((await sql`select id from public.sync_runs`)).toHaveLength(initialRunIds.size);
    await put(names[2], credentials.syncTriggerSecret.replace(/^"(.*)"$/, "$1"));
    responseId = await maxResponseId();
    await invokeStoredCommand();
    expect((await responseAfter(responseId)).status_code).toBe(200);
    await poll(async () => {
      const rows = await sql<{ id: string }[]>`select id from public.sync_runs`;
      return rows.some((r) => !initialRunIds.has(r.id)) ? true : undefined;
    });
  });

  it("AC47: URL and publishable key are re-read from Vault at invocation time", async () => {
    initialRunIds = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((r) => r.id));
    await configure({ finhub_sync_url: `${dbReachableUrl}-nonexistent` });
    let responseId = await maxResponseId();
    await invokeStoredCommand();
    expect((await responseAfter(responseId)).status_code).toBe(404);
    await put(names[0], dbReachableUrl);
    responseId = await maxResponseId();
    await invokeStoredCommand();
    expect((await responseAfter(responseId)).status_code).toBe(200);

    await put(names[1], "bad-key");
    responseId = await maxResponseId();
    await invokeStoredCommand();
    expect((await responseAfter(responseId)).status_code).toBe(401);
    await put(names[1], credentials.publishableKey);
    responseId = await maxResponseId();
    await invokeStoredCommand();
    expect((await responseAfter(responseId)).status_code).toBe(200);
  });

  it("AC47: stores no deployment URL or credential in the migration", () => {
    const source = readFileSync(migrationPath, "utf8");
    expect(source.includes(credentials.publishableKey)).toBe(false);
    expect(source.includes(credentials.syncTriggerSecret)).toBe(false);
    expect(/https?:\/\/(?!127\.0\.0\.1|localhost)[^\s'"`]+/.test(source)).toBe(false);
    expect(/sb_(?:publishable|secret)_[A-Za-z0-9_-]{12,}/.test(source)).toBe(false);
    // This checks every tracked change, not only the implementation file.
    const diff = execFileSync("git", ["diff", "--", ".", ":!tests"], { cwd: root, encoding: "utf8" });
    expect(diff.includes(credentials.publishableKey)).toBe(false);
    expect(diff.includes(credentials.syncTriggerSecret)).toBe(false);
  });

  it("AC46: new migration replaces the old cadence and targets the gated scheduled call", () => {
    const source = readFileSync(localTimeMigrationPath, "utf8");
    expect(source).toMatch(/'0 5,6,11,12,18,19 \* \* \*'/);
    expect(source).toMatch(/\$\$select private\.trigger_scheduled_sync_if_due\(\);\$\$/);
  });

  it("AC46: every cron candidate in 2026–2027 is due exactly at Warsaw 07, 13 and 20, including both DST days", async () => {
    const rows = await sql<{ at: Date; due: boolean }[]>`
      select day + make_interval(hours => hour) as at,
             private.sync_due_at(day + make_interval(hours => hour)) as due
      from generate_series('2026-01-01T00:00:00Z'::timestamptz,
                           '2027-12-31T00:00:00Z'::timestamptz,
                           interval '1 day') as day
      cross join unnest(array[5, 6, 11, 12, 18, 19]) as hour
      order by at
    `;
    expect(rows).toHaveLength(730 * cronHours.length);
    const perDay = new Map<string, { hours: number[]; localHours: number[] }>();
    for (const row of rows) {
      const utcDay = row.at.toISOString().slice(0, 10);
      const utcHour = row.at.getUTCHours();
      const localHour = Number(warsawHour.format(row.at));
      expect(row.due, row.at.toISOString()).toBe([7, 13, 20].includes(localHour));
      const entry = perDay.get(utcDay) ?? { hours: [], localHours: [] };
      if (row.due) {
        entry.hours.push(utcHour);
        entry.localHours.push(localHour);
      }
      perDay.set(utcDay, entry);
    }
    for (const [day, { hours, localHours }] of perDay) {
      expect(hours, day).toHaveLength(3);
      expect(localHours.sort((a, b) => a - b), day).toEqual([7, 13, 20]);
    }
    expect(perDay.get("2026-07-01")?.hours).toEqual([5, 11, 18]);
    expect(perDay.get("2026-12-01")?.hours).toEqual([6, 12, 19]);
    expect(perDay.get("2026-10-25")?.hours).toEqual([6, 12, 19]);
    expect(perDay.get("2027-03-28")?.hours).toEqual([5, 11, 18]);
  });

  it("AC46: hour boundaries, DST switch instants and offset timestamps use the actual Warsaw instant", async () => {
    const cases: Array<[string, boolean]> = [
      ["2026-07-01T04:59:59Z", false], ["2026-07-01T05:00:30Z", true],
      ["2026-10-25T00:59:00Z", false], ["2026-10-25T01:00:00Z", false],
      ["2026-10-25T01:01:00Z", false], ["2027-03-28T00:59:00Z", false],
      ["2027-03-28T01:00:00Z", false], ["2027-03-28T01:01:00Z", false],
      ["2026-07-01 13:00+02", true], ["2026-07-01 13:00+00", false],
    ];
    for (const [at, expected] of cases) {
      const rows = await sql<{ due: boolean }[]>`select private.sync_due_at(${at}::timestamptz) as due`;
      expect(rows[0]!.due, at).toBe(expected);
    }
  });

  it("AC59: every non-due cron candidate sends nothing with Vault filled", async () => {
    initialRunIds = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((r) => r.id));
    await configure();
    const before = await counts();
    const nonDue = [
      "2026-07-01T06:00:00Z", "2026-07-01T12:00:00Z", "2026-07-01T19:00:00Z",
      "2026-12-01T05:00:00Z", "2026-12-01T11:00:00Z", "2026-12-01T18:00:00Z",
      "2026-10-25T05:00:00Z", "2026-10-25T11:00:00Z", "2026-10-25T18:00:00Z",
      "2027-03-28T06:00:00Z", "2027-03-28T12:00:00Z", "2027-03-28T19:00:00Z",
    ];
    for (const at of nonDue) {
      await sql`select private.trigger_scheduled_sync_if_due(${at}::timestamptz)`;
      expect(await counts(), at).toEqual(before);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await counts()).toEqual(before);
  });

  it("AC59/AC48: a non-due invocation with empty Vault returns quietly, but a due one raises", async () => {
    const before = await counts();
    await expect(sql`select private.trigger_scheduled_sync_if_due('2026-07-01T06:00:00Z'::timestamptz)`)
      .resolves.toBeDefined();
    expect(await counts()).toEqual(before);
    await expect(sql`select private.trigger_scheduled_sync_if_due('2026-07-01T05:00:00Z'::timestamptz)`)
      .rejects.toThrow(/finhub_sync_url/);
    expect(await counts()).toEqual(before);
  });

  it("AC47: the new migration contains no literal deployment URL, key or secret", () => {
    const source = readFileSync(localTimeMigrationPath, "utf8");
    expect(source.includes(credentials.publishableKey)).toBe(false);
    expect(source.includes(credentials.syncTriggerSecret)).toBe(false);
    expect(/https?:\/\/[^\s'"`]+/.test(source)).toBe(false);
    expect(/sb_(?:publishable|secret)_[A-Za-z0-9_-]{12,}/.test(source)).toBe(false);
  });

  it.each(names)("AC48: missing and empty %s each raise before queuing a request", async (missing) => {
    initialRunIds = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((r) => r.id));
    for (const mode of ["missing", "empty"] as const) {
      await configure();
      if (mode === "missing") await sql`delete from vault.secrets where name = ${missing}`;
      else await put(missing, "");
      const before = await counts();
      let error = "";
      try { await invokeStoredCommand(); } catch (caught) { error = String(caught); }
      expect(error).toContain(missing);
      expect(error.includes(credentials.publishableKey)).toBe(false);
      expect(error.includes(credentials.syncTriggerSecret)).toBe(false);
      expect(await counts()).toEqual(before);
    }
  });

  it("AC48: at a due firing pg_cron records a missing-Vault exception as a failed job run", async () => {
    initialRunIds = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((r) => r.id));
    const temporaryName = `finhub-verifier-${Date.now()}`;
    const scheduled = await sql<{ schedule: number }[]>`select cron.schedule(${temporaryName}, '5 seconds', ${dueCommand()}) as schedule`;
    const temporaryId = scheduled[0]!.schedule;
    try {
      const failure = await poll(async () => {
        const rows = await sql<{ status: string; return_message: string }[]>`
          select status, return_message from cron.job_run_details
          where jobid = ${temporaryId} order by runid desc limit 1
        `;
        return rows.find((r) => r.status === "failed");
      }, 30000);
      expect(failure.status).toBe("failed");
      expect(failure.return_message).toContain(names[0]);
      expect(failure.return_message.includes(credentials.publishableKey)).toBe(false);
      expect(failure.return_message.includes(credentials.syncTriggerSecret)).toBe(false);
      expect((await sql`select id from net.http_request_queue`)).toHaveLength(0);
    } finally {
      await sql`select cron.unschedule(${temporaryId}::bigint)`;
    }
  }, 35000);

  it("adversarial: wrong Vault trigger is an HTTP 403 despite a successful cron dispatch", async () => {
    initialRunIds = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((r) => r.id));
    await configure({ finhub_sync_trigger_secret: "invented-wrong-secret" });
    const responseId = await maxResponseId();
    const temporaryName = `finhub-verifier-wrong-${Date.now()}`;
    const scheduled = await sql<{ schedule: number }[]>`select cron.schedule(${temporaryName}, '5 seconds', ${dueCommand()}) as schedule`;
    const temporaryId = scheduled[0]!.schedule;
    try {
      const details = await poll(async () => {
        const rows = await sql<{ status: string }[]>`
          select status from cron.job_run_details where jobid = ${temporaryId}
          order by runid desc limit 1
        `;
        return rows.find((r) => r.status === "succeeded");
      }, 30000);
      expect(details.status).toBe("succeeded");
      expect((await responseAfter(responseId)).status_code).toBe(403);
      expect((await sql`select id from public.sync_runs`)).toHaveLength(initialRunIds.size);
    } finally {
      await sql`select cron.unschedule(${temporaryId}::bigint)`;
    }
  }, 35000);

  it("AC49: all app roles lack SQL EXECUTE and both API key types cannot reach the RPC", async () => {
    initialRunIds = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((r) => r.id));
    const signatures = [
      "private.trigger_scheduled_sync()",
      "private.sync_due_at(timestamp with time zone)",
      "private.trigger_scheduled_sync_if_due(timestamp with time zone)",
    ];
    for (const signature of signatures) {
      const publicGrant = await sql<{ allowed: boolean }[]>`
        select exists (
          select 1 from pg_proc p,
          lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          where p.oid = ${signature}::regprocedure
            and a.grantee = 0 and a.privilege_type = 'EXECUTE'
        ) as allowed
      `;
      expect(publicGrant[0]!.allowed, `${signature}: PUBLIC`).toBe(false);
      for (const role of APP_ROLES) {
        const grants = await sql<{ allowed: boolean }[]>`select has_function_privilege(${role}, ${signature}, 'EXECUTE') as allowed`;
        expect(grants[0]!.allowed, `${signature}: ${role}`).toBe(false);
        const schema = await sql<{ allowed: boolean }[]>`select has_schema_privilege(${role}, 'private', 'USAGE') as allowed`;
        expect(schema[0]!.allowed).toBe(false);
        await expect(sql.begin(async (tx) => {
          await tx.unsafe(`set local role ${role}`);
          if (signature.includes("sync_due_at")) await tx`select private.sync_due_at('2026-07-01T05:00:00Z'::timestamptz)`;
          else if (signature.includes("if_due")) await tx`select private.trigger_scheduled_sync_if_due('2026-07-01T05:00:00Z'::timestamptz)`;
          else await tx`select private.trigger_scheduled_sync()`;
        }), `${signature}: ${role}`).rejects.toThrow();
      }
    }
    for (const key of [credentials.publishableKey, serviceRoleJwt]) {
      for (const profile of ["public", "private"]) {
        for (const name of ["trigger_scheduled_sync", "sync_due_at", "trigger_scheduled_sync_if_due"]) {
          const response = await fetch(`${API_URL}/rest/v1/rpc/${name}`, {
            method: "POST",
            headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Profile": profile },
            body: name === "sync_due_at" ? JSON.stringify({ p_at: "2026-07-01T05:00:00Z" }) : "{}",
          });
          expect(response.status, `${name}: ${profile}`).toBe(profile === "public" ? 404 : 406);
        }
      }
    }
    const rows = await sql<{ id: string }[]>`select id from public.sync_runs`;
    expect(rows).toHaveLength(initialRunIds.size);
  });
});
