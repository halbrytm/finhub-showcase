/** #264: actual local Edge → stub bank → persisted raw rows and Home reader. No real APIs. */
import { createServer, type Server } from 'node:http';
import type { Sql } from 'postgres';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { connect, dropUsers, realUser, snapshotPublic, type RealUser } from '../support/real-household.ts';
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from './local-edge-credentials.ts';
import type { SyncRunResult } from '../../supabase/functions/_shared/eb/syncRun.ts';
const seam = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => seam.client }));
import { loadHomeBanners, readHomeHealth } from '../../src/lib/health/data.ts';

let sql: Sql;
let server: Server;
let credentials: LocalEdgeCredentials;
let restore: (() => Promise<void>) | undefined;
let member: RealUser;
let requests: URL[] = [];
type Reply = { disconnect?: boolean; status?: number; body?: unknown };
let reply: (url: URL) => Reply = () => ({ body: { transactions: [] } });
const balances = { balances: [{ balance_type: 'ITAV', balance_amount: { amount: '321.09', currency: 'PLN' } }] };
beforeAll(async () => {
  sql = connect();
  // The local stack is for invented data only. No production connection string is accepted here.
  credentials = readLocalEdgeCredentials();
  member = await realUser(sql, { member: true, totp: true }); seam.client = member.client;
  restore = await snapshotPublic(sql);
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1:54390'); requests.push(url);
    const result = reply(url);
    if (result.disconnect) { req.socket.destroy(); return; }
    res.statusCode = result.status ?? 200; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(result.body));
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(54390, '0.0.0.0', resolve); });
}, 30000);
afterEach(async () => {
  if (restore) await restore(); requests = [];
});
afterAll(async () => {
  try { if (restore) await restore(); if (member) await dropUsers(sql, [member.id]); }
  finally { if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } if (sql) await sql.end({ timeout: 5 }); }
});
async function seed(resumed = false) {
  const [c] = await sql<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status, last_successful_sync_at, last_error)
    values ('Lazur', ${`invented-retry-${crypto.randomUUID()}`}, '2035-01-01', 'active', now() - interval '6 hours', 'network_error /invented/previous') returning id`;
  const uid = `invented-retry-${crypto.randomUUID()}`;
  const [a] = await sql<{ id: string }[]>`insert into public.accounts
    (connection_id, eb_account_uid, name, currency, resume_continuation_key, resume_date_from)
    values (${c!.id}, ${uid}, 'Invented retry account', 'PLN', ${resumed ? 'invented-resume' : null}, ${resumed ? '2026-01-01' : null}) returning id`;
  return { connectionId: c!.id, accountId: a!.id, uid };
}
async function sync() {
  const before = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map(r => r.id));
  const res = await fetch(`${credentials.functionsUrl}/sync`, { method: 'POST', headers: { apikey: credentials.publishableKey, 'x-finhub-sync-trigger': credentials.syncTriggerSecret } });
  expect(res.status).toBe(200);
  const result = await res.json() as Pick<SyncRunResult, 'status' | 'pagesFetched' | 'connectionOutcomes' | 'accessesClaimed'>;
  // runId / successfulConnectionIds are internal runSync results, not HTTP response fields.
  const created = (await sql<{ id: string }[]>`select id from public.sync_runs`).filter(r => !before.has(r.id));
  expect(created).toHaveLength(1);
  return { ...result, runId: created[0]!.id };
}
async function rawRows(id: string) {
  const rows = await sql<{ endpoint: string; page_index: number; http_status: number }[]>`select endpoint, page_index, http_status from public.raw_payloads where connection_id = ${id} order by endpoint, page_index`;
  expect(new Set(rows.map(r => `${r.endpoint}|${r.page_index}`)).size, 'R7 persisted page uniqueness').toBe(rows.length);
  return rows;
}
const isHold = (u: URL) => u.searchParams.get('transaction_status') === 'HOLD';

describe('#264 R4/R5/R6/R7/R9 local persistence', () => {
  it.each(['balances', 'transactions'] as const)('%s disconnect once then recover: clear last_error, one raw per page, Home quiet', async kind => {
    const f = await seed(); const endpoint = `/accounts/${f.uid}/${kind}`; let n = 0;
    reply = u => {
      if (!isHold(u) && u.pathname === endpoint && ++n === 1) return { disconnect: true };
      if (u.pathname.endsWith('/balances')) return { body: balances };
      if (isHold(u)) return { body: { transactions: [] } };
      return { body: { transactions: [], ...(u.searchParams.has('continuation_key') ? {} : { continuation_key: 'invented-next' }) } };
    };
    const r = await sync();
    expect(r.status).toBe('completed'); expect(r.pagesFetched).toBe(2); expect(r.accessesClaimed).toBe(1);
    const advancedIds = await sql<{ id: string }[]>`select id from public.bank_connections where id = ${f.connectionId}
      and last_successful_sync_at > now() - interval '1 minute'`;
    expect(advancedIds.map(row => row.id)).toEqual([f.connectionId]);
    expect(r.connectionOutcomes[0]?.retries).toEqual([{ endpoint, error_code: 'network_error', result: 'ok' }]);
    expect(r.connectionOutcomes[0]?.failures).toEqual([]);
    const attempts = requests.filter(u => u.pathname === endpoint && !isHold(u));
    expect(attempts).toHaveLength(kind === 'balances' ? 2 : 3);
    expect(attempts[1]?.href).toBe(attempts[0]?.href);
    expect(await rawRows(f.connectionId)).toEqual([
      { endpoint: `/accounts/${f.uid}/balances`, page_index: 0, http_status: 200 },
      { endpoint: `/accounts/${f.uid}/transactions`, page_index: 0, http_status: 200 },
      { endpoint: `/accounts/${f.uid}/transactions`, page_index: 1, http_status: 200 },
      { endpoint: `/accounts/${f.uid}/transactions/holds`, page_index: 0, http_status: 200 },
    ]);
    const [state] = await sql<{ last_error: string | null; advanced: boolean }[]>`select last_error, last_successful_sync_at > now() - interval '1 minute' as advanced from public.bank_connections where id = ${f.connectionId}`;
    expect(state).toEqual({ last_error: null, advanced: true });
    const [account] = await sql`select resume_continuation_key, resume_date_from from public.accounts where id = ${f.accountId}`;
    expect(account).toEqual({ resume_continuation_key: null, resume_date_from: null });
    const [balance] = await sql`select amount_minor::int from public.balances where account_id = ${f.accountId} and balance_type = 'ITAV'`;
    expect(balance).toEqual({ amount_minor: 32109 });
    const [access] = await sql`select count(*)::int as n from public.connection_accesses where connection_id = ${f.connectionId}`;
    expect(access?.n).toBe(1);
    const [run] = await sql`select connection_outcomes from public.sync_runs where id = ${r.runId}`;
    expect(run?.connection_outcomes).toEqual(r.connectionOutcomes);
    const home = await readHomeHealth();
    expect(home.sync[0]).toMatchObject({ kind: 'none', banner: null }); expect(home.health.alarm).toBe(false);
    expect(await loadHomeBanners()).toEqual([]);
  });
  it.each(['http_400', 'network_error'] as const)('resumed page: disconnect then %s preserves existing resume rule in database', async code => {
    const f = await seed(true); const endpoint = `/accounts/${f.uid}/transactions`; let n = 0;
    reply = u => u.pathname.endsWith('/balances') ? { body: balances } : isHold(u) ? { body: { transactions: [] } }
      : ++n === 1 || code === 'network_error' ? { disconnect: true } : { status: 400, body: { code: 'ASPSP_ERROR' } };
    const r = await sync();
    const attempts = requests.filter(u => u.pathname === endpoint && !isHold(u));
    expect(attempts).toHaveLength(2); expect(attempts[1]?.href).toBe(attempts[0]?.href);
    expect(attempts[0]?.searchParams.get('continuation_key')).toBe('invented-resume');
    expect(attempts[0]?.searchParams.get('date_from')).toBe('2026-01-01');
    const [account] = await sql`select resume_continuation_key, resume_date_from::text from public.accounts where id = ${f.accountId}`;
    expect(account).toEqual({ resume_continuation_key: code === 'http_400' ? null : 'invented-resume', resume_date_from: code === 'http_400' ? null : '2026-01-01' });
    expect(r.connectionOutcomes[0]?.retries).toEqual([{ endpoint, error_code: 'network_error', result: code }]);
    expect(r.connectionOutcomes[0]?.failures).toEqual([{ error_code: code, endpoint }]);
    const rows = await rawRows(f.connectionId);
    expect(rows.filter(row => row.endpoint === endpoint)).toHaveLength(code === 'http_400' ? 1 : 0);
    expect((await sql`select last_error from public.bank_connections where id = ${f.connectionId}`)[0]?.last_error).toBe(`${code} ${endpoint}`);
  });
  it('hold transport failure is one request, no retry record, connection remains successful', async () => {
    const f = await seed();
    reply = u => isHold(u) ? { disconnect: true } : { body: u.pathname.endsWith('/balances') ? balances : { transactions: [] } };
    const r = await sync();
    expect(requests.filter(isHold)).toHaveLength(1); expect(r.status).toBe('completed');
    expect(r.connectionOutcomes[0]).not.toHaveProperty('retries');
    expect(r.connectionOutcomes[0]?.holds?.failures).toEqual([{ error_code: 'network_error', endpoint: `/accounts/${f.uid}/transactions/holds` }]);
    expect((await sql`select last_error from public.bank_connections where id = ${f.connectionId}`)[0]?.last_error).toBeNull();
    await rawRows(f.connectionId);
  });
});
