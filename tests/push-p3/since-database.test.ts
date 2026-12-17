/** AC17c, from the three activation moments in the spec. Invented fixtures only; every DDL/DML
 * statement is inside an always-rolled-back transaction, including migration replay and attacks. */
import { readFileSync } from "node:fs";
import type { Sql, TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, provision } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { await sql?.end({ timeout: 5 }); });
const OLD = "2026-01-01T00:00:00.000000Z";
const LATER = "2026-02-01T00:00:00.000000Z";

async function member(tx: TransactionSql) {
  const id = await createUser(tx, "ac17c");
  await provision(tx, id);
  return id;
}
async function stamp(tx: TransactionSql, id: string) {
  return (await tx`select large_spend_since::text as stamp from public.notification_settings where user_id = ${id}`)[0]!.stamp;
}
async function now(tx: TransactionSql) {
  return (await tx`select now()::text as stamp`)[0]!.stamp;
}
// Arrange historical states that the new triggers correctly prohibit a caller from choosing.
async function historical(tx: TransactionSql, id: string, global: string | null, personal: string | null) {
  await tx`alter table private.notify_settings disable trigger notify_settings_stamp_enabled_at`;
  await tx`update private.notify_settings set enabled_at = ${global}::timestamptz`;
  await tx`alter table private.notify_settings enable trigger notify_settings_stamp_enabled_at`;
  await tx`alter table public.notification_settings disable trigger notification_settings_stamp_large_spend_since`;
  await tx`update public.notification_settings set large_spend_since = ${personal}::timestamptz where user_id = ${id}`;
  await tx`alter table public.notification_settings enable trigger notification_settings_stamp_large_spend_since`;
}
async function effective(tx: TransactionSql, id: string) {
  await become(tx, "service_role", null);
  const [r] = await tx`select large_spend_since::text as stamp from public.notification_settings_effective() where user_id = ${id}`;
  await becomeOwner(tx);
  return r!.stamp;
}

describe("AC17c: database-owned activation moments", () => {
  it("authenticated aal2 INSERT and UPSERT cannot choose an earlier, later or null moment", async () => inRolledBackTransaction(sql, async (tx) => {
    for (const forged of [OLD, "2099-01-01T00:00:00Z", null]) {
      const id = await member(tx);
      // #212 N1: a first row at the default threshold keeps the global switch's last-on moment (was: now()).
      // The global moment is set to LATER, distinct from every forged value, so the forgery is still visible.
      await tx`alter table private.notify_settings disable trigger notify_settings_stamp_enabled_at`;
      await tx`update private.notify_settings set enabled_at = ${LATER}::timestamptz`;
      await tx`alter table private.notify_settings enable trigger notify_settings_stamp_enabled_at`;
      await become(tx, "authenticated", id);
      await tx`insert into public.notification_settings (user_id, large_spend_since,new_rows,broken,deadline,month_ready,new_rows_mode,large_spend_threshold_minor,currency,large_spend) values (${id}, ${forged}::timestamptz,true,true,true,true,'per_sync',100000,'PLN',true)`;
      expect(await stamp(tx, id)).toBe((await tx`select ${LATER}::timestamptz::text as stamp`)[0]!.stamp);
      await becomeOwner(tx);
      await historical(tx, id, OLD, OLD);
      await become(tx, "authenticated", id);
      await tx`insert into public.notification_settings (user_id, large_spend_since,new_rows,broken,deadline,month_ready,new_rows_mode,large_spend_threshold_minor,currency,large_spend) values (${id}, ${forged}::timestamptz,true,true,true,true,'per_sync',100000,'PLN',true)
        on conflict (user_id) do update set large_spend_since = excluded.large_spend_since`;
      expect(await stamp(tx, id)).toBe((await tx`select ${OLD}::timestamptz::text as stamp`)[0]!.stamp);
      for (const value of [OLD, "2099-01-01T00:00:00Z", null]) {
        await tx`update public.notification_settings set large_spend_since = ${value}::timestamptz where user_id = ${id}`;
        expect(await stamp(tx, id)).toBe((await tx`select ${OLD}::timestamptz::text as stamp`)[0]!.stamp);
      }
      await becomeOwner(tx);
    }
  }));

  it("authenticated UPDATE stamps turning on and lowering; raising, switching off, unchanged threshold and unrelated edits preserve the moment", async () => inRolledBackTransaction(sql, async (tx) => {
    const id = await member(tx);
    await tx`insert into public.notification_settings (user_id,new_rows,broken,deadline,month_ready,new_rows_mode,large_spend_threshold_minor,currency,large_spend) values (${id},true,true,true,true,'per_sync',100000,'PLN',true)`;
    for (const [change, moves] of [
      ["large_spend_threshold_minor = 50000", true],
      ["large_spend_threshold_minor = 200000", false],
      ["large_spend_threshold_minor = 100000", false],
      ["large_spend = false", false],
      ["new_rows = false", false],
      ["large_spend = true", true],
    ] as const) {
      await tx`update public.notification_settings set large_spend = ${change === "large_spend = true" ? false : true}, large_spend_threshold_minor = 100000 where user_id = ${id}`;
      await historical(tx, id, OLD, OLD);
      await become(tx, "authenticated", id);
      await tx.unsafe(`update public.notification_settings set ${change}, large_spend_since = '${OLD}' where user_id = '${id}'`);
      const expected = moves ? await now(tx) : (await tx`select ${OLD}::timestamptz::text as stamp`)[0]!.stamp;
      expect(await stamp(tx, id), change).toBe(expected);
      await becomeOwner(tx);
    }
  }));

  it("false INSERT has no personal moment; enabling via UPSERT stamps now despite a forged value", async () => inRolledBackTransaction(sql, async (tx) => {
    const id = await member(tx);
    await become(tx, "authenticated", id);
    await tx`insert into public.notification_settings (user_id, large_spend, large_spend_since,new_rows,broken,deadline,month_ready,new_rows_mode,large_spend_threshold_minor,currency) values (${id}, false, ${OLD},true,true,true,true,'per_sync',100000,'PLN')`;
    expect(await stamp(tx, id)).toBeNull();
    await tx`insert into public.notification_settings (user_id, large_spend, large_spend_since,new_rows,broken,deadline,month_ready,new_rows_mode,large_spend_threshold_minor,currency) values (${id}, true, ${OLD},true,true,true,true,'per_sync',100000,'PLN')
      on conflict (user_id) do update set large_spend = excluded.large_spend, large_spend_since = excluded.large_spend_since`;
    expect(await stamp(tx, id)).toBe(await now(tx));
  }));

  it("no application role can delete/reinsert, disable a trigger, or write the global switch; service_role cannot write personal stamps", async () => inRolledBackTransaction(sql, async (tx) => {
    const id = await member(tx);
    await tx`insert into public.notification_settings (user_id,new_rows,broken,deadline,month_ready,new_rows_mode,large_spend_threshold_minor,currency,large_spend) values (${id},true,true,true,true,'per_sync',100000,'PLN',true)`;
    const inserted = await stamp(tx, id); // #212 N1: the global moment, not now(); what matters here is that it does not move
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await become(tx, role, id);
      for (const query of [
        "update private.notify_settings set enabled = true, enabled_at = '2000-01-01'",
        "delete from private.notify_settings",
        "insert into private.notify_settings (singleton, enabled, enabled_at) values (true,true,'2000-01-01')",
        `delete from public.notification_settings where user_id = '${id}'`,
        "alter table public.notification_settings disable trigger notification_settings_stamp_large_spend_since",
      ]) expect((await attempt(tx, (sp) => sp.unsafe(query))).code, `${role}: ${query}`).toBe("42501");
      if (role !== "authenticated") {
        for (const query of [
          `update public.notification_settings set large_spend_since = '${OLD}' where user_id = '${id}'`,
          `insert into public.notification_settings (user_id,large_spend_since,new_rows,broken,deadline,month_ready,new_rows_mode,large_spend_threshold_minor,currency,large_spend) values ('${id}','${OLD}',true,true,true,true,'per_sync',100000,'PLN',true) on conflict (user_id) do update set large_spend_since = excluded.large_spend_since`,
        ]) expect((await attempt(tx, (sp) => sp.unsafe(query))).code, role).toBe("42501");
      }
      await becomeOwner(tx);
    }
    expect(await stamp(tx, id)).toBe(inserted);
  }));

  it("owner re-insert cannot backdate either stamp; global false→true with forged enabled_at stamps now, true→true/off preserve it", async () => inRolledBackTransaction(sql, async (tx) => {
    const id = await member(tx);
    for (const enabled of [false, true]) {
      await tx`delete from private.notify_settings`;
      await tx`insert into private.notify_settings (singleton,enabled,enabled_at) values (true,${enabled},${OLD})`;
      expect((await tx`select enabled_at::text as stamp from private.notify_settings`)[0]!.stamp).toBe(enabled ? await now(tx) : null);
    }
    await tx`update private.notify_settings set enabled = false`;
    await tx`update private.notify_settings set enabled = true, enabled_at = ${OLD}`;
    const global = (await tx`select enabled_at::text as stamp from private.notify_settings`)[0]!.stamp;
    expect(global).toBe(await now(tx));
    for (const enabled of [true, false]) {
      await tx`update private.notify_settings set enabled = ${enabled}, enabled_at = '2099-01-01'`;
      expect((await tx`select enabled_at::text as stamp from private.notify_settings`)[0]!.stamp).toBe(global);
    }
    await tx`insert into public.notification_settings (user_id,large_spend_since,new_rows,broken,deadline,month_ready,new_rows_mode,large_spend_threshold_minor,currency,large_spend) values (${id},${OLD},true,true,true,true,'per_sync',100000,'PLN',true)`;
    await tx`delete from public.notification_settings where user_id = ${id}`;
    await tx`insert into public.notification_settings (user_id,large_spend_since,new_rows,broken,deadline,month_ready,new_rows_mode,large_spend_threshold_minor,currency,large_spend) values (${id},${OLD},true,true,true,true,'per_sync',100000,'PLN',true)`;
    expect(await stamp(tx, id)).toBe(await now(tx));
  }));

  it("effective = latest global/on/lowering moment, no row = global only; either unknown moment fails closed", async () => inRolledBackTransaction(sql, async (tx) => {
    const id = await member(tx);
    await tx`delete from private.notify_settings`;
    await tx`insert into private.notify_settings (singleton,enabled) values (true,false)`;
    expect(await effective(tx, id)).toBeNull(); // switch never turned on
    await tx`update private.notify_settings set enabled = true`;
    expect(await effective(tx, id)).toBe(await now(tx)); // no personal row
    await tx`insert into public.notification_settings (user_id,new_rows,broken,deadline,month_ready,new_rows_mode,large_spend_threshold_minor,currency,large_spend) values (${id},true,true,true,true,'per_sync',100000,'PLN',true)`;
    for (const [global, personal, expected] of [
      [OLD, LATER, LATER], [LATER, OLD, LATER], [OLD, OLD, OLD],
      [null, OLD, null], [OLD, null, null], [null, null, null],
    ]) {
      await historical(tx, id, global!, personal!);
      const want = (await tx`select ${expected!}::timestamptz::text as stamp`)[0]!.stamp;
      expect(await effective(tx, id), `${global}/${personal}`).toBe(want);
    }
  }));

  it("migration backfills existing ON rows at migration time, OFF rows remain unknown, and pre-existing purchases remain earlier", async () => inRolledBackTransaction(sql, async (tx) => {
    const on = await member(tx), off = await member(tx);
    await tx`insert into public.notification_settings (user_id,large_spend,new_rows,broken,deadline,month_ready,new_rows_mode,large_spend_threshold_minor,currency) values (${on},true,true,true,true,true,'per_sync',100000,'PLN'),(${off},false,true,true,true,true,'per_sync',100000,'PLN')`;
    await tx`update private.notify_settings set enabled = true`;
    // Return to the immediately preceding schema within the rollback, then replay the actual file.
    await tx`drop function public.notification_settings_effective()`;
    await tx`alter table private.notify_settings drop column enabled_at`;
    await tx`alter table public.notification_settings drop column large_spend_since`;
    await tx`drop trigger notify_settings_stamp_enabled_at on private.notify_settings`;
    await tx`drop trigger notification_settings_stamp_large_spend_since on public.notification_settings`;
    await tx`drop function private.notify_settings_stamp_enabled_at()`;
    await tx`drop function private.notification_settings_stamp_large_spend_since()`;
    // The previous return type only needs to exist for DROP in the new migration.
    await tx`create function public.notification_settings_effective() returns void language sql as 'select'`;
    await tx.unsafe(readFileSync(new URL("../../supabase/migrations/20261025180000_notify_large_spend_since.sql", import.meta.url), "utf8"));
    expect(await stamp(tx, on)).toBe(await now(tx));
    expect(await stamp(tx, off)).toBeNull();
    expect(await effective(tx, on)).toBe(await now(tx));
    expect(await effective(tx, off)).toBeNull();
    expect((await tx`select enabled_at = now() and enabled_at > ${OLD}::timestamptz as ok from private.notify_settings`)[0]!.ok).toBe(true);
  }));
});
