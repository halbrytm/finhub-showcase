/** #221: expectations from ED §4/7/8 and the verifier brief, not the implementation. */
import { afterAll, beforeAll, beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { anonClient, connect, dropUsers, localKeys, realUser, API_URL, type RealUser } from '../support/real-household.ts';
import * as words from '../../supabase/functions/_shared/manual/entries.ts';
const h = vi.hoisted(() => ({ client: null as unknown, refresh: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => h.client }));
vi.mock('next/cache', () => ({ refresh: h.refresh, revalidatePath: () => {} }));
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw Error(`redirect:${path}`); } }));
vi.mock('@/lib/supabase/env', () => ({ supabaseEnv: () => ({ url: API_URL, key: localKeys().publishable }) }));
import { saveManualBalance, editManualBalance, deleteManualBalance, restoreManualBalances } from '../../src/app/(app)/wiecej/aktualizacja-salda/actions.ts';
import { proxy } from '../../src/proxy.ts';
const sql = connect();
let member: RealUser, other: RealUser, aal1: RealUser, outsider: RealUser, withFactor: SupabaseClient;
let id: string;
const seededIds: string[] = [];
const seededBalanceIds = new Set<string>();
const users: RealUser[] = [];
const X = '2026-01-12', Y = '2026-01-15';
const input = () => ({ itemId: id, fromDate: X, date: Y, amount: '12\u00a0345,67', note: '   ', expectedTarget: null });
const rows = () => sql`select as_of::text, amount_minor::int, note from public.manual_balances where item_id = ${id} order by as_of`;
let calls: { name: string; args: unknown; data: unknown }[] = [];
function use(client: SupabaseClient, inject?: { code: string }) {
  h.client = new Proxy(client, { get(target, key) {
    if (key === 'rpc') return async (name: string, args: Record<string, unknown>) => {
      if (!name.includes('manual_balance')) return target.rpc(name, args);
      const result = inject ? { data: null, error: inject } : await target.rpc(name, args);
      calls.push({ name, args, data: result.data });
      return result;
    };
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}
beforeAll(async () => {
  for (const options of [{ member: true, totp: true }, { member: true, totp: true }, { member: true, totp: false }, { member: false, totp: true }]) users.push(await realUser(sql, options));
  [member, other, aal1, outsider] = users as [RealUser, RealUser, RealUser, RealUser];
  withFactor = anonClient();
  const signed = await withFactor.auth.signInWithPassword({ email: member.email, password: member.password });
  if (signed.error) throw Error('Invented aal1 login failed');
}, 120000);
beforeEach(async () => {
  const [item] = await sql`insert into public.manual_items(name, item_group) values (${`Invented ED221 ${crypto.randomUUID().slice(0, 8)}`}, 'konta') returning id`;
  id = item!.id; seededIds.push(id);
  await sql`insert into public.manual_balances(item_id, as_of, amount_minor, note, entered_by) values (${id}, ${X}, 50101, 'source note', ${member.id})`;
  calls = []; h.refresh.mockClear(); use(member.client);
});
afterEach(async () => {
  // Updates log scalar old/new values, not a full entry. Retain IDs from full insert/delete
  // records (also rows moved away), then remove every log belonging to those IDs.
  const balances = await sql`select id::text from public.manual_balances where item_id = ${id}
    union select entity_id as id from public.activity_log where entity = 'manual_balance'
    and (old_value->>'item_id' = ${id} or new_value->>'item_id' = ${id})`;
  for (const row of balances) seededBalanceIds.add(row.id);
  await sql`delete from public.manual_balances where item_id = ${id}`;
  if (balances.length) await sql`delete from public.activity_log where entity = 'manual_balance' and entity_id in ${sql(balances.map(r => r.id))}`;
  await sql`delete from public.manual_items where id = ${id}`;
  await sql`delete from public.activity_log where entity = 'manual_item' and entity_id = ${id}`;
});
afterAll(async () => {
  try {
    expect(await sql`select id from public.manual_items where id in ${sql(seededIds)}`).toEqual([]);
    expect(await sql`select id from public.activity_log where entity = 'manual_balance' and entity_id in ${sql([...seededBalanceIds])}`).toEqual([]);
    expect(await sql`select id from public.activity_log where
      (entity = 'manual_item' and entity_id in ${sql(seededIds)}) or
      (entity = 'manual_balance' and (old_value->>'item_id' in ${sql(seededIds)} or new_value->>'item_id' in ${sql(seededIds)}))`).toEqual([]);
  } finally { await dropUsers(sql, users.map(u => u.id)); await sql.end(); }
});

it('2.1 words: all exact Polish success, conflict, offline/retry and archived lines', () => {
  expect(words.toastSaved('2026-02-03')).toBe('Zapisano stan z 03.02');
  expect(words.toastEdited('2026-02-03')).toBe('Zmieniono wpis z 03.02');
  expect(words.toastDeleted('2026-02-03')).toBe('Usunięto wpis z 03.02');
  expect(words.UNDO_MESSAGES).toEqual({ changed: 'Nie cofnięto — wpis zmienił się w międzyczasie', offline: 'Nie udało się cofnąć — brak połączenia', archived: 'Nie cofnięto — pozycja jest zarchiwizowana' });
  expect(words.UNDO_RETRY).toBe('Ponów');
  const amount = '12\u00a0345,67\u00a0zł';
  expect(words.overwriteWarning(Y, amount)).toBe(`15.01.2026 ma już wpis: ${amount}. Zapis go zastąpi.`);
  expect(words.moveConfirmTitle(Y, amount)).toBe(`15.01.2026 ma już wpis: ${amount}. Zastąpić?`);
  expect(words.moveConfirmBody(X, Y)).toBe('Wpis z 12.01.2026 przeniesie się na 15.01.2026 i zastąpi tamten. Zaraz po zapisie możesz to cofnąć.');
  expect(words.deleteConfirmTitle(X, amount)).toBe(`Usunąć wpis z 12.01.2026 (${amount})?`);
  expect(words.DELETE_CONFIRM_BODY).toBe('Zaraz po usunięciu możesz to cofnąć.');
});

for (const role of ['anon', 'aal1', 'aal1-factor', 'outsider'] as const) it(`Actions: ${role} refused before a write or refresh`, async () => {
  use(role === 'anon' ? anonClient() : role === 'aal1' ? aal1.client : role === 'aal1-factor' ? withFactor : outsider.client);
  const before = await rows();
  for (const action of [saveManualBalance, editManualBalance, deleteManualBalance, restoreManualBalances]) {
    await expect(action(input())).rejects.toThrow(`redirect:${role === 'anon' ? '/login' : role === 'aal1' ? '/login/wlacz-kod' : role === 'aal1-factor' ? '/login/kod' : '/brak-dostepu/wyloguj'}`);
  }
  expect(calls).toEqual([]); expect(h.refresh).not.toHaveBeenCalled(); expect(await rows()).toEqual(before);
});
it('Actions: anonymous document and action POST are 307 redirects to /login at the real proxy', async () => {
  for (const method of ['GET', 'POST']) {
    const response = await proxy(new NextRequest('http://localhost:3100/wiecej/aktualizacja-salda/example', { method }));
    expect(response.status).toBe(307); expect(response.headers.get('location')).toBe('http://localhost:3100/login');
  }
});

it('Actions: malformed unknown/date/expectedTarget/changes inputs fail without a write', async () => {
  const before = await rows();
  for (const action of [saveManualBalance, editManualBalance, deleteManualBalance, restoreManualBalances]) {
    for (const bad of [null, undefined, [], 3, 'text', true, { ...input(), itemId: 'bad' }, { ...input(), date: '2026-02-30', changes: [{ as_of: 'bad', before: null, after: null }] }]) {
      expect(await action(bad)).toMatchObject({ ok: false });
    }
  }
  for (const expectedTarget of [[], 'wrong', 5, { amount_minor: -1, note: null }, { amount_minor: 1.5, note: null }, { amount_minor: 100, note: {} }, { note: null }]) {
    expect(await editManualBalance({ ...input(), expectedTarget })).toMatchObject({ ok: false });
  }
  for (const changes of [null, {}, [null], [{ as_of: X, before: null }], [{ as_of: X, before: null, after: { amount_minor: '1', note: null } }], [{ as_of: X, before: null, after: null }, { as_of: X, before: null, after: null }]]) {
    expect(await restoreManualBalances({ itemId: id, changes })).toMatchObject({ ok: false });
  }
  expect(calls).toEqual([]); expect(await rows()).toEqual(before); expect(h.refresh).not.toHaveBeenCalled();
});

for (const kind of ['save', 'replace', 'edit-own', 'move', 'delete'] as const) it(`Actions AC10/11 ED3/4/8: ${kind} returns the database changes unaltered, with real rows and refresh`, async () => {
  const outcome = kind === 'delete' ? await deleteManualBalance({ itemId: id, date: X })
    : kind === 'edit-own' || kind === 'move' ? await editManualBalance({ ...input(), date: kind === 'edit-own' ? X : Y })
    : await saveManualBalance({ ...input(), date: kind === 'replace' ? X : Y });
  expect(outcome).toEqual({ ok: true, changes: calls[0]!.data });
  const after = { amount_minor: 1234567, note: null };
  expect(outcome).toEqual({ ok: true, changes: kind === 'delete' ? [{ as_of: X, before: { amount_minor: 50101, note: 'source note' }, after: null }]
    : kind === 'move' ? [{ as_of: X, before: { amount_minor: 50101, note: 'source note' }, after: null }, { as_of: Y, before: null, after }]
    : [{ as_of: kind === 'save' ? Y : X, before: kind === 'save' ? null : { amount_minor: 50101, note: 'source note' }, after }] });
  expect(await rows()).toEqual(kind === 'delete' ? [] : kind === 'save' ? [{ as_of: X, amount_minor: 50101, note: 'source note' }, { as_of: Y, ...after }] : [{ as_of: kind === 'move' ? Y : X, ...after }]);
  expect(h.refresh).toHaveBeenCalledTimes(1);
});

it('ED5c: a second member changes the target after confirmation; no write, reread current null-note target, reconfirm succeeds', async () => {
  await other.client.rpc('save_manual_balance', { p_item_id: id, p_as_of: Y, p_amount_minor: 735099, p_note: null });
  const before = await rows();
  const stale = await editManualBalance({ ...input(), expectedTarget: { amount_minor: 600000, note: null } });
  expect(stale).toMatchObject({ ok: false, stale: true, targetChanged: { asOf: Y, amountMinor: 735099, note: null } });
  expect(await rows()).toEqual(before);
  expect(await editManualBalance({ ...input(), expectedTarget: { amount_minor: 735099, note: null } })).toEqual({ ok: true, changes: calls.at(-1)!.data });
  expect(await rows()).toEqual([{ as_of: Y, amount_minor: 1234567, note: null }]);
});

it('MB009: other member deletes first; edit/delete have exact distinct lines and refresh', async () => {
  await other.client.rpc('delete_manual_balance', { p_item_id: id, p_as_of: X });
  expect(await editManualBalance(input())).toEqual({ ok: false, fields: {}, error: 'Ten wpis już nie istnieje', stale: true });
  expect(await deleteManualBalance({ itemId: id, date: X })).toEqual({ ok: false, fields: {}, error: 'Wpis już usunięty', stale: true });
  expect(await rows()).toEqual([]); expect(h.refresh).toHaveBeenCalledTimes(2);
});
it('ED5b: refused edit maps the failure line without changing either date', async () => {
  await sql`insert into public.manual_balances(item_id, as_of, amount_minor, entered_by) values (${id}, ${Y}, 101, ${member.id})`;
  const before = await rows(); use(member.client, { code: 'XX000' });
  expect(await editManualBalance(input())).toEqual({ ok: false, fields: {}, error: 'Nie udało się zapisać — spróbuj ponownie' });
  expect(await rows()).toEqual(before); expect(h.refresh).not.toHaveBeenCalled();
});
for (const [code, reason, message] of [['MB010', 'changed', 'Nie cofnięto — wpis zmienił się w międzyczasie'], ['MB008', 'archived', 'Nie cofnięto — pozycja jest zarchiwizowana'], ['08006', 'failed', 'Nie udało się cofnąć — brak połączenia']] as const) it(`2.1 restore refusal ${code} maps exact words`, async () => {
  use(member.client, { code });
  expect(await restoreManualBalances({ itemId: id, changes: [{ as_of: X, before: null, after: { amount_minor: 1, note: null } }] })).toEqual({ ok: false, reason, message });
});

it('ED6/6a: all dates, including the fourteenth, count; own and empty date never warn; target preserves null note', () => {
  const entries = Array.from({ length: 14 }, (_, i) => ({ asOf: `2026-01-${String(i + 1).padStart(2, '0')}`, amountMinor: i + 100, note: null }));
  expect(words.entryToReplace(entries, '2026-01-14', X)).toEqual(entries[13]);
  expect(words.entryToReplace(entries, X, X)).toBeNull();
  expect(words.entryToReplace(entries, '2026-01-20', X)).toBeNull();
  expect(words.entryToReplace([], X, null)).toBeNull();
  expect(words.entryToReplace(entries, X, null)).toEqual(entries[11]);
  expect(words.expectedTarget(entries[13]!)).toEqual({ amount_minor: 113, note: null });
  expect(words.expectedTarget(null)).toBeNull();
});
