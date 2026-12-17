/** #154 verifier: D1–D8, invented data only. HTTP tests use the unchanged function in
 * the local Edge Runtime image, isolated from the normal router so no .env is edited.
 * Committed fixtures are explicitly removed, locks rolled back, container removed. */
import { execFileSync } from 'node:child_process';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import type { Sql } from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from './local-edge-credentials.ts';
import { connect } from '../rls/support.ts';

const container = `finhub-deadline-verifier-${process.pid}`;
const runtimeUrl = 'http://127.0.0.1:54392';
let sql: Sql;
let bank: Server;
let trigger: string;
let credentials: LocalEdgeCredentials;
let seen: URL[] = [];
let handler: (url: URL, response: ServerResponse) => void;
const ids: string[] = [];
let baselineRuns: string[] = [];
let countsBefore: Record<string, number>;
async function publicCounts() {
  const counts: Record<string, number> = {};
  for (const {name} of await sql<{name:string}[]>`select tablename name from pg_tables where schemaname='public'`) {
    counts[name] = Number((await sql.unsafe(`select count(*)::int n from public."${name}"`))[0]!.n);
  }
  return counts;
}
const docker = (args: string[], env = process.env) => execFileSync('docker', args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
// The test Edge runtime itself (not the sync, not the router) sometimes answers a call with an EMPTY 503 after the
// sync's own time (ship-checks and full runs of 2026-12-12 and -14, "connection aborted" in the container log; the sync
// and the router logged no error). Every other 503 here carries the router's "test worker stopped" or D4's own cut.
// Such an answer says nothing about the sync's behaviour, so the whole test is run once more from clean fixtures;
// every assertion stays as it was and any other failure fails at once. The rerun is logged, never silent.
class EdgeTransportError extends Error {}
const retryTransport = (fn: () => Promise<void>) => async () => {
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); } catch (error) {
      if (!(error instanceof EdgeTransportError) || attempt >= 2) throw error;
      console.warn(`deadline test: ${error.message}; running the test once more from clean fixtures`);
      bank?.closeAllConnections(); seen = []; await cleanup(); await workerReady();
    }
  }
};
const itRetry = (name: string, fn: () => Promise<void>, timeout: number) => it(name, retryTransport(fn), timeout);
const reply = (res: ServerResponse, body: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));

beforeAll(async () => {
  sql = await connect();
  expect((await sql`select count(*)::int n from public.bank_connections`)[0]!.n, 'local stack must be empty').toBe(0);
  countsBefore = await publicCounts();
  baselineRuns = (await sql<{id: string}[]>`select id from public.sync_runs`).map(r => r.id);
  // Read only the local throwaway environment, never any owner credential file.
  const raw = docker(['exec', 'supabase_edge_runtime_FinHubClaude', 'env']);
  const local = Object.fromEntries(raw.trim().split('\n').map(line => { const i = line.indexOf('='); return [line.slice(0, i), line.slice(i + 1)]; }));
  expect(local.EB_BASE_URL).toMatch(/^http:\/\/host\.(docker|orb)\.internal:54390$/);
  trigger = local.SYNC_TRIGGER_SECRET!;
  expect(local.SYNC_TEST_RUN_DEADLINE_MS).toBeUndefined();
  credentials = readLocalEdgeCredentials();
  const allowed = ['EB_BASE_URL', 'EB_APP_ID', 'EB_PRIVATE_KEY_PEM', 'SYNC_TRIGGER_SECRET', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
  const env = { ...process.env, ...Object.fromEntries(allowed.map(k => [k, local[k]])) };
  const image = docker(['inspect', 'supabase_edge_runtime_FinHubClaude', '--format', '{{.Config.Image}}']).trim();
  docker(['run', '-d', '--name', container, '--network', 'supabase_network_FinHubClaude', '-p', '127.0.0.1:54392:8081',
    '-v', `${resolve('supabase/functions')}:/functions:ro`, '-v', `${resolve('tests/sync/deadline-runtime')}:/verifier:ro`,
    '-v', 'supabase_edge_runtime_FinHubClaude:/root/.cache/deno',
    ...allowed.flatMap(k => ['-e', k]), '--entrypoint', 'edge-runtime', image,
    'start', '--main-service=/verifier', '--port=8081', '--policy=oneshot'], env);
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${runtimeUrl}/health`).then(r => r.ok).catch(() => false)) break;
    await delay(100);
  }
  expect((await fetch(`${runtimeUrl}/health`)).ok).toBe(true);
  await workerReady();
  bank = createServer((req, res) => { const url = new URL(req.url!, 'http://stub'); seen.push(url); handler(url, res); });
  await new Promise<void>(r => bank.listen(54390, '0.0.0.0', r));
}, 60_000);

// The router answers /health itself, so a green /health says nothing about whether a sync worker can
// start: under full-suite load the router's `catch` answered 503 "test worker stopped" to a real call
// (D2/D4, 2026-10-30). Readiness is therefore a call that makes the router start a real worker and
// reach the sync's own trigger check: no trigger header, so the worker answers 403 before it touches the
// database or the bank (no access spent, no run row). Bounded retry on the probe only; the assertions
// of each test run exactly once.
async function workerReady() {
  let last = 'no answer';
  for (let attempt = 0; attempt < 15; attempt++) {
    const answer = await fetch(runtimeUrl, { method: 'POST', signal: AbortSignal.timeout(20_000) })
      .then(async r => ({ status: r.status, text: await r.text() }))
      .catch((e: Error) => ({ status: 0, text: String(e.message) }));
    if (answer.status === 403) return;
    last = `${answer.status} ${answer.text.slice(0, 80)}`;
    await delay(1000);
  }
  throw new Error(`the Edge test worker never became ready: ${last}`);
}
beforeEach(async () => { await workerReady(); }, 60_000);

async function cleanup() {
  for (const id of ids.splice(0)) {
    await sql`delete from public.activity_log where entity_id in (select id::text from public.transactions where account_id in (select id from public.accounts where connection_id=${id}))`;
    await sql`delete from public.transactions where account_id in (select id from public.accounts where connection_id=${id})`;
    await sql`delete from public.raw_payloads where connection_id=${id}`;
    await sql`delete from public.connection_accesses where connection_id=${id}`;
    await sql`delete from public.accounts where connection_id=${id}`;
    await sql`delete from public.bank_connections where id=${id}`;
  }
  if (sql) await sql`delete from public.sync_runs where not (id = any(${baselineRuns}::uuid[]))`;
}
afterEach(async (context) => {
  if (context.task.result?.state === 'fail') console.error(execFileSync('sh',['-c',`docker logs --tail 35 ${container} 2>&1`],{encoding:'utf8'}));
  bank?.closeAllConnections();
  seen = [];
  await cleanup();
});
afterAll(async () => {
  try { docker(['rm', '-f', container]); } finally {
    if (bank) { bank.closeAllConnections(); await new Promise<void>(r => bank.close(() => r())); }
    if (sql) { try { expect(await publicCounts()).toEqual(countsBefore); } finally { await sql.end(); } }
  }
});

async function fixture(uid: string, last: string | null = null, created = '2020-01-01') {
  const [c] = await sql`insert into public.bank_connections (institution_name,eb_session_id,consent_valid_until,status,last_successful_sync_at,created_at)
    values ('Lazur',${crypto.randomUUID()},'2099-01-01','active',${last},${created}) returning id`;
  ids.push(c!.id);
  const [a] = await sql`insert into public.accounts(connection_id,eb_account_uid,name,currency) values(${c!.id},${uid},'Invented deadline account','PLN') returning id`;
  return { id: c!.id as string, account: a!.id as string, uid };
}
async function invoke(deadline: string | null = '6500', workerMs?: number) {
  const start = performance.now();
  const response = await fetch(runtimeUrl, { method: 'POST', headers: {
    'x-finhub-sync-trigger': trigger,
    ...(deadline === null ? {} : { 'x-test-deadline': deadline }),
    ...(workerMs ? { 'x-test-worker-ms': String(workerMs) } : {}),
  }, signal: AbortSignal.timeout(145_000) });
  const text = await response.text();
  if (response.status === 503 && text === '' && !workerMs) {
    throw new EdgeTransportError(`empty 503 after ${Math.round(performance.now() - start)} ms; container log: ${execFileSync('sh',['-c',`docker logs --tail 20 ${container} 2>&1`],{encoding:'utf8'}).trim().slice(-600)}`);
  }
  return { response, body: response.ok ? JSON.parse(text) : text, elapsed: performance.now() - start };
}
async function latest() { return (await sql`select * from public.sync_runs order by started_at desc limit 1`)[0]!; }

describe('#154 HTTP slow/hanging bank', () => {
  itRetry('D1–D4: hanging balances terminate, second connection spends no access', async () => {
    const first = await fixture('deadline-balances-a'); const second = await fixture('deadline-balances-b', '2025-01-01');
    handler = () => {};
    const { response, body, elapsed } = await invoke();
    expect(response.status).toBe(200); expect(body.status).toBe('failed');
    expect(elapsed).toBeLessThan(10000);
    expect(seen.map(u => u.pathname)).toEqual([`/accounts/${first.uid}/balances`]);
    expect(body.connectionOutcomes.map((o: {failures: unknown[]}) => o.failures)).toEqual([
      [{error_code:'time_budget',endpoint:`/accounts/${first.uid}/balances`}],
      [{error_code:'time_budget',endpoint:`/accounts/${second.uid}/balances`}],
    ]);
    expect((await sql`select connection_id from public.connection_accesses`).map(r=>r.connection_id)).toEqual([first.id]);
    expect((await latest()).status).toBe('failed'); expect((await latest()).finished_at).not.toBeNull();
  }, 40000);

  itRetry('D2/D4: stored page and continuation survive a hanging next page; no holds; next run resumes', async () => {
    const c = await fixture('deadline-page');
    handler = (url,res) => {
      if (url.pathname.endsWith('/balances')) reply(res,{balances:[]});
      else if (!url.searchParams.has('continuation_key')) reply(res,{transactions:[],continuation_key:'invented-next'});
    };
    const cut = await invoke();
    expect(cut.response.status).toBe(200); expect(cut.body.status).toBe('failed');
    expect(cut.body.pagesFetched).toBe(1);
    expect(cut.body.connectionOutcomes[0].failures).toEqual([{error_code:'time_budget',endpoint:`/accounts/${c.uid}/transactions`}]);
    expect(seen.some(u=>u.searchParams.has('transaction_status'))).toBe(false);
    expect((await sql`select resume_continuation_key from public.accounts where id=${c.account}`)[0]!.resume_continuation_key).toBe('invented-next');
    expect((await sql`select count(*)::int n from public.raw_payloads where endpoint=${`/accounts/${c.uid}/transactions`}`)[0]!.n).toBe(1);
    expect((await latest()).status).toBe('failed');
    seen=[]; handler=(url,res)=>reply(res,url.pathname.endsWith('/balances')?{balances:[]}:{transactions:[]});
    expect((await invoke()).body.status).toBe('completed');
    const booked = seen.find(u=>u.pathname.endsWith('/transactions')&&!u.searchParams.has('transaction_status'))!;
    expect(booked.searchParams.get('continuation_key')).toBe('invented-next');
    expect((await sql`select resume_continuation_key from public.accounts where id=${c.account}`)[0]!.resume_continuation_key).toBeNull();
  }, 40000);

  itRetry('D2/D4: hanging holds record their endpoint, preserve booked success and finish', async () => {
    const c=await fixture('deadline-hold');
    handler=(url,res)=>{ if(!url.searchParams.has('transaction_status')) reply(res,url.pathname.endsWith('/balances')?{balances:[]}:{transactions:[]}); };
    const result=await invoke();
    expect(result.response.status).toBe(200); expect(result.body.status).toBe('completed');
    expect(result.body.connectionOutcomes[0].holds.failures).toEqual([{error_code:'time_budget',endpoint:`/accounts/${c.uid}/transactions/holds`}]);
    expect((await latest()).status).toBe('completed');
  }, 40000);


  itRetry('D1/D2/D4: headers arriving do not disable the deadline while a page body hangs',async()=>{
    const c=await fixture('deadline-stream');
    handler=(url,res)=>{
      if(url.pathname.endsWith('/balances')) reply(res,{balances:[]});
      else { res.writeHead(200,{'content-type':'application/json'}); res.write('{"transactions":['); }
    };
    const result=await invoke();
    expect(result.response.status).toBe(200);expect(result.body.status).toBe('failed');expect(result.elapsed).toBeLessThan(10000);
    expect(result.body.connectionOutcomes[0].failures).toEqual([{error_code:'time_budget',endpoint:`/accounts/${c.uid}/transactions`}]);
    expect((await latest()).status).toBe('failed');
  }, 40000);

  itRetry('D5: null/oldest first, stable created_at/id ties, missed bank first next run', async () => {
    const recent=await fixture('deadline-recent','2025-06-01');
    const old=await fixture('deadline-old','2025-01-01');
    const nullNew=await fixture('deadline-null-new',null,'2021-01-01');
    const nullOld=await fixture('deadline-null-old',null,'2020-01-01');
    // The ordering is the whole point here; the short test deadline lets a request start only in the first 1.5 s
    // of the run (5 s minimum budget of 6.5 s), a limit that has nothing to do with order. No override: the 120 s deadline.
    handler=(url,res)=>reply(res,url.pathname.endsWith('/balances')?{balances:[]}:{transactions:[]});
    expect((await invoke(null)).body.status).toBe('completed');
    expect(seen.filter(u=>u.pathname.endsWith('/balances')).map(u=>u.pathname.split('/')[2])).toEqual([nullOld.uid,nullNew.uid,old.uid,recent.uid]);
    // The previous run missed this bank; its last-success time stays oldest.
    await sql`update public.bank_connections set last_successful_sync_at=null where id=${old.id}`;
    seen=[]; expect((await invoke(null)).body.status).toBe('completed');
    const tied=[recent,nullNew,nullOld].sort((a,b)=> a===nullNew?1:b===nullNew?-1:a.id.localeCompare(b.id));
    expect(seen.filter(u=>u.pathname.endsWith('/balances')).map(u=>u.pathname.split('/')[2])).toEqual([old.uid,...tied.map(c=>c.uid)]);
  }, 40000);

  it('D4: a worker cut during post-run pairing cannot leave its row running or lose success',async()=>{
    const c=await fixture('deadline-postrun');
    const day=new Date().toISOString().slice(0,10);
    const merchantless={entry_reference:'invented-deadline-counter',status:'BOOK',booking_date:day,transaction_date:day,
      transaction_amount:{amount:'12.34',currency:'PLN'},credit_debit_indicator:'DBIT',remittance_information:[]};
    handler=(url,res)=>reply(res,url.pathname.endsWith('/balances')?{balances:[]}:{transactions:url.searchParams.has('transaction_status')?[]:[merchantless]});
    // ACCESS EXCLUSIVE blocks the post-run switch SELECT only, not the sync writes.
    // The worker's lifetime runs from its creation, the module compile included (`noModuleCache`): under a full
    // suite 2 s ran out before the sync reached the blocked SELECT, and the lock wait was never seen (ship-check of
    // 0202b76e, 2026-12-07). The cut must also land before the local `authenticator` role's `lock_timeout` (8 s, set
    // by the Supabase Postgres image, not by a migration) ends the blocked SELECT, which the pairing step catches,
    // and the run then answers 200 (10 s failed 3/3, 2026-12-11). Any lifetime under 8 s is cut while still blocked,
    // wherever the SELECT started; 7 s leaves the most room for the compile. The wait below lasts until the lock
    // wait is seen or the worker is gone.
    const WORKER_MS=7_000;
    await sql.begin(async tx=>{
      await tx`lock table public.pairing_settings in access exclusive mode`;
      const pending=invoke('6500',WORKER_MS);
      let settled=false; pending.then(()=>{settled=true;},()=>{settled=true;});
      for(const start=performance.now(); !settled && performance.now()-start<WORKER_MS+2000;) {
        const blocked=await sql`select 1 from pg_stat_activity where wait_event_type='Lock' and query like '%pairing_settings%'`;
        if(blocked.length) break;
        await delay(50);
      }
      expect((await sql`select 1 from pg_stat_activity where wait_event_type='Lock' and query like '%pairing_settings%'`).length).toBeGreaterThan(0);
      const row=await latest(); expect(row.status).toBe('completed'); expect(row.finished_at).not.toBeNull();
      expect(row.without_merchant_count).toBe(1);
      expect((await sql`select last_successful_sync_at from public.bank_connections where id=${c.id}`)[0]!.last_successful_sync_at).not.toBeNull();
      expect((await pending).response.status).toBe(503);
    });
    expect((await latest()).status).toBe('completed');
  },30000);

  it('D1/D4: production 120s deadline, no override, all bank requests hang',async()=>{
    const c=await fixture('deadline-production'); const second=await fixture('deadline-production-second','2025-01-01'); handler=()=>{};
    const start=performance.now();
    const response=await fetch(`${credentials.functionsUrl}/sync`,{method:'POST',headers:{apikey:credentials.publishableKey,'x-finhub-sync-trigger':trigger},signal:AbortSignal.timeout(140000)});
    const body=await response.json();
    const result={response,body,elapsed:performance.now()-start};
    console.log(`D1/D4 production-clock measurement: ${Math.round(result.elapsed)}ms, status=${body.status}`);
    expect(result.response.status).toBe(200); expect(result.elapsed).toBeGreaterThan(110000); expect(result.elapsed).toBeLessThan(125000);
    expect((await latest()).status).toBe('failed'); expect((await latest()).finished_at).not.toBeNull();
    expect(result.body.connectionOutcomes[0].failures).toContainEqual({error_code:'network_error',endpoint:`/accounts/${c.uid}/balances`});
    expect(result.body.connectionOutcomes[1].failures).toContainEqual({error_code:'time_budget',endpoint:`/accounts/${second.uid}/balances`});
  },135000);
});
