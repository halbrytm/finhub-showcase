/** Reconstruct pre-B7 schema within a rolled-back transaction, seed invented 2026 data, then
 * apply the real forward migration. No schema/data change survives this test. */
import { readFileSync,readdirSync } from 'node:fs';
import { afterAll,expect,it } from 'vitest';
import postgres from 'postgres';
import { inRolledBackTransaction,createUser,provision,become } from '../rls/support.ts';
import { planGrid } from '../../supabase/functions/_shared/budget/grid.ts';
import { itemView } from '../../supabase/functions/_shared/budget/items.ts';
import type { Plan,PlanItem } from '../../supabase/functions/_shared/budget/types.ts';
const sql=postgres('postgresql://postgres:postgres@127.0.0.1:54322/postgres',{prepare:false,onnotice:()=>{}});
afterAll(()=>sql.end());
const dir=new URL('../../supabase/migrations/',import.meta.url);
const migration='20261027130000_budget_refunds_next_year.sql';
it('migration preserves invented imported-2026 rows, all twelve grid/month figures, progress and frozen baseline',async()=>inRolledBackTransaction(sql,async t=>{
  const names=['log_budget_item_refund_changes','budget_save_item','budget_create_plan','apply_budget_approve_request'];
  const definitions=new Map<string,string>();
  for(const file of readdirSync(dir).filter(f=>f.endsWith('.sql')&&f<migration).sort()) {
    const source=readFileSync(new URL(file,dir),'utf8');
    for(const name of names) {
      const matches=[...source.matchAll(new RegExp(`create (?:or replace )?function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`,'gi'))];
      if(matches.length) definitions.set(name,matches.at(-1)![0].replace(/^create (?:or replace )?function/i,'create or replace function'));
    }
  }
  expect(definitions.size).toBe(4);
  for(const definition of definitions.values()) await t.unsafe(definition);
  await t`alter table public.budget_item_refunds drop column year_offset`;
  const member=await createUser(t,'invented-b7-compatibility');await provision(t,member);
  const [c]=await t`insert into public.categories(name) values ('Invented 2026 import expense') returning id`;
  const [p]=await t`insert into public.budget_plans(year) values (2026) returning id`;
  await t`insert into public.budget_category_sides values (${p!.id},${c!.id},'wydatki')`;
  const [line]=await t`insert into public.budget_lines(plan_id,kind,category_id,refunded,refund_percent,refund_delay) values (${p!.id},'category',${c!.id},true,50,1) returning id`;
  await t`insert into public.budget_line_months(line_id,month,amount_minor,refund_minor) select ${line!.id},m,m*10000,m*500 from generate_series(1,12) g(m)`;
  const [i]=await t`insert into public.budget_items(plan_id,name,kind,category_id) values (${p!.id},'Invented 2026 journey','wydatek',${c!.id}) returning id`;
  await t`insert into public.budget_item_payments(item_id,month,amount_minor) values (${i!.id},2,120000),(${i!.id},11,50000)`;
  await t`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${i!.id},3,10000),(${i!.id},12,20000)`;
  const payments=[{month:2,amountMinor:120000},{month:11,amountMinor:50000}];
  const item:PlanItem={id:i!.id,kind:'wydatek',categoryId:c!.id,suggestion:false,payments,refunds:[{month:3,amountMinor:10000},{month:12,amountMinor:20000}]};
  const plan:Plan={year:2026,sides:new Map([[c!.id,'wydatki']]),lines:[{kind:'category',categoryId:c!.id,months:Array.from({length:12},(_,j)=>({amountMinor:(j+1)*10000,refundMinor:(j+1)*500}))}],items:[item],drobneMembers:[],categories:[{id:c!.id,active:true}]};
  const beforeGrid=planGrid(plan),beforeProgress=itemView({planYear:2026,item},{today:'2026-11-01',pins:[],rows:[]});
  expect(beforeGrid.plannedExpenses.totalMinor).toBe(881000);
  await become(t,'authenticated',member);await t`select public.budget_approve(${p!.id},0)`;
  await t`reset role`;
  const beforeRows=await t`select to_jsonb(r)-'year_offset' as original_columns from public.budget_item_refunds r order by id`;
  const beforeBaseline=await t`select * from public.budget_baseline order by id`;
  await t.unsafe(readFileSync(new URL(migration,dir),'utf8'));
  expect(await t`select to_jsonb(r)-'year_offset' as original_columns from public.budget_item_refunds r order by id`).toEqual(beforeRows);
  expect(await t`select * from public.budget_baseline order by id`).toEqual(beforeBaseline);
  const refunds=await t`select month,amount_minor,year_offset from public.budget_item_refunds where item_id=${i!.id} order by month`;
  expect(refunds.every(r=>r.year_offset===0)).toBe(true);
  const afterItem={...item,refunds:refunds.map(r=>({month:r.month,amountMinor:Number(r.amount_minor),yearOffset:r.year_offset}))};
  expect(planGrid({...plan,items:[afterItem]})).toEqual(beforeGrid);
  expect(itemView({planYear:2026,item:afterItem},{today:'2026-11-01',pins:[],rows:[]})).toEqual({...beforeProgress,item:afterItem});
}));
