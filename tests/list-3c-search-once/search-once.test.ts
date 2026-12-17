/** #108 (/cto, light tier): under a search, one request evaluates `search_transactions` once, and its pages and
 * cursors are exactly the stream's when every row matches. Invented data only; public data snapshot-restored. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { connect, dropUsers, realUser, seedBank, snapshotPublic, type Bank, type RealUser } from '../support/real-household.ts';
import { parseCursor } from '../../src/lib/transakcje/cursor.ts';
const state = vi.hoisted(() => ({ client: null as unknown, rpcCalls: 0 }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => state.client }));
import { loadOpeningScreen, loadPage, loadSearchSummary } from '../../src/lib/transakcje/stream.ts';

const sql = connect();
const now = new Date('2026-10-14T10:00:00Z');
let restore: () => Promise<void>, user: RealUser, bank: Bank;

/** The member's client with every `search_transactions` call counted. */
function counted(client: RealUser['client']) {
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === 'rpc') {
        return (name: string, ...rest: unknown[]) => {
          if (name === 'search_transactions') state.rpcCalls += 1;
          return (target.rpc as (...a: unknown[]) => unknown).call(target, name, ...rest);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

beforeAll(async () => { restore = await snapshotPublic(sql); user = await realUser(sql, { member: true, totp: true }); }, 60_000);
beforeEach(async () => { bank = await seedBank(sql); state.client = counted(user.client); state.rpcCalls = 0; });
afterEach(async () => { await restore(); });
afterAll(async () => { try { if (restore) await restore(); } finally { await dropUsers(sql, user ? [user.id] : []); await sql.end({ timeout: 5 }); } });

async function many(count: number, date: string) {
  await sql`insert into transactions (account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id,merchant_display)
    select ${bank.accountId}, 'invented-' || gen_random_uuid()::text, ${date}::date, ${date}::date, 'BOOK', 100, 'PLN','DBIT', ${bank.rawPayloadId}, 'Invented once' from generate_series(1,${count})`;
}
const c = (encoded: string | null) => { const v = parseCursor(encoded); expect(v).not.toBeNull(); return v!; };
const shape = (p: Awaited<ReturnType<typeof loadPage>>) => ({ ids: p.rows.map((r) => r.id), next: p.next, previous: p.previous, dayNets: p.dayNets });

it('#108: every request under a search calls search_transactions once', async () => {
  await many(70, '2026-10-01'); await many(70, '2026-09-15');
  const q = { q: 'invented once' };
  state.rpcCalls = 0; const opening = await loadPage(q, { kind: 'opening' }, now); expect(state.rpcCalls).toBe(1);
  state.rpcCalls = 0; const older = await loadPage(q, { kind: 'older', cursor: c(opening.next) }, now); expect(state.rpcCalls).toBe(1);
  state.rpcCalls = 0; await loadPage(q, { kind: 'newer', cursor: c(older.previous) }, now); expect(state.rpcCalls).toBe(1);
  state.rpcCalls = 0; await loadPage(q, { kind: 'range', from: c(opening.previous ?? `2026-10-01_${opening.rows[0]!.id}`), to: c(older.next ?? `2026-09-15_${older.rows.at(-1)!.id}`) }, now); expect(state.rpcCalls).toBe(1);
  state.rpcCalls = 0; const screen = await loadOpeningScreen(q, now); expect(state.rpcCalls).toBe(1);
  expect(screen.summary).toEqual(await loadSearchSummary(q, now));
  state.rpcCalls = 0; await loadOpeningScreen({}, now); expect(state.rpcCalls).toBe(0);
});

it('#108: when every row matches, search pages and cursors equal the stream\'s, both ways and as a range', async () => {
  await many(60, '2026-10-01'); await many(55, '2026-09-15'); await many(30, '2026-08-01');
  const q = { q: 'invented once' };
  const walk = async (params: Record<string, string>) => {
    const pages = [await loadPage(params, { kind: 'opening' }, now)];
    while (pages.at(-1)!.next) pages.push(await loadPage(params, { kind: 'older', cursor: c(pages.at(-1)!.next) }, now));
    const up = [await loadPage(params, { kind: 'newer', cursor: c(pages.at(-1)!.previous) }, now)];
    while (up.at(-1)!.previous) up.push(await loadPage(params, { kind: 'newer', cursor: c(up.at(-1)!.previous) }, now));
    const first = pages[0]!.rows[0]!, last = pages.at(-1)!.rows.at(-1)!;
    const range = await loadPage(params, { kind: 'range', from: c(`${last.resolvedDate}_${last.id}`), to: c(`${first.resolvedDate}_${first.id}`) }, now);
    return { down: pages.map(shape), up: up.map(shape), range: shape(range) };
  };
  const plain = await walk({});
  expect(plain.down).toHaveLength(3);
  expect(await walk(q)).toEqual(plain);
});
