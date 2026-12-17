/**
 * #148 P2 — AC8 and the member's read path (migration 20261025150000): `my_notification_settings()`
 * gives a member their own settings, or AC8's defaults („every kind on, (a) per sync, the threshold
 * 1 000 zł”) when they never changed one; aal1 sessions and non-members get nothing; AC7 — never the
 * other member's row. The defaults exist once in SQL: the sender's `notification_settings_effective()`
 * reads the same function. Invented users; every test runs in a transaction that is rolled back.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, provision } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { await sql?.end({ timeout: 5 }); });

/** AC8, in the spec's words, as the columns P1 names them. */
const AC8 = {
  new_rows: true, broken: true, deadline: true, large_spend: true, month_ready: true,
  new_rows_mode: "per_sync", large_spend_threshold_minor: "100000", currency: "PLN",
};

async function users(tx: TransactionSql) {
  const a = await createUser(tx, "p2-a"), b = await createUser(tx, "p2-b"), outsider = await createUser(tx, "p2-outsider");
  await provision(tx, a); await provision(tx, b);
  return { a, b, outsider };
}
async function storeRow(tx: TransactionSql, user: string, values: { on: boolean; mode: string; threshold: number }) {
  await tx`insert into public.notification_settings (user_id,new_rows,broken,deadline,large_spend,month_ready,new_rows_mode,large_spend_threshold_minor)
    values (${user},${values.on},${!values.on},${values.on},${!values.on},${values.on},${values.mode},${values.threshold})`;
}
async function mine(tx: TransactionSql, user: string | null, role: "authenticated" | "anon" | "service_role" = "authenticated", aal: "aal1" | "aal2" = "aal2") {
  await become(tx, role, user, aal);
  const result = await attempt(tx, (sp) => sp`select * from public.my_notification_settings()`);
  await becomeOwner(tx);
  return result;
}

it("AC8: a member with no row gets exactly one row of AC8's defaults", async () => inRolledBackTransaction(sql, async (tx) => {
  const { a } = await users(tx);
  const result = await mine(tx, a);
  expect(result.refused).toBe(false);
  expect(result.rows).toHaveLength(1);
  expect({ ...result.rows[0] }).toEqual(AC8);
}));

it("AC7/AC8: a member with a row gets their own values; the other member, with no row, still gets the defaults — never A's", async () => inRolledBackTransaction(sql, async (tx) => {
  const { a, b } = await users(tx);
  await storeRow(tx, a, { on: false, mode: "daily", threshold: 250_000 });
  expect((await mine(tx, a)).rows.map((r) => ({ ...r }))).toEqual([{
    new_rows: false, broken: true, deadline: false, large_spend: true, month_ready: false,
    new_rows_mode: "daily", large_spend_threshold_minor: "250000", currency: "PLN",
  }]);
  expect((await mine(tx, b)).rows.map((r) => ({ ...r }))).toEqual([AC8]);
}));

it("AC7: with both rows stored, each member reads only their own", async () => inRolledBackTransaction(sql, async (tx) => {
  const { a, b } = await users(tx);
  await storeRow(tx, a, { on: false, mode: "daily", threshold: 300 });
  await storeRow(tx, b, { on: true, mode: "per_sync", threshold: 900_000 });
  expect((await mine(tx, a)).rows.map((r) => r.large_spend_threshold_minor)).toEqual(["300"]);
  expect((await mine(tx, b)).rows.map((r) => r.large_spend_threshold_minor)).toEqual(["900000"]);
}));

it("aal1 sessions and signed-in non-members get no row (not even the defaults); anon and service_role are refused", async () => inRolledBackTransaction(sql, async (tx) => {
  const { a, outsider } = await users(tx);
  await storeRow(tx, a, { on: false, mode: "daily", threshold: 12_300 });
  await storeRow(tx, outsider, { on: false, mode: "daily", threshold: 45_600 });
  for (const [label, result] of [
    ["member at aal1", await mine(tx, a, "authenticated", "aal1")],
    ["non-member at aal2", await mine(tx, outsider)],
    ["non-member at aal1", await mine(tx, outsider, "authenticated", "aal1")],
  ] as const) {
    expect(result.refused, label).toBe(false);
    expect(result.rows, label).toEqual([]);
  }
  for (const [role, user] of [["anon", null], ["service_role", null]] as const) {
    const result = await mine(tx, user, role);
    expect(result.code, role).toBe("42501");
  }
  // A former member: the membership row removed, the settings row left behind.
  await tx`delete from public.household_members where user_id = ${a}`;
  expect((await mine(tx, a)).rows).toEqual([]);
}));

it("the read path is SECURITY INVOKER and executable by authenticated only; no new definer is open to members", async () => inRolledBackTransaction(sql, async (tx) => {
  const rows = await tx`select p.proname, p.prosecdef,
      has_function_privilege('anon', p.oid, 'execute') as anon,
      has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
      has_function_privilege('service_role', p.oid, 'execute') as service
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('my_notification_settings', 'notification_settings_effective')
    order by p.proname`;
  expect(rows.map((r) => ({ ...r }))).toEqual([
    { proname: "my_notification_settings", prosecdef: false, anon: false, authenticated: true, service: false },
    { proname: "notification_settings_effective", prosecdef: true, anon: false, authenticated: false, service: true },
  ]);
}));

it("one copy of the defaults: replacing the single defaults source changes both the member's and the sender's reader", async () => inRolledBackTransaction(sql, async (tx) => {
  const { a, b } = await users(tx);
  // Find the one function both readers draw their defaults from, by what it returns — not by its name.
  const sources = await tx`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f' and p.proname <> 'my_notification_settings' and p.proname <> 'notification_settings_effective'
      and pg_get_functiondef(p.oid) ilike '%per_sync%' and pg_get_functiondef(p.oid) ilike '%100000%'`;
  expect(sources.map((r) => r.proname)).toEqual(["notification_settings_defaults"]);
  // Neither reader carries the defaults' values itself.
  for (const name of ["my_notification_settings", "notification_settings_effective"]) {
    const [def] = await tx`select pg_get_functiondef(p.oid) as def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = ${name}`;
    expect(def!.def as string, name).not.toMatch(/100000|'per_sync'|'daily'/);
  }
  // Behaviour, not text: change the one source inside this transaction; both readers follow it.
  await tx.unsafe(`create or replace function public.notification_settings_defaults()
    returns table (new_rows boolean, broken boolean, deadline boolean, large_spend boolean, month_ready boolean,
      new_rows_mode text, large_spend_threshold_minor bigint, currency char(3))
    language sql immutable security invoker set search_path = ''
    as $$ select false, true, false, true, false, 'daily'::text, 777700::bigint, 'PLN'::char(3); $$`);
  const changed = { new_rows: false, broken: true, deadline: false, large_spend: true, month_ready: false, new_rows_mode: "daily", large_spend_threshold_minor: "777700", currency: "PLN" };
  expect((await mine(tx, a)).rows.map((r) => ({ ...r }))).toEqual([changed]);
  await become(tx, "service_role", null);
  const effective = await tx`select * from public.notification_settings_effective() where user_id in (${a}, ${b})`;
  await becomeOwner(tx);
  const globalSince = (await tx`select enabled_at from private.notify_settings`)[0]!.enabled_at;
  expect(effective.map((r) => ({ ...r, user_id: undefined }))).toEqual([{ ...changed, user_id: undefined, large_spend_since: globalSince }, { ...changed, user_id: undefined, large_spend_since: globalSince }]);
}));

it("the sender's reader still answers AC8 for a member with no row after the re-creation", async () => inRolledBackTransaction(sql, async (tx) => {
  const { a, b } = await users(tx);
  await storeRow(tx, a, { on: false, mode: "daily", threshold: 5_000 });
  await become(tx, "service_role", null);
  const rows = await tx`select * from public.notification_settings_effective() where user_id in (${a}, ${b})`;
  await becomeOwner(tx);
  const globalSince = (await tx`select enabled_at from private.notify_settings`)[0]!.enabled_at;
  expect({ ...rows.find((r) => r.user_id === b) }).toEqual({ user_id: b, ...AC8, large_spend_since: globalSince });
  expect(rows.find((r) => r.user_id === a)).toMatchObject({ new_rows: false, new_rows_mode: "daily", large_spend_threshold_minor: "5000" });
}));

it("settings writes the database enforces: threshold > 0 and a known mode; a member writes only their own row", async () => inRolledBackTransaction(sql, async (tx) => {
  const { a, b } = await users(tx);
  await storeRow(tx, a, { on: true, mode: "per_sync", threshold: 100_000 });
  await storeRow(tx, b, { on: true, mode: "per_sync", threshold: 100_000 });
  await become(tx, "authenticated", a);
  for (const [label, run] of [
    ["zero", (sp: TransactionSql) => sp`update public.notification_settings set large_spend_threshold_minor = 0 where user_id = ${a}`],
    ["negative", (sp: TransactionSql) => sp`update public.notification_settings set large_spend_threshold_minor = -100 where user_id = ${a}`],
    ["weekly", (sp: TransactionSql) => sp`update public.notification_settings set new_rows_mode = 'weekly' where user_id = ${a}`],
  ] as const) expect((await attempt(tx, run)).code, label).toBe("23514");
  expect((await tx`update public.notification_settings set deadline = false where user_id = ${b}`).count).toBe(0);
  await becomeOwner(tx);
  expect((await tx`select deadline from public.notification_settings where user_id = ${b}`)[0]!.deadline).toBe(true);
}));
