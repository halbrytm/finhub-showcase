/** Round 4: the brief requires readable committed member end states, not just safe scalar rows.
 * Invented fixtures only. SQL probes always roll back; HTTP fixtures restore snapshotPublic. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres, { type Sql, type TransactionSql } from 'postgres';
import { API_URL, DB_URL, attempt, become, createUser, provision, inRolledBackTransaction } from '../rls/support.ts';
import { snapshotPublic, realUser, dropUsers, localKeys, type RealUser } from '../support/real-household.ts';
import { fixture, planView, CUR } from './support.ts';
import { budgetMonthView } from '../../supabase/functions/_shared/budget/month.ts';
import { prefillPlan } from '../../supabase/functions/_shared/budget/prefill.ts';
import type { Plan, PreviousPlanItem, PreviousPlanLine } from '../../supabase/functions/_shared/budget/types.ts';

let sql: Sql;
beforeAll(() => {
  const url = process.env.FINHUB_B4B2_R2_DB_URL ?? DB_URL;
  if (url !== DB_URL && url !== 'postgresql://postgres:postgres@127.0.0.1:54322/budget_b4b2_r2_mutation') throw new Error('Local test database only');
  sql = postgres(url, { prepare:false, max:4, onnotice:()=>{} });
});
afterAll(async()=>{await sql.end();});
const run = (body:(t:TransactionSql)=>Promise<unknown>) => inRolledBackTransaction(sql, body);
const flush = (t:TransactionSql) => t`set constraints all immediate`;
async function setup(t:TransactionSql) {
  const f = await fixture(t as unknown as Sql);
  const member = await createUser(t,'invented-r4'); await provision(t,member);
  const [d] = await t`insert into public.budget_lines(plan_id,kind) values (${f.plan},'drobne') returning id`;
  await t`insert into public.budget_line_months(line_id,month) select ${d!.id},m from generate_series(1,12) g(m)`;
  await t`delete from public.budget_lines where id=${f.lines[1]![2]!}`;
  await t`insert into public.budget_drobne_members values (${f.plan},${f.spare})`;
  const [i] = await t`insert into public.budget_items(plan_id,name,kind,category_id) values (${f.plan},'Invented matrix item','wydatek',${f.c}) returning id`;
  const payments = await t`insert into public.budget_item_payments(item_id,month,amount_minor) values (${i!.id},1,123),(${i!.id},2,456) returning id`;
  const [r] = await t`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${i!.id},3,12) returning id`;
  return {...f,member,d:d!.id as string,item:i!.id as string,payment:payments[0]!.id as string,refund:r!.id as string};
}
type F = Awaited<ReturnType<typeof setup>>;
async function fullPlan(t:Sql|TransactionSql, id:string) {
  const plan = await planView(t,id);
  const items = await t`select * from public.budget_items where plan_id=${id} order by id`;
  const loadedItems = await Promise.all(items.map(async i => {
    const payments = await t`select month,amount_minor from public.budget_item_payments where item_id=${i.id} order by id`;
    const refunds = await t`select month,amount_minor from public.budget_item_refunds where item_id=${i.id} order by id`;
    return {id:i.id,name:i.name,kind:i.kind,categoryId:i.category_id,suggestion:i.suggestion,
      payments:payments.map(p=>({month:p.month,amountMinor:Number(p.amount_minor)})),
      refunds:refunds.map(p=>({month:p.month,amountMinor:Number(p.amount_minor)}))} as PreviousPlanItem;
  }));
  return {...plan,items:loadedItems};
}
function readable(plan:Plan & {lines:PreviousPlanLine[];items:readonly PreviousPlanItem[]}, today=`${plan.year}-02-01`) {
  const rows = plan.categories.flatMap(c=>Array.from({length:12},(_,m)=>({
    id:`invented-${c.id}-${m}`,categoryId:c.id,accountId:'invented-account',amountMinor:123,
    direction:'DBIT' as const,currency:'PLN',resolvedDate:`${plan.year}-${String(m+1).padStart(2,'0')}-15`,
    merchantDisplay:'Invented merchant',descriptionRaw:null,categoryIsOwnTransfer:false,excludedFromTotals:false,
  })));
  for(let month=1;month<=12;month++) expect(()=>budgetMonthView({plan,month,rows,pins:[],flags:[]})).not.toThrow();
  expect(()=>prefillPlan({year:plan.year+1,today,categories:plan.categories.map(c=>({id:c.id,side:plan.sides.get(c.id)!})),
    previousYear:{rows,pins:[],flags:[],sides:plan.sides},
    previousPlan:{year:plan.year,lines:plan.lines,drobneMembers:plan.drobneMembers,items:plan.items},
  })).not.toThrow();
}
async function createCompletePlan(t:TransactionSql) {
  const [p]=await t`insert into public.budget_plans(year) values (${CUR+2}) returning id`;
  await t`insert into public.budget_category_sides(plan_id,category_id,side) select ${p!.id},id,'poza_planem' from public.categories`;
  return p!.id as string;
}
const tables=['budget_plans','budget_category_sides','budget_lines','budget_line_months','budget_drobne_members','budget_items','budget_item_payments','budget_item_refunds'] as const;
type Table=typeof tables[number];
type Verb='INSERT'|'UPDATE'|'DELETE';
// Deliberately independently chosen legal replacements and prohibited boundary writes.
async function cell(t:TransactionSql,f:F,table:Table,verb:Verb) {
  if(table==='budget_plans') {
    if(verb==='INSERT') return createCompletePlan(t);
    if(verb==='UPDATE') {await t`update public.budget_plans set year=${CUR+5} where id=${f.plan}`;return;}
    await t`delete from public.budget_plans where id=${f.plan}`;return;
  }
  if(table==='budget_category_sides') {
    if(verb==='UPDATE') {await t`update public.budget_category_sides set side='przychody' where plan_id=${f.plan} and category_id=${f.c}`;return;}
    // Replacing an outside side and its line legally, retaining category and plan keys.
    await t`update public.budget_category_sides set side='poza_planem' where plan_id=${f.plan} and category_id=${f.c}`;
    await t`delete from public.budget_lines where id=${f.line}`;
    await t`delete from public.budget_category_sides where plan_id=${f.plan} and category_id=${f.c}`;
    await t`insert into public.budget_category_sides values (${f.plan},${f.c},'poza_planem')`;return;
  }
  if(table==='budget_lines') {
    if(verb==='UPDATE') {await t`update public.budget_lines set mode='last_year' where id=${f.line}`;return;}
    await t`delete from public.budget_lines where id=${f.line}`;
    const [l]=await t`insert into public.budget_lines(plan_id,kind,category_id) values (${f.plan},'category',${f.c}) returning id`;
    await t`insert into public.budget_line_months(line_id,month) select ${l!.id},m from generate_series(1,12) g(m)`;return;
  }
  if(table==='budget_line_months') {
    if(verb==='INSERT') {await t`insert into public.budget_line_months(line_id,month) values (${f.line},13)`;return;}
    if(verb==='UPDATE') {await t`update public.budget_line_months set amount_minor=-999999999999999 where line_id=${f.line} and month=1`;return;}
    await t`delete from public.budget_line_months where line_id=${f.line} and month=1`;return;
  }
  if(table==='budget_drobne_members') {
    if(verb==='UPDATE') {await t`update public.budget_drobne_members set category_id=${f.other} where plan_id=${f.plan} and category_id=${f.spare}`;return;}
    if(verb==='INSERT') {await t`delete from public.budget_lines where id=${f.line}`;await t`insert into public.budget_drobne_members values (${f.plan},${f.c})`;return;}
    await t`delete from public.budget_drobne_members where plan_id=${f.plan} and category_id=${f.spare}`;
    const [l]=await t`insert into public.budget_lines(plan_id,kind,category_id) values (${f.plan},'category',${f.spare}) returning id`;
    await t`insert into public.budget_line_months(line_id,month) select ${l!.id},m from generate_series(1,12) g(m)`;return;
  }
  if(table==='budget_items') {
    if(verb==='INSERT') {
      const [i]=await t`insert into public.budget_items(plan_id,name,kind,category_id) values (${f.plan},'Invented new item','wydatek',${f.c}) returning id`;
      await t`insert into public.budget_item_payments(item_id,month,amount_minor) values (${i!.id},12,123)`;return;
    }
    if(verb==='UPDATE') {await t`update public.budget_items set kind='wplyw' where id=${f.item}`;return;}
    await t`delete from public.budget_items where id=${f.item}`;return;
  }
  if(table==='budget_item_payments') {
    if(verb==='INSERT') {await t`insert into public.budget_item_payments(item_id,month,amount_minor) values (${f.item},12,999999999999999)`;return;}
    if(verb==='UPDATE') {await t`update public.budget_item_payments set amount_minor=0 where id=${f.payment}`;return;}
    await t`delete from public.budget_item_payments where item_id=${f.item}`;return;
  }
  if(verb==='INSERT') {await t`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${f.item},12,999999999999999)`;return;}
  if(verb==='UPDATE') {await t`update public.budget_item_refunds set month=13 where id=${f.refund}`;return;}
  await t`delete from public.budget_item_refunds where id=${f.refund}`;
}
function expected(table:Table,verb:Verb) {
  if(table==='budget_plans' && verb!=='INSERT' || table==='budget_line_months' && verb==='DELETE' || table==='budget_drobne_members' && verb==='UPDATE') return '42501';
  if(table==='budget_line_months' && verb==='INSERT' || table==='budget_item_payments' && verb==='UPDATE' || table==='budget_item_refunds' && verb==='UPDATE') return '23514';
  if(table==='budget_items' && verb==='UPDATE') return 'BU008';
  if(table==='budget_item_payments' && verb==='DELETE') return 'BU009';
  return null;
}
describe('round 4 SQL member write matrix: each cell, legal replacements and scalar boundaries',()=>{
  for(const table of tables) for(const verb of ['INSERT','UPDATE','DELETE'] as const) it(`${table} ${verb}`,()=>run(async t=>{
    const f=await setup(t); readable(await fullPlan(t,f.plan)); await become(t,'authenticated',f.member);
    const result=await attempt(t,async sp=>{const id=await cell(sp,f,table,verb);await flush(sp);if(id) readable(await fullPlan(sp,id));return [];});
    const code=expected(table,verb);
    expect(result,`${table} ${verb}`).toMatchObject(code?{refused:true,code}:{refused:false});
    readable(await fullPlan(t,f.plan));
  }));
});

describe('round 4 newly enforced end-state obligations',()=>{
  it('postgres can stage a bare plan and a line without months for B6 and repairs',()=>run(async t=>{
    const f=await setup(t);
    await t`insert into public.budget_plans(year) values (${CUR+2})`;
    await t`delete from public.budget_lines where id=${f.line}`;
    await t`insert into public.budget_lines(plan_id,kind,category_id) values (${f.plan},'category',${f.c})`;
    await flush(t);
    expect((await t`select current_user as role`)[0]!.role).toBe('postgres');
  }));
  it('bare plan INSERT cannot commit with categories present',()=>run(async t=>{
    const f=await setup(t);await become(t,'authenticated',f.member);
    expect(await attempt(t,async sp=>{const rows=await sp`insert into public.budget_plans(year) values (${CUR+2}) returning id`;await flush(sp);return rows;})).toMatchObject({refused:true,code:'BU062'});
  }));
  for(const count of [0,1,11]) it(`replacement line with ${count} months is refused`,()=>run(async t=>{
    const f=await setup(t);await become(t,'authenticated',f.member);
    expect(await attempt(t,async sp=>{
      await sp`delete from public.budget_lines where id=${f.line}`;
      const rows=await sp`insert into public.budget_lines(plan_id,kind,category_id) values (${f.plan},'category',${f.c}) returning id`;
      await sp`insert into public.budget_line_months(line_id,month) select ${rows[0]!.id},m from generate_series(1,${count}) g(m)`;
      await flush(sp);return rows;
    })).toMatchObject({refused:true,code:'BU062'});
  }));
  it('side DELETE without replacement is refused even outside and retired',()=>run(async t=>{
    const f=await setup(t);await t`update public.categories set active=false where id=${f.c}`;
    await become(t,'authenticated',f.member);
    expect(await attempt(t,async sp=>{
      await sp`update public.budget_category_sides set side='poza_planem' where plan_id=${f.plan} and category_id=${f.c}`;
      await sp`delete from public.budget_lines where id=${f.line}`;
      const rows=await sp`delete from public.budget_category_sides where plan_id=${f.plan} and category_id=${f.c} returning *`;await flush(sp);return rows;
    })).toMatchObject({refused:true,code:'BU062'});
  }));
  it('transient incomplete plan and line removed by postgres still flush legally',()=>run(async t=>{
    const f=await setup(t);await become(t,'authenticated',f.member);
    const [p]=await t`insert into public.budget_plans(year) values (${CUR+2}) returning id`;
    await t`reset role`;await t`delete from public.budget_plans where id=${p!.id}`;await flush(t);
    readable(await fullPlan(t,f.plan));
  }));
});

describe('round 4 missing invariant: aggregate arithmetic must remain readable',()=>{
  for(const table of ['budget_line_months','budget_item_payments','budget_item_refunds'] as const) it(`${table}: individually legal amounts cannot commit an unreadable sum`,()=>run(async t=>{
    const f=await setup(t);await become(t,'authenticated',f.member);
    const result=await attempt(t,async sp=>{
      if(table==='budget_line_months') {
        // Ten independently legal expense lines; all have their twelve months.
        for(let n=0;n<10;n++) {
          await sp`select public.add_category(${`Invented sum ${n} ${crypto.randomUUID().slice(0,8)}`},'neutral')`;
        }
        await sp`update public.budget_line_months set amount_minor=999999999999999 where month=1 and line_id in (select id from public.budget_lines where plan_id=${f.plan} and kind='category')`;
      } else if(table==='budget_item_payments') {
        await sp`insert into public.budget_item_payments(item_id,month,amount_minor) select ${f.item},1,999999999999999 from generate_series(1,10)`;
      } else {
        await sp`insert into public.budget_item_refunds(item_id,month,amount_minor) select ${f.item},1,999999999999999 from generate_series(1,10)`;
      }
      await flush(sp);return [];
    });
    // Either reject the final state or read it successfully; no mandated implementation fix.
    if(!result.refused) readable(await fullPlan(t,f.plan));
    else expect(['23514','BU062']).toContain(result.code);
  }));
});

// HTTP is never redirected to SQL. Each request here is an actual standalone PostgREST tx.
describe('round 4 PostgREST member write matrix',()=>{
  let restore:(()=>Promise<void>)|undefined, user:RealUser, f:F;
  beforeAll(async()=>{
    if(process.env.FINHUB_B4B2_R2_DB_URL) return;
    restore=await snapshotPublic(sql);user=await realUser(sql,{member:true,totp:true});
    f=await sql.begin(t=>setup(t));
  },60_000);
  afterAll(async()=>{
    if(!restore)return;
    try{await restore();}finally{await dropUsers(sql,[user.id,f.member]);}
  });
  for(const table of tables) for(const verb of ['INSERT','UPDATE','DELETE'] as const) it(`${table} ${verb}`,async()=>{
    // The mutation harness selects SQL tests only; its clone has no GoTrue/PostgREST route.
    expect(f).toBeDefined();
    let key='', body:object|undefined;
    if(table==='budget_plans') {key=`id=eq.${f.plan}`;body=verb==='INSERT'?{year:CUR+2}:{year:CUR+5};}
    if(table==='budget_category_sides') {key=`plan_id=eq.${f.plan}&category_id=eq.${f.spare}`;body=verb==='INSERT'?{plan_id:f.plan,category_id:f.c,side:'wydatki'}:{side:'przychody'};}
    if(table==='budget_lines') {key=`id=eq.${f.line}`;body=verb==='INSERT'?{plan_id:f.plan,kind:'drobne'}:{plan_id:f.next};}
    if(table==='budget_line_months') {key=`line_id=eq.${f.line}&month=eq.1`;body=verb==='INSERT'?{line_id:f.line,month:13}:{amount_minor:1000000000000000};}
    if(table==='budget_drobne_members') {key=`plan_id=eq.${f.plan}&category_id=eq.${f.spare}`;body=verb==='INSERT'?{plan_id:f.plan,category_id:f.c}:{category_id:f.other};}
    if(table==='budget_items') {key=`id=eq.${f.item}`;body=verb==='INSERT'?{plan_id:f.plan,name:'Invented unpaid',kind:'wydatek',category_id:f.c}:{kind:'wplyw'};}
    if(table==='budget_item_payments') {key=verb==='DELETE'?`item_id=eq.${f.item}`:`id=eq.${f.payment}`;body=verb==='INSERT'?{item_id:f.item,month:13,amount_minor:123}:{amount_minor:0};}
    if(table==='budget_item_refunds') {key=`id=eq.${f.refund}`;body=verb==='INSERT'?{item_id:f.item,month:13,amount_minor:123}:{amount_minor:0};}
    // Item/refund DELETE are legal controls, so run them on separate throwaway targets.
    if(verb==='DELETE' && (table==='budget_items'||table==='budget_item_refunds')) {
      const [i]=await sql.begin(async t=>{
        const rows=await t`insert into public.budget_items(plan_id,name,kind,category_id) values (${f.plan},'Invented delete control','wydatek',${f.c}) returning id`;
        await t`insert into public.budget_item_payments(item_id,month,amount_minor) values (${rows[0]!.id},1,123)`;return rows;
      });
      if(table==='budget_items')key=`id=eq.${i!.id}`;
      else {const [r]=await sql`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${i!.id},1,12) returning id`;key=`id=eq.${r!.id}`;}
    }
    const response=await fetch(`${API_URL}/rest/v1/${table}?${verb==='INSERT'?'':key}`,{
      method:verb==='INSERT'?'POST':verb==='UPDATE'?'PATCH':'DELETE',
      headers:{apikey:localKeys().publishable,Authorization:`Bearer ${user.aal2}`,'Content-Type':'application/json',Prefer:'return=representation'},
      ...(verb==='DELETE'?{}:{body:JSON.stringify(body)}),
    });
    const result=await response.json();
    if(verb==='DELETE'&&(table==='budget_items'||table==='budget_item_refunds')) {expect(response.status,JSON.stringify(result)).toBe(200);expect(result).toHaveLength(1);}
    else {
      expect(response.ok,JSON.stringify(result)).toBe(false);
      const codes:Partial<Record<Table,Record<Verb,string[]>>>= {
        budget_plans:{INSERT:['BU062'],UPDATE:['42501'],DELETE:['42501']},
        budget_category_sides:{INSERT:['23505'],UPDATE:['BU055'],DELETE:['23503']},
        budget_lines:{INSERT:['23505'],UPDATE:['42501'],DELETE:['BU062']},
        budget_line_months:{INSERT:['23514'],UPDATE:['23514'],DELETE:['42501']},
        budget_drobne_members:{INSERT:['BU004'],UPDATE:['42501'],DELETE:['BU062']},
        budget_items:{INSERT:['BU009'],UPDATE:['BU008'],DELETE:[]},
        budget_item_payments:{INSERT:['23514'],UPDATE:['23514'],DELETE:['BU009']},
        budget_item_refunds:{INSERT:['23514'],UPDATE:['23514'],DELETE:[]},
      };
      expect(codes[table]![verb],JSON.stringify(result)).toContain(result.code);
    }
    readable(await fullPlan(sql,f.plan));
  });
});

// Real COMMIT controls are separate from rollback probes and restore the entire public snapshot.
describe('round 4 real COMMIT and timing controls',()=>{
  let restore:(()=>Promise<void>)|undefined, user:RealUser, f:F;
  beforeAll(async()=>{
    if(process.env.FINHUB_B4B2_R2_DB_URL)return;
    restore=await snapshotPublic(sql);user=await realUser(sql,{member:true,totp:true});f=await sql.begin(t=>setup(t));
  },60_000);
  afterAll(async()=>{if(!restore)return;try{await restore();}finally{await dropUsers(sql,[user.id,f.member]);}});
  it('member COMMIT accepts combined side, line, membership, item and payment replacements',async()=>{
    await sql.begin(async t=>{
      await become(t,'authenticated',user.id);
      expect((await t`select current_user as role`)[0]!.role).toBe('authenticated');
      await cell(t,f,'budget_category_sides','DELETE');
      // Reinsert the category's complete line after its side replacement.
      await cell(t,f,'budget_lines','DELETE');
      await cell(t,f,'budget_drobne_members','DELETE');
      await t`delete from public.budget_item_payments where item_id=${f.item}`;
      await t`insert into public.budget_item_payments(item_id,month,amount_minor) values (${f.item},12,123)`;
      await createCompletePlan(t);
      // No explicit flush: postgres.js now sends the real COMMIT.
    });
    readable(await fullPlan(sql,f.plan));
    const [p]=await sql`select id from public.budget_plans where year=${CUR+2}`;
    readable(await fullPlan(sql,p!.id));
    await sql`delete from public.budget_plans where id=${p!.id}`;
  });
  for(const table of ['budget_item_payments','budget_item_refunds'] as const) for(const verb of ['INSERT','UPDATE'] as const)
    it(`PostgREST ${table} ${verb} must not commit an unreadable aggregate`,async()=>{
      const [i]=await sql.begin(async t=>{
        const rows=await t`insert into public.budget_items(plan_id,name,kind,category_id) values (${f.plan},'Invented aggregate HTTP','wydatek',${f.c}) returning id`;
        await t`insert into public.budget_item_payments(item_id,month,amount_minor) values (${rows[0]!.id},1,1)`;
        if(verb==='UPDATE') await t.unsafe(`insert into public.${table}(item_id,month,amount_minor) select $1,1,1 from generate_series(1,10)`,[rows[0]!.id]);
        return rows;
      });
      try {
        const response=await fetch(`${API_URL}/rest/v1/${table}${verb==='UPDATE'?`?item_id=eq.${i!.id}`:''}`,{
          method:verb==='INSERT'?'POST':'PATCH',
          headers:{apikey:localKeys().publishable,Authorization:`Bearer ${user.aal2}`,'Content-Type':'application/json'},
          body:JSON.stringify(verb==='INSERT'?Array.from({length:10},()=>({item_id:i!.id,month:1,amount_minor:999999999999999})):{amount_minor:999999999999999}),
        });
        if(response.ok) readable(await fullPlan(sql,f.plan));
        else expect(['23514','BU062']).toContain((await response.json()).code);
      } finally {await sql`delete from public.budget_items where id=${i!.id}`;}
    });
  it('nothing-to-average is timing after a legal year-to-year side change; edit returns a typed failure',async()=>{
    // Previous year: outside and no line is legal. This year: counted with a complete line is legal.
    await sql.begin(async t=>{
      await become(t,'authenticated',user.id);
      await t`select public.budget_set_side(${f.plan},${f.c},'poza_planem')`;
      await t`delete from public.budget_lines where plan_id=${f.plan} and category_id=${f.c}`;
    });
    const plan=await fullPlan(sql,f.plan);
    const nextPlan=await fullPlan(sql,f.next);
    const context={year:CUR+1,categories:nextPlan.categories.map(c=>({id:c.id,side:nextPlan.sides.get(c.id)!})),
      previousYear:{rows:[],pins:[],flags:[],sides:plan.sides},
      previousPlan:{year:plan.year,lines:plan.lines,drobneMembers:plan.drobneMembers,items:plan.items}};
    expect(()=>prefillPlan({...context,today:`${CUR}-01-15`})).toThrow('nothing to average');
    expect(()=>prefillPlan({...context,today:`${CUR}-02-01`})).not.toThrow();
    const {performSwitchLineMode}=await import('../../src/lib/budget/edit.ts');
    expect(await performSwitchLineMode(user.client,{lineId:f.nextLine,mode:'last_year',confirmedOverwrites:0},new Date(`${CUR}-01-15T12:00:00Z`))).toEqual({ok:false,reason:'save-failed'});
    expect((await sql`select mode from public.budget_lines where id=${f.nextLine}`)[0]!.mode).toBe('average');
    readable(plan);
  });
});
