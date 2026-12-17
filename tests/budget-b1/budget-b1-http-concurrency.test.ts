/** #123 routes and races. All committed rows are invented. afterEach explicitly removes
 * fixture plans/categories/users; afterAll restores the public snapshot, including audit rows.
 * HTTP uses real local GoTrue password/TOTP sessions, never production keys or bank I/O.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { API_URL } from "../rls/support.ts";
import { dropUsers, localKeys, realUser, snapshotPublic, type RealUser } from "../support/real-household.ts";
import { connection, fixture, insertBody, rowKey, tables, updateBody, type Fixture, type Table } from "./support.ts";
let sql: Sql, restore: (()=>Promise<void>) | undefined, f: Fixture;
let member: RealUser, outsider: RealUser;
const committedUsers: string[] = [];
beforeAll(async () => {
  sql = connection(); restore = await snapshotPublic(sql);
  member = await realUser(sql,{member:true,totp:true}); outsider = await realUser(sql,{member:false,totp:true});
},60_000);
beforeEach(async () => {
  f = await sql.begin(async tx => {
    const value = await fixture(tx);
    // BU062: HTTP membership INSERT needs a Drobne line; keep the RLS assertions unchanged.
    const [d] = await tx`insert into public.budget_lines(plan_id,kind) values (${value.plan},'drobne') returning id`;
    await tx`insert into public.budget_line_months(line_id,month) select ${d!.id},m from generate_series(1,12) g(m)`;
    return value;
  });
  committedUsers.push(f.member,f.second,f.outsider);
});
afterEach(async () => {
  if (!f) return;
  await sql`delete from public.budget_plans where year in (2091,2092,2093,2094)`;
  await sql`delete from public.categories where id in (${f.category},${f.drobneCategory},${f.freeCategory},${f.noSideCategory}) or name like 'Invented race %'`;
  await dropUsers(sql,[f.member,f.second,f.outsider]);
});
afterAll(async () => {
  if (!sql) return;
  try { await restore?.(); }
  finally { await dropUsers(sql,[...committedUsers,...[member,outsider].filter(Boolean).map(u=>u.id)]); await sql.end({timeout:5}); }
});
const roles = ["anon","member","aal1","outsider","service_role"] as const;
async function rest(table: Table, role: typeof roles[number], method: string, body?: object, filtered = true) {
  const token = role === "member" ? member.aal2 : role === "aal1" ? member.aal1 : role === "outsider" ? outsider.aal2 : role === "service_role" ? localKeys().secret : null;
  const filter = filtered ? Object.entries(rowKey(table,f)).map(([k,v])=>`&${k}=eq.${v}`).join("") : "";
  const response = await fetch(`${API_URL}/rest/v1/${table}?select=*${filter}`,{
    method,headers:{apikey:role === "service_role" ? localKeys().secret : localKeys().publishable,...(token?{Authorization:`Bearer ${token}`} : {}),"Content-Type":"application/json",Prefer:"return=representation"},
    ...(body?{body:JSON.stringify(body)}:{}),
  });
  return {status:response.status, data:await response.json()};
}
async function image() {
  const all: Record<string,unknown> = {};
  for(const t of tables) all[t] = await sql.unsafe(`select to_jsonb(t) as row from public.${t} t order by 1`);
  return all;
}
describe("B1 AC9 — PostgREST matrix, all eight tables × five callers × four verbs", () => {
  for(const table of tables) for(const role of roles) it(`${table} ${role}: SELECT UPDATE DELETE INSERT`,async()=>{
    // BU062: exercise the member's DELETE privilege on a retired category, not an orphaned active one.
    if(role === "member" && (table === "budget_lines" || table === "budget_drobne_members"))
      await sql`update public.categories set active=false where id=${table === "budget_lines" ? f.category : f.drobneCategory}`;
    // BU062: the side INSERT privilege is tested on a retired category, not an active orphan.
    if(role === "member" && table === "budget_category_sides")
      await sql`update public.categories set active=false where id=${f.noSideCategory}`;
    const before = await image();
    const read = await rest(table,role,"GET");
    if(role === "anon") expect(read.data.code).toBe("42501");
    else {expect(read.status).toBe(200); expect(read.data).toHaveLength(role === "member" || role === "service_role" ? 1 : 0);}
    const update = await rest(table,role,"PATCH",updateBody(table,f));
    const remove = await rest(table,role,"DELETE");
    const create = await rest(table,role,"POST",insertBody(table,f),false);
    if(role === "member") {
      expect(update.status,JSON.stringify(update.data)).toBe(200); expect(update.data).toHaveLength(1);
      if(table === "budget_plans" || table === "budget_line_months") expect(remove.data.code).toBe("42501");
      // I1: a standalone DELETE cannot leave the category without its only side.
      else if(table === "budget_category_sides") { expect(remove.status).toBe(400); expect(remove.data.code).toBe("BU062"); }
      else { expect(remove.status,JSON.stringify(remove.data)).toBe(200); expect(remove.data).toHaveLength(1); }
      // No item-saving RPC is built in B1. A standalone HTTP POST is a whole transaction,
      // so its deferred mandatory-payment refusal is expected rather than bypassed.
      if(table === "budget_items") expect(create.data.code).toBe("BU009");
      // I1: a standalone bare-plan POST cannot omit the categories' sides.
      else if(table === "budget_plans") { expect(create.status).toBe(400); expect(create.data.code).toBe("BU062"); }
      // I2: a standalone childless line POST cannot omit its twelve months.
      else if(table === "budget_lines") { expect(create.status).toBe(400); expect(create.data.code).toBe("BU062"); }
      else {expect(create.status,JSON.stringify(create.data)).toBe(201); expect(create.data).toHaveLength(1);}
    } else {
      expect(create.data.code,JSON.stringify(create.data)).toBe("42501");
      for(const r of [update,remove]) {
        if(role === "anon" || role === "service_role" || (r===remove && (table === "budget_plans" || table === "budget_line_months"))) expect(r.data.code).toBe("42501");
        else {expect(r.status).toBe(200); expect(r.data).toEqual([]);}
      }
      expect(await image()).toEqual(before);
    }
  });
  it("AC1: duplicate year POST and pinned year PATCH are refused, no row changes", async()=>{
    const before = await image();
    expect((await rest("budget_plans","member","POST",{year:2091},false)).data.code).toBe("23505");
    for(const year of [2092,2094]) expect((await rest("budget_plans","member","PATCH",{year})).data.code).toBe("42501");
    expect(await image()).toEqual(before);
  });
  it("AC9: PostgREST cannot insert forged approval or change approval fields",async()=>{
    const patches = [{status:"approved"},{approved_at:"2026-01-01T00:00:00Z"},{approved_by:member.id}];
    for(const patch of patches) {
      expect((await rest("budget_plans","member","POST",{year:2094,...patch},false)).data.code).toBe("42501");
      expect((await rest("budget_plans","member","PATCH",patch)).data.code).toBe("42501");
    }
  });
});

