/**
 * #150 P4 verifier: the notify-checks schedule in the database (spec §4.2 "Checks run after each
 * scheduled sync (07:00, 13:00, 20:00); (a)'s digest and (f) only at the one after 20:00"; brief: a
 * few minutes after, DST-aware like the sync's job). Every test runs in a rolled-back transaction:
 * Vault secrets and queued pg_net requests are created and discarded, never committed, so nothing
 * is ever sent. Invented values only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";

import { attempt, become, connect, inRolledBackTransaction } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => {
  sql = await connect();
});
afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

const URL_SENTINEL = "http://invented-notify-url.example.invalid/functions/v1/notify-checks";
const KEY_SENTINEL = "sb_publishable_INVENTED_KEY_VALUE_123";
const SECRET_SENTINEL = "INVENTED-TRIGGER-SECRET-VALUE-456";

async function fillVault(tx: TransactionSql, only?: string[]): Promise<void> {
  const all: [string, string][] = [
    ["finhub_notify_checks_url", URL_SENTINEL],
    ["finhub_publishable_key", KEY_SENTINEL],
    ["finhub_sync_trigger_secret", SECRET_SENTINEL],
  ];
  for (const [name, value] of all) {
    if (only && !only.includes(name)) continue;
    await tx`select vault.create_secret(${value}, ${name})`;
  }
}

async function queued(tx: TransactionSql): Promise<{ url: string; headers: Record<string, string>; body: { evening: unknown } }[]> {
  const rows = await tx<{ url: string; headers: Record<string, string>; body: string }[]>`
    select url, headers, convert_from(body, 'UTF8') as body from net.http_request_queue
    where url = ${URL_SENTINEL} order by id`;
  return rows.map((r) => ({ url: r.url, headers: r.headers, body: JSON.parse(r.body) }));
}

/** The Warsaw wall clock of an instant, computed in Node (not by the database under test). */
const WARSAW = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Warsaw", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

describe("the cron job", () => {
  it("fires at minute 10 of exactly the UTC hours that can be 07, 13 or 20 in Warsaw (CET or CEST), as postgres", async () => {
    const [job] = await sql<{ schedule: string; command: string; username: string; active: boolean }[]>`
      select schedule, command, username, active from cron.job where jobname = 'finhub-notify-checks'`;
    expect(job).toBeDefined();
    const expectedHours = [...new Set([7, 13, 20].flatMap((h) => [h - 1, h - 2]))].sort((a, b) => a - b);
    const [minute, hours, dom, month, dow] = job!.schedule.split(" ");
    expect(minute).toBe("10");
    expect([dom, month, dow]).toEqual(["*", "*", "*"]);
    expect(hours!.split(",").map(Number)).toEqual(expectedHours);
    expect(job!.command.trim()).toBe("select private.trigger_notify_checks_if_due();");
    expect(job!.username).toBe("postgres");
    expect(job!.active).toBe(true);
  });

  it("the sync's own job is unchanged (minute 0, same hours)", async () => {
    const [job] = await sql<{ schedule: string }[]>`select schedule from cron.job where jobname = 'finhub-sync'`;
    expect(job!.schedule).toBe("0 5,6,11,12,18,19 * * *");
  });
});

describe("the gate: due at 07:10, 13:10, 20:10 Warsaw; `evening` only at 20", () => {
  const firings = (day: string) => [5, 6, 11, 12, 18, 19].map((h) => `${day}T${String(h).padStart(2, "0")}:10:00.000Z`);
  const days: [string, string][] = [
    ["CET (January)", "2026-01-15"],
    ["CEST (July)", "2026-07-15"],
    ["the autumn change day", "2026-10-25"],
    ["the spring change day", "2027-03-28"],
  ];
  for (const [label, day] of days) {
    it(`${label}: exactly three firings post, the 20:10 one with evening=true`, async () =>
      inRolledBackTransaction(sql, async (tx) => {
        await fillVault(tx);
        const expected: boolean[] = [];
        for (const at of firings(day)) {
          const wall = WARSAW.format(new Date(at));
          const before = (await queued(tx)).length;
          await tx`select private.trigger_notify_checks_if_due(${at}::timestamptz)`;
          const after = await queued(tx);
          const due = ["07:10", "13:10", "20:10"].includes(wall);
          expect(after.length - before, `${at} = ${wall} Warsaw`).toBe(due ? 1 : 0);
          if (due) {
            expected.push(wall === "20:10");
            expect(after.at(-1)!.body).toEqual({ evening: wall === "20:10" });
          }
        }
        expect(expected).toEqual([false, false, true]);
      }));
  }

  it("over a whole year of firings: 3 a day, 1 evening a day", async () =>
    inRolledBackTransaction(sql, async (tx) => {
      await fillVault(tx);
      const [calls] = await tx<{ n: number }[]>`
        select count(*)::int as n from (
          select private.trigger_notify_checks_if_due(d + make_interval(hours => h, mins => 10))
          from generate_series('2026-09-01'::timestamptz at time zone 'UTC', '2027-08-31'::timestamp, interval '1 day') as d,
               unnest(array[5,6,11,12,18,19]) as h
        ) s`;
      expect(calls!.n).toBe(365 * 6);
      const all = await queued(tx);
      expect(all.length).toBe(365 * 3);
      expect(all.filter((r) => r.body.evening === true).length).toBe(365);
    }));

  it("the request carries the gates' headers: the publishable key (apikey and Bearer) and the trigger secret", async () =>
    inRolledBackTransaction(sql, async (tx) => {
      await fillVault(tx);
      await tx`select private.trigger_notify_checks(true)`;
      const [req] = await queued(tx);
      expect(req!.headers["apikey"]).toBe(KEY_SENTINEL);
      expect(req!.headers["Authorization"]).toBe(`Bearer ${KEY_SENTINEL}`);
      expect(req!.headers["X-Finhub-Sync-Trigger"]).toBe(SECRET_SENTINEL);
    }));

  it("a firing that is not due reads no Vault: with an empty Vault it neither raises nor queues", async () =>
    inRolledBackTransaction(sql, async (tx) => {
      await tx`select private.trigger_notify_checks_if_due('2026-01-15T05:10:00Z'::timestamptz)`; // 06:10 CET
      expect((await tx`select count(*)::int as n from net.http_request_queue`)[0]!.n).toBe(0);
    }));
});

describe("a missing Vault secret raises, naming it, never printing a value", () => {
  const names = ["finhub_notify_checks_url", "finhub_publishable_key", "finhub_sync_trigger_secret"];
  for (const missing of names) {
    for (const how of ["absent", "empty"] as const) {
      it(`${missing} ${how} → raises with its name, no value in the message, nothing queued`, async () =>
        inRolledBackTransaction(sql, async (tx) => {
          await fillVault(tx, names.filter((n) => n !== missing));
          if (how === "empty") await tx`select vault.create_secret('', ${missing})`;
          const before = (await tx`select count(*)::int as n from net.http_request_queue`)[0]!.n;
          const out = await attempt(tx, (sp) => sp`select private.trigger_notify_checks_if_due('2026-01-15T19:10:00Z'::timestamptz)`);
          expect(out.refused).toBe(true);
          expect(out.message).toContain(missing);
          for (const value of [URL_SENTINEL, KEY_SENTINEL, SECRET_SENTINEL]) expect(out.message).not.toContain(value);
          expect((await tx`select count(*)::int as n from net.http_request_queue`)[0]!.n).toBe(before);
        }));
    }
  }
});

describe("both private functions are revoked from every application role", () => {
  const fns = ["private.trigger_notify_checks(boolean)", "private.trigger_notify_checks_if_due(timestamptz)"];
  for (const fn of fns) {
    it(`${fn}: no EXECUTE for public, anon, authenticated, service_role`, async () => {
      for (const role of ["public", "anon", "authenticated", "service_role"]) {
        const [row] = await sql<{ ok: boolean }[]>`select has_function_privilege(${role}, ${fn}, 'execute') as ok`;
        expect(row!.ok, role).toBe(false);
      }
      const [meta] = await sql<{ acl: string | null }[]>`select proacl::text as acl from pg_proc where oid = ${fn}::regprocedure`;
      const acl = meta!.acl;
      expect(acl).not.toBeNull();
      expect(acl).not.toMatch(/(^|[{,])=X/); // PUBLIC
      expect(acl).not.toMatch(/(anon|authenticated|service_role)=/);
    });
  }

  for (const role of ["anon", "authenticated", "service_role"] as const) {
    it(`${role} calling the gate or the call is refused 42501`, async () =>
      inRolledBackTransaction(sql, async (tx) => {
        await fillVault(tx);
        await become(tx, role, role === "authenticated" ? crypto.randomUUID() : null);
        const one = await attempt(tx, (sp) => sp`select private.trigger_notify_checks(true)`);
        const two = await attempt(tx, (sp) => sp`select private.trigger_notify_checks_if_due('2026-01-15T19:10:00Z'::timestamptz)`);
        expect(one.code).toBe("42501");
        expect(two.code).toBe("42501");
      }));
  }
});

describe("the backups grant: service_role reads id and ran_at only, and writes nothing", () => {
  it("column privileges", async () => {
    const rows = await sql<{ column_name: string; privilege_type: string }[]>`
      select column_name, privilege_type from information_schema.column_privileges
      where table_schema = 'public' and table_name = 'backups' and grantee = 'service_role' order by 1, 2`;
    expect(rows.map((r) => `${r.column_name}:${r.privilege_type}`)).toEqual(["id:SELECT", "ran_at:SELECT"]);
    const table = await sql`select privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and table_name = 'backups' and grantee = 'service_role'`;
    expect(table).toHaveLength(0);
  });

  it("as service_role: id, ran_at readable; file_name, row_counts refused; insert refused", async () =>
    inRolledBackTransaction(sql, async (tx) => {
      await tx`insert into public.backups (file_name, encrypted_size_bytes, row_counts) values ('wymyslony.age', 1, '{}'::jsonb)`;
      await become(tx, "service_role", null);
      expect((await attempt(tx, (sp) => sp`select id, ran_at from public.backups`)).rowCount).toBe(1);
      expect((await attempt(tx, (sp) => sp`select file_name from public.backups`)).code).toBe("42501");
      expect((await attempt(tx, (sp) => sp`select row_counts from public.backups`)).code).toBe("42501");
      expect((await attempt(tx, (sp) => sp`insert into public.backups (file_name, encrypted_size_bytes, row_counts) values ('x', 1, '{}'::jsonb)`)).code).toBe("42501");
    }));
});
