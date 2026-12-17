/**
 * #175 I1, concurrent: two connections send one creationKey while the first is still uncommitted
 * (a double tap or a resend racing the lost first response). Criterion: one item, both calls return
 * its id, payments and refunds once. And when the first send rolls back, the second creates it.
 *
 * The fixture must be committed so both connections see it; it is invented and removed in `finally`
 * (plan cascade, category, activity-log rows, members, users). Plan year 2097 is checked free first.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql } from 'postgres';
import { become, connect, createUser, provision } from '../rls/support.ts';

const YEAR = 2097;
let owner: Sql;
beforeAll(async () => { owner = await connect(); }, 30_000);
afterAll(async () => { if (owner) await owner.end({ timeout: 5 }); });

type F = { a: string; b: string; plan: string; category: string };
async function fixture(): Promise<F> {
  const [taken] = await owner`select count(*)::int as n from public.budget_plans where year = ${YEAR}`;
  if (taken!.n !== 0) throw new Error(`plan year ${YEAR} is in use locally; this test will not touch it`);
  return owner.begin(async tx => {
    const a = await createUser(tx, 'i175-race-a'), b = await createUser(tx, 'i175-race-b');
    await provision(tx, a); await provision(tx, b);
    const [c] = await tx`insert into public.categories(name) values (${`Invented i175 ${crypto.randomUUID()}`}) returning id`;
    const [p] = await tx`insert into public.budget_plans(year) values (${YEAR}) returning id`;
    return { a, b, plan: p!.id as string, category: c!.id as string };
  });
}
async function cleanup(f: F) {
  await owner.begin(async tx => {
    const items = (await tx`select id from public.budget_items where plan_id = ${f.plan}`).map(r => r.id as string);
    await tx`delete from public.budget_plans where id = ${f.plan}`;
    await tx`delete from public.categories where id = ${f.category}`;
    await tx`delete from public.activity_log where actor in (${f.a}, ${f.b}) or entity_id::text = any(${[f.plan, f.category, ...items]}::text[])`;
    await tx`delete from public.household_members where user_id in (${f.a}, ${f.b})`;
    await tx`delete from auth.users where id in (${f.a}, ${f.b})`;
  });
}
const input = (f: F, key: string, name = 'Invented raced') => ({
  planId: f.plan, name, kind: 'wydatek', categoryId: f.category, creationKey: key,
  payments: [{ month: 3, amountMinor: 1500 }, { month: 4, amountMinor: 2500 }], refunds: [{ month: 6, amountMinor: 700 }],
});
const delay = (ms: number) => new Promise(r => setTimeout(r, ms));

async function withFixture(body: (f: F, c1: Sql, c2: Sql) => Promise<void>) {
  const f = await fixture();
  const c1 = await connect(), c2 = await connect();
  try { await body(f, c1, c2); } finally { await c1.end({ timeout: 5 }); await c2.end({ timeout: 5 }); await cleanup(f); }
}

async function race(f: F, c1: Sql, c2: Sql, firstOutcome: 'commit' | 'rollback', secondName = 'Invented raced') {
  const key = crypto.randomUUID();
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  let sent!: () => void; const firstSent = new Promise<void>(r => { sent = r; });
  const first = c1.begin(async tx => {
    await become(tx, 'authenticated', f.a);
    const [r] = await tx`select public.budget_save_item(${tx.json(input(f, key) as never)}) as id`;
    sent(); await gate;
    if (firstOutcome === 'rollback') throw new Error('rolled back on purpose');
    return r!.id as string;
  }).catch((e: Error) => (e.message === 'rolled back on purpose' ? 'rolled-back' : Promise.reject(e)));
  await firstSent;
  const second = c2.begin(async tx => {
    await become(tx, 'authenticated', f.b);
    const [r] = await tx`select public.budget_save_item(${tx.json(input(f, key, secondName) as never)}) as id`;
    return r!.id as string;
  });
  let waited: string;
  try { waited = await Promise.race([second.then(() => 'settled'), delay(300).then(() => 'waiting')]); } finally { release(); }
  const [one, two] = await Promise.all([first, second]);
  const items = await owner`select id, name from public.budget_items where plan_id = ${f.plan}`;
  const payments = await owner`select month, amount_minor::text from public.budget_item_payments p join public.budget_items i on i.id = p.item_id where i.plan_id = ${f.plan} order by month`;
  const refunds = await owner`select month, amount_minor::text from public.budget_item_refunds r join public.budget_items i on i.id = r.item_id where i.plan_id = ${f.plan}`;
  return { key, waited, one, two, items, payments, refunds };
}

it('two connections, one key, first uncommitted: the second waits, both return the one item, children once', async () => {
  await withFixture(async (f, c1, c2) => {
    const r = await race(f, c1, c2, 'commit', 'Invented second content');
    expect(r.waited).toBe('waiting');
    expect(r.one).toBe(r.key); expect(r.two).toBe(r.key);
    expect(r.items.map(i => [i.id, i.name])).toEqual([[r.key, 'Invented raced']]);
    expect(r.payments.map(p => [p.month, p.amount_minor])).toEqual([[3, '1500'], [4, '2500']]);
    expect(r.refunds.map(p => [p.month, p.amount_minor])).toEqual([[6, '700']]);
  });
}, 30_000);

it('two connections, one key, the first rolls back: the second creates the one item', async () => {
  await withFixture(async (f, c1, c2) => {
    const r = await race(f, c1, c2, 'rollback', 'Invented second content');
    expect(r.one).toBe('rolled-back'); expect(r.two).toBe(r.key);
    expect(r.items.map(i => [i.id, i.name])).toEqual([[r.key, 'Invented second content']]);
    expect(r.payments).toHaveLength(2); expect(r.refunds).toHaveLength(1);
  });
}, 30_000);

it('ten concurrent sends of one key over separate connections: one item, all return it', async () => {
  await withFixture(async (f) => {
    const key = crypto.randomUUID();
    const conns = await Promise.all(Array.from({ length: 10 }, () => connect()));
    try {
      const ids = await Promise.all(conns.map((c, i) => c.begin(async tx => {
        await become(tx, 'authenticated', i % 2 ? f.a : f.b);
        return (await tx`select public.budget_save_item(${tx.json(input(f, key) as never)}) as id`)[0]!.id as string;
      })));
      expect(new Set(ids)).toEqual(new Set([key]));
    } finally { await Promise.all(conns.map(c => c.end({ timeout: 5 }))); }
    expect(await owner`select id from public.budget_items where plan_id = ${f.plan}`).toEqual([{ id: key }]);
    const [n] = await owner`select count(*)::int as n from public.budget_item_payments where item_id = ${key}`;
    expect(n!.n).toBe(2);
  });
}, 30_000);
