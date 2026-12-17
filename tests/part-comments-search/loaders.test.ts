/** AC64/65/68 and §7 embeds through real local PostgREST sessions, not a mocked query chain.
 * Invented data; snapshotPublic restores committed public fixtures and dropUsers removes auth fixtures. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { anonClient, bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, type RealUser } from '../support/real-household.ts';
const state = vi.hoisted(() => ({ client: null as unknown, calls: 0 }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => state.client }));
import { loadMonth, ROW_COLUMNS, SLIM_COLUMNS, TRANSACTION_COLUMNS, toListRow, type ListRecord } from '../../src/lib/transakcje/data.ts';
import { loadOpeningScreen, loadPage } from '../../src/lib/transakcje/stream.ts';
import { commentLineOf, partCommentOf } from '../../src/lib/transakcje/split-view.ts';

const sql = connect();
const users: RealUser[] = [];
let restore: (() => Promise<void>) | undefined;
let extra: string, remainder: string, partOnly: string, remainderOnly: string, both: string, empty: string;
const now = new Date('2026-11-09T10:00:00Z');
const phrase = 'ŻÓŁĆ — Łódź';
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  users.push(await realUser(sql, { member: true, totp: true }));
  users.push(await realUser(sql, { member: false, totp: true }));
  users.push(await realUser(sql, { member: true, totp: false }));
  const member = users[0]!;
  state.client = new Proxy(member.client, { get(target, prop, receiver) {
    if (prop === 'rpc') return (...args: Parameters<typeof target.rpc>) => { if (args[0] === 'search_transactions') state.calls++; return target.rpc(...args); };
    const value = Reflect.get(target, prop, receiver); return typeof value === 'function' ? value.bind(target) : value;
  } });
  const bank = await seedBank(sql);
  extra = await category(sql, `Invented gifts ${crypto.randomUUID()}`);
  remainder = await category(sql, `Invented food ${crypto.randomUUID()}`);
  const ids: string[] = [];
  for (const label of ['Part only', 'Remainder only', 'Whole and parts', 'No comments']) {
    const id = await bankRow(sql, bank, `Invented ${label}`, { date: '2026-11-03', amount: 10000, categoryId: remainder });
    await sql`insert into public.transaction_split_parts(transaction_id,category_id,amount_minor) values (${id},${extra},3000)`;
    ids.push(id);
  }
  [partOnly, remainderOnly, both, empty] = ids as [string, string, string, string];
  await sql`insert into public.transaction_part_comments(transaction_id,part,body,updated_by) values
    (${partOnly},${extra},${phrase},${member.id}), (${remainderOnly},null,${phrase},${member.id}),
    (${both},${extra},${phrase},${member.id}), (${both},null,${phrase},${member.id})`;
  await sql`insert into public.transaction_comments(transaction_id,body,updated_by) values (${both},'Invented whole ŻÓŁĆ',${member.id})`;
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); } finally { try { await dropUsers(sql, users.map(u => u.id)); } finally { await sql.end({ timeout: 5 }); } }
});
const expectedIds = () => [partOnly, remainderOnly, both].sort();

it.each([['transaction', TRANSACTION_COLUMNS], ['row', ROW_COLUMNS], ['slim', SLIM_COLUMNS]])('§7: %s embed has exact part/body identity through table AND RPC', async (_name, columns) => {
  const member = users[0]!;
  for (const query of [member.client.from('transactions').select(columns).in('id', [partOnly, remainderOnly, both]),
    member.client.rpc('search_transactions', { p_query: 'lodz' }).select(columns)]) {
    const { data, error } = await query;
    expect(error).toBeNull();
    const rows = data as unknown as ListRecord[];
    expect(rows.map(r => r.id).sort()).toEqual(expectedIds());
    expect(toListRow(rows.find(r => r.id === partOnly)!, new Map()).partComments).toEqual([{ part: extra, body: phrase }]);
    expect(toListRow(rows.find(r => r.id === remainderOnly)!, new Map()).partComments).toEqual([{ part: null, body: phrase }]);
    const mapped = toListRow(rows.find(r => r.id === both)!, new Map());
    expect(mapped.partComments).toHaveLength(2);
    expect(mapped.comment).toBe('Invented whole ŻÓŁĆ');
    expect(partCommentOf(mapped, extra)).toBe(phrase);
    expect(partCommentOf(mapped, remainder)).toBe(phrase);
  }
});
it('AC64/65/68: real month loader carries parts without substituting whole comment', async () => {
  const data = await loadMonth('2026-11');
  expect(data.rows.map(r => r.id).sort()).toEqual([...expectedIds(), empty].sort());
  expect(data.rows.find(r => r.id === partOnly)).toMatchObject({ comment: null, partComments: [{ part: extra, body: phrase }] });
  expect(data.comments?.[partOnly]).toBeUndefined();
  expect(data.comments?.[remainderOnly]).toBeUndefined();
  expect(data.comments?.[both]?.body).toBe('Invented whole ŻÓŁĆ');
});
it.each([{ q: 'ZOLC' }, { q: 'ŁÓDŹ', komentarz: '1' }, { komentarz: '1' }])('AC64/65: list and slim summary agree for %j; full rows show only whole comment', async params => {
  state.calls = 0;
  const screen = await loadOpeningScreen(params, now);
  expect(state.calls).toBe('q' in params ? 1 : 0);
  expect(screen.stream!.rows.map(r => r.id).sort()).toEqual(expectedIds());
  expect(screen.summary?.total.count).toBe(3);
  for (const row of screen.stream!.rows) {
    expect(row.partComment).toBeUndefined();
    expect(commentLineOf(row)).toBe(row.id === both ? 'Invented whole ŻÓŁĆ' : null);
  }
});
it('AC64: whitespace-only search bypasses RPC and keeps commentless rows too', async () => {
  state.calls = 0;
  const page = await loadPage({ q: ' \n\t\u00a0 ' }, { kind: 'opening' }, now);
  expect(state.calls).toBe(0);
  expect(page.rows.map(r => r.id).sort()).toEqual([...expectedIds(), empty].sort());
});
it('AC64: nonmember, member without TOTP, and anonymous cannot obtain part comments via embeds or RPC', async () => {
  for (const [index, client] of [users[1]!.client, users[2]!.client, anonClient()].entries()) {
    const embedded = await client.from('transactions').select(ROW_COLUMNS).eq('id', partOnly);
    expect(embedded.error?.code ?? null).toBe(index === 2 ? '42501' : null);
    expect(embedded.data).toEqual(index === 2 ? null : []);
    const found = await client.rpc('search_transactions', { p_query: 'zolc' }).select('id');
    expect(found.error?.code ?? null).toBe(index === 2 ? '42501' : null);
    expect(found.data).toEqual(index === 2 ? null : []);
    const direct = await client.from('transaction_part_comments').select('part, body').eq('transaction_id', partOnly);
    expect(direct.error?.code ?? null).toBe(index === 2 ? '42501' : null);
    expect(direct.data).toEqual(index === 2 ? null : []);
  }
});
