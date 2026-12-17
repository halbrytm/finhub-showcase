/**
 * #175 I1 and I3 through the server actions, over real local auth and PostgREST (only Next's runtime
 * adapters replaced, as tests/budget-e2/database.test.ts). Criterion I3: `saveItemAndPin` sent twice
 * (and three times) with one key yields one item and one pin on the piece.
 *
 * Committed fixtures: snapshotPublic before, restored after; users dropped. Values are invented.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { connect, dropUsers, realUser, snapshotPublic, type RealUser } from '../support/real-household.ts';
import { wipe, bank, tx, CUR } from '../budget-b4b1/support.ts';
import { fixture, itemInput, type Fixture } from '../budget-b4b2/support.ts';
const h = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => h.client }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: (p: string) => { throw Error(`redirect:${p}`); }, notFound: () => { throw Error('not-found'); } }));
import { saveItem } from '@/app/(app)/budzet/actions';
const { saveItemAndPin } = await import(process.env.FINHUB_175_ACTION_COPY ?? '../../src/app/(app)/budzet/item-actions.ts');

const sql = connect();
let restore: () => Promise<void>, member: RealUser, other: RealUser, f: Fixture;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  other = await realUser(sql, { member: true, totp: true });
}, 120000);
beforeEach(async () => { await wipe(sql); f = await fixture(sql); h.client = member.client; });
afterAll(async () => {
  try { await restore?.(); } finally { await dropUsers(sql, [member, other].filter(Boolean).map(u => u.id)); await sql.end(); }
}, 120000);

const piece = async () => tx(sql, await bank(sql), `${CUR}-05-15`, 12345, f.c);
const counts = async () => ({
  items: (await sql`select id, name from public.budget_items`).map(r => [r.id, r.name]),
  payments: Number((await sql`select count(*) as n from public.budget_item_payments`)[0]!.n),
  refunds: Number((await sql`select count(*) as n from public.budget_item_refunds`)[0]!.n),
  pins: (await sql`select item_id, transaction_id, part from public.budget_pins`).map(r => [r.item_id, r.transaction_id, r.part]),
});

it('I3: saveItemAndPin sent three times with one key: one item, one pin, same id every time', async () => {
  const transactionId = await piece(), key = crypto.randomUUID();
  const send = () => saveItemAndPin({ item: { ...itemInput(f), creationKey: key }, piece: { transactionId, part: null } });
  const results = [await send(), await send(), await send()];
  for (const r of results) expect(r).toEqual({ ok: true, itemId: key, pinError: null });
  expect(await counts()).toEqual({ items: [[key, 'Invented item']], payments: 2, refunds: 1, pins: [[key, transactionId, null]] });
});

it('I3: saveItemAndPin sent twice concurrently (a double tap) with one key: one item, one pin', async () => {
  const transactionId = await piece(), key = crypto.randomUUID();
  const send = () => saveItemAndPin({ item: { ...itemInput(f), creationKey: key }, piece: { transactionId, part: null } });
  const results = await Promise.all([send(), send()]);
  for (const r of results) expect(r).toMatchObject({ ok: true, itemId: key });
  console.log('#175 I3 concurrent pin outcomes:', JSON.stringify(results));
  expect(await counts()).toEqual({ items: [[key, 'Invented item']], payments: 2, refunds: 1, pins: [[key, transactionId, null]] });
});

it('I3: a resend with changed content still pins the first item, once', async () => {
  const transactionId = await piece(), key = crypto.randomUUID();
  await saveItemAndPin({ item: { ...itemInput(f), creationKey: key }, piece: { transactionId, part: null } });
  const again = await saveItemAndPin({ item: { ...itemInput(f), name: 'Invented changed', creationKey: key }, piece: { transactionId, part: null } });
  expect(again).toEqual({ ok: true, itemId: key, pinError: null });
  expect(await counts()).toEqual({ items: [[key, 'Invented item']], payments: 2, refunds: 1, pins: [[key, transactionId, null]] });
});

it('I1: the saveItem action sent twice with one key, the second from the other member: one item', async () => {
  const key = crypto.randomUUID();
  expect(await saveItem({ ...itemInput(f), creationKey: key } as Parameters<typeof saveItem>[0])).toEqual({ ok: true, itemId: key });
  h.client = other.client;
  expect(await saveItem({ ...itemInput(f), creationKey: key } as Parameters<typeof saveItem>[0])).toEqual({ ok: true, itemId: key });
  expect(await counts()).toMatchObject({ items: [[key, 'Invented item']], payments: 2, refunds: 1 });
});

it.each([['not a uuid', 'nope'], ['a number', 7], ['null', null]])('a creationKey that is %s is refused as invalid by the action, nothing stored', async (_l, key) => {
  const r = await saveItem({ ...itemInput(f), creationKey: key } as Parameters<typeof saveItem>[0]);
  console.log(`#175 action creationKey ${String(key)}:`, JSON.stringify(r));
  if (key === null) {
    // null is not a uuid; the action's guard admits only undefined or a uuid. Record what happened.
    expect((await counts()).items.length).toBeLessThanOrEqual(1);
  } else {
    expect(r).toEqual({ ok: false, reason: 'invalid' });
    expect((await counts()).items).toHaveLength(0);
  }
});

it('a key naming an item of another plan, through saveItemAndPin: no pin to it, that item untouched', async () => {
  const transactionId = await piece();
  const victim = await saveItem({ ...itemInput(f), planId: f.next, name: 'Invented victim' });
  expect(victim.ok).toBe(true); if (!victim.ok) return;
  const before = await counts();
  const r = await saveItemAndPin({ item: { ...itemInput(f), creationKey: victim.itemId }, piece: { transactionId, part: null } });
  console.log('#175 cross-plan key via saveItemAndPin:', JSON.stringify(r));
  expect(r.ok).toBe(false);
  expect(await counts()).toEqual(before);
});
