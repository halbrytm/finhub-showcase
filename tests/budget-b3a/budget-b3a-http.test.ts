/** AC9: real local password+TOTP sessions, both tables and all five invoker RPCs. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { API_URL } from "../rls/support.ts";
import { dropUsers, localKeys, realUser, snapshotPublic, type RealUser } from "../support/real-household.ts";
import { connection, seed, row, tables, type Fixture } from "./support.ts";
let sql:Sql,f:Fixture,restore:(()=>Promise<void>)|undefined,member:RealUser,outsider:RealUser;
const users:string[]=[];
beforeAll(async()=>{
  sql=connection(); restore=await snapshotPublic(sql); f=await seed(sql); users.push(f.member,f.second,f.outsider);
  member=await realUser(sql,{member:true,totp:true}); users.push(member.id);
  outsider=await realUser(sql,{member:false,totp:true}); users.push(outsider.id);
},60_000);
afterAll(async()=>{try{await restore?.();}finally{await dropUsers(sql,users);await sql?.end({timeout:5});}});
const roles=['anon','member','aal1','outsider','service_role'] as const;
type Role=typeof roles[number];
async function request(path:string,role:Role,method:string,body?:object){
  const key=role==='service_role'?localKeys().secret:localKeys().publishable;
  const token=role==='member'?member.aal2:role==='aal1'?member.aal1:role==='outsider'?outsider.aal2:null;
  const r=await fetch(`${API_URL}/rest/v1/${path}`,{method,headers:{apikey:key,...(token?{Authorization:`Bearer ${token}`} : {}),
    'Content-Type':'application/json',Prefer:'return=representation'},...(body?{body:JSON.stringify(body)}:{})});
  const raw=await r.text();return {status:r.status,data:raw?JSON.parse(raw):null};
}
async function image(id:string){return {
  pins:await sql`select * from public.budget_pins where transaction_id=${id}`,
  flags:await sql`select * from public.budget_one_offs where transaction_id=${id}`,
  logs:await sql`select * from public.activity_log where new_value->>'transaction_id'=${id} or old_value->>'transaction_id'=${id} order by id`,
};}
describe('B3a AC9 PostgREST write-path matrix',()=>{
  for(const role of roles) for(const table of tables) it(`${role} ${table}: SELECT INSERT UPDATE DELETE`,async()=>{
    const id=await row(sql,f), stamp=table==='budget_pins'?'pinned':'flagged';
    const body={transaction_id:id,...(table==='budget_pins'?{item_id:f.item}:{}),[`${stamp}_by`]:outsider.id,[`${stamp}_at`]:'2000-01-01T00:00:00Z'};
    const initial=await request(table,'member','POST',body);expect(initial.status,JSON.stringify(initial.data)).toBe(201);
    expect(initial.data[0][`${stamp}_by`]).toBe(member.id);
    expect(new Date(initial.data[0][`${stamp}_at`]).getTime()).toBeGreaterThan(Date.now()-60_000);
    const path=`${table}?transaction_id=eq.${id}&select=*`,before=await image(id);
    const read=await request(path,role,'GET');
    if(role==='anon') expect(read.data.code).toBe('42501');
    else {expect(read.status).toBe(200);expect(read.data).toHaveLength(role==='member'||role==='service_role'?1:0);}
    const update=await request(path,role,'PATCH',{[`${stamp}_at`]:'2000-01-01T00:00:00Z'});
    expect(update.data.code).toBe('42501');
    const del=await request(path,role,'DELETE');
    if(role==='anon'||role==='service_role') expect(del.data.code).toBe('42501');
    else {expect(del.status).toBe(200);expect(del.data).toHaveLength(role==='member'?1:0);}
    const newId=await row(sql,f);
    const created=await request(table,role,'POST',{...body,transaction_id:newId});
    if(role==='member') {expect(created.status).toBe(201);expect(created.data[0][`${stamp}_by`]).toBe(member.id);}
    else {expect(created.data.code).toBe('42501');expect(await image(id)).toEqual(before);expect((await image(newId)).pins).toEqual([]);expect((await image(newId)).flags).toEqual([]);}
  });
  for(const role of roles) it(`${role}: all five RPCs over HTTP`,async()=>{
    const id=await row(sql,f),before=await image(id);
    const calls=[['budget_pin',{p_transaction_id:id,p_part:null,p_item_id:f.item}],
      ['budget_unpin',{p_transaction_id:id,p_part:null}],['budget_flag',{p_transaction_id:id,p_part:null}],
      ['budget_unflag',{p_transaction_id:id,p_part:null}],['budget_pin_bulk',{p_transaction_ids:[id],p_item_id:f.otherItem}]] as const;
    for(const [name,args] of calls){
      const r=await request(`rpc/${name}`,role,'POST',args);
      if(role==='member') {expect(r.status,JSON.stringify(r.data)).toBeLessThan(300);if(name==='budget_pin_bulk')expect(r.data).toEqual({pinned:1,skipped:0});}
      else {expect(r.data.code).toBe('42501');expect(await image(id)).toEqual(before);}
    }
    if(role==='member') expect((await image(id)).pins[0]!.item_id).toBe(f.otherItem);
  });
});
