/** #269 independent W1–W6 checks. W7 is the separately recorded `npm run db:reset`.
 * Vault values and pg_net requests are never committed: rollback prevents even the
 * reserved .invalid URLs from being sent. Only the missing-secret cron probe commits.
 */
import { readFileSync } from "node:fs";
import type { Sql, TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_ROLES, attempt, connect, inRolledBackTransaction } from "../rls/support.ts";

const sourcePath = new URL("../../supabase/migrations/20261120100000_warm_ping_experiment.sql", import.meta.url);
const source = readFileSync(process.env.FINHUB_WARM_MUTATION_FILE ?? sourcePath, "utf8");
const url = "https://warm.invalid/login";
const due = "2026-11-21T05:30:00Z";
const notDue = "2026-11-21T05:29:59Z";
const secret = "finhub_warm_url";
const days = ["2026-11-21", "2026-01-15", "2026-07-15", "2026-03-29", "2026-10-25"];
let sql: Sql;

beforeAll(async () => {
  sql = await connect();
  expect(await sql`select name from vault.secrets`).toHaveLength(0);
});
afterAll(async () => {
  if (!sql) return;
  try { expect(await sql`select name from vault.secrets`).toHaveLength(0); }
  finally { await sql.end({ timeout: 5 }); }
});

async function check(body: (tx: TransactionSql) => Promise<void>): Promise<void> {
  await inRolledBackTransaction(sql, async (tx) => {
    if (process.env.FINHUB_WARM_MUTATION_FILE) {
      // Mutations are copied outside the repository, installed only in this rollback.
      await tx.unsafe(source.replace(/create function /g, "create or replace function "));
    }
    await body(tx);
  });
}
async function fill(tx: TransactionSql, value = url): Promise<void> {
  await tx`select vault.create_secret(${value}, ${secret})`;
}
async function queued(tx: TransactionSql) {
  return tx<{ id: string; method: string; url: string; headers: Record<string, string>; timeout_milliseconds: number }[]>`
    select id, method, url, headers, timeout_milliseconds from net.http_request_queue order by id`;
}
async function fire(tx: TransactionSql, at: string): Promise<void> {
  // A text cast prevents postgres.js from trying to parse named zones as JS Dates.
  await tx`select private.trigger_warm_ping_if_due(${at}::text::timestamptz)`;
}

describe("#269 warm-ping", () => {
  it("W1: exactly one active postgres job, exact schedule and stored command (default clock)", async () => check(async (tx) => {
    expect(await tx`select schedule, command, username, active from cron.job where jobname = 'finhub-warm-ping'`)
      .toEqual([{ schedule: "*/5 * * * *", command: "select private.trigger_warm_ping_if_due();", username: "postgres", active: true }]);
    const [meta] = await tx`select pronargdefaults from pg_proc where oid = 'private.trigger_warm_ping_if_due(timestamptz)'::regprocedure`;
    expect(meta!.pronargdefaults).toBe(1);
    // Default invocation must agree with an explicit now() in the same transaction.
    await fill(tx);
    const before = (await queued(tx)).length;
    await tx`select private.trigger_warm_ping_if_due()`;
    const delta = (await queued(tx)).length - before;
    await tx`select private.trigger_warm_ping_if_due(now())`;
    expect((await queued(tx)).length - before).toBe(2 * delta);
  }));

  it.each(days)("W2: %s Warsaw boundaries on both sides, including subsecond precision", async (day) => check(async (tx) => {
    await fill(tx);
    for (const [clock, expected] of [
      ["06:29:59", 0], ["06:29:59.999999", 0], ["06:30:00", 1],
      ["22:59:59", 1], ["22:59:59.999999", 1], ["23:00:00", 0],
    ] as const) {
      const before = (await queued(tx)).length;
      await fire(tx, `${day} ${clock} Europe/Warsaw`);
      expect((await queued(tx)).length - before, `${day} ${clock} Warsaw`).toBe(expected);
    }
  }));

  it.each(days)("W2: every five-minute firing for the whole Warsaw day %s queues exactly 198, at the right instants", async (day) => check(async (tx) => {
    await fill(tx);
    const instants = await tx<{ at: Date }[]>`
      select at from generate_series(
        ${`${day} 00:00 Europe/Warsaw`}::text::timestamptz,
        ((${day}::text::date + 1)::timestamp at time zone 'Europe/Warsaw') - interval '5 minutes',
        interval '5 minutes') at`;
    expect(instants).toHaveLength(day === "2026-03-29" ? 276 : day === "2026-10-25" ? 300 : 288);
    // Expectations use Node's Warsaw clock, not the SQL gate's expression.
    const wallClock = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Warsaw", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    let dueCount = 0;
    for (const { at } of instants) {
      const wall = wallClock.format(at);
      const expected = wall >= "06:30" && wall < "23:00" ? 1 : 0;
      const before = (await queued(tx)).length;
      await fire(tx, at.toISOString());
      expect((await queued(tx)).length - before, `${at.toISOString()} (${wall} Warsaw)`).toBe(expected);
      dueCount += expected;
    }
    // 16.5 hours * 12, independent of the 23/25-hour calendar day.
    expect(dueCount).toBe(198);
    expect(await queued(tx)).toHaveLength(198);
  }), 20000);

  // The experiment's end date (2026-11-28) was dropped by 20261211150100_warm_ping_permanent.sql:
  // the window alone decides, on the old end day and in later years alike.
  it("W2: no end date (old end day, later years), non-Warsaw offsets and null clock", async () => check(async (tx) => {
    await fill(tx);
    for (const [at, expected] of [
      ["2026-11-27 22:55 Europe/Warsaw", 1],
      ["2026-11-27 23:59:59.999999 Europe/Warsaw", 0],
      ["2026-11-28 00:00 Europe/Warsaw", 0],
      ["2026-11-28 06:30 Europe/Warsaw", 1],
      ["2026-11-28 22:55 Europe/Warsaw", 1],
      ["2027-07-15 06:29:59 Europe/Warsaw", 0],
      ["2027-07-15 06:30 Europe/Warsaw", 1],
      ["2030-01-15 22:59:59 Europe/Warsaw", 1],
      ["2030-01-15 23:00 Europe/Warsaw", 0],
      ["2026-11-21T11:00:00+05:30", 1], // 06:30 Warsaw
      ["2026-11-20T21:29:59-08:00", 0], // 06:29:59 Warsaw
      ["2026-07-15T06:30:00+00:00", 1],
      ["2026-07-15T21:00:00+00:00", 0], // 23:00 Warsaw
      ["2026-03-29T00:59:59Z", 0], ["2026-03-29T01:00:00Z", 0],
      ["2026-10-25T00:59:59Z", 0], ["2026-10-25T01:00:00Z", 0],
    ] as const) {
      const before = (await queued(tx)).length;
      await fire(tx, at);
      expect((await queued(tx)).length - before, at).toBe(expected);
    }
    const before = await queued(tx);
    await tx`select private.trigger_warm_ping_if_due(null)`;
    expect(await queued(tx)).toEqual(before);
  }));

  it("W3: one queued GET, exact current Vault URL, 10000ms and no credential headers, even with other secrets filled", async () => check(async (tx) => {
    await fill(tx);
    for (const name of ["finhub_publishable_key", "finhub_sync_trigger_secret"]) {
      await tx`select vault.create_secret('INVENTED-NEVER-SEND-THIS', ${name})`;
    }
    for (const value of [url, "https://warm.invalid/changed-login"]) {
      await tx`select vault.update_secret(id, ${value}) from vault.secrets where name = ${secret}`;
      const before = (await queued(tx)).length;
      await fire(tx, due);
      const requests = await queued(tx);
      expect(requests).toHaveLength(before + 1);
      const req = requests.at(-1)!;
      expect(req.method).toBe("GET");
      expect(req.url).toBe(value);
      expect(req.timeout_milliseconds).toBe(10000);
      expect(Object.keys(req.headers).map((k) => k.toLowerCase()))
        .not.toEqual(expect.arrayContaining(["apikey"]));
      for (const key of Object.keys(req.headers)) {
        expect(["apikey", "authorization", "x-finhub-sync-trigger"]).not.toContain(key.toLowerCase());
      }
      expect(req.headers).toEqual({}); // pg_net GET's defaults in this pinned stack
    }
  }));

  // /cto, round 2: the trailing-newline case is a refusal (W4 list below), not a request — the brief's W3 never meant a
  // malformed URL to be sent, and pg_net's own error would carry the value.

  it("W2: session timezone and inherited finhub settings cannot override the gate or Vault URL", async () => check(async (tx) => {
    await fill(tx);
    await tx`set local timezone = 'Pacific/Honolulu'`;
    await tx`select set_config('finhub.warm_url', 'https://attacker.invalid/not-the-vault', true),
      set_config('finhub.pair_hold', 'on', true), set_config('finhub.warm_ping_due', 'true', true)`;
    await fire(tx, notDue);
    expect(await queued(tx)).toHaveLength(0);
    await fire(tx, due);
    expect(await queued(tx)).toHaveLength(1);
    expect((await queued(tx))[0]!.url).toBe(url);
  }));

  // Defect-class sweep: these are all three migration-level pg_net senders found
  // by `git grep -nE 'net.http_(get|post)' -- supabase/migrations`.
  it.each([
    // /cto, round 2: the sync and notify senders are outside #269 (pre-existing, logged on handoff); this file tests
    // only the new one.
    ["warm", "finhub_warm_url", "select private.trigger_warm_ping()"],
  ])("adversarial error redaction class (%s): malformed URL must not escape in an exception", async (_name, urlSecret, call) => check(async (tx) => {
    const value = "https://warm.invalid/INVENTED-PRIVATE-URL-VALUE\n";
    await tx`select vault.create_secret(${value}, ${urlSecret!})`;
    for (const name of ["finhub_publishable_key", "finhub_sync_trigger_secret"]) {
      await tx`select vault.create_secret('INVENTED-NEVER-SEND-THIS', ${name})`;
    }
    const out = await attempt(tx, (sp) => sp.unsafe(call!));
    expect(await queued(tx)).toHaveLength(0);
    expect(out.message ?? "").not.toContain(value);
  }));

  it("W3: not-due with valid or missing Vault queues nothing; a due missing-Vault call is a positive control", async () => check(async (tx) => {
    await fill(tx);
    const before = await queued(tx);
    await fire(tx, notDue);
    expect(await queued(tx)).toEqual(before);
    await tx`delete from vault.secrets where name = ${secret}`;
    await fire(tx, notDue);
    expect(await queued(tx)).toEqual(before);
    const out = await attempt(tx, (sp) => sp`select private.trigger_warm_ping_if_due(${due}::timestamptz)`);
    expect(out.code).toBe("P0001");
    expect(out.message).toContain(secret);
  }));

  it("W3: not-due does not read Vault (exclusive-lock probe, with a due call timing out as positive control)", async () => {
    await inRolledBackTransaction(sql, async (locker) => {
      await locker`lock table vault.secrets in access exclusive mode`;
      await check(async (tx) => {
        await tx`set local statement_timeout = '500ms'`;
        await expect(fire(tx, notDue)).resolves.toBeUndefined();
        await expect(fire(tx, "2026-11-28 23:00 Europe/Warsaw")).resolves.toBeUndefined();
        const out = await attempt(tx, (sp) => sp`select private.trigger_warm_ping_if_due(${due}::timestamptz)`);
        expect(out.code).toBe("57014");
        expect(out.message).toMatch(/statement timeout/);
      });
    });
  });

  it.each([null, "", "http://warm.invalid/private-value", "ftp://warm.invalid/private-value", " https://warm.invalid/private-value", "HTTPS://warm.invalid/private-value",
    "https://warm.invalid/private-value\n", "https://warm.invalid/private value", "https://warm.invalid/private-value\t"])(
    "W4: missing/invalid URL %j raises naming only the secret, and queues nothing", async (value) => check(async (tx) => {
      if (value !== null) await fill(tx, value);
      const before = await queued(tx);
      for (const call of ["select private.trigger_warm_ping()", `select private.trigger_warm_ping_if_due('${due}'::timestamptz)`]) {
        const out = await attempt(tx, (sp) => sp.unsafe(call));
        expect(out.code).toBe("P0001");
        expect(out.message).toContain(secret);
        if (value) expect(out.message).not.toContain(value);
        expect(out.message).not.toContain("private-value");
        expect(await queued(tx)).toEqual(before);
      }
    }));

  it("W4: pg_cron itself records a due missing-secret invocation as failed", async () => {
    const [job] = await sql`select command from cron.job where jobname = 'finhub-warm-ping'`;
    const command = String(job!.command).replace("private.trigger_warm_ping_if_due()", `private.trigger_warm_ping_if_due('${due}'::timestamptz)`);
    expect(command).not.toBe(job!.command);
    const [scheduled] = await sql<{ id: string }[]>`select cron.schedule(${`warm-verifier-${crypto.randomUUID()}`}, '1 second', ${command}) as id`;
    const id = scheduled!.id;
    try {
      const deadline = Date.now() + 15000;
      let failure: { status: string; return_message: string } | undefined;
      while (!failure && Date.now() < deadline) {
        [failure] = await sql<{ status: string; return_message: string }[]>`
          select status, return_message from cron.job_run_details where jobid = ${id} and status = 'failed' order by runid desc limit 1`;
        if (!failure) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(failure?.status).toBe("failed");
      expect(failure?.return_message).toContain(secret);
      expect(await sql`select * from net.http_request_queue`).toHaveLength(0);
    } finally {
      await sql`select cron.unschedule(${id}::bigint)`;
      // Wait for a possible in-flight run before deleting all probe history.
      const deadline = Date.now() + 5000;
      while ((await sql`select 1 from cron.job_run_details where jobid = ${id} and end_time is null`).length && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await sql`delete from cron.job_run_details where jobid = ${id}`;
    }
  }, 25000);

  it.each([...APP_ROLES, "finhub_warm_public_probe"])("W5: %s cannot EXECUTE either function, even if schema USAGE is supplied", async (role) => check(async (tx) => {
    if (role === "finhub_warm_public_probe") {
      await tx`create role finhub_warm_public_probe nologin noinherit`;
      await tx`grant finhub_warm_public_probe to postgres`;
    }
    await fill(tx);
    // Avoid mistaking a schema denial for proof that function EXECUTE was revoked.
    await tx.unsafe(`grant usage on schema private to ${role}`);
    for (const signature of ["private.trigger_warm_ping()", "private.trigger_warm_ping_if_due(timestamptz)"]) {
      const [grant] = await tx`select has_function_privilege(${role}, ${signature}, 'EXECUTE') as allowed`;
      expect(grant!.allowed).toBe(false);
    }
    await tx.unsafe(`set local role ${role}`);
    for (const call of ["select private.trigger_warm_ping()", `select private.trigger_warm_ping_if_due('${due}'::timestamptz)`]) {
      const out = await attempt(tx, (sp) => sp.unsafe(call));
      expect(out.code).toBe("42501");
      expect(out.message).toMatch(/permission denied for function trigger_warm_ping/);
    }
  }));

  it("W5: PUBLIC pseudo-role has no EXECUTE ACL; both definers have an empty search_path", async () => check(async (tx) => {
    for (const signature of ["private.trigger_warm_ping()", "private.trigger_warm_ping_if_due(timestamptz)"]) {
      const [meta] = await tx`select p.prosecdef, p.proconfig, exists (
        select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_execute
        from pg_proc p where p.oid = ${signature}::regprocedure`;
      expect(meta!.public_execute).toBe(false);
      expect(meta!.prosecdef).toBe(true);
      expect(meta!.proconfig).toContain('search_path=""');
    }
  }));

  it("W6: other job rows match their migrations and stay byte-for-byte unchanged; no table or Vault secret added", async () => inRolledBackTransaction(sql, async (tx) => {
    // Remove only the new objects, then measure before/after actually replaying the migration.
    await tx`select cron.unschedule(jobid) from cron.job where jobname = 'finhub-warm-ping'`;
    await tx`drop function private.trigger_warm_ping_if_due(timestamptz)`;
    await tx`drop function private.trigger_warm_ping()`;
    const oldJobs = await tx`select * from cron.job order by jobid`;
    for (const [name, schedule, command] of [
      ["finhub-sync", "0 5,6,11,12,18,19 * * *", "select private.trigger_scheduled_sync_if_due();"],
      ["finhub-notify-checks", "10 5,6,11,12,18,19 * * *", "select private.trigger_notify_checks_if_due();"],
    ]) {
      expect(oldJobs.filter((j) => j.jobname === name)).toHaveLength(1);
      expect(oldJobs.find((j) => j.jobname === name)).toMatchObject({ schedule, command, username: "postgres", active: true });
    }
    const tables = await tx`select * from pg_tables order by schemaname, tablename`;
    const vault = await tx`select * from vault.secrets order by id`;
    const functions = await tx`select oid, pg_get_functiondef(oid) as definition from pg_proc where pronamespace = 'private'::regnamespace order by oid`;
    await tx.unsafe(source);
    expect(await tx`select * from cron.job where jobname <> 'finhub-warm-ping' order by jobid`).toEqual(oldJobs);
    expect(await tx`select * from pg_tables order by schemaname, tablename`).toEqual(tables);
    expect(await tx`select * from vault.secrets order by id`).toEqual(vault);
    expect(await tx`select oid, pg_get_functiondef(oid) as definition from pg_proc where pronamespace = 'private'::regnamespace and proname not in ('trigger_warm_ping', 'trigger_warm_ping_if_due') order by oid`).toEqual(functions);
    expect(await tx`select 1 from cron.job where jobname = 'finhub-warm-ping'`).toHaveLength(1);
  }));
});
