/** Criteria: budget spec §5 AC1/9/11/20/26/29/30/42 and §11 restore rule.
 * Expectations come from the verifier brief, not the migration's checks.
 * All tests in this file unconditionally roll back (including expected failures).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { attempt, become, becomeOwner, inRolledBackTransaction } from "../rls/support.ts";
import { connection, entities, fixture, insertBody, rowKey, tables, updateBody, where, type Fixture, type Table } from "./support.ts";
let sql: Sql;
beforeAll(() => { sql = connection(); });
afterAll(async () => { await sql?.end({ timeout: 5 }); });
const rolled = (body: (tx: TransactionSql, f: Fixture) => Promise<void>) => inRolledBackTransaction(sql, async tx => body(tx, await fixture(tx)));
const noDelete = new Set<Table>(["budget_plans", "budget_line_months"]);
const roles = ["anon", "member", "aal1", "outsider", "service_role", "postgres"] as const;
async function asRole(tx: TransactionSql, f: Fixture, role: typeof roles[number]) {
  if (role === "postgres") return becomeOwner(tx);
  await become(tx, role === "anon" || role === "service_role" ? role : "authenticated",
    role === "anon" ? null : role === "outsider" ? f.outsider : f.member, role === "aal1" ? "aal1" : "aal2");
}
async function refuse(tx: TransactionSql, query: (sp: TransactionSql) => Promise<readonly import("postgres").Row[]>, code: string) {
  const r = await attempt(tx, query);
  expect(r.code, r.message ?? "unexpected success").toBe(code);
}

describe("B1 AC9 — SQL write-path matrix", () => {
  for (const table of tables) for (const role of roles) for (const verb of ["select", "insert", "update", "delete"] as const) {
    it(`${table} ${role} ${verb}`, async () => rolled(async (tx, f) => {
      await asRole(tx, f, role);
      const r = await attempt(tx, async sp => {
        const key = where(rowKey(table, f));
        if (verb === "select") return sp.unsafe(`select * from public.${table} where ${key.clause}`, key.values);
        if (verb === "insert") {
          const rows = await sp`insert into public.${sp(table)} ${sp(insertBody(table, f))} returning *`;
          if (table === "budget_items") await sp`insert into public.budget_item_payments(item_id,month,amount_minor) values (${rows[0]!.id},1,1)`;
          await sp`set constraints budget_items_need_payment immediate`;
          return rows;
        }
        if (verb === "update") {
          // Literal predicates are generated from fixture UUIDs / integers, never external data.
          const keys = rowKey(table, f);
          const filter = Object.entries(keys).map(([k, v]) => `"${k}"='${v}'`).join(" and ");
          return sp`update public.${sp(table)} set ${sp(updateBody(table, f))} where ${sp.unsafe(filter)} returning *`;
        }
        const rows = await sp.unsafe(`delete from public.${table} where ${key.clause} returning *`, key.values);
        await sp`set constraints budget_items_need_payment immediate`;
        return rows;
      });
      const allowed = role === "postgres" || (role === "member" && !(verb === "delete" && noDelete.has(table))) || (role === "service_role" && verb === "select");
      if (allowed) { expect(r.code, r.message ?? "").toBeNull(); expect(r.rowCount).toBe(1); }
      else if ((role === "aal1" || role === "outsider") && verb !== "insert" && !(verb === "delete" && noDelete.has(table))) {
        expect(r.code).toBeNull(); expect(r.rowCount).toBe(0);
      } else { expect(r.code, r.message ?? "unexpected success").toBe("42501"); }
    }));
  }
  it("lists all 30 budget policies: membership predicate on every using/check, no extra command", async () => {
    const rows = await sql`select tablename, policyname, cmd, qual, with_check, roles from pg_policies where schemaname='public' and tablename = any(${tables.slice()}) order by tablename, cmd`;
    expect(rows).toHaveLength(30);
    for (const table of tables) {
      expect(rows.filter(r => r.tablename === table).map(r => r.cmd).sort()).toEqual(noDelete.has(table) ? ["INSERT", "SELECT", "UPDATE"] : ["DELETE", "INSERT", "SELECT", "UPDATE"]);
    }
    for (const r of rows) {
      expect(r.roles).toEqual(["authenticated"]);
      if (r.qual !== null) expect(r.qual).toBe("is_household_member()");
      if (r.with_check !== null) expect(r.with_check).toBe("is_household_member()");
    }
    const enabled = await sql`select relname from pg_class where relnamespace='public'::regnamespace and relname=any(${tables.slice()}) and relrowsecurity`;
    expect(enabled).toHaveLength(8);
    console.log("B1 pg_policies:", JSON.stringify(rows));
  });
  it("no new trigger function can be executed by any application role", async () => {
    const names = ["guard_budget_plan", "guard_budget_category_side", "guard_budget_line", "guard_budget_line_month",
      "guard_budget_drobne_member", "guard_budget_item", "guard_budget_item_payment", "guard_budget_item_refund",
      "budget_line_drobne_exclusive", "budget_drobne_line_exclusive", "check_budget_item_has_payment",
      "budget_add_category_to_plans", "budget_restore_category_in_plans", "log_budget_plan_changes",
      "log_budget_side_changes", "log_budget_line_changes", "log_budget_line_month_changes", "log_budget_drobne_changes",
      "log_budget_item_changes", "log_budget_item_payment_changes", "log_budget_item_refund_changes"];
    const functions = await sql`select p.proname, has_function_privilege('anon',p.oid,'execute') as anon,
      has_function_privilege('authenticated',p.oid,'execute') as authenticated,
      has_function_privilege('service_role',p.oid,'execute') as service_role from pg_proc p
      where p.pronamespace='public'::regnamespace and p.proname=any(${names})`;
    expect(functions).toHaveLength(21);
    for(const fn of functions) expect(fn).toMatchObject({anon:false,authenticated:false,service_role:false});
  });

});

const pinned: Record<Table, string[]> = {
  budget_plans: ["id", "year", "created_at"], budget_category_sides: ["plan_id", "category_id"],
  budget_lines: ["id", "plan_id", "kind", "category_id"], budget_line_months: ["line_id", "month", "currency"],
  budget_drobne_members: ["plan_id", "category_id"], budget_items: ["id", "plan_id", "created_at"],
  budget_item_payments: ["id", "item_id", "currency"], budget_item_refunds: ["id", "item_id", "currency"],
};
function changed(column: string, f: Fixture) {
  switch (column) {
    case "id": return crypto.randomUUID(); case "year": return 2094; case "created_at": return "2001-01-01T00:00:00Z";
    case "plan_id": return f.otherPlan; case "category_id": return f.noSideCategory; case "kind": return "drobne";
    case "line_id": return f.otherLine; case "month": return 2; case "item_id": return f.otherItem; case "currency": return "EUR";
    default: throw new Error(column);
  }
}
describe("B1 AC9 — pinned fields, direct authenticated SQL", () => {
  for (const table of tables) for (const column of pinned[table]) {
    it(`refuses ${table}.${column} with 42501 (not a JWT role marker)`, async () => rolled(async (tx, f) => {
      await become(tx, "authenticated", f.member);
      // A forged role claim does not turn a real authenticated SQL session into the owner.
      await tx`select set_config('request.jwt.claim.role','service_role',true)`;
      const key = where(rowKey(table, f));
      await refuse(tx, sp => sp.unsafe(`update public.${table} set "${column}"=$${key.values.length + 1} where ${key.clause} returning *`, [...key.values, changed(column, f)]), "42501");
    }));
  }
  for (const field of ["status", "approved_at", "approved_by"] as const) {
    it(`refuses member ${field} on insert and update; approval cannot be reversed`, async () => rolled(async (tx, f) => {
      await become(tx, "authenticated", f.member);
      const value = field === "status" ? "approved" : field === "approved_at" ? "2026-01-01T00:00:00Z" : f.member;
      await refuse(tx, sp => sp`insert into public.budget_plans ${sp({ year: 2094, [field]: value })} returning *`, "42501");
      await refuse(tx, sp => sp`update public.budget_plans set ${sp({ [field]: value })} where id=${f.plan} returning *`, "42501");
      await becomeOwner(tx);
      await tx`update public.budget_plans set status='approved', approved_at=now(), approved_by=${f.member} where id=${f.plan}`;
      await become(tx, "authenticated", f.second);
      await refuse(tx, sp => sp`update public.budget_plans set status='draft',approved_at=null,approved_by=null where id=${f.plan} returning *`, "42501");
    }));
  }
  it("overwrites forged creation timestamps on member inserts", async () => rolled(async (tx, f) => {
    await become(tx, "authenticated", f.member);
    const p = await tx`insert into public.budget_plans(year,created_at) values (2094,'2001-01-01') returning created_at=now() as pinned`;
    const i = await tx`insert into public.budget_items(plan_id,name,kind,category_id,created_at) values (${f.plan},'Timestamp test','wydatek',${f.category},'2001-01-01') returning id,created_at=now() as pinned`;
    await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${i[0]!.id},1,1)`;
    expect(p[0]!.pinned).toBe(true); expect(i[0]!.pinned).toBe(true);
  }));
  it("preserves owner repair access to year, approval, identities and parent keys", async () => rolled(async (tx, f) => {
    await tx`update public.budget_plans set year=2094,status='approved',approved_at=now(),approved_by=${f.member},created_at='2001-01-01' where id=${f.plan}`;
    await tx`update public.budget_line_months set line_id=${f.otherLine},month=12 where line_id=${f.line}`;
    await tx`update public.budget_item_payments set id=${crypto.randomUUID()},item_id=${f.otherItem} where id=${f.payment}`;
    await tx`update public.budget_item_refunds set id=${crypto.randomUUID()},item_id=${f.otherItem} where id=${f.refund}`;
    await tx`update public.budget_items set plan_id=${f.otherPlan},created_at='2001-01-01' where id=${f.item}`;
    expect((await tx`select year,status from public.budget_plans where id=${f.plan}`)[0]).toEqual({ year: 2094, status: "approved" });
    await tx`set constraints budget_items_need_payment immediate`;
  }));
});

describe("B1 AC1 — one plan per calendar year", () => {
  for (const role of ["member", "postgres"] as const) it(`rejects duplicate year through ${role} SQL`, async () => rolled(async (tx, f) => {
    await asRole(tx, f, role);
    await refuse(tx, sp => sp`insert into public.budget_plans(year) values (2091) returning *`, "23505");
    if (role === "member") for (const year of [2092, 2094]) await refuse(tx, sp => sp`update public.budget_plans set year=${year} where id=${f.plan} returning *`, "42501");
    else await refuse(tx, sp => sp`update public.budget_plans set year=2092 where id=${f.plan} returning *`, "23505");
  }));
});

describe("B1 AC20 — refund parameter bounds and completeness", () => {
  for (const [p,n] of [[-1,0],[101,0],[0,-1],[0,7],[null,0],[0,null]] as const) it(`refuses refunded p=${p} n=${n}`, async () => rolled(async (tx, f) => {
    await become(tx,"authenticated",f.member);
    await refuse(tx, sp => sp`update public.budget_lines set refunded=true,refund_percent=${p},refund_delay=${n} where id=${f.line} returning *`, "23514");
  }));
  for (const [p,n] of [[0,0],[100,6]] as const) it(`accepts inclusive p=${p} n=${n}`, async () => rolled(async (tx, f) => {
    await become(tx,"authenticated",f.member);
    expect((await tx`update public.budget_lines set refunded=true,refund_percent=${p},refund_delay=${n} where id=${f.line} returning *`)).toHaveLength(1);
  }));
  for (const [p,n] of [[0,null],[null,0],[100,6]] as const) it(`refuses not-refunded with p=${p} n=${n}`, async () => rolled(async (tx,f) => {
    await refuse(tx, sp => sp`update public.budget_lines set refund_percent=${p},refund_delay=${n} where id=${f.line} returning *`, "23514");
  }));
});

describe("B1 AC29 — a payment is mandatory at the transaction boundary", () => {
  it("refuses no-payment insert and last-payment delete when constraints are made immediate", async () => rolled(async (tx, f) => {
    await become(tx,"authenticated",f.member);
    await refuse(tx, async sp => {
      await sp`insert into public.budget_items(plan_id,name,kind,category_id) values (${f.plan},'No payment','wydatek',${f.category})`;
      return sp`set constraints budget_items_need_payment immediate`;
    }, "BU009");
    await refuse(tx, async sp => {
      await sp`delete from public.budget_item_payments where item_id=${f.item}`;
      return sp`set constraints budget_items_need_payment immediate`;
    }, "BU009");
  }));
  it("accepts item then payments in one transaction, replacement, and item cascade", async () => rolled(async (tx,f) => {
    await become(tx,"authenticated",f.member);
    const i = (await tx`insert into public.budget_items(plan_id,name,kind,category_id) values (${f.plan},'Valid item','wydatek',${f.category}) returning id`)[0]!.id;
    await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${i},1,1),(${i},1,2)`;
    await tx`set constraints budget_items_need_payment immediate`;
    await tx`set constraints budget_items_need_payment deferred`;
    await tx`delete from public.budget_item_payments where item_id=${i}`;
    await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${i},12,3)`;
    await tx`set constraints budget_items_need_payment immediate`;
    await tx`delete from public.budget_items where id=${i}`;
    await tx`set constraints budget_items_need_payment immediate`;
    expect(await tx`select * from public.budget_item_payments where item_id=${i}`).toHaveLength(0);
  }));
  it("owner cannot reparent an item's last payment leaving it empty", async () => rolled(async (tx,f) => {
    await tx`delete from public.budget_item_payments where id=${f.secondPayment}`;
    await refuse(tx, async sp => {
      await sp`update public.budget_item_payments set item_id=${f.otherItem} where id=${f.payment}`;
      return sp`set constraints budget_items_need_payment immediate`;
    }, "BU009");
  }));
});

describe("B1 AC30 — payment/refund domain", () => {
  for (const table of ["budget_item_payments","budget_item_refunds"] as const) {
    for (const amount of [-1,0,1000000000000000]) it(`${table} refuses amount ${amount} on insert and update`, async () => rolled(async (tx,f) => {
      await become(tx,"authenticated",f.member);
      await refuse(tx, sp => sp`insert into public.${sp(table)}(item_id,month,amount_minor) values (${f.item},1,${amount}) returning *`, "23514");
      await refuse(tx, sp => sp`update public.${sp(table)} set amount_minor=${amount} where item_id=${f.item} returning *`, "23514");
    }));
    for (const month of [0,13,-1]) it(`${table} refuses month ${month} on insert and update`, async () => rolled(async (tx,f) => {
      await refuse(tx, sp => sp`insert into public.${sp(table)}(item_id,month,amount_minor) values (${f.item},${month},1) returning *`, "23514");
      await refuse(tx, sp => sp`update public.${sp(table)} set month=${month} where item_id=${f.item} returning *`, "23514");
    }));
    it(`${table} accepts 1 and 12, positive 1 and 15-digit amounts, duplicate months`, async () => rolled(async (tx,f) => {
      await become(tx,"authenticated",f.member);
      expect(await tx`insert into public.${tx(table)}(item_id,month,amount_minor) values (${f.item},1,1),(${f.item},12,999999999999999),(${f.item},12,2) returning *`).toHaveLength(3);
      // AC30 amended: 1–12 remain the month bound; refunds may also name Y+1.
      if (table === "budget_item_refunds") {
        expect(await tx`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${f.item},1,1,1),(${f.item},12,2,1) returning *`).toHaveLength(2);
        expect(await tx`update public.budget_item_refunds set year_offset=1 where id=${f.refund} returning year_offset`).toMatchObject([{year_offset:1}]);
      }
    }));
  }
  it("refuses refunds on inflows and converting an expense with refunds to inflow", async () => rolled(async (tx,f) => {
    await become(tx,"authenticated",f.member);
    await tx`update public.budget_items set kind='wplyw' where id=${f.otherItem}`;
    await refuse(tx, sp => sp`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${f.otherItem},1,1) returning *`, "BU007");
    await refuse(tx, sp => sp`update public.budget_items set kind='wplyw' where id=${f.item} returning *`, "BU008");
    await becomeOwner(tx);
    await refuse(tx, sp => sp`update public.budget_item_refunds set item_id=${f.otherItem} where id=${f.refund} returning *`, "BU007");
  }));
});

describe("B1 adversarial invariants", () => {
  it("refuses a refund on a non-refunded line by insert and update; zero before turning off", async () => rolled(async (tx,f) => {
    await become(tx,"authenticated",f.member);
    await refuse(tx, sp => sp`insert into public.budget_line_months(line_id,month,refund_minor) values (${f.line},2,1) returning *`, "BU005");
    await refuse(tx, sp => sp`update public.budget_line_months set refund_minor=-1 where line_id=${f.line} returning *`, "BU005");
    await tx`update public.budget_lines set refunded=true,refund_percent=100,refund_delay=0 where id=${f.line}`;
    await tx`update public.budget_line_months set refund_minor=1 where line_id=${f.line}`;
    await refuse(tx, sp => sp`update public.budget_lines set refunded=false,refund_percent=null,refund_delay=null where id=${f.line} returning *`, "BU006");
    await tx`update public.budget_line_months set refund_minor=0 where line_id=${f.line}`;
    await tx`update public.budget_lines set refunded=false,refund_percent=null,refund_delay=null where id=${f.line}`;
  }));
  it("Drobne cannot be refunded or duplicated, category lines need category and side, exclusion works both ways", async () => rolled(async (tx,f) => {
    await become(tx,"authenticated",f.member);
    await refuse(tx, sp => sp`insert into public.budget_lines(plan_id,kind,refunded,refund_percent,refund_delay) values (${f.plan},'drobne',true,50,1) returning *`, "23514");
    await tx`insert into public.budget_lines(plan_id,kind) values (${f.plan},'drobne')`;
    await refuse(tx, sp => sp`insert into public.budget_lines(plan_id,kind) values (${f.plan},'drobne') returning *`, "23505");
    await refuse(tx, sp => sp`insert into public.budget_lines(plan_id,kind) values (${f.plan},'category') returning *`, "23514");
    await refuse(tx, sp => sp`insert into public.budget_lines(plan_id,kind,category_id) values (${f.plan},'category',${f.noSideCategory}) returning *`, "23503");
    await refuse(tx, sp => sp`insert into public.budget_drobne_members values (${f.plan},${f.noSideCategory}) returning *`, "23503");
    await refuse(tx, sp => sp`insert into public.budget_lines(plan_id,kind,category_id) values (${f.plan},'category',${f.drobneCategory}) returning *`, "BU003");
    await refuse(tx, sp => sp`insert into public.budget_drobne_members values (${f.plan},${f.category}) returning *`, "BU004");
  }));
  for (const name of ["", " \t\n ", "\u00a0 \u00a0"]) it(`refuses blank name ${JSON.stringify(name)}`, async () => rolled(async (tx,f) => {
    await refuse(tx, sp => sp`update public.budget_items set name=${name} where id=${f.item} returning *`, "BU001");
    await refuse(tx, sp => sp`insert into public.budget_items(plan_id,name,kind,category_id) values (${f.plan},${name},'wydatek',${f.category}) returning *`, "BU001");
  }));
  it("trims NBSP, accepts 80 Unicode characters and refuses 81 (insert and update)", async () => rolled(async (tx,f) => {
    await become(tx,"authenticated",f.member);
    const name = "ą".repeat(80);
    expect((await tx`update public.budget_items set name=${`\u00a0 ${name} \u00a0`} where id=${f.item} returning name`)[0]!.name).toBe(name);
    await refuse(tx, sp => sp`update public.budget_items set name=${"ą".repeat(81)} where id=${f.item} returning *`, "BU002");
    await refuse(tx, sp => sp`insert into public.budget_items(plan_id,name,kind,category_id) values (${f.plan},${"a".repeat(81)},'wydatek',${f.category}) returning *`, "BU002");
  }));
  it("line money allows negative/zero/15 digits and refuses 16 digits for amounts and resolved refunds", async () => rolled(async (tx,f) => {
    await tx`update public.budget_lines set refunded=true,refund_percent=0,refund_delay=0 where id=${f.line}`;
    for (const column of ["amount_minor","refund_minor"]) {
      for (const value of [-999999999999999,0,999999999999999]) expect(await tx`update public.budget_line_months set ${tx({[column]:value})} where line_id=${f.line} returning *`).toHaveLength(1);
      for (const value of [-1000000000000000,1000000000000000]) await refuse(tx, sp => sp`update public.budget_line_months set ${sp({[column]:value})} where line_id=${f.line} returning *`, "23514");
    }
  }));
  for (const table of ["budget_line_months","budget_item_payments","budget_item_refunds"] as const) it(`${table} refuses non-PLN on every insert and owner update`, async () => rolled(async (tx,f) => {
    await refuse(tx, sp => sp`insert into public.${sp(table)} ${sp({...insertBody(table,f),currency:"EUR"})} returning *`, "23514");
    const key = where(rowKey(table,f));
    await refuse(tx, sp => sp.unsafe(`update public.${table} set currency='EUR' where ${key.clause} returning *`,key.values), "23514");
  }));
  it("owner category deletion cannot cascade away amounts", async () => rolled(async (tx,f) => {
    await tx`update public.budget_line_months set amount_minor=1234 where line_id=${f.line}`;
    await refuse(tx, sp => sp`delete from public.categories where id=${f.category} returning *`, "23503");
    expect((await tx`select amount_minor::text from public.budget_line_months where line_id=${f.line}`)[0]!.amount_minor).toBe("1234");
  }));
});

// Exported metadata is intentionally not read from pg_proc or the migration: these are the
// brief's independently enumerated audit fields. Repairs must be logged too.
export { entities };
