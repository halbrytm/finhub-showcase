import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import type {SupabaseClient} from '@supabase/supabase-js';
import {connect,dropUsers,realUser,snapshotPublic,type RealUser} from '../support/real-household.ts';
import {wipe} from '../budget-b4b1/support.ts';
import {fixture,lineState,refunded,type Fixture} from './support.ts';
vi.mock('@/lib/supabase/server',()=>({createClient:vi.fn()}));
import {performMoveDrobne,performSaveLineAmount} from '../../src/lib/budget/edit.ts';
const sql=connect();let restore:()=>Promise<void>,member:RealUser,second:RealUser,f:Fixture;
beforeAll(async()=>{restore=await snapshotPublic(sql);member=await realUser(sql,{member:true,totp:true});second=await realUser(sql,{member:true,totp:true});},120000);
beforeEach(async()=>{await wipe(sql);f=await fixture(sql);});
afterAll(async()=>{try{await restore?.();}finally{await dropUsers(sql,[member,second].filter(Boolean).map(u=>u.id));await sql.end();}},120000);
/** Inject one competing member write AFTER the first read/compute, BEFORE the real RPC. All I/O remains real. */
function intercepted(client:SupabaseClient,before:(name:string,p:Record<string,unknown>,n:number)=>Promise<void>) {
 let n=0;return new Proxy(client,{get(target,key){if(key==='rpc')return async(name:string,p:Record<string,unknown>)=>{await before(name,p,n++);return target.rpc(name,p);};const v=Reflect.get(target,key);return typeof v==='function'?v.bind(target):v;}});
}
describe('optimistic basis retries and races',()=>{
 it('different-cell race preserves neighbour; same cell is later write wins',async()=>{
  for(const same of [false,true]){
   const client=intercepted(member.client,async(_name,_p,n)=>{if(n===0)expect(await performSaveLineAmount(second.client,{lineId:f.line,month:same?1:2,amountMinor:777})).toEqual({ok:true});});
   expect(await performSaveLineAmount(client,{lineId:f.line,month:1,amountMinor:999})).toEqual({ok:true});
   const state=(await lineState(sql,f.line))!;expect(state.months[0]!.amountMinor).toBe(999);expect(state.months[1]!.amountMinor).toBe(777);
  }
 });
 it('basis becomes stale on both attempts: typed changed, no third attempt/no clobber',async()=>{
  let attempts=0;const client=intercepted(member.client,async()=>{attempts++;expect(await performSaveLineAmount(second.client,{lineId:f.line,month:2,amountMinor:attempts*777})).toEqual({ok:true});});
  expect(await performSaveLineAmount(client,{lineId:f.line,month:1,amountMinor:999})).toEqual({ok:false,reason:'changed'});expect(attempts).toBe(2);
  expect((await lineState(sql,f.line))!.months[0]!.amountMinor).toBe(101);
 });
 it('save racing move into Drobne returns line-gone, never zero-row success',async()=>{
  const client=intercepted(member.client,async(_name,_p,n)=>{if(n===0)expect(await performMoveDrobne(second.client,{planId:f.plan,categoryId:f.c,direction:'in'})).toEqual({ok:true});});
  expect(await performSaveLineAmount(client,{lineId:f.line,month:1,amountMinor:999})).toEqual({ok:false,reason:'line-gone'});
  const [d]=await sql`select id from public.budget_lines where plan_id=${f.plan} and kind='drobne'`;
  expect((await lineState(sql,d!.id))!.months[0]!.amountMinor).toBe(101);
 });
 it('move recomputes on stale category/Drobne basis after a competing amount save',async()=>{
  const client=intercepted(member.client,async(_name,_p,n)=>{if(n===0)expect(await performSaveLineAmount(second.client,{lineId:f.line,month:1,amountMinor:999})).toEqual({ok:true});});
  expect(await performMoveDrobne(client,{planId:f.plan,categoryId:f.c,direction:'in'})).toEqual({ok:true});
  const [d]=await sql`select id from public.budget_lines where plan_id=${f.plan} and kind='drobne'`;
  expect((await lineState(sql,d!.id))!.months[0]!.amountMinor).toBe(999);
 });
 it('Y and Y+1 concurrent saves repeatedly finish without deadlock, retaining both writes',async()=>{
  await refunded(sql,f.line,50,2);await refunded(sql,f.nextLine,25,2);
  for(let i=1;i<=8;i++){
   const outcomes=await Promise.all([performSaveLineAmount(member.client,{lineId:f.line,month:12,amountMinor:4000+i}),performSaveLineAmount(second.client,{lineId:f.nextLine,month:3,amountMinor:8000+i})]);
   expect(outcomes).toEqual([{ok:true},{ok:true}]);
   expect((await lineState(sql,f.line))!.months[11]!.amountMinor).toBe(4000+i);
   const next=(await lineState(sql,f.nextLine))!;expect(next.months[2]!.amountMinor).toBe(8000+i);expect(next.months[1]!.refundMinor).toBe(1000+Math.floor((i+2)/4));
  }
 },30000);
});
