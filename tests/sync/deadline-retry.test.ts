/** Independent C1–C6 checks for the test-only deadline transport retry.
 * Execute the real helper declarations, not a second implementation. Router I/O
 * is stubbed; the cleanup check uses invented rows in a rolled-back transaction. */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import type { Sql } from 'postgres';
import { connect, inRolledBackTransaction } from '../rls/support.ts';

const path = 'tests/sync/deadline.test.ts';
const source = readFileSync(path, 'utf8');
const parse = (text: string) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
function declaration(name: string) {
  const tree = parse(source);
  const node = tree.statements.find(n =>
    ((ts.isClassDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name?.text === name) ||
    (ts.isVariableStatement(n) && n.declarationList.declarations.some(d => d.name.getText(tree) === name)));
  if (!node) throw new Error(`Missing declaration: ${name}`);
  return node.getText(tree);
}
function testBlock(text: string, name: string) {
  const tree = parse(text); let result = '';
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text.startsWith(name)) result = node.getText(tree);
    ts.forEachChild(node, visit);
  }
  visit(tree); return result;
}
function harness(responses: (() => Response)[] = [], database?: Sql) {
  const fetch = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error('Unexpected extra request');
    return next();
  });
  const warn = vi.fn(); const ready = vi.fn(async () => {}); const closed = vi.fn();
  const clean = vi.fn(async () => {});
  const names = ['EdgeTransportError', 'retryTransport', 'invoke', ...(database ? ['cleanup', 'fixture'] : [])];
  const code = `let bank={closeAllConnections:closed}, seen=[], ids=[], baselineRuns=[];
    const trigger='invented', runtimeUrl='http://127.0.0.1:54392', container='invented';
    ${names.map(declaration).join('\n')}
    globalThis.api={retryTransport,invoke,EdgeTransportError,${database ? 'cleanup,fixture,' : ''}
      setBaseline: value=>{baselineRuns=value}, seen:()=>seen, ids:()=>ids};`;
  const context = { fetch, closed, sql: database, workerReady: ready, cleanup: clean,
    console: { warn }, performance, AbortSignal, crypto,
    execFileSync: () => 'invented log' };
  runInNewContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  const api = (context as unknown as { api: {
    retryTransport: (fn: () => Promise<void>) => () => Promise<void>;
    invoke: (deadline?: string | null, workerMs?: number) => Promise<{response: Response; body: {status?: string}}>;
    EdgeTransportError: new (message: string) => Error;
    cleanup: () => Promise<void>;
    fixture: (uid: string) => Promise<{id: string; account: string}>;
    setBaseline: (ids: string[]) => void;
    seen: () => URL[]; ids: () => string[];
  } }).api;
  return { ...api, fetch, warn, ready, closed, clean };
}
const empty503 = () => new Response(null, { status: 503 });
const good = () => Response.json({ status: 'completed' });

describe('deadline flake C1–C6 independent verifier', () => {
  // C1 (every `expect` of deadline.test.ts preserved, D4 post-run and the production-clock test byte-identical) was
  // checked once against b7a2b312 in .ai/review/d5-deadline-flake.verdict.md: 51 of 51. It is not a standing test, because
  // it would forbid every later edit of deadline.test.ts.

  it.each([
    ['503 with router body', () => new Response('test worker stopped', { status: 503 })],
    ['200 with wrong JSON body', () => Response.json({ status: 'wrong' })],
    ['200 with invalid JSON', () => new Response('wrong')],
    ['503 with whitespace body', () => new Response(' ', { status: 503 })],
    ['500 with empty body', () => new Response(null, { status: 500 })],
  ])('C2: %s fails at once, no rerun', async (_name, response) => {
    const h = harness([response, good]); let attempts = 0;
    await expect(h.retryTransport(async () => {
      attempts++; const r = await h.invoke();
      expect(r.response.status).toBe(200); expect(r.body.status).toBe('completed');
    })()).rejects.toThrow();
    expect(attempts).toBe(1); expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(h.warn).not.toHaveBeenCalled(); expect(h.clean).not.toHaveBeenCalled();
  });

  it('C2: an ordinary assertion failure is never retried', async () => {
    const h = harness(); let attempts = 0;
    await expect(h.retryTransport(async () => { attempts++; expect('invented defect').toBe('correct'); })()).rejects.toThrow();
    expect(attempts).toBe(1); expect(h.warn).not.toHaveBeenCalled();
  });

  it('C2: an empty 503 with an explicit worker cut is not retried', async () => {
    const h = harness([empty503, good]); let attempts = 0;
    await expect(h.retryTransport(async () => {
      attempts++; expect((await h.invoke('6500', 7000)).response.status).toBe(200);
    })()).rejects.toThrow();
    expect(attempts).toBe(1); expect(h.clean).not.toHaveBeenCalled();
  });

  it('C3: empty 503 then success retries exactly once, with cleanup before readiness', async () => {
    const h = harness([empty503, good]); let attempts = 0;
    await h.retryTransport(async () => { attempts++; expect((await h.invoke()).body.status).toBe('completed'); })();
    expect(attempts).toBe(2); expect(h.warn).toHaveBeenCalledTimes(1);
    expect(h.closed).toHaveBeenCalledTimes(1); expect(h.clean).toHaveBeenCalledTimes(1); expect(h.ready).toHaveBeenCalledTimes(1);
    expect(h.clean.mock.invocationCallOrder[0]).toBeLessThan(h.ready.mock.invocationCallOrder[0]!);
  });

  it('C3: a second empty 503 fails, no third attempt', async () => {
    const h = harness([empty503, empty503, good]); let attempts = 0;
    await expect(h.retryTransport(async () => { attempts++; await h.invoke(); })()).rejects.toBeInstanceOf(h.EdgeTransportError);
    expect(attempts).toBe(2); expect(h.fetch).toHaveBeenCalledTimes(2);
    expect(h.warn).toHaveBeenCalledTimes(1); expect(h.clean).toHaveBeenCalledTimes(1);
  });

  it('C2/C3: a later invoke restarts the entire two-call test; a subsequent assertion still fails', async () => {
    const h = harness([good, empty503, good, good]); let attempts = 0;
    await expect(h.retryTransport(async () => {
      attempts++; expect((await h.invoke()).body.status).toBe('completed');
      expect((await h.invoke()).body.status).toBe('completed');
      expect('real defect').toBe('correct');
    })()).rejects.toThrow();
    expect(attempts).toBe(2); expect(h.fetch).toHaveBeenCalledTimes(4); expect(h.clean).toHaveBeenCalledTimes(1);
  });

  it('C3: real cleanup removes fixture rows/accesses/runs before retry; repeated cleanup is safe', async () => {
    const sql = await connect();
    try {
      await inRolledBackTransaction(sql, async tx => {
        const h = harness([good, empty503, good, good], tx as unknown as Sql);
        const counts = async () => (await tx`select
          (select count(*)::int from public.bank_connections) connections,
          (select count(*)::int from public.accounts) accounts,
          (select count(*)::int from public.raw_payloads) raw,
          (select count(*)::int from public.transactions) transactions,
          (select count(*)::int from public.connection_accesses) accesses,
          (select count(*)::int from public.sync_runs) runs`)[0];
        const baseline = await counts();
        h.setBaseline((await tx`select id from public.sync_runs`).map(r => r.id));
        let attempts = 0;
        await h.retryTransport(async () => {
          attempts++; expect(await counts()).toEqual(baseline);
          expect(h.seen()).toEqual([]); expect(h.ids()).toEqual([]);
          const c = await h.fixture(`invented-retry-${attempts}`);
          const [raw] = await tx`insert into public.raw_payloads(connection_id,endpoint,page_index,payload,http_status)
            values(${c.id},'/invented',0,'{}',200) returning id`;
          await tx`insert into public.transactions(account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,raw_payload_id)
            values(${c.account},'invented-retry',current_date,current_date,'BOOK',123,'PLN','DBIT',${raw!.id})`;
          await tx`insert into public.connection_accesses(connection_id,accessed_at) values(${c.id},now())`;
          await tx`insert into public.sync_runs(status) values('failed')`;
          h.seen().push(new URL('http://stub/invented'));
          await h.invoke(); await h.invoke();
        })();
        expect(attempts).toBe(2);
        await h.cleanup(); await h.cleanup();
        expect(await counts()).toEqual(baseline);
      });
    } finally { await sql.end(); }
  });

  it('C5: D5 uses no override on both calls', () => {
    const d5 = testBlock(source, 'D5:');
    expect((d5.match(/invoke\(null\)/g) ?? []).length).toBe(2);
    expect(d5).not.toMatch(/invoke\(\)/);
  });

  it.each(['create', 'fetch', 'success'] as const)('C6: router %s preserves status/body and default deadline', async mode => {
    let serve: (r: Request) => Promise<Response> = async () => { throw new Error('not registered'); };
    const error = vi.fn(); let options: { envVars: [string, string][] } | undefined;
    const router = readFileSync('tests/sync/deadline-runtime/index.js', 'utf8');
    runInNewContext(router, {
      Deno: { serve: (fn: typeof serve) => { serve = fn; }, env: { toObject: () => ({ SYNC_TEST_RUN_DEADLINE_MS: '6500' }) } },
      EdgeRuntime: { userWorkers: { create: async (o: typeof options) => {
        options = o; if (mode === 'create') throw new Error('invented create failure');
        return { fetch: async () => { if (mode === 'fetch') throw new Error('invented fetch failure'); return new Response('invented worker body', { status: 202 }); } };
      } } }, URL, Response, console: { error },
    });
    const response = await serve(new Request('http://127.0.0.1/'));
    expect(response.status).toBe(mode === 'success' ? 202 : 503);
    expect(await response.text()).toBe(mode === 'success' ? 'invented worker body' : 'test worker stopped');
    expect(error).toHaveBeenCalledTimes(mode === 'success' ? 0 : 1);
    expect(options!.envVars.some(([name]) => name === 'SYNC_TEST_RUN_DEADLINE_MS')).toBe(false);
    const health = await serve(new Request('http://127.0.0.1/health'));
    expect(health.status).toBe(200); expect(await health.text()).toBe('ok');
  });
});
