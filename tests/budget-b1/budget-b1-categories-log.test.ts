/** #123 AC11, AC26, §11 restore, AC42. All fixtures and logs roll back. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { become, becomeOwner, inRolledBackTransaction } from "../rls/support.ts";
import { connection, entities, fixture, insertBody, rowKey, tables, where, type Fixture, type Table } from "./support.ts";
let sql: Sql;
beforeAll(() => { sql = connection(); });
afterAll(async () => { await sql?.end({ timeout: 5 }); });
const rolled = (body: (tx: TransactionSql, f: Fixture) => Promise<void>) => inRolledBackTransaction(sql, async tx => body(tx, await fixture(tx)));
async function approveFixture(tx: TransactionSql, f: Fixture) {
  await tx`update public.budget_plans set status='approved',approved_at=now(),approved_by=${f.member} where id=${f.otherPlan}`;
}
async function planImage(tx: TransactionSql) {
  const result: Record<string, unknown> = {};
  for (const table of tables) result[table] = await tx.unsafe(`select to_jsonb(t) as row from public.${table} t order by 1`);
  return result;
}
async function zeroLine(tx: TransactionSql, plan: string, category: string) {
  const lines = await tx`select id from public.budget_lines where plan_id=${plan} and category_id=${category}`;
  expect(lines).toHaveLength(1);
  const months = await tx`select month,amount_minor::text,refund_minor::text,edited,refund_edited from public.budget_line_months where line_id=${lines[0]!.id} order by month`;
  expect(months).toEqual(Array.from({length:12},(_,i) => ({month:i+1,amount_minor:"0",refund_minor:"0",edited:false,refund_edited:false})));
}
describe("B1 AC11/AC26 — new categories in every draft and approved plan", () => {
  for (const [group, own, side] of [["przychody",false,"przychody"],["neutral",false,"wydatki"],["neutral",true,"poza_planem"],["przychody",true,"przychody"]] as const) {
    it(`group=${group} own=${own}: ${side}, zero months except outside plan, member actor`, async () => rolled(async (tx,f) => {
      await approveFixture(tx,f);
      await become(tx,"authenticated",f.member);
      let category: string;
      if (own) {
        // Own-transfer cannot be created by a member. Keep auth.uid while using owner repair.
        await tx`reset role`;
        category = (await tx`insert into public.categories(name,color_group,is_own_transfer) values (${`Invented own ${crypto.randomUUID()}`},${group},true) returning id`)[0]!.id;
      } else {
        category = (await tx`select public.add_category(${`Invented new ${crypto.randomUUID().slice(0,12)}`},${group}) as id`)[0]!.id;
      }
      const sides = await tx`select plan_id,side from public.budget_category_sides where category_id=${category} order by plan_id`;
      expect(sides).toHaveLength(2); expect(sides.every(s=>s.side===side)).toBe(true);
      if (side === "poza_planem") expect(await tx`select id from public.budget_lines where category_id=${category}`).toHaveLength(0);
      else for (const p of [f.plan,f.otherPlan]) await zeroLine(tx,p,category);
      const log = await tx`select actor,entity,action,at from public.activity_log where
        entity in ('budget_side','budget_line','budget_line_month') and action='insert'
        and (new_value->>'category_id'=${category} or new_value->>'line_id' in (select id::text from public.budget_lines where category_id=${category}))`;
      expect(log).toHaveLength(side === "poza_planem" ? 2 : 28);
      expect(log.every(l=>l.actor===f.member && l.at instanceof Date)).toBe(true);
    }));
  }
  it("retiring writes nothing to any plan; restore recreates missing lines with zeros, not Drobne", async () => rolled(async (tx,f) => {
    await approveFixture(tx,f);
    await tx`update public.budget_line_months set amount_minor=123 where line_id=${f.line}`;
    const before = await planImage(tx);
    await become(tx,"authenticated",f.member);
    // #180 S1 re-expression: "Zapomnij" carries the pair count the sheet showed (here: as of this statement).
    await tx`select public.deactivate_category(${f.category},null,true,(select count(*)::int from public.merchant_categories where category_id=${f.category}))`;
    expect(await planImage(tx)).toEqual(before);
    // Simulates a line already absent, as §11 explicitly requires restore to handle.
    await tx`delete from public.budget_lines where id=${f.line}`;
    await tx`delete from public.budget_lines where id=${f.otherLine}`;
    await tx`insert into public.budget_drobne_members values (${f.otherPlan},${f.category})`;
    await tx`select public.restore_category(${f.category})`;
    await zeroLine(tx,f.plan,f.category);
    expect(await tx`select id from public.budget_lines where plan_id=${f.otherPlan} and category_id=${f.category}`).toHaveLength(0);
    expect(await tx`select * from public.budget_drobne_members where plan_id=${f.otherPlan} and category_id=${f.category}`).toHaveLength(1);
  }));
  it("restore preserves an existing nonzero line and creates missing sides, but no outside-plan line", async () => rolled(async (tx,f) => {
    await tx`update public.budget_line_months set amount_minor=123 where line_id=${f.line}`;
    await become(tx,"authenticated",f.member);
    // #180 S1 re-expression: the shown pair count travels with "Zapomnij".
    await tx`select public.deactivate_category(${f.category},null,true,(select count(*)::int from public.merchant_categories where category_id=${f.category}))`;
    await tx`delete from public.budget_lines where id=${f.otherLine}`;
    await tx`delete from public.budget_category_sides where plan_id=${f.otherPlan} and category_id=${f.category}`;
    await tx`select public.restore_category(${f.category})`;
    expect((await tx`select amount_minor::text from public.budget_line_months where line_id=${f.line}`)[0]!.amount_minor).toBe("123");
    await zeroLine(tx,f.otherPlan,f.category);
    await tx`select public.deactivate_category(${f.freeCategory},null,true,(select count(*)::int from public.merchant_categories where category_id=${f.freeCategory}))`;
    await tx`update public.budget_category_sides set side='poza_planem' where category_id=${f.freeCategory}`;
    await tx`select public.restore_category(${f.freeCategory})`;
    expect(await tx`select id from public.budget_lines where category_id=${f.freeCategory}`).toHaveLength(0);
  }));
});

type Entry = { actor: string | null; entity: string; entity_id: string; action: string; field: string | null; old_value: unknown; new_value: unknown; source: string; at: Date; at_current: boolean };
const entries = (tx: TransactionSql, table: Table) => tx<Entry[]>`select actor,entity,entity_id,action,field,old_value,new_value,source,at,at=transaction_timestamp() as at_current from public.activity_log where entity=${entities[table]} order by id`;
const entityKey = (table: Table, row: Record<string, unknown>) => table === "budget_category_sides" || table === "budget_drobne_members" ? `${row.plan_id}:${row.category_id}` : table === "budget_line_months" ? `${row.line_id}:${row.month}` : String(row.id);
const watched: Record<Table,string[]> = {
  budget_plans:["year","status","approved_at","approved_by"], budget_category_sides:["side","plan_id","category_id"],
  budget_lines:["mode","refunded","refund_percent","refund_delay","kind","category_id","plan_id"],
  budget_line_months:["amount_minor","edited","refund_minor","refund_edited","month","line_id"],
  budget_drobne_members:["plan_id","category_id"], budget_items:["name","kind","category_id","suggestion","plan_id"],
  budget_item_payments:["month","amount_minor","item_id"], budget_item_refunds:["month","amount_minor","item_id"],
};
async function prepareUpdate(tx: TransactionSql, f: Fixture, table: Table, field: string): Promise<Record<string, unknown>> {
  if (table === "budget_plans") {
    if (field === "year") return {year:2094};
    await approveFixture(tx,{...f,otherPlan:f.plan});
    if (field === "status") return {status:"draft",approved_at:null,approved_by:null};
    return field === "approved_at" ? {approved_at:"2002-01-01T00:00:00Z"} : {approved_by:f.second};
  }
  if (table === "budget_category_sides") {
    if (field === "side") return {side:"przychody"};
    if (field === "plan_id") { await tx`delete from public.budget_category_sides where plan_id=${f.otherPlan} and category_id=${f.freeCategory}`; return {plan_id:f.otherPlan}; }
    return {category_id:f.noSideCategory};
  }
  if (table === "budget_lines") {
    if (["refunded","refund_percent","refund_delay"].includes(field)) {
      if(field !== "refunded") await tx`update public.budget_lines set refunded=true,refund_percent=1,refund_delay=1 where id=${f.line}`;
      return field === "refunded" ? {refunded:true,refund_percent:50,refund_delay:0} : {[field]:2};
    }
    if (field === "kind") return {kind:"drobne",category_id:null};
    if (field === "category_id") return {category_id:f.freeCategory};
    if (field === "plan_id") { await tx`delete from public.budget_lines where id=${f.otherLine}`; return {plan_id:f.otherPlan}; }
    return {mode:"last_year"};
  }
  if (table === "budget_line_months") {
    if(field === "refund_minor") await tx`update public.budget_lines set refunded=true,refund_percent=50,refund_delay=0 where id=${f.line}`;
    if(field === "line_id") { await tx`delete from public.budget_line_months where line_id=${f.otherLine}`; return {line_id:f.otherLine}; }
    return {[field]:field.endsWith("edited") ? true : field === "month" ? 2 : 42};
  }
  if (table === "budget_drobne_members") return field === "plan_id" ? {plan_id:f.otherPlan} : {category_id:f.freeCategory};
  if (table === "budget_items") {
    if(field === "kind") { await tx`delete from public.budget_item_refunds where item_id=${f.item}`; return {kind:"wplyw"}; }
    return field === "plan_id" ? {plan_id:f.otherPlan} : field === "category_id" ? {category_id:f.freeCategory} : field === "name" ? {name:"Different invented name"} : {suggestion:true};
  }
  return field === "item_id" ? {item_id:f.otherItem} : {[field]:field === "month" ? 12 : 321};
}
describe("B1 AC42 — complete audit of the eight tables", () => {
  for (const table of tables) {
    it(`${table}: member INSERT has whole new row, correct key, actor and timestamp`, async () => rolled(async (tx,f) => {
      await become(tx,"authenticated",f.second);
      const before = (await entries(tx,table)).length;
      const row = (await tx`insert into public.${tx(table)} ${tx(insertBody(table,f))} returning to_jsonb(${tx(table)}.*) as row`)[0]!.row;
      if(table === "budget_items") await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${row.id},1,1)`;
      const log = (await entries(tx,table)).slice(before);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({actor:f.second,entity_id:entityKey(table,row),action:"insert",field:null,old_value:null,source:"manual"});
      expect(log[0]!.new_value).toEqual(JSON.parse(JSON.stringify(row)));
      expect(log[0]!.at).toBeInstanceOf(Date); expect(log[0]!.at_current).toBe(true);
    }));
    it(`${table}: DELETE has whole old row; no-op UPDATE logs nothing`, async () => rolled(async (tx,f) => {
      await become(tx,"authenticated",f.member);
      if(table === "budget_plans" || table === "budget_line_months") await tx`reset role`;
      const key = where(rowKey(table,f));
      const row = (await tx.unsafe(`select to_jsonb(t) as row from public.${table} t where ${key.clause}`,key.values))[0]!.row;
      const before = (await entries(tx,table)).length;
      const field = Object.keys(rowKey(table,f))[0]!;
      await tx.unsafe(`update public.${table} set "${field}"="${field}" where ${key.clause}`,key.values);
      expect(await entries(tx,table)).toHaveLength(before);
      await tx.unsafe(`delete from public.${table} where ${key.clause}`,key.values);
      const log = (await entries(tx,table)).slice(before);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({actor:f.member,entity_id:entityKey(table,row),action:"delete",field:null,new_value:null,source:"manual"});
      expect(log[0]!.old_value).toEqual(JSON.parse(JSON.stringify(row)));
      expect(log[0]!.at_current).toBe(true);
    }));
    for (const field of watched[table]) it(`${table}.${field}: changed field logs old -> new (owner repair included)`, async () => rolled(async (tx,f) => {
      const patch = await prepareUpdate(tx,f,table,field);
      const key = where(rowKey(table,f));
      const row = (await tx.unsafe(`select to_jsonb(t) as row from public.${table} t where ${key.clause}`,key.values))[0]!.row;
      // Owner-run repair with a member request; ensures the actor is auth.uid(), not current_user.
      await become(tx,"authenticated",f.member); await tx`reset role`;
      const before = (await entries(tx,table)).length;
      const filter = Object.entries(rowKey(table,f)).map(([k,v])=>`"${k}"='${v}'`).join(" and ");
      const next = (await tx`update public.${tx(table)} set ${tx(patch)} where ${tx.unsafe(filter)} returning to_jsonb(${tx(table)}.*) as row`)[0]!.row;
      const log = (await entries(tx,table)).slice(before);
      const changed = Object.keys(patch).filter(k=>JSON.stringify(row[k])!==JSON.stringify(next[k]));
      expect(log.map(e=>e.field).sort()).toEqual(changed.sort());
      for (const entry of log) {
        expect(entry).toMatchObject({actor:f.member,entity_id:entityKey(table,next),action:"update",old_value:row[entry.field!],new_value:next[entry.field!],source:"manual"});
        expect(entry.at).toBeInstanceOf(Date); expect(entry.at_current).toBe(true);
      }
    }));
  }
  it("postgres without request logs a null actor", async () => rolled(async (tx,f) => {
    await becomeOwner(tx);
    await tx`update public.budget_items set name='Owner repair' where id=${f.item}`;
    expect((await entries(tx,"budget_items")).at(-1)).toMatchObject({actor:null,field:"name",old_value:"Invented item",new_value:"Owner repair"});
  }));
});
