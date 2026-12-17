/** Independent verification of manual-balances §5 AC1, AC3, AC9–AC12, AC21–AC22.
 * Invented fixtures only. Each write test rolls back its whole transaction.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import {
  attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, provision,
} from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); }, 30_000);
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

async function member(tx: TransactionSql) {
  const id = await createUser(tx, "manual-verifier");
  await provision(tx, id);
  await become(tx, "authenticated", id);
  return id;
}
const add = (tx: TransactionSql, name: string | null, amount: number | null = 12345, date: string | null = "2026-01-31", note: string | null = null) =>
  attempt(tx, (sp) => sp`select public.add_manual_item(${name}, 'konta', ${amount}, ${date}, ${note}) as id`);
const rename = (tx: TransactionSql, id: string, name: string | null) =>
  attempt(tx, (sp) => sp`select public.rename_manual_item(${id}, ${name})`);
const archive = (tx: TransactionSql, id: string) =>
  attempt(tx, (sp) => sp`select public.archive_manual_item(${id})`);
const save = (tx: TransactionSql, id: string, date: string | null, amount: number | null, note: string | null = null) =>
  attempt(tx, (sp) => sp`select public.save_manual_balance(${id}, ${date}, ${amount}, ${note})`);
const seeded = (tx: TransactionSql) => tx<{ id: string; name: string; item_group: string; position: string }[]>`
  select id, name, item_group, position from public.manual_items order by position`;

describe("AC1 — fresh migration seed", () => {
  it("has exactly the three specified items in creation order, no balances and no seed log", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      expect((await seeded(tx)).map(({ name, item_group }) => ({ name, item_group }))).toEqual([
        { name: "Kredyt hipoteczny", item_group: "zobowiazania" },
        { name: "WrzosBank EKO", item_group: "oszczednosci" },
        { name: "Obligacje skarbowe", item_group: "oszczednosci" },
      ]);
      expect((await tx`select id from public.manual_balances`).length).toBe(0);
      expect((await tx`select id from public.activity_log where entity in ('manual_item', 'manual_balance')`).length).toBe(0);
    });
  });
});

describe("AC3 — a name is required, at most 40 characters, unique among active items", () => {
  it("distinguishes empty, overlong and active duplicate on both add and rename", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await member(tx);
      const first = await add(tx, "Wymyślone konto A");
      const other = await add(tx, "Wymyślone konto B");
      expect(first.refused).toBe(false); expect(other.refused).toBe(false);
      const id = other.rows[0]!["id"] as string;
      for (const name of ["", " \t ", null]) {
        expect((await add(tx, name)).code).toBe("MB001");
        expect((await rename(tx, id, name)).code).toBe("MB001");
      }
      expect((await add(tx, "Ł".repeat(40))).refused).toBe(false);
      expect((await add(tx, "Ł".repeat(41))).code).toBe("MB002");
      expect((await rename(tx, id, "Ą".repeat(41))).code).toBe("MB002");
      expect((await add(tx, " wymyślone KONTO a ")).code).toBe("MB003");
      expect((await rename(tx, id, "WYMYŚLONE konto a")).code).toBe("MB003");
      expect((await rename(tx, id, "wymyślone konto b")).refused).toBe(false);
      await becomeOwner(tx);
      expect((await tx`select name from public.manual_items where id = ${id}`)[0]!["name"]).toBe("wymyślone konto b");
    });
  });

  it("frees an archived name, refuses renaming an archived item, and archives twice without duplicating a log", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await member(tx);
      const id = (await add(tx, "Wymyślona skarbonka")).rows[0]!["id"] as string;
      expect((await archive(tx, id)).refused).toBe(false);
      expect((await archive(tx, id)).refused).toBe(false);
      expect((await rename(tx, id, "Inna skarbonka")).code).toBe("MB008");
      expect((await add(tx, "WYMYŚLONA SKARBONKA")).refused).toBe(false);
      await becomeOwner(tx);
      expect((await tx`select id from public.activity_log where entity = 'manual_item' and entity_id = ${id} and field = 'archived_at'`).length).toBe(1);
    });
  });
});

describe("AC9–AC12 — balance dates, values and history", () => {
  it("rejects negative, missing amount/date, future Warsaw date and 81-character note, but accepts zero", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await member(tx);
      const id = (await add(tx, "Wymyślone saldo")).rows[0]!["id"] as string;
      const [dates] = await tx<{ today: string; tomorrow: string }[]>`select
        (now() at time zone 'Europe/Warsaw')::date::text as today,
        ((now() at time zone 'Europe/Warsaw')::date + 1)::text as tomorrow`;
      expect((await save(tx, id, "2026-02-01", null)).code).toBe("MB004");
      expect((await save(tx, id, "2026-02-01", -1)).code).toBe("MB004");
      expect((await save(tx, id, null, 10)).code).toBe("MB005");
      expect((await save(tx, id, dates!.tomorrow, 10)).code).toBe("MB005");
      expect((await save(tx, id, "2026-02-01", 10, "Ż".repeat(81))).code).toBe("MB006");
      expect((await save(tx, id, dates!.today, 0)).refused).toBe(false);
      expect((await save(tx, crypto.randomUUID(), "2026-02-01", 10)).code).toBe("MB007");
    });
  });

  it("keeps older entries, accepts a closed month, replaces only the matching date, and current means latest date", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const actor = await member(tx);
      const id = (await add(tx, "Wymyślone zobowiązanie", 100, "2026-02-28")).rows[0]!["id"] as string;
      await becomeOwner(tx);
      await tx`insert into public.closed_months (month, closed_by) values ('2026-01-01', ${actor}) on conflict do nothing`;
      await become(tx, "authenticated", actor);
      expect((await save(tx, id, "2026-03-31", 300, "nowszy")).refused).toBe(false);
      expect((await save(tx, id, "2026-01-31", 50, "zamknięty miesiąc")).refused).toBe(false);
      expect((await save(tx, id, "2026-02-28", 200, "korekta")).refused).toBe(false);
      const rows = await tx<{ as_of: string; amount_minor: string; note: string }[]>`
        select as_of::text, amount_minor::text, note from public.manual_balances where item_id = ${id} order by as_of desc`;
      expect(rows.map(r => [r.as_of, r.amount_minor, r.note])).toEqual([
        ["2026-03-31", "300", "nowszy"], ["2026-02-28", "200", "korekta"], ["2026-01-31", "50", "zamknięty miesiąc"],
      ]);
      expect(rows[0]!.amount_minor).toBe("300");
    });
  });

  // /cto, round 2: the verifier found the database wider than the text parser (bigint vs 15 digits).
  // The bound now matches `parseAmountMinor`, so a JS reader never sees an inexact integer.
  it("stores an exact 15-digit minor-unit amount and refuses one digit more, as the text parser does", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await member(tx);
      const id = (await add(tx, "Wymyślona duża kwota")).rows[0]!["id"] as string;
      expect((await attempt(tx, sp => sp`select public.save_manual_balance(${id}, '2026-02-01', 999999999999999::bigint, null)`)).refused).toBe(false);
      const over = await attempt(tx, sp => sp`select public.save_manual_balance(${id}, '2026-02-02', 1000000000000000::bigint, null)`);
      expect(over.refused).toBe(true);
      expect(over.code).toBe("MB004");
      const rows = await tx<{ amount: string }[]>`select amount_minor::text as amount from public.manual_balances where item_id = ${id} order by as_of`;
      expect(rows.map(r => r.amount)).toEqual(["12345", "999999999999999"]);
    });
  });
});

describe("AC21 — each member change is attributed and carries before/after values", () => {
  it("logs creation, rename, archive, balance insert and amount/note replacement", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const actor = await member(tx);
      const id = (await add(tx, "Wymyślony przedmiot", 100, "2026-01-31", "stara")).rows[0]!["id"] as string;
      const [balance] = await tx<{ id: string }[]>`select id from public.manual_balances where item_id = ${id}`;
      expect((await rename(tx, id, "Wymyślony przedmiot nowy")).refused).toBe(false);
      expect((await save(tx, id, "2026-01-31", 200, "nowa")).refused).toBe(false);
      expect((await archive(tx, id)).refused).toBe(false);
      const logs = await tx<{ entity: string; action: string; field: string | null; actor: string; source: string; old_value: unknown; new_value: unknown }[]>`
        select entity, action, field, actor, source, old_value, new_value from public.activity_log
        where (entity = 'manual_item' and entity_id = ${id}) or (entity = 'manual_balance' and entity_id = ${balance!.id}) order by id`;
      expect(logs.map(l => [l.entity, l.action, l.field])).toEqual([
        ["manual_item", "insert", null], ["manual_balance", "insert", null],
        ["manual_item", "update", "name"], ["manual_balance", "update", "amount_minor"],
        ["manual_balance", "update", "note"], ["manual_item", "update", "archived_at"],
      ]);
      expect(logs.every(l => l.actor === actor && l.source === "manual")).toBe(true);
      expect(logs[0]!.new_value).toMatchObject({ name: "Wymyślony przedmiot" });
      expect(logs[1]!.new_value).toMatchObject({ amount_minor: 100, note: "stara" });
      expect([logs[2]!.old_value, logs[2]!.new_value]).toEqual(["Wymyślony przedmiot", "Wymyślony przedmiot nowy"]);
      expect([logs[3]!.old_value, logs[3]!.new_value]).toEqual([100, 200]);
      expect([logs[4]!.old_value, logs[4]!.new_value]).toEqual(["stara", "nowa"]);
      expect(logs[5]!.old_value).toBeNull(); expect(logs[5]!.new_value).not.toBeNull();
    });
  });
});

describe("AC22 — table and RPC access", () => {
  it("lists member-gated INSERT/SELECT/UPDATE and entry-only DELETE policies and grants", async () => {
    const policies = await sql<{ tablename: string; policyname: string; cmd: string; roles: string[]; qual: string | null; with_check: string | null }[]>`
      select tablename, policyname, cmd, roles, qual, with_check from pg_policies
      where schemaname = 'public' and tablename in ('manual_items', 'manual_balances') order by tablename, policyname`;
    expect(policies).toHaveLength(7);
    for (const table of ["manual_items", "manual_balances"]) {
      expect(policies.filter(p => p.tablename === table).map(p => p.cmd).sort()).toEqual(table === "manual_balances" ? ["DELETE", "INSERT", "SELECT", "UPDATE"] : ["INSERT", "SELECT", "UPDATE"]);
    }
    for (const p of policies) {
      expect(p.roles).toEqual(["authenticated"]);
      expect(`${p.qual ?? ""} ${p.with_check ?? ""}`).toContain("is_household_member()");
    }
    const grants = await sql<{ table_name: string; grantee: string; privilege_type: string }[]>`
      select table_name, grantee, privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and table_name in ('manual_items', 'manual_balances')
        and grantee in ('anon', 'authenticated', 'service_role') order by table_name, grantee, privilege_type`;
    expect(grants.filter(g => g.grantee !== "authenticated")).toEqual([]);
    for (const table of ["manual_items", "manual_balances"]) {
      expect(grants.filter(g => g.table_name === table).map(g => g.privilege_type).sort()).toEqual(table === "manual_balances" ? ["DELETE", "INSERT", "SELECT", "UPDATE"] : ["INSERT", "SELECT", "UPDATE"]);
    }
  });

  it("denies anon, non-member and aal1 member both tables and all four RPCs", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const id = await createUser(tx, "manual-member"); await provision(tx, id);
      const outsider = await createUser(tx, "manual-outsider");
      for (const [role, uid, aal] of [["anon", null, "aal2"], ["authenticated", outsider, "aal2"], ["authenticated", id, "aal1"]] as const) {
        await become(tx, role, uid, aal);
        for (const table of ["manual_items", "manual_balances"]) {
          const read = await attempt(tx, (sp) => sp`select * from public.${sp(table)}`);
          expect(read.refused || read.rowCount === 0, `${role}/${aal} read ${table}`).toBe(true);
        }
        expect((await add(tx, `Odcięte ${crypto.randomUUID()}`)).refused).toBe(true);
        expect((await rename(tx, crypto.randomUUID(), "Odcięte")).refused).toBe(true);
        expect((await archive(tx, crypto.randomUUID())).refused).toBe(true);
        expect((await save(tx, crypto.randomUUID(), "2026-01-31", 1)).refused).toBe(true);
        await becomeOwner(tx);
      }
    });
  });
});
