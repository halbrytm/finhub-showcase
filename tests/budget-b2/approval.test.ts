import { beforeAll, afterAll, beforeEach, afterEach, describe, it, expect } from 'vitest';
import type { Sql } from 'postgres';
import { become, becomeOwner, attempt, inRolledBackTransaction } from '../rls/support.ts';
import { snapshotPublic, dropUsers, seedBank, bankRow } from '../support/real-household.ts';
import { budgetMonthView } from '../../supabase/functions/_shared/budget/month.ts';
import { connection, seed, approve, readPlan, baseline, type Fixture } from './support.ts';

let sql: Sql, f: Fixture, restore: () => Promise<void>;
beforeAll(() => { sql = connection(); });
beforeEach(async () => { restore = await snapshotPublic(sql); f = await sql.begin(tx => seed(tx)); });
afterEach(async () => { await restore(); if (f) await dropUsers(sql, [f.member, f.second, f.outsider]); });
afterAll(async () => { await sql.end(); });

describe('#124 approval acceptance', () => {
  it('AC3: either member approves a draft; server stamps, count and no stored request', async () => {
    await sql.begin(async tx => {
      const [start] = await tx`select now() as time`;
      expect((await approve(tx, f, 2, f.second))[0]!.discarded).toBe(2);
      const [p] = await tx`select status,approved_at,approved_by from public.budget_plans where id=${f.plan}`;
      expect(p!.status).toBe('approved'); expect(p!.approved_by).toBe(f.second);
      expect(p!.approved_at).toEqual(start!.time);
      await becomeOwner(tx);
      expect(await tx`select * from public.budget_approve_requests`).toHaveLength(0);
    });
  });

  it('AC4: 12-month side invariant and every source identity, including retired/refunded/Drobne/duplicate months', async () => {
    const plan = await readPlan(sql, f);
    await sql.begin(tx => approve(tx, f));
    const rows = await baseline(sql, f);
    // Six counted lines (including zero and negative), two refund lines, six payments, one refund.
    expect(rows).toHaveLength(103);
    expect(rows.filter(r=>r.category_id===f.cats[2] || r.category_id===f.cats[4])).toHaveLength(0);
    expect(rows.filter(r=>r.category_id===f.cats[1] && r.source==='line_refund')).toHaveLength(12);
    expect(rows.filter(r=>r.category_id===f.cats[1] && r.source==='line_refund').every(r=>r.side==='przychody')).toBe(true);
    expect(rows.filter(r=>r.line_kind==='drobne').every(r=>r.side==='wydatki')).toBe(true);
    expect(rows.filter(r=>r.item_id===f.items[0] && r.source==='item_payment' && r.month===1)).toHaveLength(2);
    for (const r of rows.filter(r=>r.item_id)) {
      const income = r.item_id===f.items[1];
      expect(r.item_name).toBe(income?'Invented item 1':'Invented item 0');
      expect(r.item_kind).toBe(income?'wplyw':'wydatek');
      expect(r.side).toBe(income?'przychody':'wydatki');
      expect(r.category_id).toBe(f.cats[0]);
    }
    // Check individual stored rows too: a total alone would miss a swap between two lines.
    for (const i of [0,1,3,6,7,-1]) for(let month=1;month<=12;month++) {
      const cid=i===-1?null:f.cats[i]!;
      const row=rows.filter(r=>r.source==='line' && r.category_id===cid && r.month===month);
      expect(row).toHaveLength(1);
      const amount=i===-1?month*71:i===6?0:i===7?-month*17:month*(i+1)*1000;
      expect(Number(row[0]!.amount_minor)).toBe(amount);
    }
    for(const i of [0,1])for(let month=1;month<=12;month++) {
      const row=rows.filter(r=>r.source==='line_refund' && r.category_id===f.cats[i] && r.month===month);
      expect(row).toHaveLength(1);expect(Number(row[0]!.amount_minor)).toBe(month*117);
    }
    for(const id of f.items.slice(0,2)) {
      expect(rows.filter(r=>r.source==='item_payment' && r.item_id===id).map(r=>[r.month,Number(r.amount_minor)]).sort())
        .toEqual([[1,101],[1,203],[12,907]].sort());
    }
    const comparison = [];
    for (let month=1; month<=12; month++) {
      const view = budgetMonthView({ plan,month,rows:[],pins:[],flags:[] });
      if (!('plannedExpensesMinor' in view.figures)) throw new Error('Expected PLN figures');
      const sum = (side: string) => rows.filter(r=>r.month===month && r.side===side).reduce((n,r)=>n+Number(r.amount_minor)*(r.source.endsWith('refund')?-1:1),0);
      expect(sum('wydatki'), `expenses month ${month}`).toBe(view.figures.plannedExpensesMinor);
      expect(sum('przychody'), `inflows month ${month}`).toBe(view.figures.plannedInflowsMinor);
      comparison.push([month,view.figures.plannedExpensesMinor,sum('wydatki'),view.figures.plannedInflowsMinor,sum('przychody')]);
    }
    console.log('month | view expenses | baseline expenses | view inflows | baseline inflows\n'+comparison.map(r=>r.join(' | ')).join('\n'));
  });

  it('AC4: baseline survives each edit/add/move/delete/re-side/retirement and copied identity rename', async () => {
    await sql.begin(tx=>approve(tx,f));
    const original = await baseline(sql,f);
    async function unchanged() { expect(await baseline(sql,f)).toEqual(original); }
    await sql.begin(async tx=>{
      await become(tx,'authenticated',f.second);
      await tx`update public.budget_line_months set amount_minor=99999,refund_minor=-33 where line_id=${f.lineIds[0]!} and month=1`;
    }); await unchanged();
    await sql.begin(async tx=>{ await become(tx,'authenticated',f.second); await tx`select public.add_category('Invented new B2','neutral')`; }); await unchanged();
    await sql`update public.budget_item_payments set month=8,amount_minor=313 where id=${f.payments[0]!}`; await unchanged();
    await sql`update public.budget_items set name='Invented renamed',kind='wplyw' where id=${f.items[1]!}`; await unchanged();
    await sql`delete from public.budget_items where id=${f.items[0]!}`; await unchanged();
    // BU056: re-side a non-refunded, non-Drobne line; the baseline claim is unchanged.
    await sql`update public.budget_category_sides set side='poza_planem' where plan_id=${f.plan} and category_id=${f.cats[7]!}`; await unchanged();
    await sql`update public.categories set active=false where id=${f.cats[0]!}`; await unchanged();
    // Drobne move is one transaction: remove a category line, then add its membership.
    await sql.begin(async tx=>{
      await tx`delete from public.budget_lines where id=${f.lineIds[6]!}`;
      await tx`insert into public.budget_drobne_members values (${f.plan},${f.cats[6]!})`;
      await tx`update public.budget_line_months set amount_minor=777 where line_id=${f.drobne}`;
    }); await unchanged();
  });

  for (const role of ['anon','authenticated','service_role','postgres'] as const) {
    it(`AC4: ${role} cannot update/delete/truncate baseline or delete populated approved plan`, async () => {
      await sql.begin(tx=>approve(tx,f));
      await inRolledBackTransaction(sql,async tx=>{
        if(role!=='postgres') await become(tx,role,role==='authenticated'?f.member:null);
        for (const op of [
          (sp: typeof tx)=>sp`update public.budget_baseline set amount_minor=0 where plan_id=${f.plan}`,
          (sp: typeof tx)=>sp`delete from public.budget_baseline where plan_id=${f.plan}`,
          (sp: typeof tx)=>sp`truncate public.budget_baseline`,
          (sp: typeof tx)=>sp`delete from public.budget_plans where id=${f.plan}`,
        ]) expect((await attempt(tx,op)).refused).toBe(true);
      });
    });
  }
  it('AC4: even an approved empty plan cannot be deleted', async () => {
    await sql.begin(async tx=>{
      const [p] = await tx`insert into public.budget_plans(year) values (2095) returning id`;
      await become(tx,'authenticated',f.member);
      await tx`select public.budget_approve(${p!.id},0)`;
      await becomeOwner(tx);
      expect((await attempt(tx,sp=>sp`delete from public.budget_plans where id=${p!.id}`)).refused).toBe(true);
    });
  });

  it('AC3/AC6: direct request works and duplicate multirow requests roll back the entire approval',async()=>{
    await sql.begin(async tx=>{
      await become(tx,'authenticated',f.member);
      expect((await attempt(tx,sp=>sp`insert into public.budget_approve_requests values (${f.plan},2),(${f.plan},0)`)).code).toBe('BU022');
      await becomeOwner(tx);
      expect(await baseline(tx,f)).toHaveLength(0);
      expect((await tx`select status from public.budget_plans where id=${f.plan}`)[0]!.status).toBe('draft');
      expect(await tx`select * from public.budget_items where plan_id=${f.plan}`).toHaveLength(4);
      await become(tx,'authenticated',f.second);
      await tx`insert into public.budget_approve_requests values (${f.plan},2)`;
      expect((await tx`select status,approved_by from public.budget_plans where id=${f.plan}`)[0]).toMatchObject({status:'approved',approved_by:f.second});
      await becomeOwner(tx);expect(await baseline(tx,f)).toHaveLength(103);
      expect(await tx`select * from public.budget_approve_requests`).toHaveLength(0);
    });
  });
  it('AC7: approval discards only the chosen plan suggestions',async()=>{
    const other=await sql.begin(async tx=>{
      const p=(await tx`insert into public.budget_plans(year) values (2095) returning id`)[0]!.id;
      const i=(await tx`insert into public.budget_items(plan_id,name,kind,category_id,suggestion) values (${p},'Invented other-year suggestion','wydatek',${f.cats[0]!},true) returning id`)[0]!.id;
      await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${i},1,555)`;
      return {p,i};
    });
    await sql.begin(tx=>approve(tx,f));
    expect(await sql`select * from public.budget_items where id=${other.i}`).toHaveLength(1);
    expect(await sql`select * from public.budget_item_payments where item_id=${other.i}`).toHaveLength(1);
    expect(await sql`select * from public.budget_baseline where plan_id=${other.p}`).toHaveLength(0);
  });
  it('AC4: stored money copies exact positive and negative 15-digit boundaries without floating point',async()=>{
    await sql`update public.budget_line_months set amount_minor=999999999999999,refund_minor=-999999999999999 where line_id=${f.lineIds[0]!} and month=1`;
    await sql.begin(tx=>approve(tx,f));
    const rows=(await baseline(sql,f)).filter(r=>r.category_id===f.cats[0] && r.month===1 && r.source.startsWith('line'));
    expect(rows.map(r=>r.amount_minor).sort()).toEqual(['-999999999999999','999999999999999']);
  });

  it('AC6: second approval refuses without changing snapshot or approval audit', async () => {
    await sql.begin(tx=>approve(tx,f)); const before = await baseline(sql,f);
    await sql.begin(async tx=>{
      await become(tx,'authenticated',f.second);
      expect((await attempt(tx,sp=>sp`select public.budget_approve(${f.plan},0)`)).code).toBe('BU022');
    });
    expect(await baseline(sql,f)).toEqual(before);
    expect(await sql`select * from public.activity_log where entity='budget_plan' and entity_id=${f.plan} and field='status'`).toHaveLength(1);
  });

  for (const count of [-1,0,1,3,null]) it(`AC7: wrong/null confirmed count ${count} rolls back everything`, async () => {
    const before = await sql`select * from public.activity_log order by id`;
    await sql.begin(async tx=>{
      await become(tx,'authenticated',f.member);
      expect((await attempt(tx,sp=>sp`select public.budget_approve(${f.plan},${count})`)).code).toBe('BU023');
      await becomeOwner(tx);
      expect(await tx`select * from public.budget_items where plan_id=${f.plan}`).toHaveLength(4);
      expect(await tx`select * from public.budget_item_payments where item_id in ${tx(f.items)}`).toHaveLength(12);
      expect(await tx`select * from public.budget_item_refunds where item_id in ${tx(f.items)}`).toHaveLength(3);
      expect(await baseline(tx,f)).toHaveLength(0);
      expect((await tx`select status from public.budget_plans where id=${f.plan}`)[0]!.status).toBe('draft');
    });
    expect(await sql`select * from public.activity_log order by id`).toEqual(before);
  });
  for (const keep of [true,false]) it(`AC7: changed suggestion count (${keep?'kept':'new suggestion'}) refuses stale confirmation`, async () => {
    await sql`update public.budget_items set suggestion=${!keep} where id=${keep?f.items[2]!:f.items[0]!}`;
    await sql.begin(async tx=>{
      await become(tx,'authenticated',f.member);
      expect((await attempt(tx,sp=>sp`select public.budget_approve(${f.plan},2)`)).code).toBe('BU023');
    });
    await sql.begin(tx=>approve(tx,f,keep?1:3));
    expect(await sql`select * from public.budget_items where plan_id=${f.plan} and suggestion`).toHaveLength(0);
  });

  it('AC42: approval and cascaded item/payment/refund/pin deletions record approving member and time', async () => {
    const bank=await seedBank(sql); const row=await bankRow(sql,bank,'Invented cascade',{date:'2094-01-01',categoryId:f.cats[0]!});
    // Supported owner carry path can leave a pin on a suggestion (member pin path cannot).
    const pin=await sql.begin(async tx=>{
      await tx`select set_config('finhub.pair_hold',${row},true)`;
      return (await tx`insert into public.budget_pins(transaction_id,item_id) values (${row},${f.items[2]!}) returning id`)[0]!.id as string;
    });
    const start=new Date(); await sql.begin(tx=>approve(tx,f,2,f.second));
    const logs=await sql`select * from public.activity_log where actor=${f.second} order by id`;
    const approval=logs.filter(l=>l.entity==='budget_plan' && l.entity_id===f.plan && l.action==='update');
    expect(approval.map(l=>l.field).sort()).toEqual(['approved_at','approved_by','status']);
    expect(approval.find(l=>l.field==='status')!.new_value).toBe('approved');
    expect(approval.find(l=>l.field==='approved_by')!.new_value).toBe(f.second);
    for (const [entity,id] of [['budget_item',f.items[2]],['budget_item',f.items[3]],
      ...f.payments.slice(6).map(id=>['budget_item_payment',id]), ...f.refunds.slice(1).map(id=>['budget_item_refund',id]), ['budget_pin',pin]]) {
      expect(logs.filter(l=>l.entity===entity && l.entity_id===id && l.action==='delete'),`${entity} delete`).toHaveLength(1);
    }
    expect(logs.every(l=>l.actor===f.second && new Date(l.at).getTime()>=start.getTime()-1000)).toBe(true);
    expect(await sql`select * from public.budget_pins where id=${pin}`).toHaveLength(0);
    expect(await sql`select * from public.budget_items where plan_id=${f.plan}`).toHaveLength(2);
  });

  for (const identity of ['member','second','aal1','outsider','anon','service_role','claimless'] as const) {
    it(`AC9 role matrix: ${identity} baseline read and both approval paths`, async () => {
      await sql.begin(tx=>approve(tx,f));
      const member = identity==='member'||identity==='second';
      await inRolledBackTransaction(sql,async tx=>{
        const [p]=await tx`insert into public.budget_plans(year) values (2095) returning id`;
        const role=identity==='anon'?'anon':identity==='service_role'?'service_role':'authenticated';
        const id=identity==='claimless'||identity==='anon'||identity==='service_role'?null:identity==='outsider'?f.outsider:identity==='second'?f.second:f.member;
        await become(tx,role,id,identity==='aal1'?'aal1':'aal2');
        const read=await attempt(tx,sp=>sp`select * from public.budget_baseline where plan_id=${f.plan}`);
        // /cto, round 2: `service_role` is the server's own key, not a user — B1 and B3a grant it select on every
        // budget table and B1's verifier accepted that; the verifier brief's „service_role refused” was /cto's error
        // (.ai/review/budget-b2.round2-cto.md). Every user without an aal2 membership still reads nothing.
        const reader = member || identity==='service_role';
        expect.soft(read.refused || read.rows.length===0,`${identity} must not read baseline unless aal2 member or the server key`).toBe(!reader);
        console.log('role-read',identity,read.code??`rows=${read.rows.length}`);
        for(const direct of [false,true]) {
          const result=await attempt(tx,sp=>direct?sp`insert into public.budget_approve_requests values (${p!.id},0)`:sp`select public.budget_approve(${p!.id},0)`);
          console.log('role-path',identity,direct?'request':'rpc',result.code??'allowed');
          // First member path approves, second path must reject duplicate, not auth.
          expect(result.code).toBe(member?(direct?'BU022':null):'42501');
        }
      });
    });
  }
  it('AC9: direct status bypass and baseline inserts refused; live policies and definer allow-list', async () => {
    await sql.begin(async tx=>{
      await become(tx,'authenticated',f.member);
      expect((await attempt(tx,sp=>sp`update public.budget_plans set status='approved',approved_at=now(),approved_by=${f.member} where id=${f.plan}`)).code).toBe('42501');
      expect((await attempt(tx,sp=>sp`insert into public.budget_baseline(plan_id,month,source,side,line_kind,category_id,amount_minor) values (${f.plan},1,'line','wydatki','category',${f.cats[0]!},100)`)).code).toBe('42501');
    });
    const policies=await sql`select tablename,policyname,qual,with_check from pg_policies where schemaname='public' and tablename in ('budget_baseline','budget_approve_requests') order by tablename,policyname`;
    expect(policies).toHaveLength(2);
    expect(policies.every(p=>String(p.qual??p.with_check).includes('is_household_member()'))).toBe(true);
    console.log('B2 pg_policies',JSON.stringify(policies));
    const funcs=await sql`select p.oid::regprocedure::text as signature,p.prosecdef,has_function_privilege('authenticated',p.oid,'EXECUTE') as a,has_function_privilege('anon',p.oid,'EXECUTE') as n from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace where ns.nspname='public'`;
    // CZĘŚCI §7 explicitly adds these definer writers. Keep a closed list, and require
    // membership+aal2 before any executable statement/lookup in each allowed writer.
    expect(funcs.filter(p=>p.prosecdef&&p.a).map(p=>p.signature).sort()).toEqual([
      'is_household_member()', 'save_czesci(uuid,jsonb)', 'save_part_comment(uuid,uuid,text,timestamp with time zone)',
    ]);
    for (const signature of ['public.save_czesci(uuid,jsonb)', 'public.save_part_comment(uuid,uuid,text,timestamptz)']) {
      const [writer] = await sql`select prosrc from pg_proc where oid=${signature}::regprocedure`;
      const executable = writer!.prosrc.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(executable.slice(executable.search(/\bbegin\b/i))).toMatch(/^begin\s+if\s+not\s+public\.is_household_member\(\)\s+then/i);
    }
    await sql.begin(async tx => {
      for (const [id, aal] of [[f.outsider, 'aal2'], [f.member, 'aal1']] as const) {
        await become(tx, 'authenticated', id, aal);
        expect((await attempt(tx, sp => sp`select public.save_czesci(${crypto.randomUUID()}, '{}'::jsonb)`)).code).toBe('42501');
        expect((await attempt(tx, sp => sp`select public.save_part_comment(${crypto.randomUUID()}, null, 'Refused')`)).code).toBe('42501');
      }
    });
    expect(funcs.filter(p=>p.n)).toHaveLength(0);
  });
  for (const id of [null,'00000000-0000-0000-0000-000000000001']) it(`invalid plan ${id} refused with no effects`,async()=>{
    await sql.begin(async tx=>{await become(tx,'authenticated',f.member);expect((await attempt(tx,sp=>sp`select public.budget_approve(${id},2)`)).code).toBe('BU021');});
    expect(await baseline(sql,f)).toHaveLength(0);
  });
});
