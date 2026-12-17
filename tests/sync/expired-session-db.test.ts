/** X1/X4/X5 via real local I/O. Invented fixtures are explicitly deleted, including runs/accesses. */
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import ts from 'typescript';
import type { Sql } from 'postgres';
import { beforeAll, beforeEach, afterAll, afterEach, describe, expect, it } from 'vitest';
import { connect } from '../rls/support.ts';
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from './local-edge-credentials.ts';
import type { ConnectionToSync, SyncRunResult } from '../../supabase/functions/_shared/eb/syncRun.ts';

// Execute the actual private ports, not a copied query. Only the two function declarations are
// compiled; importing index.ts would run Deno.serve. Both use a real supabase-js local client.
function loadRealPorts(): {
  markConnectionRejected(client: SupabaseClient, id: string): Promise<void>;
  listActiveConnections(client: SupabaseClient, id: string | null, names: Map<string, string>): Promise<ConnectionToSync[]>;
} {
  const source = readFileSync(new URL('../../supabase/functions/sync/index.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  const names = ['markConnectionRejected', 'listActiveConnections'];
  const declarations = ast.statements.filter(s => ts.isFunctionDeclaration(s) && names.includes(s.name?.text ?? ''));
  if (declarations.length !== names.length) throw Error('real port declarations not found');
  const js = ts.transpileModule(declarations.map(d => d.getText(ast)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return new Function(`${js}\nreturn { ${names.join(', ')} };`)() as ReturnType<typeof loadRealPorts>;
}
const real = loadRealPorts();
const body401 = { code: 401, error: 'EXPIRED_SESSION', detail: null, message: 'Session is expired' };
let sql: Sql, client: SupabaseClient, credentials: LocalEdgeCredentials, server: Server;
const ids = new Set<string>(), runs = new Set<string>();
const requests: string[] = [];
let baselineRuns = new Set<string>();
let answer: (url: URL) => Promise<{ status: number; body: unknown }>;

beforeAll(async () => {
  sql = await connect(); credentials = readLocalEdgeCredentials();
  const status = JSON.parse(execFileSync('node_modules/.bin/supabase', ['status', '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })) as { SERVICE_ROLE_KEY: string };
  client = createClient('http://127.0.0.1:54321', status.SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1:54390');
      requests.push(`${url.pathname}${url.searchParams.get('transaction_status') === 'HOLD' ? '/holds' : ''}`);
      const reply = await answer(url);
      response.writeHead(reply.status, { 'content-type': 'application/json' }); response.end(JSON.stringify(reply.body));
    })().catch(() => { response.writeHead(500); response.end('{}'); });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(54390, '0.0.0.0', resolve); });
});
beforeEach(async () => { baselineRuns = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map(r => r.id)); });
afterEach(async () => {
  for (const r of await sql<{ id: string }[]>`select id from public.sync_runs`) if (!baselineRuns.has(r.id)) runs.add(r.id);
  for (const id of ids) {
    // Also discover a run if an assertion fails before its response is consumed.
    const found = await sql<{ id: string }[]>`select id from public.sync_runs where connection_outcomes::text like ${'%' + id + '%'}`;
    for (const r of found) runs.add(r.id);
    await sql`delete from public.transactions where account_id in (select id from public.accounts where connection_id = ${id})`;
    await sql`delete from public.balances where account_id in (select id from public.accounts where connection_id = ${id})`;
    await sql`delete from public.raw_payloads where connection_id = ${id}`;
    await sql`delete from public.connection_accesses where connection_id = ${id}`;
    await sql`delete from public.accounts where connection_id = ${id}`;
    await sql`delete from public.bank_connections where id = ${id}`;
  }
  for (const id of runs) await sql`delete from public.sync_runs where id = ${id}`;
  ids.clear(); runs.clear(); requests.length = 0;
});
afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (sql) await sql.end({ timeout: 5 });
});
async function seed(status = 'active') {
  const [c] = await sql<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status, last_successful_sync_at)
    values ('Lazur', ${'invented-expired-' + crypto.randomUUID()}, '2099-01-01', ${status}, '2026-01-01') returning id`;
  if (!c) throw Error('fixture missing'); ids.add(c.id);
  const uid = `invented-uid-${crypto.randomUUID()}`;
  await sql`insert into public.accounts (connection_id, eb_account_uid, name, currency)
    values (${c.id}, ${uid}, 'Invented expired-session account', 'PLN')`;
  return { id: c.id, uid };
}
async function snapshot(id: string) {
  const [row] = await sql<{ status: string; version: string; last_successful_sync_at: Date; last_error: unknown }[]>`
    select status, xmin::text as version, last_successful_sync_at, last_error from public.bank_connections where id = ${id}`;
  return row!;
}
async function sync(id: string) {
  const response = await fetch(`${credentials.functionsUrl}/sync`, { method: 'POST',
    headers: { apikey: credentials.publishableKey, 'x-finhub-sync-trigger': credentials.syncTriggerSecret, 'content-type': 'application/json' },
    body: JSON.stringify({ connection_id: id }) });
  expect(response.status).toBe(200);
  return await response.json() as Pick<SyncRunResult, 'status' | 'pagesFetched' | 'connectionOutcomes' | 'accessesClaimed'>;
}

describe('expired session local database', () => {
  it('X4 actual port: active only; inactive rows and other ids untouched, including xmin', async () => {
    const active = await seed(), expired = await seed('expired'), rejected = await seed('rejected'), other = await seed();
    const unchanged = await Promise.all([expired, rejected, other].map(c => snapshot(c.id)));
    for (const c of [active, expired, rejected]) await real.markConnectionRejected(client, c.id);
    expect((await snapshot(active.id)).status).toBe('rejected');
    expect(await Promise.all([expired, rejected, other].map(c => snapshot(c.id)))).toEqual(unchanged);
    const before = await snapshot(active.id);
    await real.markConnectionRejected(client, active.id);
    expect(await snapshot(active.id)).toEqual(before);
  });

  it('X5 actual list excludes rejected/expired of same bank, so only active gets a claim', async () => {
    const old = await seed('expired'), rejected = await seed('rejected'), active = await seed();
    const names = new Map<string, string>();
    const listed = await real.listActiveConnections(client, null, names);
    expect(listed.map(c => c.id)).toContain(active.id);
    expect(listed.map(c => c.id)).not.toContain(old.id);
    expect(listed.map(c => c.id)).not.toContain(rejected.id);
    expect(await real.listActiveConnections(client, rejected.id, new Map())).toEqual([]);
    answer = async url => ({ status: 200, body: url.pathname.endsWith('/balances') ? { balances: [] } : { transactions: [] } });
    const r = await sync(rejected.id);
    expect(r.status).toBe('nothing_synced'); expect(r.accessesClaimed).toBe(0); expect(requests).toEqual([]);
    const accesses = await sql`select id from public.connection_accesses where connection_id = ${rejected.id}`;
    expect(accesses).toEqual([]);
  });

  it.each(['balances', 'booked', 'hold'] as const)('X1/X5 real HTTP %s: body reaches detector; next run makes no access', async kind => {
    const c = await seed(); const before = await snapshot(c.id);
    answer = async url => {
      const k = url.pathname.endsWith('/balances') ? 'balances' : url.searchParams.get('transaction_status') === 'HOLD' ? 'hold' : 'booked';
      return { status: k === kind ? 401 : 200, body: k === kind ? body401 : k === 'balances' ? { balances: [] } : { transactions: [] } };
    };
    const first = await sync(c.id);
    expect(first.status).toBe('failed');
    expect(first.connectionOutcomes[0]?.failures).toEqual([expect.objectContaining({ error_code: 'http_401' })]);
    const after = await snapshot(c.id);
    expect(after.status).toBe('rejected');
    expect(after.last_successful_sync_at).toEqual(before.last_successful_sync_at);
    expect(JSON.stringify(after.last_error)).toContain('http_401');
    const firstRequests = [...requests];
    expect(firstRequests.at(-1)).toBe(`/accounts/${c.uid}/${kind === 'balances' ? 'balances' : kind === 'hold' ? 'transactions/holds' : 'transactions'}`);
    const second = await sync(c.id);
    expect(second.status).toBe('nothing_synced'); expect(second.accessesClaimed).toBe(0);
    expect(requests).toEqual(firstRequests);
    const [accesses] = await sql<{ n: number }[]>`select count(*)::int as n from public.connection_accesses where connection_id = ${c.id}`;
    expect(accesses?.n).toBe(1);
  });
});
