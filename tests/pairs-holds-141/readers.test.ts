/** Real local PostgREST, TOTP member, production readers. Every committed row restored. */
import { afterAll,afterEach,beforeAll,beforeEach,expect,it,vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Sql } from 'postgres';
import { realUser,snapshotPublic,dropUsers } from '../support/real-household.ts';
import { connection,fixture,row,become,type Fixture } from './support.ts';
import { pairSectionOf } from '../../src/lib/pairs/details.ts';
import { readGapIds } from '../../src/lib/pairs/gaps.ts';
import { readChangedAfterClose } from '../../src/lib/month-lock/changes.ts';
import { loadMonth } from '../../src/lib/transakcje/data.ts';
import { buildRows,buildSummary } from '../../src/lib/transakcje/view.ts';
import { NO_FILTERS } from '../../supabase/functions/_shared/transactions/filter.ts';
import { warsawDate } from '../../supabase/functions/_shared/calendar.ts';
const state=vi.hoisted(()=>({client:null as SupabaseClient|null}));
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>state.client}));
import { loadPicker } from '../../src/lib/pairs/picker.ts';
import { performLinkPair,NO_LONGER_MATCH } from '../../src/lib/pairs/write.ts';
import { loadHome } from '../../src/lib/home/data.ts';
import { buildLists } from '../../src/lib/home/view.ts';
import { loadMiesiac } from '../../src/lib/miesiac/data.ts';
import { buildMiesiac } from '../../src/lib/miesiac/view.ts';
import { loadBudgetMonth } from '../../src/lib/budget/month.ts';
let sql:Sql,f:Fixture,restore:()=>Promise<void>,user:Awaited<ReturnType<typeof realUser>>;
const today=warsawDate(new Date()),month=today.slice(0,7);
beforeAll(async()=>{sql=connection(); user=await realUser(sql,{member:true,totp:true});state.client=user.client;},30000);
beforeEach(async()=>{restore=await snapshotPublic(sql);f=await sql.begin(tx=>fixture(tx));});
afterEach(async()=>{await restore();await dropUsers(sql,[f.memberId,f.outsiderId,f.second]);});
afterAll(async()=>{await dropUsers(sql,[user.id]);await sql.end({timeout:5});});
async function rows(categories=false) {
  return sql.begin(async tx=>{
    const h=await row(tx,f,{status:'HOLD',day:today,category:categories?f.categoryId:null});
    const [income]=await tx`insert into categories(name) values(${crypto.randomUUID()}) returning id`;
    const r=await row(tx,f,{account:f.b,direction:'CRDT',day:today,category:categories?income!.id:null});
    return {h,r,income:income!.id as string};
  });
}
it('AC44/31: pending picker in both directions, details offer/menu/partner, real manual writes; gaps booked-only',async()=>{
  const {h,r}=await rows();
  const choices=await loadPicker(r);expect(choices!.candidates.map(x=>x.id)).toContain(h);
  expect((await loadPicker(h))!.candidates.map(x=>x.id)).toContain(r);
  const record=(await user.client.from('transactions').select('*').eq('id',h).single()).data!;
  const section=()=>pairSectionOf({supabase:user.client,record,accountNames:new Map([[f.b,'Invented opposite']]),ownTransferCategoryIds:new Set()});
  expect(await section()).toEqual({kind:'offer'});
  expect((await readGapIds(user.client)).has(h)).toBe(false);
  expect(await performLinkPair({transactionId:h,otherId:r})).toEqual({ok:true,otherId:r});
  record.transaction_pair_members={pair_id:(await sql`select pair_id from transaction_pair_members where transaction_id=${h}`)[0]!.pair_id};
  expect(await section()).toMatchObject({kind:'paired',manual:true,partner:{id:r,accountName:'Invented opposite'}});
  const data=await loadMonth(month);const views=buildRows(data,data.rows);
  expect(views.find(x=>x.id===h)).toMatchObject({pending:true,pairedWith:expect.any(String)});
  expect(views.find(x=>x.id===r)?.pairedWith).not.toBeNull();
  await user.client.rpc('break_own_transfer_pair',{p_transaction_id:h});
  expect((await loadPicker(r))!.candidates.map(x=>x.id)).toContain(h);
});
it('AC44 race after render: expired hold is rejected by real RPC and PR007 maps to NO_LONGER_MATCH',async()=>{
  const {h,r}=await rows();expect((await loadPicker(r))!.candidates.map(x=>x.id)).toContain(h);
  await sql`update transactions set hold_state='expired' where id=${h}`;
  const spy=vi.spyOn(console,'error').mockImplementation(()=>{});
  try {expect(await performLinkPair({transactionId:r,otherId:h})).toEqual({ok:false,error:NO_LONGER_MATCH});} finally {spy.mockRestore();}
  expect(await sql`select id from transaction_pairs where debit_id=${h}`).toEqual([]);
  expect(await loadPicker(h)).toBeNull();
});
it('AC28/49: Home, Miesiąc, Transakcje and budget month count neither side, leave ignore switches unchanged',async()=>{
  const {h,r,income}=await rows(true);
  const [p]=await sql`insert into budget_plans(year) values(${Number(today.slice(0,4))}) returning id`;
  for(const [category,side] of [[f.categoryId,'wydatki'],[income,'przychody']]) {
    await sql`insert into budget_category_sides(plan_id,category_id,side) values(${p!.id},${category!},${side!})`;
    const [l]=await sql`insert into budget_lines(plan_id,kind,category_id) values(${p!.id},'category',${category!}) returning id`;
    for(let m=1;m<=12;m++) await sql`insert into budget_line_months(line_id,month) values(${l!.id},${m})`;
  }
  expect(await performLinkPair({transactionId:h,otherId:r})).toEqual({ok:true,otherId:r});
  const transactions=await loadMonth(month);
  expect(transactions.rows.filter(x=>[h,r].includes(x.id)).map(x=>[x.paired,x.excludedFromTotals])).toEqual([[true,false],[true,false]]);
  expect(buildSummary(transactions,NO_FILTERS)).toMatchObject({income:'0,00 zł',expenses:'0,00 zł',uncategorisedCount:0});
  const home=buildLists(await loadHome());
  const day=[home.today,home.yesterday,...home.week].find(d=>d?.rows.some(x=>x.id===h));
  expect(day?.net).toMatchObject({outside:true});
  const miesiac=buildMiesiac(await loadMiesiac(month),month,new Date());
  expect(miesiac.figures).toMatchObject({balance:{income:'0,00 zł',expenses:'0,00 zł'}});
  const budget=await loadBudgetMonth(month);
  expect(budget.view!.figures).toMatchObject({actualExpensesMinor:0,actualInflowsMinor:0});
  // Positive control: independently categorised sides do count after a member breaks them.
  expect((await user.client.rpc('break_own_transfer_pair',{p_transaction_id:h})).error).toBeNull();
  expect(buildSummary(await loadMonth(month),NO_FILTERS)).toMatchObject({income:'+123,45 zł',expenses:'−123,45 zł'});
  expect((await loadBudgetMonth(month)).view!.figures).toMatchObject({actualExpensesMinor:12345,actualInflowsMinor:12345});
});
it('AC42 carry is visible to soft-close reader from pair-only logs on B and R',async()=>{
  const {h,r}=await rows();
  await performLinkPair({transactionId:h,otherId:r});
  const b=await sql.begin(tx=>row(tx,f,{day:today}));
  await sql`update transactions set inserted_at='2000-01-01' where id in (${h},${r},${b})`;
  const closed=(await sql`select clock_timestamp() as at`)[0]!.at.toISOString();
  await sql.begin(async tx=>{await become(tx,'service_role',null);await tx`select public.pair_hold(${h},${b})`;});
  const changed=await readChangedAfterClose(user.client,month,closed);
  expect(changed.has(b)).toBe(true);expect(changed.has(r)).toBe(true);
  const data=await loadMonth(month);expect(data.rows.filter(x=>changed.has(x.id)).map(x=>x.id).sort()).toEqual([b,r].sort());
});
