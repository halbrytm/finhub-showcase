/** E5: independent action and real local-DB probes; invented data, snapshot restored and users removed. */
import {beforeAll,beforeEach,afterAll,expect,it,vi} from 'vitest';
import {connect,realUser,snapshotPublic,dropUsers,anonClient,type RealUser} from '../support/real-household';
import {wipe} from '../budget-b4b1/support';
import {fixture,type Fixture} from '../budget-b4b2/support';
import type {Supabase} from '@/lib/transakcje/data';
const state=vi.hoisted(()=>({client:null as unknown,revalidated:vi.fn()}));
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>state.client}));
vi.mock('next/cache',()=>({revalidatePath:state.revalidated,refresh:()=>{}}));
vi.mock('next/navigation',()=>({redirect:(p:string)=>{throw Error(`redirect:${p}`);}}));
const {approvePlan}=await import('../../src/app/(plan)/plan/[rok]/actions');
const {performApprovePlan}=await import(process.env.FINHUB_E5_APPROVE??'../../src/lib/budget/approve.ts');
const sql=connect();let restore:()=>Promise<void>,member:RealUser,aal1:RealUser,outsider:RealUser,f:Fixture;
beforeAll(async()=>{restore=await snapshotPublic(sql);member=await realUser(sql,{member:true,totp:true});aal1=await realUser(sql,{member:true,totp:false});outsider=await realUser(sql,{member:false,totp:true});},120000);
beforeEach(async()=>{await wipe(sql);f=await fixture(sql);state.client=member.client;state.revalidated.mockClear();});
afterAll(async()=>{try{await restore?.();}finally{await dropUsers(sql,[member,aal1,outsider].filter(Boolean).map(u=>u.id));await sql.end();}},120000);
const input=()=>({planId:f.plan,expectedDiscarded:0,confirmed:[] as {id:string;name:string}[]});
async function suggestions(){const rows=[];for(const name of ['Invented holiday','Invented camp']){const id=crypto.randomUUID();await sql.begin(async tx=>{await tx`insert into public.budget_items(id,plan_id,name,kind,category_id,suggestion) values (${id},${f.plan},${name},'wydatek',${f.c},true)`;await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${id},7,12345)`;});rows.push({id,name});}return rows;}
it('AC7 / BU023: confirmed count is checked by DB, refresh identifies kept/deleted/new; second confirmation approves and baseline is immutable',async()=>{
 const confirmed=await suggestions();await sql`update public.budget_items set suggestion=false where id=${confirmed[0]!.id}`;
 const first=await approvePlan({...input(),expectedDiscarded:2,confirmed});expect(first).toEqual({ok:false,reason:'changed',suggestions:[confirmed[1]],kept:[confirmed[0]],deleted:[]});
 expect((await sql`select status from public.budget_plans where id=${f.plan}`)[0]!.status).toBe('draft');expect(await sql`select * from public.budget_baseline where plan_id=${f.plan}`).toHaveLength(0);
 expect(await approvePlan({...input(),expectedDiscarded:1,confirmed:[confirmed[1]!]})).toEqual({ok:true,discarded:1});
 expect((await sql`select status from public.budget_plans where id=${f.plan}`)[0]!.status).toBe('approved');expect(await sql`select id from public.budget_items where id=${confirmed[1]!.id}`).toHaveLength(0);
 const base=await sql`select * from public.budget_baseline where plan_id=${f.plan} order by id`;expect(base.length).toBeGreaterThan(0);
 await sql`update public.budget_line_months set amount_minor=88888 where line_id=${f.line} and month=1`;
 expect(await sql`select * from public.budget_baseline where plan_id=${f.plan} order by id`).toEqual(base);
 expect(await approvePlan(input())).toEqual({ok:false,reason:'already-approved'});expect(state.revalidated).toHaveBeenCalledWith('/','layout');
});
it('AC7 BU023 distinguishes rejected suggestions from kept and lists newly added suggestions',async()=>{
 const old=await suggestions();await sql`delete from public.budget_items where id=${old[0]!.id}`;await sql`update public.budget_items set suggestion=false where id=${old[1]!.id}`;
 const out=await performApprovePlan(member.client,{...input(),expectedDiscarded:2,confirmed:old});expect(out).toEqual({ok:false,reason:'changed',suggestions:[],kept:[old[1]],deleted:[old[0]]});
});
it.each(['aal1','outsider','anon'])('approval action refuses %s before any approval',async who=>{
 state.client=who==='aal1'?aal1.client:who==='outsider'?outsider.client:anonClient();
 await expect(approvePlan(input())).rejects.toThrow(who==='aal1'?'redirect:/login/wlacz-kod':who==='outsider'?'redirect:/brak-dostepu/wyloguj':'redirect:/login');
 expect((await sql`select status from public.budget_plans where id=${f.plan}`)[0]!.status).toBe('draft');expect(state.revalidated).not.toHaveBeenCalled();
});
it.each([null,{}, {planId:'not-uuid',expectedDiscarded:0,confirmed:[]}, {expectedDiscarded:-1}, {expectedDiscarded:0.5}, {expectedDiscarded:NaN}, {confirmed:Array.from({length:501},()=>({id:crypto.randomUUID(),name:'Invented'}))}, {confirmed:[{id:'bad',name:'Invented'}]}, {confirmed:[{id:crypto.randomUUID(),name:2}]}])('untrusted malformed approval input %j never invokes RPC',async value=>{
 const rpc=vi.fn();const data=value===null?null:Object.keys(value).length===0?{}:{...input(),...value};expect(await performApprovePlan({rpc} as unknown as Supabase,data)).toEqual({ok:false,reason:'invalid'});expect(rpc).not.toHaveBeenCalled();
});
it.each([['BU021','not-found'],['BU022','already-approved'],['42501','forbidden'],['40P01','retry'],['40001','retry'],['22P02','invalid'],['23502','invalid'],['23514','invalid'],['XX000','save-failed']])('approval maps %s to %s',async(code,reason)=>{
 const log=vi.spyOn(console,'error').mockImplementation(()=>{});try{const rpc=vi.fn().mockResolvedValue({error:{code,message:'Never log payload'}});expect(await performApprovePlan({rpc} as unknown as Supabase,input())).toEqual({ok:false,reason});expect(log.mock.calls.flat()).not.toContain('Never log payload');}finally{log.mockRestore();}
});
// Round 1b (Claude verifier): AC7's „leave them out of the plan” read in the stored baseline, not only in
// budget_items; a kept suggestion is in it; AC30b (a refund of the year before's item falling in this year)
// still stored when approval goes through the E5 action. Invented names and amounts.
it('AC7 discarded suggestion has no baseline row, kept one does; AC30b previous-year refund stored via approvePlan',async()=>{
 const [discard,keep]=await suggestions();await sql`update public.budget_items set suggestion=false where id=${keep!.id}`;
 const prior=crypto.randomUUID();
 await sql.begin(async tx=>{await tx`insert into public.budget_items(id,plan_id,name,kind,category_id) values (${prior},${f.prev},'Invented prior deposit','wydatek',${f.c})`;await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${prior},11,50000)`;await tx`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${prior},3,20000,1)`;});
 expect(await approvePlan({planId:f.plan,expectedDiscarded:1,confirmed:[discard!]})).toEqual({ok:true,discarded:1});
 type Row={source:string;item_id:string|null;item_name:string|null;month:number;amount_minor:number};
 const rows:Row[]=(await sql`select source,item_id,item_name,month,amount_minor from public.budget_baseline where plan_id=${f.plan}`).map(r=>({source:r.source,item_id:r.item_id,item_name:r.item_name,month:r.month,amount_minor:Number(r.amount_minor)}));
 expect(rows.filter(r=>r.item_id===discard!.id||r.item_name===discard!.name)).toEqual([]);
 expect(rows.filter(r=>r.item_id===keep!.id)).toEqual([{source:'item_payment',item_id:keep!.id,item_name:keep!.name,month:7,amount_minor:12345}]);
 expect(rows.filter(r=>r.item_id===prior)).toEqual([{source:'item_refund',item_id:prior,item_name:'Invented prior deposit',month:3,amount_minor:20000}]);
 // AC6: once approved, no count — right or wrong — approves it again.
 for(const n of [0,1])expect(await approvePlan({...input(),expectedDiscarded:n})).toEqual({ok:false,reason:'already-approved'});
});
it('empty suggestions and exact 500-entry boundary invoke RPC with confirmed count, no IDs as authority',async()=>{
 const rpc=vi.fn().mockResolvedValue({error:null});expect(await performApprovePlan({rpc} as unknown as Supabase,{...input(),confirmed:Array.from({length:500},()=>({id:crypto.randomUUID(),name:'Invented'}))})).toEqual({ok:true,discarded:0});expect(rpc).toHaveBeenCalledExactlyOnceWith('budget_approve',{p_plan_id:f.plan,p_expected_discarded:0});
});
