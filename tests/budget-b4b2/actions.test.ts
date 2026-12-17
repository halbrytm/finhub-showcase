/** The real requireMember runs; only Next's runtime adapters are substituted. */
import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import {createClient} from '@supabase/supabase-js';
import {anonClient,connect,dropUsers,localKeys,realUser,snapshotPublic,type RealUser,API_URL} from '../support/real-household.ts';
import {wipe} from '../budget-b4b1/support.ts';
import {fixture,itemInput,type Fixture} from './support.ts';
const state=vi.hoisted(()=>({client:null as unknown,revalidated:[] as unknown[][]}));
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>state.client}));
vi.mock('next/cache',()=>({revalidatePath:(...args:unknown[])=>state.revalidated.push(args),refresh:()=>{}}));
vi.mock('next/navigation',()=>({redirect:(path:string)=>{throw new Error(`redirect:${path}`);}}));
import * as actions from '../../src/app/(app)/budzet/actions.ts';
const sql=connect();let restore:()=>Promise<void>,member:RealUser,aal1:RealUser,outsider:RealUser,f:Fixture;
beforeAll(async()=>{restore=await snapshotPublic(sql);member=await realUser(sql,{member:true,totp:true});aal1=await realUser(sql,{member:true,totp:false});outsider=await realUser(sql,{member:false,totp:true});},120000);
beforeEach(async()=>{await wipe(sql);f=await fixture(sql);state.revalidated=[];});
afterAll(async()=>{try{await restore?.();}finally{await dropUsers(sql,[member,aal1,outsider].filter(Boolean).map(u=>u.id));await sql.end();}},120000);
const calls=()=>[
 ()=>actions.saveLineAmount({lineId:f.line,month:1,amountMinor:456}),
 ()=>actions.saveLineRefund({lineId:f.line,month:1,refundMinor:456}),
 ()=>actions.setLineRefundSettings({lineId:f.line,percent:50,delay:2}),
 ()=>actions.switchLineMode({lineId:f.line,mode:'last_year'}),
 ()=>actions.setLineRefunded({lineId:f.line,refunded:true,percent:50,delay:2}),
 ()=>actions.moveDrobne({planId:f.plan,categoryId:f.c,direction:'in'}),
 ()=>actions.setCategorySide({planId:f.plan,categoryId:f.c,side:'przychody'}),
 ()=>actions.saveItem(itemInput(f)),
 ()=>actions.keepSuggestion({itemId:crypto.randomUUID()}),
 ()=>actions.deleteItem({itemId:crypto.randomUUID()}),
];
describe('all ten server actions × roles',()=>{
 for(const who of ['aal1','outsider','anon','service_role'] as const)it(`${who}: every action redirected, no writes or revalidation`,async()=>{
  state.client=who==='aal1'?aal1.client:who==='outsider'?outsider.client:who==='anon'?anonClient():createClient(API_URL,localKeys().secret,{auth:{persistSession:false}});
  const before=await sql`select * from public.activity_log order by id`;
  for(const call of calls())await expect(call()).rejects.toThrow(who==='aal1'?'redirect:/login/wlacz-kod':who==='outsider'?'redirect:/brak-dostepu/wyloguj':'redirect:/login');
  expect(await sql`select * from public.activity_log order by id`).toEqual(before);expect(state.revalidated).toEqual([]);
 });
 it('member: all action gates pass; save reloads/revalidates and no-payment carries exact message without revalidation',async()=>{
  state.client=member.client;
  const outcomes=[];for(const call of calls())outcomes.push(await call());
  expect(outcomes[0]).toEqual({ok:true});
  expect(outcomes[1]).toEqual({ok:false,reason:'not-refunded'});
  expect(outcomes[2]).toEqual({ok:false,reason:'not-refunded'});
  expect(outcomes[3]).toEqual({ok:false,reason:'confirm',overwrites:1});
  expect(outcomes[4]).toEqual({ok:false,reason:'confirm',overwrites:1});
  expect(outcomes[5]).toEqual({ok:true});expect(outcomes[6]).toEqual({ok:false,reason:'in-drobne'});
  expect(outcomes[7]).toMatchObject({ok:true});expect(outcomes[8]).toEqual({ok:false,reason:'not-found'});expect(outcomes[9]).toEqual({ok:false,reason:'not-found'});
  expect(state.revalidated).toEqual([['/','layout'],['/','layout'],['/','layout']]);
  state.revalidated=[];
  expect(await actions.saveItem({...itemInput(f),payments:[]})).toEqual({ok:false,reason:'no-payment',message:'Dodaj co najmniej jedną płatność'});
  expect(state.revalidated).toEqual([]);
 });
 for(const [code,reason] of [['BU062','invalid'],['40P01','retry'],['40001','retry']] as const)
 it(`member: ${code} becomes action outcome ${reason}, without revalidation`,async()=>{
  state.client=new Proxy(member.client,{get(target,key){
   if(key==='rpc')return (name:string,params:Record<string,unknown>)=>name==='budget_set_side'
    ? Promise.resolve({data:null,error:{code}}) : target.rpc(name,params);
   const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  expect(await actions.setCategorySide({planId:f.plan,categoryId:f.c,side:'przychody'})).toEqual({ok:false,reason});
  expect(state.revalidated).toEqual([]);
 });
});
