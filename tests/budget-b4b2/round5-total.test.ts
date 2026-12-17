/** I12 from the round-5 brief: an absolute, whole-plan bound, not a bound on net or month.
 * Invented fixtures only; rollback for scalar/cost probes, snapshot + explicit user cleanup for races. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import postgres, { type Sql, type TransactionSql } from 'postgres';
import { DB_URL, become, createUser, provision, attempt, inRolledBackTransaction } from '../rls/support.ts';
import { snapshotPublic, dropUsers } from '../support/real-household.ts';
import { planView, CUR } from './support.ts';
import { planGrid } from '../../supabase/functions/_shared/budget/grid.ts';
import { budgetMonthView } from '../../supabase/functions/_shared/budget/month.ts';
import { itemView } from '../../supabase/functions/_shared/budget/items.ts';
import type { PlanItem } from '../../supabase/functions/_shared/budget/types.ts';

const url = process.env.FINHUB_B4B2_R2_DB_URL ?? DB_URL;
if (![DB_URL,'postgresql://postgres:postgres@127.0.0.1:54322/budget_b4b2_r2_mutation'].includes(url)) throw new Error('Local test database only');
const sql = postgres(url,{prepare:false,max:5,onnotice:()=>{}});
const MAX = 9007199254740991n, SCALAR = 999999999999999n;
let restore: (()=>Promise<void>) | undefined;
const users: string[]=[];
beforeAll(async()=>{restore=await snapshotPublic(sql);});
afterEach(async()=>{await restore?.(); await dropUsers(sql,users.splice(0));});
afterAll(async()=>{await sql.end();});
const run=(body:(t:TransactionSql)=>Promise<unknown>)=>inRolledBackTransaction(sql,body);
const flush=(t:TransactionSql)=>t`set constraints all immediate`;
async function seed(t:TransactionSql, count=2) {
  const member=await createUser(t,'invented-r5-a'), second=await createUser(t,'invented-r5-b');
  await provision(t,member); await provision(t,second);
  const cats:string[]=[];
  for(let i=0;i<count;i++) cats.push((await t`insert into public.categories(name) values (${`Invented I12 ${crypto.randomUUID()}`}) returning id`)[0]!.id);
  const plan=(await t`insert into public.budget_plans(year) values (${CUR}) returning id`)[0]!.id as string;
  await t`insert into public.budget_category_sides select ${plan},id,'poza_planem' from public.categories`;
  await t`update public.budget_category_sides set side='wydatki' where plan_id=${plan} and category_id in ${t(cats)}`;
  const lines:string[]=[];
  for(const c of cats) {
    const line=(await t`insert into public.budget_lines(plan_id,kind,category_id,refunded,refund_percent,refund_delay)
      values (${plan},'category',${c},true,100,0) returning id`)[0]!.id as string;
    lines.push(line);
    await t`insert into public.budget_line_months(line_id,month) select ${line},m from generate_series(1,12) g(m)`;
  }
  const item=(await t`insert into public.budget_items(plan_id,name,kind,category_id,suggestion)
    values (${plan},'Invented I12 item','wydatek',${cats[0]!},true) returning id`)[0]!.id as string;
  const payment=(await t`insert into public.budget_item_payments(item_id,month,amount_minor) values (${item},1,1) returning id`)[0]!.id as string;
  const refund=(await t`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${item},12,1) returning id`)[0]!.id as string;
  return {member,second,plan,cats,lines,line:lines[0]!,other:lines[1]!,item,payment,refund};
}
type F=Awaited<ReturnType<typeof seed>>;
async function total(t:Sql|TransactionSql, f:F) {
  const [r]=await t`select
    (select coalesce(sum(abs(m.amount_minor::numeric)+abs(m.refund_minor::numeric)),0) from public.budget_line_months m join public.budget_lines l on l.id=m.line_id where l.plan_id=${f.plan})
    +(select coalesce(sum(p.amount_minor::numeric),0) from public.budget_item_payments p join public.budget_items i on i.id=p.item_id where i.plan_id=${f.plan})
    +(select coalesce(sum(r.amount_minor::numeric),0) from public.budget_item_refunds r join public.budget_items i on i.id=r.item_id where i.plan_id=${f.plan}) as total`;
  return BigInt(r!.total);
}
async function boundary(t:TransactionSql,f:F,headroom=0n) {
  // Negative amounts and negative refunds cancel in the net, but both consume the bound.
  await t`update public.budget_line_months set amount_minor=-1000000000000,refund_minor=-1000000000000 where line_id=${f.line} and month=1`;
  await t`update public.budget_item_payments set amount_minor=${String(MAX-9n*SCALAR-2000000000001n-headroom)} where id=${f.payment}`;
  await t`insert into public.budget_item_payments(item_id,month,amount_minor)
    select ${f.item},m,${String(SCALAR)} from generate_series(2,10) g(m)`;
}
async function readable(t:Sql|TransactionSql,f:F) {
  const plan=await planView(t,f.plan);
  const payments=await t`select month,amount_minor from public.budget_item_payments where item_id=${f.item}`;
  const refunds=await t`select month,amount_minor from public.budget_item_refunds where item_id=${f.item}`;
  const item:PlanItem={id:f.item,kind:'wydatek',categoryId:f.cats[0]!,suggestion:false,
    payments:payments.map(p=>({month:p.month,amountMinor:Number(p.amount_minor)})),refunds:refunds.map(p=>({month:p.month,amountMinor:Number(p.amount_minor)}))};
  const loaded={...plan,items:[item]}; // Keep it to exercise the strongest planned/item sums.
  for(let month=1;month<=12;month++) expect(()=>budgetMonthView({plan:loaded,month,rows:[],pins:[],flags:[]})).not.toThrow();
  expect(()=>planGrid(loaded)).not.toThrow();
  expect(()=>itemView({planYear:CUR,item},{rows:[],pins:[],today:`${CUR+1}-01-01`})).not.toThrow();
}

describe('round 5 I12 absolute whole-plan bound',()=>{
  it('exact 2^53-1 with all four sources, signs, months and suggestions commits and remains readable',async()=>{
    const f=await sql.begin(async t=>{
      const f=await seed(t); users.push(f.member,f.second);
      await become(t,'authenticated',f.member); await boundary(t,f);
      return f;
    });
    expect(await total(sql,f)).toBe(MAX); await readable(sql,f);
  });
  for(const source of ['line amount','line refund','item payment','item refund'] as const)
    it(`${source}: one grosz beyond the absolute bound refuses BU062`,()=>run(async t=>{
      const f=await seed(t); await become(t,'authenticated',f.member); await boundary(t,f); await flush(t);
      const out=await attempt(t,async sp=>{
        if(source==='line amount') await sp`update public.budget_line_months set amount_minor=amount_minor-1 where line_id=${f.line} and month=1`;
        if(source==='line refund') await sp`update public.budget_line_months set refund_minor=refund_minor-1 where line_id=${f.line} and month=1`;
        if(source==='item payment') await sp`update public.budget_item_payments set amount_minor=amount_minor+1 where id=${f.payment}`;
        if(source==='item refund') await sp`update public.budget_item_refunds set amount_minor=amount_minor+1 where id=${f.refund}`;
        await flush(sp); return [];
      });
      expect(out.code).toBe('BU062'); expect(await total(t,f)).toBe(MAX);
    }));
  it('deferred intermediate overflow may be replaced by a legal final state',()=>run(async t=>{
    const f=await seed(t); await become(t,'authenticated',f.member); await boundary(t,f); await flush(t);
    await t`set constraints all deferred`;
    await t`update public.budget_item_refunds set amount_minor=2 where id=${f.refund}`;
    await t`update public.budget_item_payments set amount_minor=amount_minor-1 where id=${f.payment}`;
    await flush(t); expect(await total(t,f)).toBe(MAX);
  }));
  it('postgres can stage over-bound repair rows without queuing I12',()=>run(async t=>{
    const f=await seed(t); await boundary(t,f); await flush(t);
    await t`update public.budget_item_refunds set amount_minor=2 where id=${f.refund}`;
    await flush(t); expect(await total(t,f)).toBe(MAX+1n);
  }));
});
const gate=()=>{let open!:()=>void;const promise=new Promise<void>(r=>{open=r;});return {open,promise};};
const outcome=(p:Promise<unknown>)=>p.then(()=> 'committed',(e:{code?:string})=>e.code??'unknown');
async function waitAdvisory(pid:number) {
  const end=Date.now()+2000;
  while(Date.now()<end) {
    if((await sql`select 1 from pg_locks where pid=${pid} and locktype='advisory' and not granted`).length) return true;
    await new Promise(r=>setTimeout(r,10));
  }
  return false;
}
it('round 5 two distinct members raising one plan: advisory wait then BU062, never write skew',async()=>{
  const f=await sql.begin(async t=>{const f=await seed(t); users.push(f.member,f.second);await boundary(t,f,100n);return f;});
  const ready=gate(),release=gate();
  const a=outcome(sql.begin(async t=>{
    await t`set local statement_timeout='7s'`;await become(t,'authenticated',f.member);
    await t`update public.budget_line_months set amount_minor=60 where line_id=${f.line} and month=2`;
    await flush(t);ready.open();await release.promise;
  }));
  await ready.promise;
  let sendPid!:(pid:number)=>void;const pid=new Promise<number>(r=>{sendPid=r;});
  const b=outcome(sql.begin(async t=>{
    await t`set local statement_timeout='7s'`;await become(t,'authenticated',f.second);
    sendPid((await t`select pg_backend_pid() as pid`)[0]!.pid);
    await t`update public.budget_line_months set amount_minor=60 where line_id=${f.other} and month=2`;
  }));
  let waited=false;
  try {waited=await waitAdvisory(await pid);} finally {release.open();}
  const results=await Promise.all([a,b]);
  expect(waited,'Observed the second member waiting on a real advisory lock').toBe(true);
  expect(results).toEqual(['committed','BU062']);expect(await total(sql,f)).toBe(MAX-40n);
  await readable(sql,f);
},15000);

it('round 5 measured 80-line / 360-payment rewrite: member checks vs postgres, RPC creation still succeeds',async()=>{
  const measures:Record<string,number[]>={member:[],postgres:[]};
  const f=await sql.begin(async t=>{
    const f=await seed(t,80); users.push(f.member,f.second);
    await t`insert into public.budget_item_payments(item_id,month,amount_minor) select ${f.item},1,1 from generate_series(1,359)`;
    return f;
  });
  for(let round=0;round<3;round++) for(const role of ['postgres','member'] as const) {
    let start=0;
    await sql.begin(async t=>{
      if(role==='member') await become(t,'authenticated',f.member);
      await t`update public.budget_line_months set amount_minor=amount_minor+1 where line_id in (select id from public.budget_lines where plan_id=${f.plan})`;
      await t`update public.budget_item_payments set amount_minor=amount_minor+1 where item_id=${f.item}`;
      start=performance.now();
    });
    measures[role]!.push(performance.now()-start);
  }
  const payload={sides:f.cats.map(categoryId=>({categoryId,side:'wydatki'})),
    lines:f.cats.map(categoryId=>({kind:'category',categoryId,mode:'average',refund:null,
      months:Array.from({length:12},()=>({amountMinor:123,refundMinor:0}))})),
    drobneMembers:[],items:[],nextYearRefunds:[]};
  const start=performance.now();
  const id=await sql.begin(async t=>{
    await become(t,'authenticated',f.member);
    const [p]=await t`select public.budget_create_plan(${CUR+1}::smallint,${t.json(payload)}) as id`;
    return p!.id as string;
  });
  console.log(`I12 80-line budget_create_plan + COMMIT: ${(performance.now()-start).toFixed(1)} ms`);
  expect((await sql`select count(*)::int as n from public.budget_line_months m join public.budget_lines l on l.id=m.line_id where l.plan_id=${id}`)[0]!.n).toBe(960);
  console.log(`I12 COMMIT 1320 queued checks, ms (3 runs): member=${measures.member!.map(n=>n.toFixed(1)).join(',')} postgres=${measures.postgres!.map(n=>n.toFixed(1)).join(',')}`);
},30000);
