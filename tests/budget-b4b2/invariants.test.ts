/** Adversarial direct SQL routes allowed by B1 grants. These are regression tests, not repairs. */
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import type {Sql} from 'postgres';
import {connect,createUser,provision,become,attempt,inRolledBackTransaction} from '../rls/support.ts';
import {fixture,planView,lineState,CUR} from './support.ts';
import {budgetMonthView} from '../../supabase/functions/_shared/budget/month.ts';
import type {ListRow} from '../../supabase/functions/_shared/transactions/filter.ts';
import {prefillPlan} from '../../supabase/functions/_shared/budget/prefill.ts';
const piece=(categoryId:string):ListRow=>({id:'invented-piece',categoryId,amountMinor:100,direction:'DBIT',currency:'PLN',accountId:'invented-account',resolvedDate:`${CUR}-01-15`,merchantDisplay:'Invented merchant',descriptionRaw:null,categoryIsOwnTransfer:false,excludedFromTotals:false});
let sql:Sql;beforeAll(async()=>{sql=await connect();});afterAll(async()=>{await sql.end();});
describe('direct-write invariant holes (spec §4.4 Wydatki only, legal readable plans)',()=>{
 it('authenticated INSERT must not create a refunded Przychody line that crashes Y+1 prefill',()=>inRolledBackTransaction(sql,async t=>{
  const f=await fixture(t as unknown as Sql),u=await createUser(t,'b4b2-insert');await provision(t,u);
  await become(t,'authenticated',u);
  await t`delete from public.budget_lines where id=${f.line}`;
  await t`update public.budget_category_sides set side='przychody' where plan_id=${f.plan} and category_id=${f.c}`;
  const result=await attempt(t,sp=>sp`insert into public.budget_lines(plan_id,kind,category_id,refunded,refund_percent,refund_delay) values (${f.plan},'category',${f.c},true,50,2) returning id`);
  if(!result.refused){
   const id=result.rows[0]!.id as string;
   await t`insert into public.budget_line_months(line_id,month) select ${id},m from generate_series(1,12) as g(m)`;
   const plan=await planView(t,f.plan);
   const ls=await t`select id,kind,category_id from public.budget_lines where plan_id=${f.plan}`;
   const lines=await Promise.all(ls.map(async l=>({kind:l.kind,categoryId:l.category_id,...(await lineState(t,l.id))!})));
   const context={year:CUR+1,today:`${CUR}-10-24`,previousYear:{rows:[],pins:[],flags:[],sides:plan.sides},categories:plan.categories.map(c=>({id:c.id,side:plan.sides.get(c.id)!})),previousPlan:{year:CUR,lines,drobneMembers:[],items:[]}};
   expect(()=>prefillPlan(context)).toThrow(/Wydatki.*refunded/i);
  }
  expect(result.refused,'§4.4: refunded lines are Wydatki only; INSERT bypass must be refused').toBe(true);
 }));
 it('authenticated INSERT must not create a non-Wydatki Drobne member that crashes month view',()=>inRolledBackTransaction(sql,async t=>{
  const f=await fixture(t as unknown as Sql),u=await createUser(t,'b4b2-drobne');await provision(t,u);
  await become(t,'authenticated',u);
  await t`delete from public.budget_lines where id=${f.line}`;
  await t`update public.budget_category_sides set side='przychody' where plan_id=${f.plan} and category_id=${f.c}`;
  const d=(await t`insert into public.budget_lines(plan_id,kind) values (${f.plan},'drobne') returning id`)[0]!.id;
  await t`insert into public.budget_line_months(line_id,month) select ${d},m from generate_series(1,12) as g(m)`;
  const result=await attempt(t,sp=>sp`insert into public.budget_drobne_members values (${f.plan},${f.c}) returning *`);
  if(!result.refused){const plan=await planView(t,f.plan);expect(()=>budgetMonthView({plan,month:1,rows:[piece(f.c)],pins:[],flags:[]})).toThrow(/has no line/);}
  expect(result.refused,'§4.4: Drobne members are Wydatki only; INSERT bypass must be refused').toBe(true);
 }));
 it('authenticated DELETE must not leave an active counted category with neither line nor membership (B1 gap)',()=>inRolledBackTransaction(sql,async t=>{
  const f=await fixture(t as unknown as Sql),u=await createUser(t,'b4b2-delete');await provision(t,u);
  await become(t,'authenticated',u);
  const result=await attempt(t,async sp=>{const rows=await sp`delete from public.budget_lines where id=${f.line} returning *`;await sp`set constraints all immediate`;return rows;});
  if(!result.refused){const plan=await planView(t,f.plan);expect(()=>budgetMonthView({plan,month:1,rows:[piece(f.c)],pins:[],flags:[]})).toThrow(/has no line/);}
  expect(result.refused,'§4.4: every counted active category needs a line or Drobne membership').toBe(true);
 }));
});
