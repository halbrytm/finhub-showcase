/**
 * #212 N1, N2, N4 (Codex review A7-3) — spec .ai/specs/2026-10-24-push-notifications.md AC17c: (e) is
 * active from "the later of the moment the global switch was last turned on, the member turned (e) on,
 * and the member last lowered their threshold". AC8: a member with no row has every kind on at 1 000 zł.
 * So a member's FIRST settings row that does not itself turn (e) on and does not lower the threshold
 * leaves the global moment as the start; only a first row below 1 000 zł is a lowering (now()).
 *
 * Expectations come from those sentences, not from the trigger. Every statement runs inside a
 * transaction that is always rolled back (tests/rls/support.ts); nothing is committed. Invented users.
 */
import { readFileSync } from "node:fs";
import type { Sql, TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, provision } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { await sql?.end({ timeout: 5 }); });

const DEFAULT = 100_000; // AC8: 1 000 zł in grosze
const GLOBAL_ON = "2026-03-01T08:00:00Z"; // invented past moment the global switch was last turned on
const FORGED = "2025-01-01T00:00:00Z";
const ts = async (tx: TransactionSql, v: string) => (await tx`select ${v}::timestamptz::text as t`)[0]!.t as string;
const now = async (tx: TransactionSql) => (await tx`select now()::text as t`)[0]!.t as string;

async function member(tx: TransactionSql) {
  const id = await createUser(tx, "n212");
  await provision(tx, id);
  return id;
}
/** Puts the global switch in a past state the owner could have produced (enabled at GLOBAL_ON). */
async function globalState(tx: TransactionSql, enabled: boolean, enabledAt: string | null) {
  await tx`set local session_replication_role = replica`; // owner-only: arrange history, skip the stamp trigger
  await tx`update private.notify_settings set enabled = ${enabled}, enabled_at = ${enabledAt}::timestamptz`;
  await tx`set local session_replication_role = origin`;
}
/** The member's own first write, as `authenticated` aal2 — the role manage.ts runs under. */
async function firstInsert(tx: TransactionSql, id: string, cols: { large_spend?: boolean; threshold?: number; new_rows?: boolean; since?: string | null }) {
  await become(tx, "authenticated", id);
  await tx`insert into public.notification_settings
    (user_id, new_rows, broken, deadline, large_spend, month_ready, new_rows_mode, large_spend_threshold_minor, currency, large_spend_since)
    values (${id}, ${cols.new_rows ?? true}, true, true, ${cols.large_spend ?? true}, true, 'per_sync', ${cols.threshold ?? DEFAULT}, 'PLN', ${cols.since ?? null}::timestamptz)`;
  await becomeOwner(tx);
}
async function stored(tx: TransactionSql, id: string) {
  return (await tx`select large_spend_since::text as t from public.notification_settings where user_id = ${id}`)[0]!.t as string | null;
}
async function effective(tx: TransactionSql, id: string) {
  await become(tx, "service_role", null);
  const [r] = await tx`select large_spend_since::text as t from public.notification_settings_effective() where user_id = ${id}`;
  await becomeOwner(tx);
  return r!.t as string | null;
}
async function asMember(tx: TransactionSql, id: string, set: string) {
  await become(tx, "authenticated", id);
  await tx.unsafe(`update public.notification_settings set ${set} where user_id = '${id}'`);
  await becomeOwner(tx);
}

/**
 * The whole suite, against the trigger as migrated (`mutant` null — the only call in this file). A
 * mutation run passes a replacement `create or replace function …`, which is applied inside the same
 * always-rolled-back transaction as each test, so it never outlives the test.
 */
export function sinceSuite(label: string, mutant: string | null) {
const inTx = <T>(body: (tx: TransactionSql) => Promise<T>) => inRolledBackTransaction(sql, async (tx) => {
  if (mutant) await tx.unsafe(mutant);
  return body(tx);
});

describe(`${label}N1: a first settings row keeps AC17c's start unless it is itself a lowering`, () => {
  it("first insert ON at exactly the default threshold: stored and effective start are the global last-on moment, not now", () => inTx(async (tx) => {
    await globalState(tx, true, GLOBAL_ON);
    const id = await member(tx);
    expect(await effective(tx, id), "no row yet = AC8 defaults = global moment").toBe(await ts(tx, GLOBAL_ON));
    await firstInsert(tx, id, { large_spend: true, threshold: DEFAULT, new_rows: false }); // e.g. first change: (a) off
    expect(await stored(tx, id)).toBe(await ts(tx, GLOBAL_ON));
    expect(await stored(tx, id)).not.toBe(await now(tx));
    expect(await effective(tx, id), "writing the row must not move the effective start").toBe(await ts(tx, GLOBAL_ON));
  }));

  it("first insert ON at a raised threshold: the global moment (raising is not in AC17c's list)", () => inTx(async (tx) => {
    await globalState(tx, true, GLOBAL_ON);
    for (const threshold of [DEFAULT + 1, 250_000, 9_999_999]) {
      const id = await member(tx);
      await firstInsert(tx, id, { threshold });
      expect(await effective(tx, id), `threshold ${threshold}`).toBe(await ts(tx, GLOBAL_ON));
    }
  }));

  it("first insert ON below the default (boundary: one grosz below) is a lowering: now", () => inTx(async (tx) => {
    await globalState(tx, true, GLOBAL_ON);
    for (const threshold of [DEFAULT - 1, 50_000, 1]) {
      const id = await member(tx);
      await firstInsert(tx, id, { threshold });
      expect(await stored(tx, id), `threshold ${threshold}`).toBe(await now(tx));
      expect(await effective(tx, id), `threshold ${threshold}`).toBe(await now(tx));
    }
  }));

  it("first insert with large-spend OFF: null (no (e) start)", () => inTx(async (tx) => {
    await globalState(tx, true, GLOBAL_ON);
    for (const threshold of [DEFAULT, DEFAULT - 1, DEFAULT + 1]) {
      const id = await member(tx);
      await firstInsert(tx, id, { large_spend: false, threshold });
      expect(await stored(tx, id), `threshold ${threshold}`).toBeNull();
      expect(await effective(tx, id), `threshold ${threshold}`).toBeNull();
    }
  }));

  it("global switch never on: effective start is unknown (null), then the global moment once it is turned on", () => inTx(async (tx) => {
    await globalState(tx, false, null);
    const id = await member(tx);
    await firstInsert(tx, id, {});
    expect(await effective(tx, id)).toBeNull();
    await tx`update private.notify_settings set enabled = true`; // the owner's out-of-band switch-on
    const on = await now(tx);
    expect((await tx`select enabled_at::text as t from private.notify_settings`)[0]!.t).toBe(on);
    expect(await effective(tx, id)).toBe(on);
  }));

  it("global row missing: a first insert still succeeds and the effective start fails closed (null)", () => inTx(async (tx) => {
    await tx`delete from private.notify_settings`;
    const id = await member(tx);
    await firstInsert(tx, id, {});
    expect(await effective(tx, id)).toBeNull();
  }));

  it("a client-supplied large_spend_since is replaced on every first-insert branch (past, future, null)", () => inTx(async (tx) => {
    await globalState(tx, true, GLOBAL_ON);
    for (const since of [FORGED, "2099-01-01T00:00:00Z", null]) {
      const atDefault = await member(tx), lowered = await member(tx), off = await member(tx);
      await firstInsert(tx, atDefault, { since });
      await firstInsert(tx, lowered, { threshold: DEFAULT - 1, since });
      await firstInsert(tx, off, { large_spend: false, since });
      expect(await stored(tx, atDefault), `${since}`).toBe(await ts(tx, GLOBAL_ON));
      expect(await stored(tx, lowered), `${since}`).toBe(await now(tx));
      expect(await stored(tx, off), `${since}`).toBeNull();
    }
  }));

  it("an upsert over an existing row cannot reach the first-insert branch to pull the start back to the global moment", () => inTx(async (tx) => {
    await globalState(tx, true, GLOBAL_ON);
    const id = await member(tx);
    await firstInsert(tx, id, { threshold: DEFAULT - 1 }); // lowered: now
    const lowered = await now(tx);
    await become(tx, "authenticated", id);
    await tx`insert into public.notification_settings
      (user_id, new_rows, broken, deadline, large_spend, month_ready, new_rows_mode, large_spend_threshold_minor, currency, large_spend_since)
      values (${id}, true, true, true, true, true, 'per_sync', ${DEFAULT}, 'PLN', ${FORGED})
      on conflict (user_id) do update set large_spend_threshold_minor = excluded.large_spend_threshold_minor, large_spend_since = excluded.large_spend_since`;
    await becomeOwner(tx);
    expect(await stored(tx, id)).toBe(lowered);
  }));

  it("adversarial: two members' first inserts at different moments both get the same global start, not their insert time", async () => {
    // now() is per transaction, so "different moments" means two transactions; both only read.
    const run = (threshold: number) => inTx(async (tx) => {
      await globalState(tx, true, GLOBAL_ON);
      const id = await member(tx);
      await firstInsert(tx, id, { threshold });
      return { stored: await stored(tx, id), at: await now(tx) };
    });
    const first = await run(DEFAULT);
    await new Promise((r) => setTimeout(r, 20));
    const second = await run(DEFAULT + 50_000);
    expect(first.at).not.toBe(second.at);
    expect(first.stored).toBe(second.stored);
    expect(first.stored).not.toBe(first.at);
    expect(second.stored).not.toBe(second.at);
  });

  it("adversarial: the global switch off and on again after a member's row exists does not restamp the row; effective takes the later global moment", () => inTx(async (tx) => {
    await globalState(tx, true, GLOBAL_ON);
    const id = await member(tx);
    await firstInsert(tx, id, {});
    const before = await stored(tx, id);
    await tx`update private.notify_settings set enabled = false`;
    await tx`update private.notify_settings set enabled = true`;
    expect(await stored(tx, id)).toBe(before);
    expect(await effective(tx, id)).toBe(await now(tx));
  }));
});

describe(`${label}N2: AC17c unchanged for an existing row`, () => {
  it("off then on: the start is that moment", () => inTx(async (tx) => {
    await globalState(tx, true, GLOBAL_ON);
    const id = await member(tx);
    await firstInsert(tx, id, {});
    await asMember(tx, id, "large_spend = false");
    expect(await stored(tx, id), "switching off keeps the stored start").toBe(await ts(tx, GLOBAL_ON));
    await asMember(tx, id, `large_spend = true, large_spend_since = '${FORGED}'`);
    expect(await stored(tx, id)).toBe(await now(tx));
    expect(await effective(tx, id)).toBe(await now(tx));
  }));

  it("a first OFF row switched on later: that moment", () => inTx(async (tx) => {
    await globalState(tx, true, GLOBAL_ON);
    const id = await member(tx);
    await firstInsert(tx, id, { large_spend: false });
    await asMember(tx, id, "large_spend = true");
    expect(await effective(tx, id)).toBe(await now(tx));
  }));

  it("lowering by one grosz: now; raising, same threshold, or another setting: unchanged", () => inTx(async (tx) => {
    await globalState(tx, true, GLOBAL_ON);
    for (const [set, moves] of [
      [`large_spend_threshold_minor = ${DEFAULT - 1}`, true],
      [`large_spend_threshold_minor = ${DEFAULT + 1}`, false],
      [`large_spend_threshold_minor = ${DEFAULT}`, false],
      ["new_rows = false", false],
      ["new_rows_mode = 'daily'", false],
      ["month_ready = false, broken = false, deadline = false", false],
      [`large_spend_since = '${FORGED}'`, false],
      ["large_spend_since = null", false],
    ] as const) {
      const id = await member(tx);
      await firstInsert(tx, id, {});
      await asMember(tx, id, set);
      expect(await stored(tx, id), set).toBe(moves ? await now(tx) : await ts(tx, GLOBAL_ON));
    }
  }));
});

describe(`${label}N4: the trigger function's privileges, and writes still refused by RLS`, () => {
  it("privilege listing: security definer, search_path empty, owned by postgres, no EXECUTE for public/anon/authenticated/service_role", () => inTx(async (tx) => {
    const rows = await tx`
      select p.proname, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner, coalesce(p.proacl::text, '(default)') as acl,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role,
             exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'private' and p.proname in ('notification_settings_stamp_large_spend_since', 'notify_settings_stamp_enabled_at')
      order by p.proname`;
    console.log("N4 privilege listing\n" + JSON.stringify(rows, null, 1));
    const stamp = rows.find((r) => r.proname === "notification_settings_stamp_large_spend_since")!;
    expect(stamp.prosecdef).toBe(true);
    expect(stamp.proconfig).toEqual(['search_path=""']);
    expect(stamp.owner).toBe("postgres");
    expect([stamp.public, stamp.anon, stamp.authenticated, stamp.service_role]).toEqual([false, false, false, false]);
    // The trigger itself is still the one bound to the table, before insert or update, for each row.
    const [trigger] = await tx`select pg_get_triggerdef(t.oid) as def from pg_trigger t
      where t.tgrelid = 'public.notification_settings'::regclass and t.tgname = 'notification_settings_stamp_large_spend_since'`;
    expect(trigger!.def).toMatch(/BEFORE INSERT OR UPDATE ON public\.notification_settings FOR EACH ROW EXECUTE FUNCTION private\.notification_settings_stamp_large_spend_since\(\)/);
  }));

  it("before/after: replaying the previous definition changes only SECURITY DEFINER on this one function; every other function, grant and policy is identical", () => inTx(async (tx) => {
    const catalogue = async () => ({
      functions: await tx`select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as f,
          p.prosecdef, p.proconfig, coalesce(p.proacl::text, '') as acl
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private') order by 1`,
      tables: await tx`select table_schema, table_name, grantee, privilege_type from information_schema.role_table_grants
        where table_schema in ('public', 'private') and table_name in ('notification_settings', 'notify_settings') order by 1, 2, 3, 4`,
      columns: await tx`select table_name, column_name, grantee, privilege_type from information_schema.column_privileges
        where table_schema = 'public' and table_name = 'notification_settings' order by 1, 2, 3, 4`,
      policies: await tx`select schemaname, tablename, policyname, cmd, roles::text, qual, with_check from pg_policies
        where tablename in ('notification_settings', 'notify_settings') order by 1, 2, 3`,
      triggers: await tx`select tgname, pg_get_triggerdef(oid) as def from pg_trigger
        where tgrelid in ('public.notification_settings'::regclass, 'private.notify_settings'::regclass) and not tgisinternal order by 1`,
    });
    const after = await catalogue();
    const previous = readFileSync(new URL("../../supabase/migrations/20261025180000_notify_large_spend_since.sql", import.meta.url), "utf8");
    const body = /create function private\.notification_settings_stamp_large_spend_since\(\)[\s\S]*?\n\$\$;/.exec(previous)![0];
    await tx.unsafe(body.replace("create function", "create or replace function"));
    const before = await catalogue();
    expect(before.tables).toEqual(after.tables);
    expect(before.columns).toEqual(after.columns);
    expect(before.policies).toEqual(after.policies);
    expect(before.triggers).toEqual(after.triggers);
    const diff = after.functions.filter((row, i) => JSON.stringify(row) !== JSON.stringify(before.functions[i]));
    expect(before.functions.length).toBe(after.functions.length);
    expect(diff.map((r) => [r.f, r.prosecdef])).toEqual([["private.notification_settings_stamp_large_spend_since()", true]]);
    const was = before.functions.find((r) => r.f === "private.notification_settings_stamp_large_spend_since()")!;
    expect([was.prosecdef, was.acl, was.proconfig]).toEqual([false, diff[0]!.acl, diff[0]!.proconfig]);
  }));

  it("the trigger function cannot be called directly by any application role", () => inTx(async (tx) => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await become(tx, role, null);
      const r = await attempt(tx, (sp) => sp`select private.notification_settings_stamp_large_spend_since()`);
      expect(r.refused, role).toBe(true);
      expect(r.code, role).toBe("42501");
      await becomeOwner(tx);
    }
  }));

  it("table × role: anon, service_role, an aal1 member, a non-member and another member cannot insert or update a settings row", () => inTx(async (tx) => {
    await globalState(tx, true, GLOBAL_ON);
    const owner = await member(tx), other = await member(tx), third = await member(tx);
    const outsider = await createUser(tx, "n212-outsider");
    await firstInsert(tx, owner, {});
    const insert = (uid: string) => `insert into public.notification_settings
      (user_id, new_rows, broken, deadline, large_spend, month_ready, new_rows_mode, large_spend_threshold_minor, currency, large_spend_since)
      values ('${uid}', true, true, true, true, true, 'per_sync', ${DEFAULT}, 'PLN', '${FORGED}')`;
    const update = `update public.notification_settings set large_spend = false, large_spend_since = '${FORGED}' where user_id = '${owner}' returning user_id`;
    const cases = [
      ["anon", "anon", null, "aal2", other],
      ["service_role", "service_role", null, "aal2", other],
      ["aal1 member", "authenticated", other, "aal1", other],
      ["non-member aal2", "authenticated", outsider, "aal2", outsider],
      ["another member, for a third member", "authenticated", other, "aal2", third],
    ] as const;
    for (const [who, role, uid, aal, target] of cases) {
      await become(tx, role, uid, aal);
      const ins = await attempt(tx, (sp) => sp.unsafe(insert(target)));
      expect([ins.refused, ins.code], `${who} insert: ${ins.message}`).toEqual([true, "42501"]);
      const upd = await attempt(tx, (sp) => sp.unsafe(update));
      expect(upd.refused ? upd.code : upd.rowCount, `${who} update`).toBe(upd.refused ? "42501" : 0);
      await becomeOwner(tx);
    }
    expect((await tx`select count(*)::int as n from public.notification_settings where user_id in (${other}, ${third}, ${outsider})`)[0]!.n).toBe(0);
    expect((await tx`select large_spend, large_spend_since::text as t from public.notification_settings where user_id = ${owner}`)[0]).toEqual({ large_spend: true, t: await ts(tx, GLOBAL_ON) });
  }));
});
}

sinceSuite("", null);
