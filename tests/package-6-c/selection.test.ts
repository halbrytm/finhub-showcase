/** Package 6 C: expectations from AC8–10 and the brief, invented local data only.
 * Public fixtures snapshot-restored per test; auth fixtures explicitly deleted. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, type Bank, type RealUser } from '../support/real-household.ts';
const state = vi.hoisted(() => ({ client: null as unknown, step: 'aal2', member: true }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => state.client }));
vi.mock('@/lib/auth/session', () => ({ sessionStep: async () => state.step, isHouseholdMember: async () => state.member }));
import { GET } from '../../src/app/(app)/transakcje/wszystkie/route.ts';
import { POST as drawer } from '../../src/app/(app)/transakcje/zbiorcza/route.ts';
import { loadMatching, loadSearchSummary, loadUncategorised } from '../../src/lib/transakcje/stream.ts';
import { performBulkPick } from '../../src/lib/transakcje/pick.ts';
import { performPinBulk, performFlagBulk } from '../../src/lib/budget/pins.ts';
import { loadBulkBudget } from '../../src/lib/budget/pin-picker.ts';
import { previewBulk, skipWarning } from '../../src/lib/budget/bulk-preview.ts';
import { sanitize } from '../../supabase/functions/_shared/usage/sanitize.ts';
import type { Params } from '../../src/lib/transakcje/query.ts';
// CZĘŚCI 3.4 (migration 20261109200600) revoked save_split from members: the member's split goes through save_czesci
// (tests/czesci-ui/split-seed.ts); the split here is a fixture, not the subject.
import { saveSplitViaClient } from "../czesci-ui/split-seed.ts";
const sql = connect(), now = new Date();
const month = now.toISOString().slice(0, 7);
const prior = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth()-1, 1)).toISOString().slice(0,7);
let restore: () => Promise<void>, user: RealUser, bank: Bank;
beforeAll(async () => { restore = await snapshotPublic(sql); user = await realUser(sql,{member:true,totp:true}); },60_000);
beforeEach(async () => { bank = await seedBank(sql); state.client=user.client; state.step='aal2'; state.member=true; });
afterEach(async () => { await restore(); });
afterAll(async () => { try { await restore?.(); } finally { await dropUsers(sql,user?[user.id]:[]); await sql.end({timeout:5}); } });
const sorted = (ids: string[]) => [...ids].sort();
function request(params: Params) { const q = new URLSearchParams(); for(const [k,v] of Object.entries(params)) for(const value of Array.isArray(v)?v:v===undefined?[]:[v]) q.append(k,value); return new NextRequest(`http://localhost/transakcje/wszystkie?${q}`); }
async function selection(params: Params, expected: string[]) {
  const response=await GET(request(params)); expect(response.status).toBe(200);
  const got=await response.json(); expect(sorted(got.ids)).toEqual(sorted(expected)); expect(new Set(got.ids).size).toBe(expected.length);
  const summary=await loadSearchSummary({...params,q:'Invented P6'},now);
  expect(summary?.total.count).toBe(expected.length);
  expect(got.months).toEqual(Object.keys(summary!.months).sort().reverse());
  return got as {ids:string[];months:string[]};
}
async function rows() {
  const cat=await category(sql,'Invented P6 category'), part=await category(sql,'Invented P6 part'), own=await category(sql,'Invented P6 own',{own:true});
  const other=await seedBank(sql,'Invented other');
  const a=await bankRow(sql,bank,'Invented P6',{date:`${month}-02`,amount:1000,categoryId:cat});
  const hidden=await bankRow(sql,bank,'Invented P6 hidden hold',{date:`${month}-02`,status:'HOLD'});
  await sql`update transactions set hold_state='paired',paired_with=${a} where id=${hidden}`;
  const b=await bankRow(sql,other,'Invented P6',{date:`${prior}-02`,amount:2000,direction:'CRDT'});
  const excluded=await bankRow(sql,bank,'Invented P6',{date:`${prior}-03`,amount:3000,excluded:true});
  const hold=await bankRow(sql,bank,'Invented P6',{date:`${month}-03`,amount:4000,status:'HOLD',categoryId:cat});
  const split=await bankRow(sql,bank,'Invented P6',{date:`${prior}-04`,amount:5000,categoryId:cat});
  expect((await saveSplitViaClient(user.client, split, cat, [{categoryId:part,amountMinor:100}])).error).toBeNull();
  const d=await bankRow(sql,bank,'Invented P6',{date:`${prior}-05`,amount:6000,categoryId:own});
  const c=await bankRow(sql,other,'Invented P6',{date:`${prior}-05`,amount:6000,direction:'CRDT'});
  await sql`update pairing_settings set window_days=4`;
  expect((await user.client.rpc('link_own_transfer_pair',{p_transaction_id:d,p_other_id:c})).error).toBeNull();
  await bankRow(sql,bank,'Invented P6',{date:`${prior}-06`,status:'HOLD',holdState:'expired'});
  await bankRow(sql,bank,'Invented different search',{date:`${month}-07`,amount:7000,categoryId:cat});
  await sql`insert into transaction_comments(transaction_id,body,updated_by) values(${b},'Invented P6 #tag',${user.id})`;
  return {cat,part,a,b,excluded,hold,split,d,c,other,all:[a,b,excluded,hold,split,d,c]};
}
it('AC9: search selects visible holds, split parents, excluded and both pair members across months, not expired holds or nonmatches', async () => { const f=await rows(); await selection({q:'Invented P6'},f.all); });
for(const kind of ['direction','accounts','category','amount','comment','uncategorised','own','combined','one-month','category-sort','amount-sort','empty'] as const) it(`AC9: ${kind} exact filter set, alone and with search; count agrees`,async()=>{
  const f=await rows(); let params:Params={}, expected:string[]=[];
  switch(kind) {
    case 'direction': params={kierunek:'wplywy'}; expected=[f.b,f.c]; break;
    case 'accounts': params={konto:[f.other.accountId,f.other.accountId]}; expected=[f.b,f.c]; break;
    case 'category': params={kategoria:f.part}; expected=[f.split]; break;
    case 'amount': params={od:'20',do:'40'}; expected=[f.b,f.excluded,f.hold]; break;
    case 'comment': params={komentarz:'1'}; expected=[f.b]; break;
    case 'uncategorised': params={bez:'1'}; expected=[f.b]; break;
    case 'own': params={wlasne:'1'}; expected=[f.excluded,f.d,f.c]; break;
    case 'combined': params={konto:[bank.accountId,f.other.accountId],kierunek:'wplywy',komentarz:'1',od:'20',do:'20'}; expected=[f.b]; break;
    case 'one-month': params={miesiac:prior,zakres:'miesiac',kierunek:'wplywy'}; expected=[f.b,f.c]; break;
    case 'category-sort': params={miesiac:prior,sort:'kategorie',kierunek:'wplywy'}; expected=[f.b,f.c]; break;
    case 'amount-sort': params={miesiac:prior,sort:'kwota-malejaco',kierunek:'wplywy'}; expected=[f.b,f.c]; break;
    case 'empty': params={od:'99999'}; expected=[]; break;
  }
  await selection(params,expected); await selection({...params,q:'Invented P6'},expected);
});
it('AC9: no narrowing preserves legacy uncategorised set (not excluded/paired/split/categorised)',async()=>{ const f=await rows(); expect((await loadUncategorised({},now)).ids).toEqual([f.b]); });
for(const [step,member,status,error] of [['anonymous',true,401,'not signed in'],['aal1',true,401,'not signed in'],['aal2',false,403,'no access']] as const) it(`AC9 route: ${step} member=${member} refuses with minimal body before reading data`,async()=>{ state.step=step;state.member=member;state.client=null; const r=await GET(request({q:'private search'}));expect(r.status).toBe(status);expect(await r.json()).toEqual({error}); });
it('AC9: 1105 matches over 13 months pass the paging cap and open a complete drawer; 2001 retains existing drawer refusal',async()=>{
  const ids=(await sql<{id:string}[]>`insert into transactions(account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id,merchant_display)
    select ${bank.accountId},gen_random_uuid()::text,(current_date - ((n%13)||' months')::interval)::date,(current_date - ((n%13)||' months')::interval)::date,'BOOK',100,'PLN','DBIT',${bank.rawPayloadId},'Invented P6 large' from generate_series(1,1105) n returning id`).map(r=>r.id);
  const start=performance.now(); const all=await selection({q:'Invented P6 large'},ids); expect(performance.now()-start).toBeLessThan(30_000);
  const opened=await drawer(new NextRequest('http://localhost/transakcje/zbiorcza',{method:'POST',body:JSON.stringify(all)})); expect(opened.status).toBe(200); expect((await opened.json()).rows).toHaveLength(1105);
  const more=(await sql<{id:string}[]>`insert into transactions(account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id,merchant_display)
    select ${bank.accountId},gen_random_uuid()::text,current_date,current_date,'BOOK',100,'PLN','DBIT',${bank.rawPayloadId},'Invented P6 large' from generate_series(1,896) returning id`).map(r=>r.id);
  const over=await loadMatching({q:'Invented P6 large'},now);expect(sorted(over.ids)).toEqual(sorted([...ids,...more]));
  const refused=await drawer(new NextRequest('http://localhost/transakcje/zbiorcza',{method:'POST',body:JSON.stringify(over)})); expect(refused.status).toBe(400); expect(await refused.json()).toEqual({error:'missing or malformed ids'});
},60_000);
for(const mode of ['category','pin','flag'] as const) it(`AC9: selected set feeds real bulk ${mode}; untouched rows stay untouched and skip reasons survive`,async()=>{
  const f=await rows(); const set=await selection({q:'Invented P6'},f.all);
  if(mode==='category') {
    const target=await category(sql,'Invented selected target'); const result=await performBulkPick({transactionIds:set.ids,categoryId:target,remember:false}); expect(result.ok).toBe(true);
    expect(sorted((await sql<{id:string}[]>`select id from transactions where category_id=${target}`).map(r=>r.id))).toEqual(sorted(f.all.filter(id=>id!==f.split)));
    expect((await sql`select category_id from transactions where id=${f.split}`)[0]!.category_id).toBe(f.cat);
  } else {
    const item=await sql.begin(async tx=> { const [p]=await tx`insert into budget_plans(year) values(${Number(month.slice(0,4))}) returning id`; await tx`insert into budget_category_sides values(${p!.id},${f.cat},'wydatki')`; const [i]=await tx`insert into budget_items(plan_id,name,kind,category_id) values(${p!.id},'Invented P6 item','wydatek',${f.cat}) returning id`; await tx`insert into budget_item_payments(item_id,month,amount_minor) values(${i!.id},1,10000)`;return i!.id as string; });
    const data=await loadBulkBudget(user.client,set.ids,now);expect(data).not.toBeNull(); const preview=previewBulk(data!,mode,mode==='pin'?data!.items.find(i=>i.id===item)!:null);
    expect(preview).toMatchObject({writable:2,skippedTotal:5,skipped:{podzielona:1,bez_kategorii:2,poza_sumami:2}});
    expect(skipWarning(preview,7,mode)).toContain('1 podzielona'); expect(skipWarning(preview,7,mode)).toContain('2 poza sumami');
    // #199 re-expression (verifier): the bulk flag now also returns the reasons the database counted at the write
    // (#199 F1 „toast reasons come from the write”); they must be exactly the preview's here, nothing having changed.
    const result=mode==='pin'?await performPinBulk(user.client,{transactionIds:set.ids,itemId:item}):await performFlagBulk(user.client,{transactionIds:set.ids});expect(result).toEqual(mode==='pin'?{ok:true,written:2,skipped:5}:{ok:true,written:2,skipped:5,skippedReasons:preview.skipped});
    const written=await sql.unsafe<{transaction_id:string}[]>(`select transaction_id from ${mode==='pin'?'budget_pins':'budget_one_offs'}`); expect(sorted(written.map(r=>r.transaction_id))).toEqual(sorted([f.a,f.hold]));
  }
});
it('Usage: select_all_used accepts only approved count buckets and ergonomics, never search/ids/raw counts',()=>{
  for(const selected of ['0','1','2-5','6-20','21+']) expect(sanitize('select_all_used',{selected,search:'private',ids:[crypto.randomUUID()],amount:100})).toEqual({selected});
  for(const selected of [0,1,2001,'private']) expect(sanitize('select_all_used',{selected})).toEqual({});
});
it('AC9: closed-month changed filter selects only changed rows in that month with or without search',async()=>{
  const cutoff=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1));
  const old=await bankRow(sql,bank,'Invented P6 changed',{date:`${prior}-02`,insertedAt:new Date(cutoff.getTime()-86_400_000)});
  await sql`insert into closed_months(month,closed_by,closed_at) values(${prior+'-01'},${user.id},${cutoff})`;
  const changed=await bankRow(sql,bank,'Invented P6 changed',{date:`${prior}-03`});
  await bankRow(sql,bank,'Invented P6 changed',{date:`${month}-02`});
  const params={miesiac:prior,zmienione:'1'};
  await selection(params,[changed]);await selection({...params,q:'Invented P6 changed'},[changed]);
  expect((await loadMatching(params,now)).ids).not.toContain(old);
});
it('AC9: gaps filter selects only unmatched own transfers in its month, not every uncategorised transaction',async()=>{
  const other=await seedBank(sql,'Invented gap other');
  await sql`update accounts set own_number=${'PL'+'1'.repeat(26)} where id=${bank.accountId}`;
  await sql`update accounts set own_number=${'PL'+'2'.repeat(26)} where id=${other.accountId}`;
  await sql`update bank_connections set last_successful_sync_at=${now} where id in (${bank.connectionId},${other.connectionId})`;
  await sql`update pairing_settings set window_days=4`;
  await bankRow(sql,other,'Invented coverage',{date:'2026-01-01'});
  const gap=await bankRow(sql,bank,'Invented P6 gap',{date:`${prior}-02`});
  await sql`update transactions set counterparty_number=${'PL'+'2'.repeat(26)} where id=${gap}`;
  await bankRow(sql,bank,'Invented P6 not a gap',{date:`${prior}-03`});
  const params={miesiac:prior,'bez-pary':'1'};
  await selection(params,[gap]);await selection({...params,q:'Invented P6'},[gap]);
});
it('AC9: multi-account plus cash union preserves every value of repeated konto; category union deduplicates split parents',async()=>{
  const f=await rows();
  const cashCategory=await category(sql,'Invented cash category');
  const [cash]=await sql<{id:string}[]>`insert into transactions(origin,transaction_date,transaction_date_resolved,status,amount_minor,currency,direction,merchant_display,category_id,category_source)
    values('manual',${prior+'-02'},${prior+'-02'},'BOOK',123,'PLN','CRDT','Invented P6 cash',${cashCategory},'manual') returning id`;
  await selection({konto:[f.other.accountId,'gotowka'],kierunek:'wplywy'},[f.b,f.c,cash!.id]);
  await selection({q:'Invented P6',kategoria:[f.cat,f.part,f.cat]},[f.a,f.hold,f.split]);
});
