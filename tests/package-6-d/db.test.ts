/** Package 6 D (AC13–AC15) in the database: `budget_item_realised`, its RPCs, guard and log.
 * Every probe runs in a transaction that is rolled back, fixtures and activity rows included. */
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import type { TransactionSql } from "postgres";
import { connection, fixture } from "../budget-b1/support.ts";
import { attempt, become, becomeOwner, inRolledBackTransaction } from "../rls/support.ts";
import { bankRow, seedBank, type Bank } from "../support/real-household.ts";

const sql = connection();
afterAll(() => sql.end());
type F = Awaited<ReturnType<typeof fixture>>;
const run = (body: (t: TransactionSql, f: F) => Promise<void>) =>
  inRolledBackTransaction(sql, async (t) => body(t, await fixture(t)));

async function suggestion(t: TransactionSql, f: F): Promise<string> {
  const [i] = await t`insert into public.budget_items(plan_id,name,kind,category_id,suggestion)
    values (${f.plan},'Invented suggestion','wydatek',${f.category},true) returning id`;
  await t`insert into public.budget_item_payments(item_id,month,amount_minor) values (${i!.id},1,100)`;
  return i!.id as string;
}
const marks = (t: TransactionSql) => t`select item_id, marked_by, marked_at from public.budget_item_realised order by item_id`;
const logOf = (t: TransactionSql, itemId: string) =>
  t`select actor, action, field, old_value, new_value, source from public.activity_log
    where entity='budget_item_realised' and entity_id=${itemId} order by id`;

describe("RLS and grants", () => {
  it("pg_policies: select/insert/delete only, to authenticated, each on is_household_member(); no update policy", async () => {
    const rows = await sql`select policyname, cmd, roles::text[] as roles, qual, with_check from pg_policies
      where schemaname='public' and tablename='budget_item_realised' order by cmd`;
    expect(rows.map((r) => r.cmd).sort()).toEqual(["DELETE", "INSERT", "SELECT"]);
    for (const r of rows) {
      expect(r.roles).toEqual(["authenticated"]);
      expect(`${r.qual ?? ""} ${r.with_check ?? ""}`).toContain("is_household_member()");
    }
    const [rls] = await sql`select relrowsecurity from pg_class where oid='public.budget_item_realised'::regclass`;
    expect(rls!.relrowsecurity).toBe(true);
  });
  it("privileges: anon nothing; authenticated select/insert/delete, no update; service_role select only", async () => {
    const check = async (role: string, priv: string) =>
      (await sql`select has_table_privilege(${role}, 'public.budget_item_realised', ${priv}) as ok`)[0]!.ok as boolean;
    const want: Record<string, string[]> = { anon: [], authenticated: ["SELECT", "INSERT", "DELETE"], service_role: ["SELECT"] };
    for (const [role, granted] of Object.entries(want)) {
      for (const priv of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
        expect(await check(role, priv), `${role} ${priv}`).toBe(granted.includes(priv));
      }
    }
    for (const fn of ["budget_mark_item_realised(uuid)", "budget_reopen_item(uuid)"]) {
      for (const role of ["anon", "authenticated", "service_role", "public"]) {
        const [r] = await sql`select has_function_privilege(${role}, ${`public.${fn}`}, 'EXECUTE') as ok`;
        expect(r!.ok, `${role} ${fn}`).toBe(role === "authenticated");
      }
      const [d] = await sql`select p.prosecdef from pg_proc p where p.oid = ${`public.${fn}`}::regprocedure`;
      expect(d!.prosecdef, `${fn} is SECURITY INVOKER`).toBe(false);
    }
    for (const fn of ["guard_budget_item_realised()", "log_budget_item_realised_changes()"]) {
      for (const role of ["anon", "authenticated", "service_role"]) {
        const [r] = await sql`select has_function_privilege(${role}, ${`public.${fn}`}, 'EXECUTE') as ok`;
        expect(r!.ok, `${role} ${fn}`).toBe(false);
      }
    }
  });

  const outsiders = [
    { who: "non-member aal2", role: "authenticated" as const, user: (f: F) => f.outsider, aal: "aal2" as const },
    { who: "member aal1", role: "authenticated" as const, user: (f: F) => f.member, aal: "aal1" as const },
    { who: "anon", role: "anon" as const, user: () => null, aal: "aal2" as const },
  ];
  for (const o of outsiders) {
    it(`${o.who}: cannot read, insert, delete, mark or reopen`, () => run(async (t, f) => {
      await t`insert into public.budget_item_realised(item_id) values (${f.item})`;
      const before = await marks(t);
      await become(t, o.role, o.user(f), o.aal);
      const read = await attempt(t, (s) => s`select * from public.budget_item_realised`);
      if (o.role === "anon") expect(read.code).toBe("42501");
      else expect(read.rows).toHaveLength(0);
      const ins = await attempt(t, (s) => s`insert into public.budget_item_realised(item_id) values (${f.otherItem})`);
      // Refused. For an authenticated outsider the BEFORE guard runs first and, reading budget_items
      // under the caller's RLS, sees no item (BU063); the code must then be the same for an item that
      // does not exist at all, or the refusal would tell an outsider which item ids exist.
      expect(ins.refused).toBe(true);
      expect(["42501", "BU063"]).toContain(ins.code);
      const ghost = await attempt(t, (s) => s`insert into public.budget_item_realised(item_id) values (${crypto.randomUUID()})`);
      expect(ghost.code).toBe(ins.code);
      const del = await attempt(t, (s) => s`delete from public.budget_item_realised where item_id=${f.item} returning item_id`);
      if (o.role === "anon") expect(del.code).toBe("42501"); else expect(del.rows).toHaveLength(0);
      expect((await attempt(t, (s) => s`select public.budget_mark_item_realised(${f.otherItem})`)).code).toBe("42501");
      expect((await attempt(t, (s) => s`select public.budget_reopen_item(${f.item})`)).code).toBe("42501");
      await becomeOwner(t);
      expect(await marks(t)).toEqual(before);
    }));
  }
  it("service_role reads but cannot insert, update, delete, mark or reopen", () => run(async (t, f) => {
    await t`insert into public.budget_item_realised(item_id) values (${f.item})`;
    const before = await marks(t);
    await become(t, "service_role", null);
    expect((await attempt(t, (s) => s`select item_id from public.budget_item_realised`)).rows).toHaveLength(1);
    for (const stmt of [
      (s: TransactionSql) => s`insert into public.budget_item_realised(item_id) values (${f.otherItem})`,
      (s: TransactionSql) => s`update public.budget_item_realised set marked_by=${f.second}`,
      (s: TransactionSql) => s`delete from public.budget_item_realised`,
      (s: TransactionSql) => s`select public.budget_mark_item_realised(${f.otherItem})`,
      (s: TransactionSql) => s`select public.budget_reopen_item(${f.item})`,
    ]) expect((await attempt(t, stmt)).code).toBe("42501");
    await becomeOwner(t);
    expect(await marks(t)).toEqual(before);
  }));
  it("marked_by/marked_at cannot be forged by a member: a direct INSERT is stamped with auth.uid() and now()", () => run(async (t, f) => {
    const [{ now }] = (await t`select now()`) as unknown as [{ now: Date }];
    await become(t, "authenticated", f.member);
    const r = await attempt(t, (s) => s`insert into public.budget_item_realised(item_id, marked_by, marked_at)
      values (${f.item}, ${f.second}, '2000-01-01T00:00:00Z') returning marked_by, marked_at`);
    expect(r.code).toBeNull();
    expect(r.rows[0]).toEqual({ marked_by: f.member, marked_at: now });
    await becomeOwner(t);
    expect((await marks(t))[0]).toMatchObject({ item_id: f.item, marked_by: f.member });
  }));
  it("marked_by cannot be changed by a member afterwards: UPDATE is refused, by either member", () => run(async (t, f) => {
    await become(t, "authenticated", f.member);
    await t`select public.budget_mark_item_realised(${f.item})`;
    await becomeOwner(t);
    const before = await marks(t);
    for (const who of [f.member, f.second]) {
      await become(t, "authenticated", who);
      for (const stmt of [
        (s: TransactionSql) => s`update public.budget_item_realised set marked_by=${f.second} where item_id=${f.item}`,
        (s: TransactionSql) => s`update public.budget_item_realised set marked_at='2000-01-01' where item_id=${f.item}`,
        (s: TransactionSql) => s`update public.budget_item_realised set item_id=${f.otherItem} where item_id=${f.item}`,
        // An upsert's DO UPDATE needs the UPDATE privilege as well.
        (s: TransactionSql) => s`insert into public.budget_item_realised(item_id) values (${f.item})
          on conflict (item_id) do update set marked_by=${f.second}`,
      ]) expect((await attempt(t, stmt)).code).toBe("42501");
      await becomeOwner(t);
    }
    expect(await marks(t)).toEqual(before);
  }));
});

describe("RPCs and the guard", () => {
  it("mark: one row, stamped with the marking member; a repeat (by either member) is a no-op with no log", () => run(async (t, f) => {
    await become(t, "authenticated", f.member);
    expect((await attempt(t, (s) => s`select public.budget_mark_item_realised(${f.item})`)).code).toBeNull();
    await become(t, "authenticated", f.second);
    expect((await attempt(t, (s) => s`select public.budget_mark_item_realised(${f.item})`)).code).toBeNull();
    await becomeOwner(t);
    const rows = await marks(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ item_id: f.item, marked_by: f.member });
    expect((await logOf(t, f.item)).map((r) => r.action)).toEqual(["insert"]);
  }));
  it("reopen: removes the mark; reopening an unmarked item is a no-op with no log", () => run(async (t, f) => {
    await become(t, "authenticated", f.member);
    expect((await attempt(t, (s) => s`select public.budget_reopen_item(${f.item})`)).code).toBeNull();
    await t`select public.budget_mark_item_realised(${f.item})`;
    await become(t, "authenticated", f.second);
    await t`select public.budget_reopen_item(${f.item})`;
    await t`select public.budget_reopen_item(${f.item})`;
    await becomeOwner(t);
    expect(await marks(t)).toHaveLength(0);
    expect((await logOf(t, f.item)).map((r) => r.action)).toEqual(["insert", "delete"]);
  }));
  it("BU064: a suggestion cannot be marked — RPC, direct insert, and even postgres", () => run(async (t, f) => {
    const s1 = await suggestion(t, f);
    expect((await attempt(t, (s) => s`insert into public.budget_item_realised(item_id) values (${s1})`)).code).toBe("BU064");
    await become(t, "authenticated", f.member);
    expect((await attempt(t, (s) => s`select public.budget_mark_item_realised(${s1})`)).code).toBe("BU064");
    expect((await attempt(t, (s) => s`insert into public.budget_item_realised(item_id) values (${s1})`)).code).toBe("BU064");
    await becomeOwner(t);
    expect(await marks(t)).toHaveLength(0);
    expect(await logOf(t, s1)).toHaveLength(0);
  }));
  it("a kept suggestion (no longer a suggestion) can be marked", () => run(async (t, f) => {
    const s1 = await suggestion(t, f);
    await become(t, "authenticated", f.member);
    await t`update public.budget_items set suggestion=false where id=${s1}`;
    expect((await attempt(t, (s) => s`select public.budget_mark_item_realised(${s1})`)).code).toBeNull();
  }));
  it("BU063: a missing item cannot be marked", () => run(async (t, f) => {
    await become(t, "authenticated", f.member);
    expect((await attempt(t, (s) => s`select public.budget_mark_item_realised(${crypto.randomUUID()})`)).code).toBe("BU063");
    expect((await attempt(t, (s) => s`select public.budget_mark_item_realised(null)`)).code).not.toBeNull();
  }));
  it("deleting a marked item removes the mark (cascade), and the removal is logged with the deleting member", () => run(async (t, f) => {
    await become(t, "authenticated", f.member);
    await t`select public.budget_mark_item_realised(${f.item})`;
    await become(t, "authenticated", f.second);
    const del = await attempt(t, (s) => s`delete from public.budget_items where id=${f.item} returning id`);
    expect(del.code).toBeNull();
    await becomeOwner(t);
    expect(await marks(t)).toHaveLength(0);
    const log = await logOf(t, f.item);
    expect(log.map((r) => [r.action, r.actor])).toEqual([["insert", f.member], ["delete", f.second]]);
    expect(log[1]!.old_value).toMatchObject({ item_id: f.item, marked_by: f.member });
  }));
});

describe("activity log", () => {
  it("insert and delete are logged with the actor, entity budget_item_realised, entity_id the item, source manual", () => run(async (t, f) => {
    await become(t, "authenticated", f.member);
    await t`select public.budget_mark_item_realised(${f.item})`;
    await become(t, "authenticated", f.second);
    await t`delete from public.budget_item_realised where item_id=${f.item}`;
    await becomeOwner(t);
    const log = await logOf(t, f.item);
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject({ actor: f.member, action: "insert", field: null, old_value: null, source: "manual" });
    expect(log[0]!.new_value).toMatchObject({ item_id: f.item, marked_by: f.member });
    expect(log[1]).toMatchObject({ actor: f.second, action: "delete", field: null, new_value: null, source: "manual" });
    expect(log[1]!.old_value).toMatchObject({ item_id: f.item, marked_by: f.member });
  }));
  it("every entity value the previous constraint allowed still passes; budget_item_realised passes; others do not", () => run(async (t) => {
    const prev = readFileSync(new URL("../../supabase/migrations/20261024100000_budget_pins.sql", import.meta.url), "utf8");
    const body = prev.slice(prev.indexOf("add constraint activity_log_entity_check"));
    const earlier = [...body.slice(0, body.indexOf(");")).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
    expect(earlier.length).toBe(18);
    for (const entity of [...earlier, "budget_item_realised"]) {
      const r = await attempt(t, (s) => s`insert into public.activity_log(entity, entity_id, action, source)
        values (${entity}, 'invented', 'insert', 'manual')`);
      expect(r.code, entity).toBeNull();
    }
    for (const entity of ["budget_item_realized", "nonsense", ""]) {
      expect((await attempt(t, (s) => s`insert into public.activity_log(entity, entity_id, action, source)
        values (${entity}, 'invented', 'insert', 'manual')`)).code, entity).toBe("23514");
    }
  }));
});

describe("AC13 marking and reopening change no payment, plan or baseline; AC15 pins still work", () => {
  const TABLES = ["budget_plans", "budget_category_sides", "budget_lines", "budget_line_months", "budget_drobne_members",
    "budget_items", "budget_item_payments", "budget_item_refunds", "budget_baseline", "budget_pins", "budget_one_offs"];
  async function snapshot(t: TransactionSql) {
    const out: Record<string, unknown> = {};
    for (const table of TABLES) out[table] = (await t.unsafe(`select to_jsonb(x) as r from public.${table} x order by 1`)).map((r) => r.r);
    return out;
  }
  async function pinnable(t: TransactionSql, f: F, bank: Bank, label: string) {
    return bankRow(t as never, bank, label, { date: "2091-01-15", categoryId: f.category, amount: 50 });
  }
  it("approved plan: mark then reopen leave every plan, item, payment, refund, baseline and pin row identical", () => run(async (t, f) => {
    const bank = await seedBank(t as never, "Invented P6D Bank");
    const tx1 = await pinnable(t, f, bank, "Invented P6D pinned");
    await become(t, "authenticated", f.member);
    expect((await attempt(t, (s) => s`select public.budget_approve(${f.plan}, 0)`)).code).toBeNull();
    await t`select public.budget_pin(${tx1}, null, ${f.item})`;
    await becomeOwner(t);
    const before = await snapshot(t);
    expect((before.budget_baseline as unknown[]).length).toBeGreaterThan(0);
    const [{ last }] = (await t`select coalesce(max(id), 0) as last from public.activity_log`) as unknown as [{ last: string }];
    await become(t, "authenticated", f.second);
    expect((await attempt(t, (s) => s`select public.budget_mark_item_realised(${f.item})`)).code).toBeNull();
    await becomeOwner(t);
    expect(await snapshot(t)).toEqual(before);
    await become(t, "authenticated", f.member);
    await t`select public.budget_reopen_item(${f.item})`;
    await becomeOwner(t);
    expect(await snapshot(t)).toEqual(before);
    // Only the mark's own two log rows were written: nothing else changed, so nothing else was logged.
    expect((await t`select entity, action from public.activity_log where id > ${last} order by id`))
      .toEqual([{ entity: "budget_item_realised", action: "insert" }, { entity: "budget_item_realised", action: "delete" }]);
  }));
  it("AC15 a marked item accepts a single pin, a moved pin and a bulk pin; the mark stays", () => run(async (t, f) => {
    const bank = await seedBank(t as never, "Invented P6D Bank");
    const a = await pinnable(t, f, bank, "Invented P6D single");
    const b = await pinnable(t, f, bank, "Invented P6D bulk 1");
    const c = await pinnable(t, f, bank, "Invented P6D bulk 2");
    const d = await pinnable(t, f, bank, "Invented P6D moved");
    await become(t, "authenticated", f.member);
    await t`insert into public.budget_items(plan_id,name,kind,category_id) values (${f.plan},'Invented other','wydatek',${f.category})`;
    const [other] = await t`select id from public.budget_items where name='Invented other'`;
    await t`insert into public.budget_item_payments(item_id,month,amount_minor) values (${other!.id},1,1)`;
    await t`select public.budget_pin(${d}, null, ${other!.id})`;
    await t`select public.budget_mark_item_realised(${f.item})`;
    expect((await attempt(t, (s) => s`select public.budget_pin(${a}, null, ${f.item})`)).code).toBeNull();
    expect((await attempt(t, (s) => s`select public.budget_pin(${d}, null, ${f.item})`)).code).toBeNull();
    const bulk = await attempt(t, (s) => s`select public.budget_pin_bulk(${[b, c]}::uuid[], ${f.item}) as r`);
    expect(bulk.code).toBeNull();
    expect(bulk.rows[0]!.r).toEqual({ pinned: 2, skipped: 0 });
    expect((await t`select transaction_id from public.budget_pins where item_id=${f.item} order by transaction_id`)
      .map((r) => r.transaction_id)).toEqual([a, b, c, d].sort());
    expect(await t`select item_id from public.budget_item_realised`).toEqual([{ item_id: f.item }]);
  }));
  it("AC15 unpinning from a marked item leaves the mark", () => run(async (t, f) => {
    const bank = await seedBank(t as never, "Invented P6D Bank");
    const a = await pinnable(t, f, bank, "Invented P6D unpin");
    await become(t, "authenticated", f.member);
    await t`select public.budget_pin(${a}, null, ${f.item})`;
    await t`select public.budget_mark_item_realised(${f.item})`;
    await t`select public.budget_unpin(${a}, null)`;
    expect(await t`select item_id from public.budget_item_realised`).toEqual([{ item_id: f.item }]);
  }));
});
