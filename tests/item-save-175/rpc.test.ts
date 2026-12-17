/**
 * #175 I1, I2, I4 and the adversarial cases at the database: `budget_save_item` with `creationKey`.
 * Expectations come from the card's criteria, not from the migration: one form opening (one key)
 * yields at most one item, its payments and refunds exactly once; a differing resend never yields a
 * second item; an edit (`id`) behaves as before; a key cannot reach an item in another plan.
 *
 * Every test runs in a transaction that is rolled back (tests/rls/support.ts). Fixtures are invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Sql, TransactionSql } from 'postgres';
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, provision } from '../rls/support.ts';
import { fixture, itemInput, type Fixture } from '../budget-b4b2/support.ts';

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { await sql.end(); });

type Ctx = Fixture & { member: string; second: string };
const run = (body: (t: TransactionSql, f: Ctx) => Promise<void>) =>
  inRolledBackTransaction(sql, async t => {
    const f = await fixture(t as unknown as Sql);
    const member = await createUser(t, 'i175-member'), second = await createUser(t, 'i175-second');
    await provision(t, member); await provision(t, second);
    await become(t, 'authenticated', member);
    await body(t, { ...f, member, second });
  });

const call = async (t: TransactionSql, p: unknown) =>
  (await t`select public.budget_save_item(${t.json(p as never)}) as id`)[0]!.id as string;

async function snapshot(t: TransactionSql, plan?: string) {
  const items = await t`select id, plan_id, name, kind, category_id, suggestion from public.budget_items
    ${plan === undefined ? t`` : t`where plan_id = ${plan}`} order by id`;
  const payments = await t`select p.item_id, p.month, p.amount_minor::text from public.budget_item_payments p
    join public.budget_items i on i.id = p.item_id ${plan === undefined ? t`` : t`where i.plan_id = ${plan}`}
    order by p.item_id, p.month, p.amount_minor`;
  const refunds = await t`select r.item_id, r.month, r.year_offset, r.amount_minor::text from public.budget_item_refunds r
    join public.budget_items i on i.id = r.item_id ${plan === undefined ? t`` : t`where i.plan_id = ${plan}`}
    order by r.item_id, r.year_offset, r.month, r.amount_minor`;
  return { items, payments, refunds };
}

describe('I1: one key, at most one item, children exactly once', () => {
  for (const sends of [2, 3]) it(`${sends} sends of one creationKey: one item, its id the key, payments and refunds once`, () => run(async (t, f) => {
    const key = crypto.randomUUID();
    const input = { ...itemInput(f), creationKey: key };
    const ids: string[] = [];
    for (let i = 0; i < sends; i++) ids.push(await call(t, input));
    expect(new Set(ids)).toEqual(new Set([key]));
    const s = await snapshot(t, f.plan);
    expect(s.items).toHaveLength(1);
    expect(s.items[0]).toMatchObject({ id: key, name: 'Invented item', kind: 'wydatek', category_id: f.c, suggestion: false });
    // itemInput: two January payments (12345, 678) and one December refund (888) — each stored once.
    expect(s.payments.map(p => [p.month, p.amount_minor])).toEqual([[1, '678'], [1, '12345']]);
    expect(s.refunds.map(r => [r.month, r.year_offset, r.amount_minor])).toEqual([[12, 0, '888']]);
  }));

  it('a resend writes no second activity-log entry for the item or its children', () => run(async (t, f) => {
    const key = crypto.randomUUID();
    await call(t, { ...itemInput(f), creationKey: key });
    await becomeOwner(t);
    const after1 = await t`select count(*)::int as n from public.activity_log`;
    await become(t, 'authenticated', f.member);
    await call(t, { ...itemInput(f), creationKey: key });
    await call(t, { ...itemInput(f), creationKey: key });
    await becomeOwner(t);
    const after3 = await t`select count(*)::int as n from public.activity_log`;
    expect(after3[0]!.n).toBe(after1[0]!.n);
  }));

  it('the other member resending the same key (the same opening replayed elsewhere) gets the same one item', () => run(async (t, f) => {
    const key = crypto.randomUUID();
    await call(t, { ...itemInput(f), creationKey: key });
    await become(t, 'authenticated', f.second);
    expect(await call(t, { ...itemInput(f), creationKey: key })).toBe(key);
    expect((await snapshot(t, f.plan)).items).toHaveLength(1);
  }));

  it('two openings (two keys) with identical content are two items — idempotence is per key, not per content', () => run(async (t, f) => {
    const a = await call(t, { ...itemInput(f), creationKey: crypto.randomUUID() });
    const b = await call(t, { ...itemInput(f), creationKey: crypto.randomUUID() });
    expect(a).not.toBe(b);
    expect((await snapshot(t, f.plan)).items).toHaveLength(2);
  }));

  it('a first send refused (no payment, BU009) leaves nothing; the corrected resend with the same key creates the item once', () => run(async (t, f) => {
    const key = crypto.randomUUID();
    const refused = await attempt(t, sp => sp`select public.budget_save_item(${sp.json({ ...itemInput(f), creationKey: key, payments: [] } as never)})`);
    expect(refused).toMatchObject({ refused: true, code: 'BU009' });
    expect((await snapshot(t, f.plan)).items).toHaveLength(0);
    expect(await call(t, { ...itemInput(f), creationKey: key })).toBe(key);
    expect((await snapshot(t, f.plan)).payments).toHaveLength(2);
  }));
});

describe('I2: a resend whose content differs', () => {
  const changes: Record<string, (f: Ctx) => Record<string, unknown>> = {
    name: () => ({ name: 'Invented other name' }),
    payments: () => ({ payments: [{ month: 7, amountMinor: 999 }] }),
    refunds: () => ({ refunds: [{ month: 3, amountMinor: 5, yearOffset: 1 }, { month: 4, amountMinor: 6 }] }),
    category: f => ({ categoryId: f.other }),
    kind: () => ({ kind: 'wplyw', refunds: [] }),
    'empty payments': () => ({ payments: [] }),
  };
  for (const [label, change] of Object.entries(changes)) it(`changed ${label}: the first item is returned unchanged, no second item`, () => run(async (t, f) => {
    const key = crypto.randomUUID();
    await call(t, { ...itemInput(f), creationKey: key });
    const before = await snapshot(t);
    expect(await call(t, { ...itemInput(f), ...change(f), creationKey: key })).toBe(key);
    expect(await snapshot(t)).toEqual(before);
  }));

  // Not a stated behaviour of the migration: CHECKs and BEFORE INSERT triggers run before ON CONFLICT's
  // arbiter, so a resend whose own content is invalid is refused instead of returning the item. The
  // criterion ("never a second item") is what is asserted; the refusal code is recorded for the report.
  it.each([
    ['blank name', { name: '   ' }],
    ['name over 80', { name: 'x'.repeat(81) }],
  ])('resend with an invalid %s: never a second item (outcome recorded)', (label, change) => run(async (t, f) => {
    const key = crypto.randomUUID();
    await call(t, { ...itemInput(f), creationKey: key });
    const before = await snapshot(t);
    const out = await attempt(t, sp => sp`select public.budget_save_item(${sp.json({ ...itemInput(f), ...change, creationKey: key } as never)}) as id`);
    console.log(`#175 I2 resend with ${label}:`, JSON.stringify({ refused: out.refused, code: out.code, rows: out.rows }));
    expect(await snapshot(t)).toEqual(before);
  }));

  it('a resend naming another plan of the same key: refused, the first item untouched, nothing in the other plan', () => run(async (t, f) => {
    const key = crypto.randomUUID();
    await call(t, { ...itemInput(f), creationKey: key });
    const before = await snapshot(t);
    const out = await attempt(t, sp => sp`select public.budget_save_item(${sp.json({ ...itemInput(f), planId: f.next, creationKey: key } as never)})`);
    expect(out).toMatchObject({ refused: true, code: 'BU060' });
    expect(await snapshot(t)).toEqual(before);
  }));
});

describe('adversarial keys', () => {
  it('a key equal to an existing item id in another plan: BU060, that item not returned or touched', () => run(async (t, f) => {
    const victim = await call(t, { ...itemInput(f), planId: f.next, name: 'Invented victim' });
    const before = await snapshot(t);
    const out = await attempt(t, sp => sp`select public.budget_save_item(${sp.json({ ...itemInput(f), planId: f.plan, name: 'Invented attacker', creationKey: victim } as never)})`);
    expect(out).toMatchObject({ refused: true, code: 'BU060' });
    expect(await snapshot(t)).toEqual(before);
  }));

  it('a key equal to an item the other member created in the same plan: returns that id, writes nothing (recorded)', () => run(async (t, f) => {
    await become(t, 'authenticated', f.second);
    const theirs = await call(t, { ...itemInput(f), name: 'Invented theirs' });
    await become(t, 'authenticated', f.member);
    const before = await snapshot(t);
    const out = await attempt(t, sp => sp`select public.budget_save_item(${sp.json({ ...itemInput(f), name: 'Invented mine', payments: [{ month: 2, amountMinor: 1 }], creationKey: theirs } as never)}) as id`);
    console.log('#175 adversarial same-plan key:', JSON.stringify({ refused: out.refused, code: out.code, rows: out.rows }));
    expect(await snapshot(t)).toEqual(before);
  }));

  it('a key equal to a suggestion id in the same plan: no write, the suggestion stays a suggestion', () => run(async (t, f) => {
    await becomeOwner(t);
    const [s] = await t`insert into public.budget_items(plan_id,name,kind,category_id,suggestion) values (${f.plan},'Invented suggestion','wydatek',${f.c},true) returning id`;
    await t`insert into public.budget_item_payments(item_id,month,amount_minor) values (${s!.id},5,100)`;
    await become(t, 'authenticated', f.member);
    const before = await snapshot(t);
    await attempt(t, sp => sp`select public.budget_save_item(${sp.json({ ...itemInput(f), creationKey: s!.id } as never)})`);
    expect(await snapshot(t)).toEqual(before);
  }));

  it.each([
    ['not a uuid', 'not-a-uuid'],
    ['a uuid with trailing text', `${crypto.randomUUID()}x`],
    ['a number', 12345],
    ['an object', { id: 'x' }],
    ['a boolean', true],
  ])('creationKey %s: BU053, nothing written', (_label, key) => run(async (t, f) => {
    const out = await attempt(t, sp => sp`select public.budget_save_item(${sp.json({ ...itemInput(f), creationKey: key } as never)})`);
    expect(out).toMatchObject({ refused: true, code: 'BU053' });
    expect((await snapshot(t)).items).toHaveLength(0);
  }));

  it('a key reused after its item was deleted creates it again — exactly one item, children once', () => run(async (t, f) => {
    const key = crypto.randomUUID();
    await call(t, { ...itemInput(f), creationKey: key });
    await t`delete from public.budget_items where id = ${key}`;
    expect((await snapshot(t)).items).toHaveLength(0);
    expect(await call(t, { ...itemInput(f), name: 'Invented again', creationKey: key })).toBe(key);
    const s = await snapshot(t);
    expect(s.items.map(i => [i.id, i.name])).toEqual([[key, 'Invented again']]);
    expect(s.payments).toHaveLength(2); expect(s.refunds).toHaveLength(1);
  }));

  it.each([['absent', undefined], ['null', null]])('keyless (creationKey %s): every call inserts a new item', (_label, key) => run(async (t, f) => {
    const input = key === undefined ? itemInput(f) : { ...itemInput(f), creationKey: key };
    const ids = [await call(t, input), await call(t, input), await call(t, input)];
    expect(new Set(ids).size).toBe(3);
    const s = await snapshot(t, f.plan);
    expect(s.items).toHaveLength(3); expect(s.payments).toHaveLength(6); expect(s.refunds).toHaveLength(3);
  }));

  it('creationKey together with id: the edit wins, the key is ignored, no item is created', () => run(async (t, f) => {
    const id = await call(t, itemInput(f));
    const key = crypto.randomUUID();
    expect(await call(t, { ...itemInput(f), id, name: 'Invented edited', creationKey: key })).toBe(id);
    const s = await snapshot(t, f.plan);
    expect(s.items.map(i => [i.id, i.name])).toEqual([[id, 'Invented edited']]);
  }));

  it('a new item with a key still refuses suggestion=true (BU061) and a missing plan (BU053)', () => run(async (t, f) => {
    expect(await attempt(t, sp => sp`select public.budget_save_item(${sp.json({ ...itemInput(f), suggestion: true, creationKey: crypto.randomUUID() } as never)})`)).toMatchObject({ refused: true, code: 'BU061' });
    expect(await attempt(t, sp => sp`select public.budget_save_item(${sp.json({ ...itemInput(f), planId: null, creationKey: crypto.randomUUID() } as never)})`)).toMatchObject({ refused: true, code: 'BU053' });
  }));

  for (const who of ['aal1', 'outsider', 'anon'] as const) it(`${who} with a key: refused 42501, nothing written`, () => run(async (t, f) => {
    await becomeOwner(t);
    const outsider = await createUser(t, 'i175-outsider');
    await become(t, who === 'anon' ? 'anon' : 'authenticated', who === 'anon' ? null : who === 'outsider' ? outsider : f.member, who === 'aal1' ? 'aal1' : 'aal2');
    const out = await attempt(t, sp => sp`select public.budget_save_item(${sp.json({ ...itemInput(f), creationKey: crypto.randomUUID() } as never)})`);
    expect(out).toMatchObject({ refused: true, code: '42501' });
    await becomeOwner(t);
    expect((await snapshot(t)).items).toHaveLength(0);
  }));
});

describe('I4: an edit is unchanged', () => {
  it('an edit replaces name, kind, category, payments and refunds; a second identical edit leaves the same state', () => run(async (t, f) => {
    const id = await call(t, { ...itemInput(f), creationKey: crypto.randomUUID() });
    const edit = { id, name: 'Invented edited', kind: 'wydatek', categoryId: f.other, payments: [{ month: 9, amountMinor: 4242 }], refunds: [{ month: 2, amountMinor: 11, yearOffset: 1 }] };
    expect(await call(t, edit)).toBe(id);
    const once = await snapshot(t, f.plan);
    expect(once.items.map(i => [i.id, i.name, i.category_id])).toEqual([[id, 'Invented edited', f.other]]);
    expect(once.payments.map(p => [p.month, p.amount_minor])).toEqual([[9, '4242']]);
    expect(once.refunds.map(r => [r.month, r.year_offset, r.amount_minor])).toEqual([[2, 1, '11']]);
    expect(await call(t, edit)).toBe(id);
    expect(await snapshot(t, f.plan)).toEqual(once);
  }));

  it('an edit of a missing id is BU060 and an edit moving plans is BU053, as before', () => run(async (t, f) => {
    const id = await call(t, itemInput(f));
    expect(await attempt(t, sp => sp`select public.budget_save_item(${sp.json({ ...itemInput(f), id: crypto.randomUUID() } as never)})`)).toMatchObject({ refused: true, code: 'BU060' });
    expect(await attempt(t, sp => sp`select public.budget_save_item(${sp.json({ ...itemInput(f), id, planId: f.next } as never)})`)).toMatchObject({ refused: true, code: 'BU053' });
  }));

  it('direct INSERT of a duplicate id (the other write path) is refused by the primary key', () => run(async (t, f) => {
    const key = crypto.randomUUID();
    await call(t, { ...itemInput(f), creationKey: key });
    const out = await attempt(t, sp => sp`insert into public.budget_items(id,plan_id,name,kind,category_id) values (${key},${f.plan},'Invented dup','wydatek',${f.c})`);
    expect(out).toMatchObject({ refused: true, code: '23505' });
  }));
});
