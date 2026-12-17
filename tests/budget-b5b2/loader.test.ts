import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, type RealUser,
  approve, item, month, observe, pin, plan, trace, year } from './support.ts';
const state = vi.hoisted(()=>({client:null as unknown}));
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>state.client}));
const {loadBudgetMonth}:typeof import('../../src/lib/budget/month.ts') = await import(process.env.FINHUB_B5B2_LOADER_COPY ?? '../../src/lib/budget/month.ts');
import { loadMonth } from '../../src/lib/transakcje/data.ts';
const sql = connect();
let restore:()=>Promise<void>;
let member: RealUser, low: RealUser, outsider: RealUser;
beforeAll(async()=>{
  restore = await snapshotPublic(sql);
  member = await realUser(sql,{member:true,totp:true});
  low = await realUser(sql,{member:true,totp:false});
  outsider = await realUser(sql,{member:false,totp:true});
},60000);
beforeEach(async()=>{await restore();state.client=member.client;});
afterAll(async()=>{
  try {if(restore) await restore();}
  finally { await dropUsers(sql,[member,low,outsider].filter(Boolean).map(u=>u.id)); await sql.end({timeout:5}); }
});
async function fixture() {
  const cats = await Promise.all(['expense','income','small'].map(n=>category(sql,`Invented loader ${n}`)));
  const p = await plan(sql,cats);
  const bank = await seedBank(sql);
  return {cats,p,bank};
}
async function measured(label: string, expectedCalls: number, expectedRounds: number) {
  const o = await observe(member);state.client=o.client;
  const result = await loadBudgetMonth(month);
  expect(trace(label,o.calls)).toBe(expectedRounds);
  expect(o.calls).toHaveLength(expectedCalls);
  expect(o.calls.every(c=>c.url.origin==='http://127.0.0.1:54321')).toBe(true);
  return {result,calls:o.calls};
}
describe('#130 B5b2 month loader acceptance through real session HTTP',()=>{
  it('§8 no plan: empty state, no figures, and exactly five parallel reads',async()=>{
    const {result}=await measured('no-plan',5,1);
    expect(result).toMatchObject({state:'no-plan',plan:null,view:null,baseline:null,items:[],itemNames:{}});
  });
  it('draft: current stored amounts and no baseline, with empty id sets skipped',async()=>{
    await fixture();
    const {result}=await measured('draft-empty',9,2);
    expect(result.state).toBe('draft');expect(result.baseline).toBeNull();
    expect(result.view!.figures).toMatchObject({plannedExpensesMinor:40012,plannedInflowsMinor:20006,actualExpensesMinor:0,actualInflowsMinor:0});
  });
  it('AC4/AC54: all twelve frozen month baselines survive edits, additions, moves, deletion, re-siding and retirement',async()=>{
    const {cats,p}=await fixture();
    const expense=await item(sql,p.id,cats[0]!,{amount:1100});
    const income=await item(sql,p.id,cats[1]!,{amount:2300,kind:'wplyw'});
    await sql`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${expense},6,300)`;
    // A line refund is stored resolved; loader must read that stored value.
    await sql`update public.budget_lines set refunded=true,refund_percent=50,refund_delay=1 where id=${p.lines[0]!}`;
    await sql`update public.budget_line_months set refund_minor=month*7 where line_id=${p.lines[0]!}`;
    await approve(sql,p.id,member.id);
    for(let m=1;m<=12;m++) {
      const data=await loadBudgetMonth(`${year}-${String(m).padStart(2,'0')}`);
      expect(data.baseline).toEqual({plannedExpensesMinor:40000-5*m+(m===6?800:0),plannedInflowsMinor:20000+m+(m===6?2300:0)});
    }
    await sql`update public.budget_line_months set amount_minor=77777,refund_minor=17 where line_id=${p.lines[0]!} and month=6`;
    await sql`update public.budget_item_payments set month=7 where item_id=${income}`;
    await sql`delete from public.budget_items where id=${expense}`;
    await sql`update public.budget_category_sides set side='przychody' where plan_id=${p.id} and category_id=${cats[2]!}`;
    await sql`update public.categories set active=false where id=${cats[2]!}`;
    await item(sql,p.id,cats[0]!,{amount:900});
    const {result}=await measured('approved-edited',14,3);
    expect(result.baseline).toEqual({plannedExpensesMinor:40770,plannedInflowsMinor:22306});
    expect(result.view!.figures).toMatchObject({plannedExpensesMinor:78660,plannedInflowsMinor:50012});
    // A later plan must not contaminate this plan's baseline.
    await plan(sql,cats,year+1);
    expect((await loadBudgetMonth(month)).baseline).toEqual(result.baseline);
    for(let m=1;m<=12;m++) {
      const data=await loadBudgetMonth(`${year}-${String(m).padStart(2,'0')}`);
      expect(data.baseline).toEqual({plannedExpensesMinor:40000-5*m+(m===6?800:0),plannedInflowsMinor:20000+m+(m===6?2300:0)});
    }
  });
  it('AC55: foreign-year item, every pinned month/year, DBIT and CRDT, with progress from stored payments/refunds',async()=>{
    const {cats,p,bank}=await fixture();
    const next=await plan(sql,cats,year+1);
    const id=await item(sql,next.id,cats[0]!,{amount:9000});
    await sql`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${id},12,700)`;
    const a=await bankRow(sql,bank,'Invented deposit',{date:`${month}-02`,categoryId:cats[0],amount:1000});
    const b=await bankRow(sql,bank,'Invented earlier',{date:`${year-1}-12-15`,categoryId:cats[0],amount:2000});
    const c=await bankRow(sql,bank,'Invented next year',{date:`${year+1}-01-15`,categoryId:cats[0],amount:3000});
    const r=await bankRow(sql,bank,'Invented refund',{date:`${year+1}-02-15`,categoryId:cats[0],amount:400,direction:'CRDT'});
    for(const t of [a,b,c,r]) await pin(sql,t,id);
    const {result}=await measured('foreign-year-pins',15,3);
    expect(result.plan!.id).toBe(p.id);expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({planYear:year+1,pinnedInMonth:true,plannedInMonth:false,status:'w_trakcie',refundOverdue:false,
      progress:{kind:'wydatek',spentMinor:6000,refundedMinor:400,plannedMinor:9000,refundsPlannedMinor:700}});
    expect(result.items[0]!.pieces.map(x=>x.transactionId).sort()).toEqual([a,b,c,r].sort());
    expect(result.itemNames[id]).toBe('Invented loader item');
    expect(result.view!.figures).toMatchObject({actualExpensesMinor:1000,plannedExpensesMinor:40012});
  });
  it('§8 holds, splits, flags and exclusions: exactly loadMonth rows, invisible holds out and progress drops outside totals',async()=>{
    const {cats,p,bank}=await fixture();
    const id=await item(sql,p.id,cats[0]!);
    const h=await bankRow(sql,bank,'Invented pending',{date:`${month}-01`,categoryId:cats[0],amount:500,status:'HOLD'});
    await pin(sql,h,id);
    const expired=await bankRow(sql,bank,'Invented expired',{date:`${month}-02`,categoryId:cats[0],amount:700,status:'HOLD'});
    await pin(sql,expired,id);
    await sql`update public.transactions set hold_state='expired' where id=${expired}`;
    const paired=await bankRow(sql,bank,'Invented paired',{date:`${month}-03`,categoryId:cats[0],amount:900,status:'HOLD',holdState:'paired'});
    const split=await bankRow(sql,bank,'Invented split',{date:`${month}-04`,categoryId:cats[0],amount:1200});
    await sql.begin(async tx=>{
      await tx`select set_config('request.jwt.claims',${JSON.stringify({sub:member.id,role:'authenticated',aal:'aal2'})},true)`;
      await tx`insert into public.split_save_requests(transaction_id,remainder_category_id,parts) values (${split},${cats[0]!},${tx.json([{categoryId:cats[2]!,amountMinor:300}])})`;
    });
    await pin(sql,split,id,cats[2]!);
    await sql`insert into public.budget_one_offs(transaction_id,part) values (${split},null)`;
    const excluded=await bankRow(sql,bank,'Invented subsequently excluded',{date:`${month}-05`,categoryId:cats[0],amount:1300});
    await pin(sql,excluded,id);await sql`update public.transactions set excluded_from_totals=true where id=${excluded}`;
    const data=await loadBudgetMonth(month);
    expect(data.monthData).toEqual(await loadMonth(month));
    expect(data.monthData.rows.map(r=>r.id).sort()).toEqual([h,split,excluded].sort());
    expect(data.monthData.rows.map(r=>r.id)).not.toContain(paired);
    expect(data.items[0]!.progress).toMatchObject({spentMinor:800});
    expect(data.view!.figures).toMatchObject({actualExpensesMinor:1700,oneOffs:[{netMinor:900}],outsidePlan:[{reason:'jednorazowy'}]});
    await sql`update public.transactions set excluded_from_totals=true where id=${h}`;
    expect((await loadBudgetMonth(month)).items[0]!.progress).toMatchObject({spentMinor:300});
    expect(await sql`select id from public.budget_pins where transaction_id=${h}`).toHaveLength(1);
  });
  it('§8 counted non-PLN hides all figures/baseline; excluded foreign currency does not',async()=>{
    const {cats,p,bank}=await fixture();await approve(sql,p.id,member.id);
    const id=await bankRow(sql,bank,'Invented EUR',{date:`${month}-01`,categoryId:cats[0],amount:300});
    await sql`update public.transactions set currency='EUR' where id=${id}`;
    const mixed=await loadBudgetMonth(month);
    expect(mixed.view!.figures).toEqual({kind:'mixed-currencies'});expect(mixed.baseline).toBeNull();
    await sql`update public.transactions set excluded_from_totals=true where id=${id}`;
    const pln=await loadBudgetMonth(month);
    expect(pln.view!.figures).toMatchObject({plannedExpensesMinor:40012,actualExpensesMinor:0});
    expect(pln.baseline).toEqual({plannedExpensesMinor:40012,plannedInflowsMinor:20006});
  });
  it('retired category line and retired Drobne member are assembled from month categories',async()=>{
    const {cats,p,bank}=await fixture();
    await sql`delete from public.budget_lines where id=${p.lines[2]!}`;
    const d=(await sql`insert into public.budget_lines(plan_id,kind) values (${p.id},'drobne') returning id`)[0]!.id;
    await sql`insert into public.budget_line_months(line_id,month,amount_minor) select ${d},m,123 from generate_series(1,12) g(m)`;
    await sql`insert into public.budget_drobne_members(plan_id,category_id) values (${p.id},${cats[2]!})`;
    await sql`update public.categories set active=false where id in ${sql([cats[0]!,cats[2]!])}`;
    await bankRow(sql,bank,'Invented retired expense',{date:`${month}-02`,categoryId:cats[0],amount:444});
    await bankRow(sql,bank,'Invented retired small',{date:`${month}-03`,categoryId:cats[2],amount:555});
    const data=await loadBudgetMonth(month);
    expect(data.view!.figures).toMatchObject({actualExpensesMinor:999,expenseLines:expect.arrayContaining([
      expect.objectContaining({categoryId:cats[0],retired:true,actualMinor:444}),
      expect.objectContaining({kind:'drobne',actualMinor:555,members:[{categoryId:cats[2],retired:true,actualMinor:555}]}),
    ])});
  });
  it('AC56 conditional second level: cleared ids and comment authors stay parallel, never per row',async()=>{
    const {cats,p,bank}=await fixture();const id=await item(sql,p.id,cats[0]!);
    await sql`insert into public.member_seen(user_id,seen_at,baseline) values (${member.id},clock_timestamp()-interval '1 minute',clock_timestamp()-interval '1 minute')`;
    await sql`insert into public.member_profiles(user_id,display_name) values (${member.id},'Invented member')`;
    for(let n=0;n<3;n++) {
      const t=await bankRow(sql,bank,'Invented fresh',{date:`${month}-01`,categoryId:cats[0],amount:100});
      await pin(sql,t,id);
      await sql`insert into public.transaction_comments(transaction_id,body,updated_by) values (${t},'Invented comment',${member.id})`;
    }
    const {result,calls}=await measured('conditional-second-level',17,4);
    expect(result.monthData.newIds).toHaveLength(3);
    expect(calls.filter(c=>c.round===1).map(c=>c.table).sort()).toEqual(['accounts','budget_plans','categories','member_seen','transactions']);
    expect(calls.filter(c=>c.round===3).map(c=>c.table).sort()).toEqual(['budget_category_sides','budget_drobne_members','budget_items','budget_lines','budget_one_offs','budget_pins']);
    expect(calls.filter(c=>c.round===4).map(c=>c.table).sort()).toEqual(['budget_item_payments','budget_item_refunds','budget_pins','transactions']);
    expect(calls.filter(c=>['transaction_cleared','member_profiles'].includes(c.table)).map(c=>c.round)).toEqual([2,2]);
    expect(calls.filter(c=>c.table==='budget_item_payments').map(c=>c.round)).toEqual([4]);
  });
  it('AC55/AC56: 1005 month transactions, 101 pinned items, a split crossing 100-id item chunks; complete and deduplicated',async()=>{
    const {cats,p,bank}=await fixture();
    const ids:string[]=[];
    for(let n=0;n<101;n++) ids.push(await item(sql,p.id,cats[0]!,{amount:10000}));
    const sorted=[...ids].sort();
    const rows=await sql`insert into public.transactions(account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id,category_id,category_source)
      select ${bank.accountId},'invented-many-'||g,${month+'-01'},${month+'-01'},'BOOK',10,'PLN','DBIT',${bank.rawPayloadId},${cats[0]!},'manual' from generate_series(1,1005) g returning id`;
    for(let n=0;n<101;n++) await pin(sql,rows[n]!.id,sorted[n]!);
    const split=rows[0]!.id;
    await sql.begin(async tx=>{
      await tx`select set_config('request.jwt.claims',${JSON.stringify({sub:member.id,role:'authenticated',aal:'aal2'})},true)`;
      await tx`insert into public.split_save_requests(transaction_id,remainder_category_id,parts) values (${split},${cats[0]!},${tx.json([{categoryId:cats[2]!,amountMinor:3}])})`;
    });
    await pin(sql,split,sorted[100]!,cats[2]!);
    const {result,calls}=await measured('1005-transactions-101-items-cross-chunk-split',40,4);
    expect(result.monthData.rows).toHaveLength(1005);expect(result.items).toHaveLength(101);
    expect(result.monthData.rows).toEqual((await loadMonth(month)).rows);
    expect(result.view!.figures).toMatchObject({actualExpensesMinor:10050});
    expect(result.items.find(i=>i.item.id===sorted[0])!.progress).toMatchObject({spentMinor:7});
    expect(result.items.find(i=>i.item.id===sorted[100])!.progress).toMatchObject({spentMinor:13});
    expect(calls.filter(c=>c.table==='budget_pins')).toHaveLength(13);
    expect(calls.filter(c=>c.table==='budget_item_payments')).toHaveLength(2);
  },60000);
  it('AC55: 1001 pins/payments/refunds on one item are paged beyond the PostgREST cap',async()=>{
    const {cats,p,bank}=await fixture();const id=await item(sql,p.id,cats[0]!,{amount:1});
    await sql`insert into public.budget_item_payments(item_id,month,amount_minor) select ${id},6,1 from generate_series(1,1000)`;
    await sql`insert into public.budget_item_refunds(item_id,month,amount_minor) select ${id},6,1 from generate_series(1,1001)`;
    const inMonth=await bankRow(sql,bank,'Invented month pin',{date:`${month}-01`,categoryId:cats[0],amount:1});await pin(sql,inMonth,id);
    const rows=await sql`insert into public.transactions(account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id,category_id,category_source)
      select ${bank.accountId},'invented-progress-'||g,${year+'-05-01'},${year+'-05-01'},'BOOK',1,'PLN','DBIT',${bank.rawPayloadId},${cats[0]!},'manual' from generate_series(1,1000) g returning id`;
    await sql`insert into public.budget_pins(transaction_id,item_id) select id,${id} from public.transactions where id in ${sql(rows.map(r=>r.id))}`;
    const {result}=await measured('1001-progress-rows',19,4);
    expect(result.items[0]!.pieces).toHaveLength(1001);
    expect(result.items[0]!.progress).toMatchObject({spentMinor:1001,plannedMinor:1001,refundsPlannedMinor:1001});
    expect(result.view!.figures).toMatchObject({actualExpensesMinor:1,plannedExpensesMinor:40012});
  },60000);
  it.each(['aal1-member','aal2-nonmember'] as const)('RLS: %s receives no household data or figures',async kind=>{
    const {cats,p,bank}=await fixture();await item(sql,p.id,cats[0]!);
    await bankRow(sql,bank,'Invented private',{date:`${month}-01`,categoryId:cats[0],amount:1234});
    state.client=kind==='aal1-member'?low.client:outsider.client;
    const data=await loadBudgetMonth(month);
    expect(data).toMatchObject({state:'no-plan',plan:null,view:null,baseline:null,items:[],itemNames:{},monthData:{rows:[],categories:[],accounts:[]}});
  });
  it('AC4/AC54 pagination: 1001 baseline item sources are preserved and current suggestion amounts remain absent',async()=>{
    const {cats,p}=await fixture();const id=await item(sql,p.id,cats[0]!,{amount:1});
    await sql`insert into public.budget_item_payments(item_id,month,amount_minor) select ${id},6,1 from generate_series(1,1000)`;
    await approve(sql,p.id,member.id);
    await sql`update public.budget_item_payments set amount_minor=2 where item_id=${id}`;
    await item(sql,p.id,cats[0]!,{amount:999999,suggestion:true});
    const {result,calls}=await measured('1004-baseline-sources',16,5);
    expect(result.baseline).toEqual({plannedExpensesMinor:41013,plannedInflowsMinor:20006});
    expect(result.view!.figures).toMatchObject({plannedExpensesMinor:42014});
    expect(calls.filter(c=>c.table==='budget_baseline')).toHaveLength(2);
  });
  it('a pinned booked row becoming an own-transfer pair counts nowhere without losing its pin',async()=>{
    const {cats,p,bank}=await fixture();const id=await item(sql,p.id,cats[0]!);
    const debit=await bankRow(sql,bank,'Invented paired debit',{date:`${month}-02`,categoryId:cats[0],amount:700});
    const otherBank=await seedBank(sql,'Invented partner bank');
    const credit=await bankRow(sql,otherBank,'Invented paired credit',{date:`${month}-02`,categoryId:cats[0],amount:700,direction:'CRDT'});
    await pin(sql,debit,id);
    expect((await loadBudgetMonth(month)).items[0]!.progress).toMatchObject({spentMinor:700});
    await sql`update public.pairing_settings set window_days=4`;
    await sql.begin(async tx=>{
      const pair=(await tx`insert into public.transaction_pairs(debit_id,credit_id,evidence,formed_by) values (${debit},${credit},'manual',${member.id}) returning id`)[0]!.id;
      await tx`insert into public.transaction_pair_members(transaction_id,pair_id) values (${debit},${pair}),(${credit},${pair})`;
    });
    const {result}=await measured('paired-booked-pin',16,4);
    expect(result.items[0]!.progress).toMatchObject({spentMinor:0});
    expect(result.view!.figures).toMatchObject({actualExpensesMinor:0});
    expect(result.monthData.rows).toEqual((await loadMonth(month)).rows);
    expect(await sql`select id from public.budget_pins where transaction_id=${debit}`).toHaveLength(1);
  });
  it('invalid month is refused before any session request',async()=>{
    const o=await observe(member);state.client=o.client;
    for(const m of ['2026-00','2026-13','2026-1','2026-06-01','']) await expect(loadBudgetMonth(m)).rejects.toThrow('YYYY-MM');
    expect(o.calls).toEqual([]);
  });
});
