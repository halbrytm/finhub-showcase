import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import {connect,dropUsers,realUser,snapshotPublic,type RealUser} from '../support/real-household.ts';
import {wipe,at,bank,tx,ymd} from '../budget-b4b1/support.ts';
import {fixture,lineState,refunded,planView,itemInput,CUR,twelve,type Fixture} from './support.ts';
import {refundRows,nextYearRefundRows} from '../../supabase/functions/_shared/budget/refund.ts';
import {moveIntoDrobne,moveOutOfDrobne} from '../../supabase/functions/_shared/budget/drobne.ts';
import {budgetMonthView} from '../../supabase/functions/_shared/budget/month.ts';
vi.mock('@/lib/supabase/server',()=>({createClient:vi.fn()}));
import {readPlanLines} from '../../src/lib/budget/data.ts';
import * as edit from '../../src/lib/budget/edit.ts';
import * as items from '../../src/lib/budget/items.ts';
const sql=connect(); let restore:()=>Promise<void>,member:RealUser,second:RealUser,f:Fixture;
beforeAll(async()=>{restore=await snapshotPublic(sql);member=await realUser(sql,{member:true,totp:true});second=await realUser(sql,{member:true,totp:true});},120000);
beforeEach(async()=>{await wipe(sql);f=await fixture(sql);});
afterAll(async()=>{try{await restore?.();}finally{await dropUsers(sql,[member,second].filter(Boolean).map(u=>u.id));await sql.end();}},120000);
const ok=(o:unknown)=>expect(o).toMatchObject({ok:true});
const read=async(id=f.line)=>(await lineState(sql,id))!;
async function logCheck(actor:string,body:()=>Promise<unknown>,entities:string[]) {
  await sql`delete from public.activity_log`;
  const start=Date.now()-1000; ok(await body());
  const logs=await sql`select * from public.activity_log order by id`;
  expect(logs.length).toBeGreaterThan(0);
  expect([...new Set(logs.map(l=>l.actor))]).toEqual([actor]);
  expect(logs.every(l=>new Date(l.at).getTime()>=start)).toBe(true);
  for(const entity of entities) expect(logs.some(l=>l.entity===entity),entity).toBe(true);
}
describe('AC2/17/18/19 persisted refunds',()=>{
  it('draft edit reloads through readPlanLines; Y−1 reach-back, half-up, edited refund and Y+1 own delay',async()=>{
    await refunded(sql,f.line,50,2);await refunded(sql,f.nextLine,25,3);
    await sql`update public.budget_line_months set refund_minor=777,refund_edited=true where line_id=${f.line} and month=2`;
    await sql`update public.budget_line_months set refund_minor=999,refund_edited=true where line_id=${f.nextLine} and month=2`;
    const prev=await read(f.previous), before=await read(), next=await read(f.nextLine);
    ok(await edit.performSaveLineAmount(member.client,{lineId:f.line,month:12,amountMinor:1003}));
    const amounts=before.months.map((m,i)=>i===11?{...m,amountMinor:1003,edited:true}:m);
    const expected=refundRows({refund:{percent:50,delay:2},months:amounts,previousAmounts:prev.months.map(m=>m.amountMinor)});
    expect((await read()).months).toEqual(expected);
    expect(expected[0]!.refundMinor).toBe(556); // 1111 * 50% = 555.5
    expect(expected[1]!.refundMinor).toBe(777);
    const loaded=await readPlanLines(member.client,f.plan);
    expect(loaded.find(l=>l.categoryId===f.c)!.months).toEqual(expected);
    expect((await read(f.nextLine)).months).toEqual(nextYearRefundRows({refund:{percent:25,delay:3},months:next.months,previousAmounts:expected.map(m=>m.amountMinor)}));
    ok(await edit.performSaveLineRefund(second.client,{lineId:f.line,month:5,refundMinor:31415}));
    const hand=await read();ok(await edit.performSetLineRefundSettings(member.client,{lineId:f.line,percent:37,delay:6}));
    expect((await read()).months).toEqual(refundRows({refund:{percent:37,delay:6},months:hand.months,previousAmounts:prev.months.map(m=>m.amountMinor)}));
    expect((await read()).months[4]!.refundMinor).toBe(31415);
  });
  it('missing Y−1 line gives zeros, delay 0 and percent 0/100 accepted',async()=>{
    await sql`delete from public.budget_lines where id=${f.previous}`;await refunded(sql,f.line);
    ok(await edit.performSetLineRefundSettings(member.client,{lineId:f.line,percent:100,delay:6}));
    expect((await read()).months.slice(0,6).map(m=>m.refundMinor)).toEqual(twelve(0).slice(0,6));
    ok(await edit.performSetLineRefundSettings(member.client,{lineId:f.line,percent:100,delay:0}));
    expect((await read()).months.every(m=>m.amountMinor===m.refundMinor)).toBe(true);
    ok(await edit.performSetLineRefundSettings(member.client,{lineId:f.line,percent:0,delay:0}));
    expect((await read()).months.map(m=>m.refundMinor)).toEqual(twelve(0));
  });
});
describe('confirmation and re-prefill decisions 3/7',()=>{
  it('refunded on and mode switch count edits, write nothing before confirmation and refuse changed count',async()=>{
    await refunded(sql,f.nextLine,25,3);
    const b=await bank(sql);
    for(let m=1;m<=12;m++){await tx(sql,b,ymd(CUR-1,m,2),m*10000,f.c);await tx(sql,b,ymd(CUR-1,m,3),m*1000,f.c,{direction:'CRDT'});}
    ok(await edit.performSaveLineAmount(member.client,{lineId:f.line,month:1,amountMinor:555}));
    const before=await read();
    const input={lineId:f.line,refunded:true,percent:50,delay:2};
    expect(await edit.performSetLineRefunded(member.client,input,at(10))).toEqual({ok:false,reason:'confirm',overwrites:1});
    expect(await read()).toEqual(before);
    ok(await edit.performSaveLineAmount(second.client,{lineId:f.line,month:2,amountMinor:666}));
    expect(await edit.performSetLineRefunded(member.client,{...input,confirmedOverwrites:1},at(10))).toEqual({ok:false,reason:'overwrites-changed',overwrites:2});
    ok(await edit.performSetLineRefunded(member.client,{...input,confirmedOverwrites:2},at(10)));
    expect((await read()).months.map(m=>m.amountMinor)).toEqual(twelve(65000));
    expect((await read(f.nextLine)).months.slice(0,3).map(m=>m.refundMinor)).toEqual([16250,16250,16250]);
    expect((await read()).months.map(m=>m.refundMinor)).toEqual(twelve(7000)); // CRDT prefill, not 50% formula
    ok(await edit.performSaveLineAmount(member.client,{lineId:f.line,month:1,amountMinor:123}));
    ok(await edit.performSaveLineRefund(member.client,{lineId:f.line,month:1,refundMinor:321}));
    // One calendar month with two edited cells is counted twice (brief requests reporting this reading).
    expect(await edit.performSwitchLineMode(member.client,{lineId:f.line,mode:'last_year'},at(10))).toEqual({ok:false,reason:'confirm',overwrites:2});
    expect(await edit.performSwitchLineMode(member.client,{lineId:f.line,mode:'last_year',confirmedOverwrites:1},at(10))).toEqual({ok:false,reason:'overwrites-changed',overwrites:2});
    ok(await edit.performSwitchLineMode(member.client,{lineId:f.line,mode:'last_year',confirmedOverwrites:2},at(10)));
    expect((await read(f.nextLine)).months.slice(0,3).map(m=>m.refundMinor)).toEqual([25000,27500,30000]);
    expect((await read()).months.map(m=>m.amountMinor)).toEqual(Array.from({length:12},(_,i)=>(i+1)*10000));
    expect((await read()).months.map(m=>m.refundMinor)).toEqual(Array.from({length:12},(_,i)=>(i+1)*1000));
    ok(await edit.performSetLineRefunded(member.client,{lineId:f.line,refunded:false}));
    expect((await read()).refund).toBeNull();expect((await read()).months.map(m=>m.refundMinor)).toEqual(twelve(0));
  },60000);
});
describe('AC23/24/25 Drobne',()=>{
  it('in adds, out zeros and keeps Drobne; Y+1 reach-back zeroed',async()=>{
    await refunded(sql,f.nextLine,50,2);
    const amounts=(await read()).months.map(m=>m.amountMinor);
    ok(await edit.performMoveDrobne(member.client,{planId:f.plan,categoryId:f.c,direction:'in'}));
    const [d]=await sql`select id from public.budget_lines where plan_id=${f.plan} and kind='drobne'`;
    expect((await read(d!.id)).months.map(m=>m.amountMinor)).toEqual(moveIntoDrobne(null,amounts));
    expect(await lineState(sql,f.line)).toBeNull();expect((await read(f.nextLine)).months.slice(0,2).map(m=>m.refundMinor)).toEqual([0,0]);
    ok(await edit.performMoveDrobne(second.client,{planId:f.plan,categoryId:f.c,direction:'out'}));
    const [c]=await sql`select id from public.budget_lines where plan_id=${f.plan} and category_id=${f.c}`;
    const expected=moveOutOfDrobne(amounts);
    expect((await read(c!.id)).months.map(m=>m.amountMinor)).toEqual(expected.categoryAmounts);
    expect((await read(d!.id)).months.map(m=>m.amountMinor)).toEqual(expected.drobneAmounts);
    expect(await sql`select * from public.budget_drobne_members where plan_id=${f.plan}`).toHaveLength(0);
    expect(await edit.performMoveDrobne(member.client,{planId:f.plan,categoryId:f.c,direction:'out'})).toEqual({ok:false,reason:'already-moved'});
  });
  for(const exists of [false,true]) it(`two members move different categories simultaneously, Drobne exists=${exists}: no loss`,async()=>{
    if(exists){ok(await edit.performMoveDrobne(member.client,{planId:f.plan,categoryId:f.spare,direction:'in'}));}
    const outcomes=await Promise.all([edit.performMoveDrobne(member.client,{planId:f.plan,categoryId:f.c,direction:'in'}),edit.performMoveDrobne(second.client,{planId:f.plan,categoryId:f.other,direction:'in'})]);
    outcomes.forEach(ok);
    const [d]=await sql`select id from public.budget_lines where plan_id=${f.plan} and kind='drobne'`;
    expect((await read(d!.id)).months.map(m=>m.amountMinor)).toEqual(Array.from({length:12},(_,i)=>(i+1)*101*(exists?3:2)));
    expect(await sql`select * from public.budget_drobne_members where plan_id=${f.plan}`).toHaveLength(exists?3:2);
  });
});
describe('AC29 item atomicity',()=>{
  it('empty payments on insert/update return exact message; stored payments/refunds/name and logs unchanged',async()=>{
    const input=itemInput(f);const created=await items.performSaveItem(member.client,input);ok(created);if(!created.ok)return;
    const before=await sql`select * from public.budget_item_payments order by id`, refunds=await sql`select * from public.budget_item_refunds order by id`, logs=await sql`select * from public.activity_log order by id`;
    for(const id of [undefined,created.itemId]) expect(await items.performSaveItem(member.client,{...input,id,name:'Invented changed',payments:[]})).toEqual({ok:false,reason:'no-payment',message:'Dodaj co najmniej jedną płatność'});
    expect(await sql`select * from public.budget_item_payments order by id`).toEqual(before);
    expect(await sql`select * from public.budget_item_refunds order by id`).toEqual(refunds);
    expect(await sql`select * from public.activity_log order by id`).toEqual(logs);
    expect(await sql`select name from public.budget_items where id=${created.itemId}`).toEqual([{name:input.name}]);
    ok(await items.performSaveItem(second.client,{...input,id:created.itemId,kind:'wplyw',refunds:[{month:1,amountMinor:888,yearOffset:1}]}));
    expect(await sql`select * from public.budget_item_refunds where item_id=${created.itemId}`).toHaveLength(0);
  });
});
describe('AC5/42 approved editing and actor log',()=>{
  it('all ten edit paths work after approval, leave baseline byte-for-byte and log member/time',async()=>{
    await sql.begin(async t=>{const {become}=await import('../rls/support.ts');await become(t,'authenticated',member.id);await t`select public.budget_approve(${f.plan},0)`;});
    const baseline=await sql`select * from public.budget_baseline order by id`;
    const unchanged=async()=>expect(await sql`select * from public.budget_baseline order by id`).toEqual(baseline);
    await logCheck(member.id,()=>edit.performSaveLineAmount(member.client,{lineId:f.line,month:1,amountMinor:12345}),['budget_line_month']);await unchanged();
    const view=budgetMonthView({plan:await planView(sql,f.plan),month:1,rows:[],pins:[],flags:[]});
    expect(view.figures).toMatchObject({plannedExpensesMinor:12547});
    await logCheck(member.id,()=>edit.performSetLineRefunded(member.client,{lineId:f.line,refunded:true,percent:50,delay:1,confirmedOverwrites:1},at(10)),['budget_line']);await unchanged();
    await logCheck(second.id,()=>edit.performSaveLineRefund(second.client,{lineId:f.line,month:2,refundMinor:777}),['budget_line_month']);await unchanged();
    await logCheck(member.id,()=>edit.performSetLineRefundSettings(member.client,{lineId:f.line,percent:37,delay:2}),['budget_line']);await unchanged();
    await logCheck(member.id,()=>edit.performSwitchLineMode(member.client,{lineId:f.line,mode:'last_year',confirmedOverwrites:1},at(10)),['budget_line']);await unchanged();
    await logCheck(member.id,()=>edit.performSetLineRefunded(member.client,{lineId:f.line,refunded:false}),['budget_line']);await unchanged();
    await logCheck(member.id,()=>edit.performSetSide(member.client,{planId:f.plan,categoryId:f.other,side:'poza_planem'}),['budget_side']);await unchanged();
    ok(await edit.performSetSide(member.client,{planId:f.plan,categoryId:f.other,side:'wydatki'}));
    await logCheck(second.id,()=>edit.performMoveDrobne(second.client,{planId:f.plan,categoryId:f.other,direction:'in'}),['budget_drobne']);await unchanged();
    await logCheck(second.id,()=>edit.performMoveDrobne(second.client,{planId:f.plan,categoryId:f.other,direction:'out'}),['budget_drobne']);await unchanged();
    let id='';await logCheck(member.id,async()=>{const r=await items.performSaveItem(member.client,itemInput(f));if(r.ok)id=r.itemId;return r;},['budget_item','budget_item_payment','budget_item_refund']);await unchanged();
    await sql`update public.budget_items set suggestion=true where id=${id}`;
    await logCheck(second.id,()=>items.performKeepSuggestion(second.client,{itemId:id}),['budget_item']);await unchanged();
    const b=await bank(sql),transactionId=await tx(sql,b,ymd(CUR,1,15),100,f.c);
    expect((await member.client.rpc('budget_pin',{p_transaction_id:transactionId,p_part:null,p_item_id:id})).error).toBeNull();
    await logCheck(member.id,()=>items.performDeleteItem(member.client,{itemId:id}),['budget_item','budget_pin']);await unchanged();
    expect(await sql`select * from public.budget_pins where item_id=${id}`).toHaveLength(0);
    expect(await items.performDeleteItem(member.client,{itemId:id})).toEqual({ok:false,reason:'not-found'});
  },60000);
});

describe('typed invalid states, mixed currencies and retained sides',()=>{
 it('refunded refuses Drobne/income upfront; outside-and-back retains amounts',async()=>{
  ok(await edit.performSetSide(member.client,{planId:f.plan,categoryId:f.c,side:'przychody'}));
  expect(await edit.performSetLineRefunded(member.client,{lineId:f.line,refunded:true,percent:50,delay:2})).toEqual({ok:false,reason:'not-wydatki'});
  ok(await edit.performSetSide(member.client,{planId:f.plan,categoryId:f.c,side:'poza_planem'}));
  ok(await edit.performSetSide(member.client,{planId:f.plan,categoryId:f.c,side:'wydatki'}));
  expect((await read()).months.map(m=>m.amountMinor)).toEqual(Array.from({length:12},(_,i)=>(i+1)*101));
  ok(await edit.performMoveDrobne(member.client,{planId:f.plan,categoryId:f.c,direction:'in'}));
  const [d]=await sql`select id from public.budget_lines where plan_id=${f.plan} and kind='drobne'`;
  expect(await edit.performSetLineRefunded(member.client,{lineId:d!.id,refunded:true,percent:50,delay:2})).toEqual({ok:false,reason:'drobne-not-refunded'});
 });
 it('mode/refunded re-prefill returns mixed-currencies without writing; invalid boundaries do not write',async()=>{
  const b=await bank(sql);await tx(sql,b,ymd(CUR-1,1,2),100,f.c,{currency:'EUR'});
  const before=await read();
  expect(await edit.performSwitchLineMode(member.client,{lineId:f.line,mode:'last_year',confirmedOverwrites:0},at(10))).toEqual({ok:false,reason:'mixed-currencies',months:[1]});
  expect(await edit.performSetLineRefunded(member.client,{lineId:f.line,refunded:true,percent:50,delay:2,confirmedOverwrites:0},at(10))).toEqual({ok:false,reason:'mixed-currencies',months:[1]});
  for(const input of [{month:0,amountMinor:1},{month:13,amountMinor:1},{month:1,amountMinor:1.5},{month:1,amountMinor:1e15}])expect(await edit.performSaveLineAmount(member.client,{lineId:f.line,...input})).toEqual({ok:false,reason:'invalid'});
  for(const [percent,delay] of [[-1,0],[101,0],[50,-1],[50,7],[0.5,1]])expect(await edit.performSetLineRefundSettings(member.client,{lineId:f.line,percent,delay})).toEqual({ok:false,reason:'invalid'});
  expect(await read()).toEqual(before);
 });
});
