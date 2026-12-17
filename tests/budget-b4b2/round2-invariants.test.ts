/** Round 2: expectations from §4.4 and the direct-write brief, not trigger bodies.
 * All fixtures are invented; every probe, including DDL role-context probes, rolls back. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres, { type Sql, type TransactionSql } from 'postgres';
import { DB_URL, createUser, provision, become, becomeOwner, attempt, inRolledBackTransaction } from '../rls/support.ts';
import { fixture, planView, lineState, type Fixture } from './support.ts';
import { budgetMonthView } from '../../supabase/functions/_shared/budget/month.ts';

let sql: Sql;
beforeAll(async () => {
  const url = process.env.FINHUB_B4B2_R2_DB_URL ?? DB_URL;
  if (url !== DB_URL && url !== 'postgresql://postgres:postgres@127.0.0.1:54322/budget_b4b2_r2_mutation') throw new Error('Local mutation database only');
  sql = postgres(url, { prepare: false, max: 2, onnotice: () => {} });
});
afterAll(async () => { await sql.end(); });
const run = (fn: (t: TransactionSql) => Promise<unknown>) => inRolledBackTransaction(sql, fn);
async function setup(t: TransactionSql) {
  const f = await fixture(t as unknown as Sql);
  const member = await createUser(t, 'invented-r2'); await provision(t, member);
  return { ...f, member };
}
async function drobne(t: TransactionSql, f: Fixture) {
  const [d] = await t`insert into public.budget_lines(plan_id,kind) values (${f.plan},'drobne') returning id`;
  await t`insert into public.budget_line_months(line_id,month,amount_minor) select ${d!.id},m,789 from generate_series(1,12) g(m)`;
  await t`delete from public.budget_lines where id=${f.line}`;
  await t`insert into public.budget_drobne_members values (${f.plan},${f.c})`;
  return d!.id as string;
}
const flush = (t: TransactionSql) => t`set constraints budget_category_needs_placement immediate`;

describe('round 2 direct-write invariants', () => {
  for (const side of ['przychody', 'poza_planem']) {
    for (const kind of ['refunded', 'drobne']) it(`INSERT ${kind} on ${side}: exact BEFORE refusal, not a later orphan check`, () => run(async t => {
      const f = await setup(t);
      await t`delete from public.budget_lines where id=${f.line}`;
      await t`update public.budget_category_sides set side=${side} where plan_id=${f.plan} and category_id=${f.c}`;
      await become(t, 'authenticated', f.member);
      const result = await attempt(t, sp => kind === 'refunded'
        ? sp`insert into public.budget_lines(plan_id,kind,category_id,refunded,refund_percent,refund_delay) values (${f.plan},'category',${f.c},true,0,0)`
        : sp`insert into public.budget_drobne_members values (${f.plan},${f.c})`);
      expect(result).toMatchObject({ refused: true, code: kind === 'refunded' ? 'BU057' : 'BU055' });
    }));
  }
  for (const side of ['wydatki', 'przychody']) it(`DELETE only category line on ${side}: deferred BU062, rollback preserves months/logs`, () => run(async t => {
    const f = await setup(t);
    await t`update public.budget_category_sides set side=${side} where plan_id=${f.plan} and category_id=${f.c}`;
    const before = await lineState(t, f.line), logs = await t`select * from public.activity_log order by id`;
    await become(t, 'authenticated', f.member);
    const result = await attempt(t, async sp => {
      const deleted = await sp`delete from public.budget_lines where id=${f.line} returning id`;
      expect(deleted).toHaveLength(1); // The DELETE itself is legal; the end state is not.
      await flush(sp); return deleted;
    });
    expect(result).toMatchObject({ refused: true, code: 'BU062' });
    expect(await lineState(t, f.line)).toEqual(before);
    expect(await t`select * from public.activity_log order by id`).toEqual(logs);
  }));
  it('DELETE only membership: deferred BU062; a replacement zero line in the same transaction passes', () => run(async t => {
    const f = await setup(t); await drobne(t, f); await become(t, 'authenticated', f.member);
    expect(await attempt(t, async sp => { const rows = await sp`delete from public.budget_drobne_members where plan_id=${f.plan} and category_id=${f.c} returning *`; await flush(sp); return rows; }))
      .toMatchObject({ refused: true, code: 'BU062' });
    await t`delete from public.budget_drobne_members where plan_id=${f.plan} and category_id=${f.c}`;
    const [l] = await t`insert into public.budget_lines(plan_id,kind,category_id) values (${f.plan},'category',${f.c}) returning id`;
    await t`insert into public.budget_line_months(line_id,month) select ${l!.id},m from generate_series(1,12) g(m)`;
    await flush(t);
    expect((await lineState(t, l!.id))!.months.map(m => m.amountMinor)).toEqual(Array(12).fill(0));
  }));
  it('hand move: DELETE line then INSERT membership in one member transaction passes, with readable month', () => run(async t => {
    const f = await setup(t); await become(t, 'authenticated', f.member);
    await drobne(t, f); await flush(t);
    const plan = await planView(t, f.plan);
    expect(plan.drobneMembers).toContain(f.c);
    expect(() => budgetMonthView({ plan, month: 1, rows: [], pins: [], flags: [] })).not.toThrow();
  }));
  for (const side of ['wydatki', 'przychody']) it(`side outside → ${side} without placement: deferred BU062; invoker RPC repairs it`, () => run(async t => {
    const f = await setup(t);
    await t`update public.budget_category_sides set side='poza_planem' where plan_id=${f.plan} and category_id=${f.c}`;
    await t`delete from public.budget_lines where id=${f.line}`;
    await become(t, 'authenticated', f.member);
    expect(await attempt(t, async sp => { const rows = await sp`update public.budget_category_sides set side=${side} where plan_id=${f.plan} and category_id=${f.c} returning *`; await flush(sp); return rows; }))
      .toMatchObject({ refused: true, code: 'BU062' });
    await t`select public.budget_set_side(${f.plan},${f.c},${side})`; await flush(t);
    const [l] = await t`select id from public.budget_lines where plan_id=${f.plan} and category_id=${f.c}`;
    expect((await lineState(t, l!.id))!.months.map(m => m.amountMinor)).toEqual(Array(12).fill(0));
  }));
  it('counted → counted keeps placement; outside deletion and retired deletion are legal; restore adds twelve zeros', () => run(async t => {
    const f = await setup(t); await become(t, 'authenticated', f.member);
    await t`update public.budget_category_sides set side='przychody' where plan_id=${f.plan} and category_id=${f.c}`;
    await flush(t); expect(await lineState(t, f.line)).not.toBeNull();
    await t`set constraints budget_category_needs_placement deferred`;
    await t`update public.budget_category_sides set side='poza_planem' where plan_id=${f.plan} and category_id=${f.c}`;
    await t`delete from public.budget_lines where id=${f.line}`; await flush(t);
    await t`update public.categories set active=false where id=${f.other}`;
    await t`delete from public.budget_lines where id=${f.otherLine}`; await flush(t);
    await t`select public.restore_category(${f.other})`; await flush(t);
    const [l] = await t`select id from public.budget_lines where plan_id=${f.plan} and category_id=${f.other}`;
    expect((await lineState(t, l!.id))!.months.map(m => m.amountMinor)).toEqual(Array(12).fill(0));
  }));
  it('DELETE Drobne line must not commit members with no Drobne line (even an empty month must remain readable)', () => run(async t => {
    const f = await setup(t), d = await drobne(t, f);
    await become(t, 'authenticated', f.member);
    const result = await attempt(t, async sp => { const rows = await sp`delete from public.budget_lines where id=${d} returning id`; await flush(sp); return rows; });
    if (!result.refused) {
      const plan = await planView(t, f.plan);
      // A refusal OR a valid final state is acceptable; silently retaining broken members is not.
      expect(() => budgetMonthView({ plan, month: 1, rows: [], pins: [], flags: [] })).not.toThrow();
    } else expect(result.code).toBe('BU062');
  }));
  it('replace outside side via DELETE and INSERT counted side: cannot commit an active category without placement', () => run(async t => {
    const f = await setup(t);
    // Start in a legal outside state; a side with a line cannot be deleted (B1's NO ACTION FK).
    await t`update public.budget_category_sides set side='poza_planem' where plan_id=${f.plan} and category_id=${f.c}`;
    await t`delete from public.budget_lines where id=${f.line}`;
    await become(t, 'authenticated', f.member);
    const result = await attempt(t, async sp => {
      await sp`delete from public.budget_category_sides where plan_id=${f.plan} and category_id=${f.c}`;
      const rows = await sp`insert into public.budget_category_sides values (${f.plan},${f.c},'wydatki') returning *`;
      await flush(sp); return rows;
    });
    if (!result.refused) {
      const plan = await planView(t, f.plan);
      expect(() => budgetMonthView({ plan, month: 1, pins: [], flags: [], rows: [{
        id: 'invented-r2-piece', categoryId: f.c, accountId: 'invented-r2-account', amountMinor: 123,
        direction: 'DBIT', currency: 'PLN', resolvedDate: `${plan.year}-01-15`, merchantDisplay: 'Invented merchant',
        descriptionRaw: null, categoryIsOwnTransfer: false, excludedFromTotals: false,
      }] })).toThrow(/has no line/);
    }
    expect(result, 'An active counted side has neither a line nor a membership').toMatchObject({ refused: true, code: 'BU062' });
  }));
  it('postgres repair/import can insert both non-Wydatki shapes and delete placements without section 6 checks', () => run(async t => {
    const f = await setup(t);
    await t`delete from public.budget_lines where id in (${f.line},${f.otherLine})`;
    await t`update public.budget_category_sides set side='przychody' where plan_id=${f.plan} and category_id in (${f.c},${f.other})`;
    await t`insert into public.budget_lines(plan_id,kind,category_id,refunded,refund_percent,refund_delay) values (${f.plan},'category',${f.c},true,50,2)`;
    await t`insert into public.budget_drobne_members values (${f.plan},${f.other})`;
    await t`delete from public.budget_drobne_members where plan_id=${f.plan} and category_id=${f.other}`;
    await t`delete from public.budget_lines where plan_id=${f.plan} and category_id=${f.c}`;
    await flush(t);
    expect(await t`select * from public.budget_lines where plan_id=${f.plan} and category_id=${f.c}`).toHaveLength(0);
  }));
  it('WHEN runs at the member row event: RESET ROLE before flushing cannot evade BU062', () => run(async t => {
    const f = await setup(t); await become(t, 'authenticated', f.member);
    const result = await attempt(t, async sp => {
      const rows = await sp`delete from public.budget_lines where id=${f.line} returning id`;
      await becomeOwner(sp); await flush(sp); return rows;
    });
    expect(result).toMatchObject({ refused: true, code: 'BU062' });
  }));
  it('security-definer context really bypasses WHEN; actual definer writers are only safe category add/restore triggers', () => run(async t => {
    const f = await setup(t);
    const writers = await t`select p.proname, has_function_privilege('authenticated',p.oid,'execute') as member,
      has_function_privilege('anon',p.oid,'execute') as anon, has_function_privilege('service_role',p.oid,'execute') as service
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.prokind='f' and p.prosecdef and p.prosrc ~* '(insert[[:space:]]+into|update|delete[[:space:]]+from)[[:space:]]+(public[.])?(budget_lines|budget_drobne_members|budget_category_sides)' order by 1`;
    expect(writers.map(w => w.proname)).toEqual(['budget_add_category_to_plans', 'budget_restore_category_in_plans']);
    for (const w of writers) expect(w).toMatchObject({ member: false, anon: false, service: false });
    // Positive probe for the bypass: invented temporary function, never left in the database.
    await t`create function public.invented_r2_definer_delete(p_id uuid) returns text language plpgsql security definer set search_path='' as $$ begin delete from public.budget_lines where id=p_id; return current_user::text; end $$`;
    await t`revoke all on function public.invented_r2_definer_delete(uuid) from public`;
    await t`grant execute on function public.invented_r2_definer_delete(uuid) to authenticated`;
    await become(t, 'authenticated', f.member);
    const [r] = await t`select public.invented_r2_definer_delete(${f.line}) as writer`;
    expect(r!.writer).toBe('postgres'); await flush(t);
    expect(await lineState(t, f.line)).toBeNull();
  }));
});
