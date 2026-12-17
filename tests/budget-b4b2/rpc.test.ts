/** Database authority boundary: expected rules come from ACs and decisions, never RPC output. */
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import type {Sql,TransactionSql} from 'postgres';
import {connect,createUser,provision,become,becomeOwner,attempt,inRolledBackTransaction} from '../rls/support.ts';
import {fixture,payload,lineState,refunded,itemInput,type Fixture} from './support.ts';
vi.mock('@/lib/supabase/server',()=>({createClient:vi.fn()}));
let sql:Sql;
beforeAll(async()=>{sql=await connect();});afterAll(async()=>{await sql.end();});
async function setup(t:TransactionSql){const f=await fixture(t as unknown as Sql);const member=await createUser(t,'b4b2-member'),outsider=await createUser(t,'b4b2-outsider');await provision(t,member);return {...f,member,outsider};}
const run=(fn:(t:TransactionSql)=>Promise<unknown>)=>inRolledBackTransaction(sql,fn);
const save=(t:TransactionSql,f:Fixture,p:unknown)=>t`select public.budget_save_line(${f.line},${t.json(p as never)})`;
const move=(t:TransactionSql,f:Fixture,p:unknown,direction='in')=>t`select public.budget_move_drobne(${f.plan},${f.c},${direction},${t.json(p as never)})`;
const calls=(t:TransactionSql,f:Fixture,p:unknown)=>[
 ()=>save(t,f,p),()=>move(t,f,{basis:{category:Array.from({length:12},(_,i)=>(i+1)*101),drobne:null,next:{lineId:f.nextLine,refund:null,refundEdited:Array(12).fill(false)}},drobne:Array(12).fill(0),nextYear:null}),
 ()=>t`select public.budget_set_side(${f.plan},${f.c},'wydatki')`,
 ()=>t`select public.budget_save_item(${t.json({...itemInput(f),id:null} as never)})`,
];
describe('all four RPCs × roles',()=>{
 for(const who of ['member','aal1','outsider','anon','service_role'] as const) it(`${who}: every RPC real SQL access gate`,()=>run(async t=>{
  const f=await setup(t),p=await payload(t,f);const before=await t`select * from public.activity_log order by id`;
  await become(t,who==='anon'?'anon':who==='service_role'?'service_role':'authenticated',who==='anon'||who==='service_role'?null:who==='outsider'?f.outsider:f.member,who==='aal1'?'aal1':'aal2');
  // Each positive control uses a rolled-back savepoint so moves do not invalidate subsequent inputs.
  for(let i=0;i<4;i++){
   const out=await attempt(t,async sp=>{const c=calls(sp,f,p);const rows=await c[i]!();return rows;});
   if(who==='member')expect(out.refused,out.message??'').toBe(false);else expect(out).toMatchObject({refused:true,code:'42501'});
  }
  await becomeOwner(t);if(who!=='member')expect(await t`select * from public.activity_log order by id`).toEqual(before);
 }));
 it('invokers, empty search_path, no PUBLIC/anon/service EXECUTE; pg_policies inventoried',async()=>{
  const fs=await sql`select proname,prosecdef,proconfig,has_function_privilege('anon',p.oid,'execute') as anon,has_function_privilege('service_role',p.oid,'execute') as service,
    has_function_privilege('authenticated',p.oid,'execute') as member from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and proname in ('budget_save_line','budget_move_drobne','budget_set_side','budget_save_item')`;
  expect(fs).toHaveLength(4);for(const f of fs){expect(f).toMatchObject({prosecdef:false,anon:false,service:false,member:true});expect(f.proconfig).toContain('search_path=""');}
  const policies=await sql`select tablename,cmd,qual,with_check from pg_policies where schemaname='public' and tablename like 'budget_%' order by tablename,cmd`;
  expect(policies.length).toBeGreaterThan(0);for(const p of policies)expect(String(p.qual??p.with_check)).toContain('is_household_member()');
  console.log('B4b2 budget pg_policies',JSON.stringify(policies));
 });
});
describe('decision 5 BEFORE side rules',()=>{
 for(const path of ['RPC','direct'] as const)for(const state of ['drobne','refunded'] as const)for(const side of ['przychody','poza_planem'])it(`${path}: ${state} cannot re-side to ${side}`,()=>run(async t=>{
  const f=await setup(t);
  if(state==='drobne'){await t`delete from public.budget_lines where id=${f.line}`;await t`insert into public.budget_drobne_members values (${f.plan},${f.c})`;}else await refunded(t,f.line);
  await become(t,'authenticated',f.member);
  const r=await attempt(t,sp=>path==='RPC'?sp`select public.budget_set_side(${f.plan},${f.c},${side})`:sp`update public.budget_category_sides set side=${side} where plan_id=${f.plan} and category_id=${f.c}`);
  expect(r).toMatchObject({refused:true,code:state==='drobne'?'BU055':'BU056'});
 }));
 for(const path of ['RPC','direct'])it(`${path}: false→true refunded refused on non-Wydatki`,()=>run(async t=>{
  const f=await setup(t);await t`update public.budget_category_sides set side='przychody' where plan_id=${f.plan} and category_id=${f.c}`;
  const p=await payload(t,f);p.line.refund={percent:50,delay:2};p.confirmedOverwrites=0;
  await become(t,'authenticated',f.member);
  const r=await attempt(t,sp=>path==='RPC'?save(sp,f,p):sp`update public.budget_lines set refunded=true,refund_percent=50,refund_delay=2 where id=${f.line}`);
  expect(r).toMatchObject({refused:true,code:'BU057'});
 }));
});
describe('stale basis and overwrite count',()=>{
 for(const field of ['line','previous','next'] as const)it(`save_line rejects stale ${field}, writes nothing`,()=>run(async t=>{
  const f=await setup(t),p=await payload(t,f);p.line.months[0]!.amountMinor=9876;
  if(field==='line')p.basis.line.months[4]!.amountMinor++;
  if(field==='previous')p.basis.previous[4]!++;
  if(field==='next')p.basis.next.refundEdited[4]=true;
  await become(t,'authenticated',f.member);
  expect(await attempt(t,sp=>save(sp,f,p))).toMatchObject({refused:true,code:'BU051'});
  expect((await lineState(t,f.line))!.months[0]!.amountMinor).toBe(101);
 }));
 for(const field of ['category','drobne','next'])it(`move rejects stale ${field} and leaves own line/membership intact`,()=>run(async t=>{
  const f=await setup(t);const basis:Record<string,unknown>={category:Array.from({length:12},(_,i)=>(i+1)*101),drobne:null,next:{lineId:f.nextLine,refund:null,refundEdited:Array(12).fill(false)}};basis[field]=null;
  if(field==='drobne')basis.drobne=Array(12).fill(0);
  await become(t,'authenticated',f.member);expect(await attempt(t,sp=>move(sp,f,{basis,drobne:Array(12).fill(999),nextYear:null}))).toMatchObject({refused:true,code:'BU051'});
  expect(await t`select * from public.budget_lines where id=${f.line}`).toHaveLength(1);expect(await t`select * from public.budget_drobne_members where plan_id=${f.plan}`).toHaveLength(0);
 }));
 it('RPC independently checks confirmation count, not only perform*',()=>run(async t=>{
  const f=await setup(t);const p=await payload(t,f);p.line.mode='last_year';p.confirmedOverwrites=1;
  await become(t,'authenticated',f.member);expect(await attempt(t,sp=>save(sp,f,p))).toMatchObject({refused:true,code:'BU052'});
 }));
});
