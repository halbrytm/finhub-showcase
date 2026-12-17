/** Real local member HTTP; snapshotPublic and dropUsers restore all committed fixtures. */
import { afterAll,beforeAll,beforeEach,describe,expect,it,vi } from 'vitest';
import { connect,dropUsers,realUser,snapshotPublic,type RealUser,category,plan,item,observe,trace,year,approve,seedBank,bankRow,pin } from '../budget-b5b2/support.ts';
const state=vi.hoisted(()=>({client:null as unknown}));
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>state.client}));
import { loadBudgetMonth } from '../../src/lib/budget/month.ts';
import { loadPickerItems } from '../../src/lib/budget/pin-picker.ts';
import { performSaveItem } from '../../src/lib/budget/items.ts';
import { readItems } from '../../src/lib/budget/data.ts';
import { prefillPlan } from '../../supabase/functions/_shared/budget/prefill.ts';
import { context,oldPlan } from '../budget-b4a/fixtures.ts';
const sql=connect();let restore:()=>Promise<void>,member:RealUser;
beforeAll(async()=>{restore=await snapshotPublic(sql);member=await realUser(sql,{member:true,totp:true});},60000);
beforeEach(async()=>{await restore();state.client=member.client;});
afterAll(async()=>{try{await restore?.();}finally{await dropUsers(sql,member?[member.id]:[]);await sql.end();}});
async function previous() {
  const c=await category(sql,'Invented B7 journey');const p=await plan(sql,[c],year-1);
  const id=await item(sql,p.id,c,{m:12,amount:10000});
  await sql`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${id},1,3000,1),(${id},12,1000,0),(${id},12,2000,1)`;
  return {c,p,id};
}
describe('B7 refund reads through member HTTP',()=>{
  it('§4.10 no-plan month lists exactly previous-year refund items and keeps all progress; 10 reads/3 levels',async()=>{
    const f=await previous();
    await item(sql,f.p.id,f.c,{suggestion:true});
    const o=await observe(member);state.client=o.client;
    const data=await loadBudgetMonth(`${year}-01`);
    expect(data.state).toBe('no-plan');expect(data.items.map(i=>i.item.id)).toEqual([f.id]);
    expect(data.items[0]).toMatchObject({planYear:year-1,plannedInMonth:true,progress:{plannedMinor:10000,refundsPlannedMinor:6000}});
    expect(o.calls).toHaveLength(10);expect(trace('B7-no-plan-refund',o.calls)).toBe(3);
    const absent=await observe(member);state.client=absent.client;
    expect((await loadBudgetMonth(`${year}-02`)).items).toEqual([]);
    expect(absent.calls).toHaveLength(6);expect(trace('B7-no-plan-no-refund-this-month',absent.calls)).toBe(2);
  });
  it('§4.8/D-3 current month still lists an overdue prior-year refund after its planned month',async()=>{
    const f=await previous();await plan(sql,[f.c]);
    const now=new Date();const current=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Warsaw',year:'numeric',month:'2-digit'}).format(now);
    // All of this item's refunds are in January Y (or December Y−1); January of Y is
    // in the past on this run. For January runs use December Y−1 instead.
    const currentMonth=Number(new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Warsaw',month:'2-digit'}).format(now));
    await sql`delete from public.budget_item_refunds where item_id=${f.id}`;
    await sql`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${f.id},${currentMonth===1?12:currentMonth-1},3000,${currentMonth===1?0:1})`;
    const bank=await seedBank(sql);
    const paid=await bankRow(sql,bank,'Invented paid journey',{date:`${year-1}-12-01`,categoryId:f.c,amount:10000});
    await pin(sql,paid,f.id);
    const data=await loadBudgetMonth(current);
    expect(data.items.find(i=>i.item.id===f.id),'§4.8: current month includes overdue refunds, not just refunds scheduled this month').toMatchObject({status:'zrealizowana',refundOverdue:true});
  });
  it('§4.8/D-3 current month lists an unpaid offset-0 refund from Y−1 even without a pin this month',async()=>{
    const f=await previous();await plan(sql,[f.c]);
    const current=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Warsaw',year:'numeric',month:'2-digit'}).format(new Date());
    await sql`delete from public.budget_item_refunds where item_id=${f.id}`;
    await sql`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${f.id},12,3000,0)`;
    const bank=await seedBank(sql);
    const paid=await bankRow(sql,bank,'Invented prior-year paid journey',{date:`${year-1}-12-01`,categoryId:f.c,amount:10000});
    await pin(sql,paid,f.id);
    const data=await loadBudgetMonth(current);
    expect(data.items.find(i=>i.item.id===f.id),
      '§4.8 current month lists overdue refunds; D-3 evaluates due date against today, including an earlier year')
      .toMatchObject({status:'zrealizowana',refundOverdue:true,plannedInMonth:false,pinnedInMonth:false});
  });
  it('AC30a draft and approved months subtract prior-year refunds once; baseline stays final',async()=>{
    const f=await previous();const p=await plan(sql,[f.c]);
    const o=await observe(member);state.client=o.client;
    const draft=await loadBudgetMonth(`${year}-01`);
    expect(draft.view!.figures).toMatchObject({plannedExpensesMinor:7001,plannedInflowsMinor:0});
    expect(draft.items.map(i=>i.item.id)).toEqual([f.id]);
    expect(o.calls).toHaveLength(14);expect(trace('B7-draft-refund',o.calls)).toBe(3);
    await approve(sql,p.id,member.id);
    const approved=await observe(member);state.client=approved.client;
    expect((await loadBudgetMonth(`${year}-01`)).baseline).toEqual({plannedExpensesMinor:7001,plannedInflowsMinor:0});
    expect(approved.calls).toHaveLength(15);expect(trace('B7-approved-refund',approved.calls)).toBe(3);
    await sql`update public.budget_item_refunds set amount_minor=4000 where item_id=${f.id} and month=1`;
    const changed=await loadBudgetMonth(`${year}-01`);
    expect(changed.view!.figures).toMatchObject({plannedExpensesMinor:6001});
    expect(changed.baseline!.plannedExpensesMinor).toBe(7001);
  });
  it('§4.10 E3 loadPickerItems offers current/next and only previous expenses with a refund this year',async()=>{
    const f=await previous();
    const same=await item(sql,f.p.id,f.c);await sql`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${same},1,123)`;
    const noRefund=await item(sql,f.p.id,f.c);
    const inflow=await item(sql,f.p.id,f.c,{kind:'wplyw'});
    const tooOldPlan=await plan(sql,[f.c],year-2);const tooOld=await item(sql,tooOldPlan.id,f.c);
    const current=await plan(sql,[f.c]);const next=await plan(sql,[f.c],year+1);
    const a=await item(sql,current.id,f.c);const b=await item(sql,next.id,f.c);
    const suggestion=await item(sql,current.id,f.c,{suggestion:true});
    const result=await loadPickerItems(member.client,[year],new Date(`${year}-06-01T12:00:00Z`));
    expect(result.map(i=>i.id).sort()).toEqual([f.id,a,b,suggestion].sort());
    expect(result.find(i=>i.id===f.id)).toMatchObject({refundOnly:true,planYear:year-1});
    expect(result.find(i=>i.id===suggestion)!.suggestion).toBe(true);
    for(const id of [same,noRefund,inflow,tooOld]) expect(result.map(i=>i.id)).not.toContain(id);
  });
  it('AC30/30c action saves cross-year refunds, then drops them on an inflow save; invalid year does not write',async()=>{
    const f=await previous();
    const base={id:f.id,name:'Invented edited journey',kind:'wydatek',categoryId:f.c,payments:[{month:12,amountMinor:10000}],refunds:[{month:1,amountMinor:3000,yearOffset:1}]};
    expect(await performSaveItem(member.client,base)).toEqual({ok:true,itemId:f.id});
    expect((await readItems(member.client,f.p.id))[0]!.refunds).toEqual([{month:1,amountMinor:3000,yearOffset:1}]);
    expect(await performSaveItem(member.client,{...base,refunds:[{month:1,amountMinor:3000,yearOffset:2}]})).toEqual({ok:false,reason:'invalid'});
    expect((await readItems(member.client,f.p.id))[0]!.refunds[0]!.yearOffset).toBe(1);
    expect(await performSaveItem(member.client,{...base,kind:'wplyw'})).toEqual({ok:true,itemId:f.id});
    expect((await readItems(member.client,f.p.id))[0]!.refunds).toEqual([]);
  });
  it('AC48 stored yearOffset survives readItems → prefill → create RPC → readItems',async()=>{
    const f=await previous();const items=await readItems(member.client,f.p.id);
    const filled=prefillPlan(context([],{year,today:`${year}-01-01`,previousPlan:oldPlan({year:year-1,items})}));
    if(filled.kind==='mixed-currencies') throw new Error('Invented PLN fixture');
    const result=await member.client.rpc('budget_create_plan',{p_year:year,p_plan:{sides:[{categoryId:f.c,side:'wydatki'}],lines:[],drobneMembers:[],items:filled.items,nextYearRefunds:[]}});
    expect(result.error).toBeNull();
    const copied=await readItems(member.client,result.data as string);
    expect(copied).toHaveLength(1);expect(copied[0]!.suggestion).toBe(true);
    expect(copied[0]!.refunds.map(r=>[r.month,r.amountMinor,r.yearOffset]).sort()).toEqual([[1,3000,1],[12,1000,0],[12,2000,1]].sort());
  });
});
