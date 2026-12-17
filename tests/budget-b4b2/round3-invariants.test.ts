/** Round 3: §4.4/4.7 and the brief's readable end-state contract. Invented data; all probes roll back. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres, { type Sql, type TransactionSql } from 'postgres';
import { DB_URL, createUser, provision, become, attempt, inRolledBackTransaction } from '../rls/support.ts';
import { fixture, planView, payload, lineState, itemInput, CUR, type Fixture } from './support.ts';
import { budgetMonthView } from '../../supabase/functions/_shared/budget/month.ts';
import { prefillPlan } from '../../supabase/functions/_shared/budget/prefill.ts';
import { warsawDate } from '../../supabase/functions/_shared/calendar.ts';

let sql: Sql;
beforeAll(() => {
  const url = process.env.FINHUB_B4B2_R2_DB_URL ?? DB_URL;
  if (url !== DB_URL && url !== 'postgresql://postgres:postgres@127.0.0.1:54322/budget_b4b2_r2_mutation') throw new Error('Local mutation database only');
  sql = postgres(url, { prepare: false, max: 2, onnotice: () => {} });
});
afterAll(async () => { await sql.end(); });
const run = (fn: (t: TransactionSql) => Promise<unknown>) => inRolledBackTransaction(sql, fn);
const flush = (t: TransactionSql) => t`set constraints budget_category_needs_placement immediate`;
async function setup(t: TransactionSql) {
  const f = await fixture(t as unknown as Sql), member = await createUser(t, 'invented-r3');
  await provision(t, member); return { ...f, member };
}
async function addDrobne(t: TransactionSql, f: Fixture, withMember = true) {
  const [d] = await t`insert into public.budget_lines(plan_id,kind) values (${f.plan},'drobne') returning id`;
  await t`insert into public.budget_line_months(line_id,month) select ${d!.id},m from generate_series(1,12) g(m)`;
  if (withMember) {
    await t`delete from public.budget_lines where id=${f.line}`;
    await t`insert into public.budget_drobne_members values (${f.plan},${f.c})`;
  }
  return d!.id as string;
}
function readable(plan: Awaited<ReturnType<typeof planView>>) {
  const rows = plan.categories.map(c => ({ id: `invented-${c.id}`, categoryId: c.id, accountId: 'invented-account',
    amountMinor: 123, direction: 'DBIT' as const, currency: 'PLN', resolvedDate: `${plan.year}-01-15`,
    merchantDisplay: 'Invented merchant', descriptionRaw: null, categoryIsOwnTransfer: false, excludedFromTotals: false }));
  for (let month = 1; month <= 12; month++)
    expect(() => budgetMonthView({ plan, month, rows, pins: [], flags: [] })).not.toThrow();
  expect(() => prefillPlan({ year: plan.year + 1, today: warsawDate(new Date()),
    categories: plan.categories.map(c => ({ id: c.id, side: plan.sides.get(c.id)! })),
    previousYear: { rows, pins: [], flags: [], sides: plan.sides },
    previousPlan: { year: plan.year, lines: plan.lines, drobneMembers: plan.drobneMembers, items: [] },
  })).not.toThrow();
}

describe('round 3 deferred events and legal replacements', () => {
  it('Drobne DELETE with remaining members is BU062 and rolls back months and logs', () => run(async t => {
    const f = await setup(t), d = await addDrobne(t, f);
    const before = await lineState(t, d), logs = await t`select * from public.activity_log order by id`;
    await become(t, 'authenticated', f.member);
    expect(await attempt(t, async sp => { const rows = await sp`delete from public.budget_lines where id=${d} returning id`; expect(rows).toHaveLength(1); await flush(sp); return rows; }))
      .toMatchObject({ refused: true, code: 'BU062' });
    expect(await lineState(t, d)).toEqual(before);
    expect(await t`select * from public.activity_log order by id`).toEqual(logs);
    readable(await planView(t, f.plan));
  }));
  for (const side of ['wydatki', 'przychody']) for (const replacement of [false, true])
    it(`${side} side INSERT ${replacement ? 'replacing outside' : 'new'} without placement is deferred BU062`, () => run(async t => {
      const f = await setup(t);
      await t`update public.budget_category_sides set side='poza_planem' where plan_id=${f.plan} and category_id=${f.c}`;
      await t`delete from public.budget_lines where id=${f.line}`;
      if (!replacement) await t`delete from public.budget_category_sides where plan_id=${f.plan} and category_id=${f.c}`;
      await become(t, 'authenticated', f.member);
      expect(await attempt(t, async sp => {
        if (replacement) await sp`delete from public.budget_category_sides where plan_id=${f.plan} and category_id=${f.c}`;
        const rows = await sp`insert into public.budget_category_sides values (${f.plan},${f.c},${side}) returning *`;
        expect(rows).toHaveLength(1); await flush(sp); return rows;
      })).toMatchObject({ refused: true, code: 'BU062' });
    }));
  for (const retired of [false, true]) it(`membership INSERT without Drobne line is BU062, retired=${retired}`, () => run(async t => {
    const f = await setup(t);
    if (retired) await t`update public.categories set active=false where id=${f.c}`;
    await become(t, 'authenticated', f.member);
    expect(await attempt(t, async sp => {
      await sp`delete from public.budget_lines where id=${f.line}`;
      const rows = await sp`insert into public.budget_drobne_members values (${f.plan},${f.c}) returning *`;
      expect(rows).toHaveLength(1); await flush(sp); return rows;
    })).toMatchObject({ refused: true, code: 'BU062' });
  }));
  for (const replacement of ['new Drobne', 'category lines', 'no members'])
    it(`Drobne DELETE with ${replacement} ends legal`, () => run(async t => {
      const f = await setup(t), d = await addDrobne(t, f, replacement !== 'no members');
      await become(t, 'authenticated', f.member);
      await t`delete from public.budget_lines where id=${d}`;
      if (replacement === 'new Drobne') await addDrobne(t, f, false);
      if (replacement === 'category lines') {
        await t`delete from public.budget_drobne_members where plan_id=${f.plan} and category_id=${f.c}`;
        const [l] = await t`insert into public.budget_lines(plan_id,kind,category_id) values (${f.plan},'category',${f.c}) returning id`;
        await t`insert into public.budget_line_months(line_id,month) select ${l!.id},m from generate_series(1,12) g(m)`;
      }
      await flush(t); readable(await planView(t, f.plan));
    }));
  it('membership INSERT then DELETE does not require a Drobne line when own line is restored', () => run(async t => {
    const f = await setup(t); await become(t, 'authenticated', f.member);
    await t`delete from public.budget_lines where id=${f.line}`;
    await t`insert into public.budget_drobne_members values (${f.plan},${f.c})`;
    await t`delete from public.budget_drobne_members where plan_id=${f.plan} and category_id=${f.c}`;
    const [l] = await t`insert into public.budget_lines(plan_id,kind,category_id) values (${f.plan},'category',${f.c}) returning id`;
    await t`insert into public.budget_line_months(line_id,month) select ${l!.id},m from generate_series(1,12) g(m)`;
    await flush(t); readable(await planView(t, f.plan));
  }));
  for (const side of ['wydatki', 'przychody']) it(`side INSERT ${side} followed by line in same transaction passes`, () => run(async t => {
    const f = await setup(t);
    await t`update public.budget_category_sides set side='poza_planem' where plan_id=${f.plan} and category_id=${f.c}`;
    await t`delete from public.budget_lines where id=${f.line}`;
    await t`delete from public.budget_category_sides where plan_id=${f.plan} and category_id=${f.c}`;
    await become(t, 'authenticated', f.member);
    await t`insert into public.budget_category_sides values (${f.plan},${f.c},${side})`;
    const [l] = await t`insert into public.budget_lines(plan_id,kind,category_id) values (${f.plan},'category',${f.c}) returning id`;
    await t`insert into public.budget_line_months(line_id,month) select ${l!.id},m from generate_series(1,12) g(m)`;
    await flush(t); readable(await planView(t, f.plan));
  }));
  it('all four edit RPCs including both Drobne directions survive deferred checking', () => run(async t => {
    const f = await setup(t), p = await payload(t, f); await become(t, 'authenticated', f.member);
    await t`select public.budget_save_line(${f.line},${t.json(p as never)})`; await flush(t);
    await t`set constraints budget_category_needs_placement deferred`;
    const amounts = p.line.months.map(m => m.amountMinor);
    const next = { lineId: f.nextLine, refund: null, refundEdited: Array(12).fill(false) };
    await t`select public.budget_move_drobne(${f.plan},${f.c},'in',${t.json({basis:{category:amounts,drobne:null,next},drobne:amounts,nextYear:null})})`;
    await flush(t); readable(await planView(t, f.plan));
    await t`set constraints budget_category_needs_placement deferred`;
    await t`select public.budget_move_drobne(${f.plan},${f.c},'out',${t.json({basis:{category:null,drobne:amounts,next},category:Array(12).fill(0),nextYear:null})})`;
    await flush(t); readable(await planView(t, f.plan));
    await t`select public.budget_set_side(${f.plan},${f.c},'poza_planem')`; await flush(t);
    await t`set constraints budget_category_needs_placement deferred`;
    await t`select public.budget_set_side(${f.plan},${f.c},'przychody')`; await flush(t);
    await t`select public.budget_save_item(${t.json({...itemInput(f),id:null})})`; await flush(t);
    readable(await planView(t, f.plan));
  }));
  for (const hasDrobne of [false, true]) it(`budget_create_plan ends readable with Drobne=${hasDrobne}`, () => run(async t => {
    const f = await setup(t);
    // Legal preparation: no plan remains; categories exist before the member creates it.
    await t`delete from public.budget_plans where id in (${f.prev},${f.plan},${f.next})`;
    await become(t, 'authenticated', f.member);
    const ms = Array.from({length:12}, () => ({amountMinor:0,refundMinor:0,edited:false,refundEdited:false}));
    const lines = hasDrobne ? [{kind:'drobne',categoryId:null,mode:'average',refund:null,months:ms}] : [];
    const [r] = await t`select public.budget_create_plan(${CUR}::smallint,${t.json({sides:f.cats.map(categoryId=>({categoryId,side:'wydatki'})),lines,drobneMembers:hasDrobne?[f.c]:[],items:[],nextYearRefunds:[]})}) as id`;
    await flush(t); readable(await planView(t, r!.id));
  }));
});

describe('round 3 wider member end-state attacks', () => {
  it('deleting an outside side must not make a categorized piece unreadable', () => run(async t => {
    const f = await setup(t); await become(t, 'authenticated', f.member);
    await t`select public.budget_set_side(${f.plan},${f.c},'poza_planem')`;
    const result = await attempt(t, async sp => {
      await sp`delete from public.budget_lines where id=${f.line}`;
      const rows = await sp`delete from public.budget_category_sides where plan_id=${f.plan} and category_id=${f.c} returning *`;
      expect(rows).toHaveLength(1); await flush(sp); return rows;
    });
    if (!result.refused) readable(await planView(t, f.plan));
  }));
  it('replacing a category line without its twelve months must not commit an unreadable plan', () => run(async t => {
    const f = await setup(t); await become(t, 'authenticated', f.member);
    const result = await attempt(t, async sp => {
      await sp`delete from public.budget_lines where id=${f.line}`;
      const rows = await sp`insert into public.budget_lines(plan_id,kind,category_id) values (${f.plan},'category',${f.c}) returning id`;
      expect(rows).toHaveLength(1); await flush(sp); return rows;
    });
    if (!result.refused) readable(await planView(t, f.plan));
  }));
});
