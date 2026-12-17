/** Database criteria: SQL probes always roll back, including fixtures and activity rows. */
import { afterAll, describe, expect, it } from 'vitest';
import postgres, { type TransactionSql } from 'postgres';
import type { Plan, PlanItem } from '../../supabase/functions/_shared/budget/types.ts';
import { fixture } from '../budget-b1/support.ts';
import { attempt, become, becomeOwner, inRolledBackTransaction } from '../rls/support.ts';
import { budgetMonthView } from '../../supabase/functions/_shared/budget/month.ts';
import { refundYear } from '../../supabase/functions/_shared/budget/refund-year.ts';
const url=process.env.FINHUB_B7_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
if(!/^postgresql:\/\/postgres:postgres@127\.0\.0\.1:54322\/(postgres|budget_b7_copy)$/.test(url)) throw new Error('Local test databases only');
const sql=postgres(url,{prepare:false,onnotice:()=>{}});
afterAll(()=>sql.end());
const run=(body:(t:TransactionSql,f:Awaited<ReturnType<typeof fixture>>)=>Promise<void>)=>inRolledBackTransaction(sql,async t=>body(t,await fixture(t)));
describe('B7 stored refund criteria',()=>{
  for(const role of ['member','postgres'] as const) {
    it(`D-1 ${role}: negative/Y+2 offsets reject on insert and update; both allowed years and duplicate months persist`,()=>run(async(t,f)=>{
      if(role==='member') await become(t,'authenticated',f.member);
      for(const offset of [-32768,-1,2,32767]) {
        expect((await attempt(t,s=>s`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${f.item},1,1,${offset})`)).code).toBe('23514');
        expect((await attempt(t,s=>s`update public.budget_item_refunds set year_offset=${offset} where id=${f.refund}`)).code).toBe('23514');
      }
      for(const offset of [0,1]) for(const month of [1,12]) {
        expect(await t`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${f.item},${month},1,${offset}),(${f.item},${month},2,${offset}) returning year_offset`).toHaveLength(2);
      }
      await t`update public.budget_items set kind='wplyw' where id=${f.otherItem}`;
      expect((await attempt(t,s=>s`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${f.otherItem},1,1,1)`)).code).toBe('BU007');
      expect((await attempt(t,s=>s`update public.budget_item_refunds set item_id=${f.otherItem} where id=${f.refund}`)).code).toBe(role==='member'?'42501':'BU007');
    }));
  }
  it('AC30 RPC rejects zero/negative amounts and out-of-range months/years atomically',()=>run(async(t,f)=>{
    await become(t,'authenticated',f.member);
    const base={id:f.item,name:'Invented edited item',kind:'wydatek',categoryId:f.category,payments:[{month:1,amountMinor:123}],refunds:[]};
    const before=await t`select * from public.budget_item_refunds where item_id=${f.item}`;
    for(const field of ['payments','refunds']) for(const row of [
      {month:1,amountMinor:0},{month:1,amountMinor:-1},{month:0,amountMinor:1},{month:13,amountMinor:1},
      ...(field==='refunds'?[{month:1,amountMinor:1,yearOffset:-1},{month:1,amountMinor:1,yearOffset:2}]:[]),
    ]) {
      const result=await attempt(t,s=>s`select public.budget_save_item(${s.json({...base,[field]:[row]})})`);
      expect(result.code).toBe('23514');
      expect(await t`select * from public.budget_item_refunds where item_id=${f.item}`).toEqual(before);
    }
  }));
  it('AC30c create and expense-to-inflow save discard supplied refunds, including next-year rows',()=>run(async(t,f)=>{
    await become(t,'authenticated',f.member);
    const base={name:'Invented inflow',kind:'wplyw',categoryId:f.category,payments:[{month:12,amountMinor:900}],refunds:[{month:1,amountMinor:400,yearOffset:1}]};
    for(const identity of [{planId:f.plan},{id:f.item}]) {
      const result=await attempt(t,s=>s`select public.budget_save_item(${s.json({...base,...identity})}) as id`);
      expect(result.code).toBeNull();
      const saved=result.rows[0]!;
      expect(await t`select id from public.budget_item_refunds where item_id=${saved!.id}`).toHaveLength(0);
      expect((await t`select kind from public.budget_items where id=${saved!.id}`)[0]!.kind).toBe('wplyw');
    }
  }));
  it('AC30b/D-2 baseline matches refundYear across both years, excludes suggestions and is final after edits/deletion',()=>run(async(t,f)=>{
    await t`delete from public.budget_item_refunds`;
    await t`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${f.item},12,101,0),(${f.item},1,202,1),(${f.item},12,303,1),(${f.otherItem},1,404,0),(${f.otherItem},1,505,1)`;
    // A suggestion of Y must not leak into Y+1's baseline.
    const [sug]=await t`insert into public.budget_items(plan_id,name,kind,category_id,suggestion) values (${f.plan},'Invented suggestion','wydatek',${f.category},true) returning id`;
    await t`insert into public.budget_item_payments(item_id,month,amount_minor) values (${sug!.id},1,1)`;
    await t`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${sug!.id},1,999,1)`;
    const refunds=await t`select p.year,r.month,r.amount_minor,r.year_offset from public.budget_item_refunds r join public.budget_items i on i.id=r.item_id join public.budget_plans p on p.id=i.plan_id where not i.suggestion`;
    await become(t,'authenticated',f.second);
    for(const [id,y] of [[f.otherPlan,2092],[f.plan,2091]] as const) {
      await t`select public.budget_approve(${id},${y===2091?1:0})`;
      const stored=await t`select month,amount_minor from public.budget_baseline where plan_id=${id} and source='item_refund' order by amount_minor`;
      const expected=refunds.filter(r=>refundYear(r.year,{month:r.month,amountMinor:Number(r.amount_minor),yearOffset:r.year_offset})===y).map(r=>({month:r.month,amount_minor:r.amount_minor}));
      expect(stored).toEqual(expected);
    }
    const frozen=await t`select * from public.budget_baseline order by id`;
    await t`update public.budget_item_refunds set year_offset=0,amount_minor=9 where item_id=${f.item}`;
    await t`delete from public.budget_items where id=${f.item}`;
    expect(await t`select * from public.budget_baseline order by id`).toEqual(frozen);
    expect((await t`select item_name,item_kind,side,category_id from public.budget_baseline where plan_id=${f.otherPlan} and item_id=${f.item}`)[0]).toEqual({item_name:'Invented item',item_kind:'wydatek',side:'wydatki',category_id:f.category});
  }));
  for(const mode of ['no-previous-plan','no-refunds','same-year-only'] as const) it(`D-4 approval succeeds with ${mode} and stores no foreign refunds`,()=>run(async(t,f)=>{
    if(mode==='no-previous-plan') {
      await t`delete from public.budget_items where plan_id=${f.plan}`;
      await t`delete from public.budget_lines where plan_id=${f.plan}`;
      await t`delete from public.budget_drobne_members where plan_id=${f.plan}`;
      await t`delete from public.budget_category_sides where plan_id=${f.plan}`;
      // Plans intentionally have no delete grant; the owner can delete a draft for this fixture.
      await t`delete from public.budget_plans where id=${f.plan}`;
    } else if(mode==='no-refunds') await t`delete from public.budget_item_refunds`;
    await become(t,'authenticated',f.member);
    const approved=await attempt(t,s=>s`select public.budget_approve(${f.otherPlan},0)`);
    expect(approved.code).toBeNull();
    expect(await t`select * from public.budget_baseline where plan_id=${f.otherPlan} and source='item_refund'`).toHaveLength(0);
    expect((await t`select status from public.budget_plans where id=${f.otherPlan}`)[0]!.status).toBe('approved');
  }));
  for (const boundary of ['over-bound','at-bound'] as const) it(`AC30a/B4b ${boundary} cross-plan state is refused or committed amounts remain readable`,()=>run(async(t,f)=>{
    await completeFixture(t,f);
    await become(t,'authenticated',f.member);
    const refunds = boundary === 'over-bound' ? Array(9).fill(MAX_ROW) as number[] : atBoundRefunds;
    const result=await attempt(t,async sp=>{
      await writeBoundary(sp,f,refunds);
      // Flush every deferred check, i.e. the same checks commit runs. The outer transaction
      // deliberately rolls back even this success, leaving no fixture or activity rows behind.
      return sp`set constraints all immediate`;
    });
    if (boundary === 'at-bound') expect(result.code,'The exact bound must be accepted').toBeNull();
    if (result.code !== null) {
      expect(result.code).toBe('BU062');
    } else {
      const plan=await storedPlan(t,f.otherPlan);
      expect(()=>budgetMonthView({plan,month:1,rows:[],pins:[],flags:[]}),
        'A committed state must remain readable across source plans').not.toThrow();
      const view=budgetMonthView({plan,month:1,rows:[],pins:[],flags:[]});
      if(view.figures.kind==='mixed-currencies') throw new Error('Invented PLN-only fixture');
      expect(view.figures.plannedExpensesMinor).toBe(Number(789n-BigInt(MAX_ROW)-refunds.reduce((s,r)=>s+BigInt(r),0n)));
    }
  }));
  for(const change of ['insert','amount','year-offset'] as const) it(`AC30a/B4b previous-plan ${change} write cannot overflow an existing next plan`,()=>run(async(t,f)=>{
    await completeFixture(t,f);
    await become(t,'authenticated',f.member);
    await writeBoundary(t,f,atBoundRefunds);
    // For offset-only update, the extra grosz is initially in Y−1, not in Y's figures.
    if(change==='year-offset') await t`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${f.item},1,1,0)`;
    await t`set constraints all immediate`;
    await t`set constraints all deferred`;
    const before=await t`select * from public.budget_item_refunds order by id`;
    const result=await attempt(t,async sp=>{
      if(change==='insert') await sp`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${f.item},1,1,1)`;
      else if(change==='amount') await sp`update public.budget_item_refunds set amount_minor=amount_minor+1 where item_id=${f.item} and amount_minor=${atBoundRefunds.at(-1)!}`;
      else await sp`update public.budget_item_refunds set year_offset=1 where item_id=${f.item} and year_offset=0`;
      return sp`set constraints all immediate`;
    });
    expect(result.code).toBe('BU062');
    expect(await t`select * from public.budget_item_refunds order by id`).toEqual(before);
    const plan=await storedPlan(t,f.otherPlan);
    expect(()=>budgetMonthView({plan,month:1,rows:[],pins:[],flags:[]})).not.toThrow();
  }));
  for(const extra of [0,1]) it(`AC30a/B4b budget_create_plan with previous next-year refunds: bound + ${extra}`,()=>run(async(t,f)=>{
    await completeFixture(t,f);
    const [clock]=await t`select extract(year from now() at time zone 'Europe/Warsaw')::integer as year`;
    const year=Number(clock!.year);
    await t`delete from public.budget_plans where id=${f.otherPlan}`;
    await t`update public.budget_plans set year=${year-1} where id=${f.plan}`;
    await become(t,'authenticated',f.member);
    await t`delete from public.budget_item_refunds`;
    for(const amount of atBoundRefunds) await t`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${f.item},1,${amount},1)`;
    await t`set constraints all immediate`;
    await t`set constraints all deferred`;
    const cats=await t`select id from public.categories`;
    const payload={sides:cats.map(c=>({categoryId:c.id,side:c.id===f.category?'wydatki':'poza_planem'})),
      lines:[{kind:'category',categoryId:f.category,mode:'average',refund:null,months:Array.from({length:12},(_,i)=>({amountMinor:i===0?-MAX_ROW:0,refundMinor:0}))}],
      drobneMembers:[],items:[{name:'Invented creation-bound item',kind:'wydatek',categoryId:f.category,payments:[{month:1,amountMinor:789+extra}],refunds:[]}],nextYearRefunds:[]};
    const result=await attempt(t,async sp=>{
      const rows=await sp`select public.budget_create_plan(${year}::smallint,${sp.json(payload)}) as id`;
      await sp`set constraints all immediate`;
      return rows;
    });
    expect(result.code).toBe(extra===0?null:'BU062');
    if(extra===0) {
      const plan=await storedPlan(t,result.rows[0]!.id);
      expect(()=>budgetMonthView({plan,month:1,rows:[],pins:[],flags:[]})).not.toThrow();
      expect(plan.previousPlanItems).toHaveLength(1);
    } else expect(await t`select id from public.budget_plans where year=${year}`).toHaveLength(0);
  }));
  it('I12 refund constraint trigger covers offset-only updates, stays deferred and member-only',()=>run(async(t)=>{
    const [trigger]=await t`select pg_get_triggerdef(oid) as definition,tgdeferrable,tginitdeferred,tgattr::text as columns
      from pg_trigger where tgrelid='public.budget_item_refunds'::regclass and tgname='budget_category_needs_placement'`;
    expect(trigger).toMatchObject({tgdeferrable:true,tginitdeferred:true,columns:''});
    expect(trigger!.definition).toContain('AFTER INSERT OR UPDATE ON');
    expect(trigger!.definition).toContain("CURRENT_USER = 'authenticated'::name");
    expect(trigger!.definition).toContain('EXECUTE FUNCTION check_budget_plan_total()');
  }));
  it('AC42 year-offset changes log the member, old/new values, insert and delete',()=>run(async(t,f)=>{
    await become(t,'authenticated',f.second);
    const [r]=await t`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${f.item},1,101,1) returning id`;
    await t`update public.budget_item_refunds set year_offset=0 where id=${r!.id}`;
    await t`delete from public.budget_item_refunds where id=${r!.id}`;
    const logs=await t`select actor,action,field,old_value,new_value from public.activity_log where entity='budget_item_refund' and entity_id=${r!.id} order by id`;
    expect(logs.map(l=>l.action)).toEqual(['insert','update','delete']);
    expect(logs.every(l=>l.actor===f.second)).toBe(true);
    expect(logs[0]!.new_value.year_offset).toBe(1);
    expect(logs[1]).toMatchObject({field:'year_offset',old_value:1,new_value:0});
  }));
  it('RLS new column has the table membership/TOTP policies; RPCs retain guarded privileges',()=>run(async(t,f)=>{
    const policies=await t`select policyname,qual,with_check from pg_policies where schemaname='public' and tablename='budget_item_refunds' order by policyname`;
    expect(policies).toHaveLength(4);
    for(const p of policies) expect(`${p.qual??''} ${p.with_check??''}`).toContain('is_household_member()');
    const functions=await t`select proname,prosecdef,proconfig,
      has_function_privilege('anon',oid,'execute') as anon,
      has_function_privilege('authenticated',oid,'execute') as member,
      has_function_privilege('service_role',oid,'execute') as service
      from pg_proc where pronamespace='public'::regnamespace and proname in ('budget_save_item','budget_create_plan','apply_budget_approve_request','log_budget_item_refund_changes') order by proname`;
    expect(functions).toHaveLength(4);
    for(const fn of functions) {
      const rpc=fn.proname==='budget_save_item'||fn.proname==='budget_create_plan';
      expect(fn).toMatchObject({prosecdef:!rpc,anon:false,member:rpc,service:false});
      expect(fn.proconfig).toContain('search_path=""');
    }
    for(const [role,user,aal] of [['anon',null,'aal1'],['authenticated',f.member,'aal1'],['authenticated',f.outsider,'aal2'],['service_role',f.member,'aal2']] as const) {
      await become(t,role,user,aal);
      if(role!=='anon') {
        const read=await t`select year_offset from public.budget_item_refunds where id=${f.refund}`;
        expect(read.length).toBe(role==='service_role'?1:0);
      }
      const write=await attempt(t,s=>s`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${f.item},1,1,1)`);
      expect(write.code).toBe('42501');
      const save=await attempt(t,s=>s`select public.budget_save_item('{}'::jsonb)`);
      expect(save.code).toBe('42501');
      const approve=await attempt(t,s=>s`select public.budget_approve(${f.otherPlan},0)`);
      expect(approve.code).toBe('42501');
      await becomeOwner(t);
    }
  }));
});

const MAX_ROW=999999999999999;
// Independent arithmetic: Y's |line| + its 789-grosz payment + foreign refunds = 2^53−1.
const atBoundRefunds=[...Array(8).fill(MAX_ROW) as number[],Number(9007199254740991n-BigInt(MAX_ROW)-789n-8n*BigInt(MAX_ROW))];
type Fixture=Awaited<ReturnType<typeof fixture>>;
async function completeFixture(t:TransactionSql,f:Fixture) {
  await t`delete from public.budget_drobne_members`;
  await t`update public.budget_category_sides set side='poza_planem' where category_id<>${f.category}`;
  await t`insert into public.budget_category_sides(plan_id,category_id,side) select p.id,c.id,'poza_planem' from public.budget_plans p cross join public.categories c where not exists(select 1 from public.budget_category_sides s where s.plan_id=p.id and s.category_id=c.id)`;
  for(const line of [f.line,f.otherLine]) await t`insert into public.budget_line_months(line_id,month) select ${line},m from generate_series(2,12) g(m)`;
}
async function writeBoundary(t:TransactionSql,f:Fixture,refunds:number[]) {
  await t`delete from public.budget_item_refunds`;
  for(const amount of refunds) await t`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${f.item},1,${amount},1)`;
  await t`update public.budget_line_months set amount_minor=${-MAX_ROW} where line_id=${f.otherLine} and month=1`;
}
// Reconstruct the reader input from what actually survived the deferred constraints, not a second
// hand-written copy of the intended fixture. No casts from bigint to JS Number before row bounds.
async function storedPlan(t:TransactionSql,id:string):Promise<Plan> {
  const [p]=await t`select year from public.budget_plans where id=${id}`;
  const sides=await t`select category_id,side from public.budget_category_sides where plan_id=${id}`;
  const lines=await t`select id,kind,category_id from public.budget_lines where plan_id=${id}`;
  const items=await t`select i.*,p.year from public.budget_items i join public.budget_plans p on p.id=i.plan_id where p.year in (${p!.year},${p!.year-1})`;
  const own:PlanItem[]=[],previous:PlanItem[]=[];
  for(const i of items) {
    const payments=await t`select month,amount_minor from public.budget_item_payments where item_id=${i.id}`;
    const refunds=await t`select month,amount_minor,year_offset from public.budget_item_refunds where item_id=${i.id}`;
    (i.year===p!.year?own:previous).push({id:i.id,kind:i.kind,categoryId:i.category_id,suggestion:i.suggestion,
      payments:payments.map(a=>({month:a.month,amountMinor:Number(a.amount_minor)})),
      refunds:refunds.map(a=>({month:a.month,amountMinor:Number(a.amount_minor),yearOffset:a.year_offset}))});
  }
  const builtLines:Plan['lines'][number][]=[];
  for(const l of lines) {
    const amounts=await t`select amount_minor,refund_minor from public.budget_line_months where line_id=${l.id} order by month`;
    builtLines.push({kind:l.kind,categoryId:l.category_id,months:amounts.map(a=>({amountMinor:Number(a.amount_minor),refundMinor:Number(a.refund_minor)}))});
  }
  return {year:p!.year,sides:new Map(sides.map(s=>[s.category_id,s.side])),lines:builtLines,items:own,previousPlanItems:previous,drobneMembers:[],categories:sides.map(s=>({id:s.category_id,active:true}))};
}
