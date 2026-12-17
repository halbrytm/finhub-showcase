/** Round 3: real COMMIT and observed row-lock waits; invented fixtures restored after each probe. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import postgres, { type TransactionSql } from 'postgres';
import { DB_URL, become, createUser, provision } from '../rls/support.ts';
import { snapshotPublic, dropUsers } from '../support/real-household.ts';
import { fixture, planView, type Fixture } from './support.ts';
import { budgetMonthView } from '../../supabase/functions/_shared/budget/month.ts';
const url = process.env.FINHUB_B4B2_R2_DB_URL ?? DB_URL;
if (url !== DB_URL && url !== 'postgresql://postgres:postgres@127.0.0.1:54322/budget_b4b2_r2_mutation') throw new Error('Local mutation database only');
const sql = postgres(url, { prepare: false, max: 4, onnotice: () => {} });
let restore: () => Promise<void>, f: Fixture, member: string, d: string;
const gate = () => { let open!: () => void; const promise = new Promise<void>(r => { open = r; }); return { open, promise }; };
const outcome = (p: Promise<unknown>) => p.then(() => 'committed', (e: {code?: string}) => e.code ?? 'unknown');
beforeAll(async () => { restore = await snapshotPublic(sql); });
beforeEach(async () => {
  f = await sql.begin(async t => fixture(t as unknown as typeof sql));
  member = await sql.begin(async t => { const u = await createUser(t, 'invented-r3-race'); await provision(t, u); return u; });
  d = (await sql`insert into public.budget_lines(plan_id,kind) values (${f.plan},'drobne') returning id`)[0]!.id;
  await sql`insert into public.budget_line_months(line_id,month) select ${d},m from generate_series(1,12) g(m)`;
});
afterEach(async () => { await restore(); await dropUsers(sql, [member]); });
afterAll(async () => { await sql.end(); });
async function asMember(t: TransactionSql) {
  await t`set local statement_timeout='8s'`; await become(t, 'authenticated', member);
}
async function insert(t: TransactionSql) {
  await t`delete from public.budget_lines where id=${f.line}`;
  await t`insert into public.budget_drobne_members values (${f.plan},${f.c})`;
}
async function blocked(pid: number) {
  const until = Date.now() + 3000;
  while (Date.now() < until) {
    if ((await sql`select cardinality(pg_blocking_pids(${pid})) as n`)[0]!.n > 0) return true;
    await new Promise(r => setTimeout(r, 10));
  }
  return false;
}
function readable() {
  return sql.begin(async t => {
    const plan = await planView(t, f.plan);
    expect(() => budgetMonthView({plan,month:1,rows:[],pins:[],flags:[]})).not.toThrow();
  });
}
describe('round 3 Drobne line vs membership serialization', () => {
  for (const insertFirst of [false, true]) it(`${insertFirst ? 'membership commit holds SHARE' : 'Drobne DELETE holds row'} first: loser BU062, never orphaned members`, async () => {
    const ready = gate(), release = gate();
    const a = outcome(sql.begin(async t => {
      await asMember(t);
      if (insertFirst) { await insert(t); await t`set constraints budget_category_needs_placement immediate`; }
      else await t`delete from public.budget_lines where id=${d}`;
      ready.open(); await release.promise;
    }));
    await ready.promise;
    let sendPid!: (pid: number) => void;
    const pid = new Promise<number>(r => { sendPid = r; });
    const b = outcome(sql.begin(async t => {
      await asMember(t); sendPid((await t`select pg_backend_pid() as pid`)[0]!.pid);
      if (insertFirst) await t`delete from public.budget_lines where id=${d}`;
      else await insert(t); // Its deferred COMMIT check must wait for the DELETE.
    }));
    let waited = false;
    try { waited = await blocked(await pid); } finally { release.open(); }
    const results = await Promise.all([a,b]);
    expect(waited, 'The competing operation must actually wait on the Drobne row lock').toBe(true);
    expect(results).toEqual(['committed','BU062']);
    expect(await sql`select category_id from public.budget_drobne_members where plan_id=${f.plan}`).toHaveLength(insertFirst ? 1 : 0);
    expect(await sql`select id from public.budget_lines where id=${d}`).toHaveLength(insertFirst ? 1 : 0);
    await readable();
  }, 15000);
  it('member COMMIT refuses a category-to-Drobne move without any Drobne line', async () => {
    await sql`delete from public.budget_lines where id=${d}`;
    expect(await outcome(sql.begin(async t => { await asMember(t); await insert(t); }))).toBe('BU062');
    expect(await sql`select id from public.budget_lines where id=${f.line}`).toHaveLength(1);
    expect(await sql`select * from public.budget_drobne_members where plan_id=${f.plan}`).toHaveLength(0);
    await readable();
  });
  it('member COMMIT refuses Drobne DELETE with existing members', async () => {
    await sql`delete from public.budget_lines where id=${f.line}`;
    await sql`insert into public.budget_drobne_members values (${f.plan},${f.c})`;
    expect(await outcome(sql.begin(async t => { await asMember(t); await t`delete from public.budget_lines where id=${d}`; }))).toBe('BU062');
    expect(await sql`select id from public.budget_lines where id=${d}`).toHaveLength(1);
    await readable();
  });
});
