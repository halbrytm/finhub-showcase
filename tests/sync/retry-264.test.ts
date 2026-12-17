/** #264 R1–R9: independent acceptance examples, invented fixtures, no I/O. */
import { vi, describe, expect, it } from 'vitest';
import { runSync, type ConnectionToSync, type SyncRunPorts } from '../../supabase/functions/_shared/eb/syncRun.ts';
import { RawPageStoredError } from '../../supabase/functions/_shared/eb/pageChain.ts';
import { postRunStepMayStart } from '../../supabase/functions/_shared/eb/deadline.ts';
import { bankSyncContexts, syncRunFromRow } from '../../supabase/functions/_shared/health/syncReadings.ts';
import { decideSyncFailures } from '../../supabase/functions/_shared/notify/syncFailure.ts';

const at = '2030-01-01T06:00:01Z';
const network = { ok: false, errorCode: 'network_error' } as const;
const goodBalances = { ok: true, body: { balances: [] }, httpStatus: 200 } as const;
const goodPage = { ok: true, body: { transactions: [] }, httpStatus: 200 } as const;
type Kind = 'balances' | 'booked' | 'hold';
type Request = { kind: Kind; accountUid: string; timeoutMs: number; dateFrom?: string; continuationKey?: string | null; transactionStatus?: 'HOLD' | null };
type Answer = Awaited<ReturnType<SyncRunPorts['fetchPage']>>;
function connection(id = 'one', count = 1): ConnectionToSync {
  return { id, institutionName: 'Lazur', lastSuccessfulSyncAt: new Date('2029-12-31T19:00:01Z'), consentValidUntil: new Date('2035-01-01'),
    accounts: Array.from({ length: count }, (_, i) => ({ id: `${id}-a${i}`, ebAccountUid: `${id}-u${i}`, product: null, resumeContinuationKey: null, resumeDateFrom: null })) };
}
function memory(connections = [connection()]) {
  let time = 0;
  const requests: Request[] = [];
  const raw: Parameters<SyncRunPorts['storeRawPayload']>[0][] = [];
  const failures: Parameters<SyncRunPorts['recordConnectionFailure']>[0][] = [];
  const resumes: Parameters<SyncRunPorts['updateAccountResumeState']>[0][] = [];
  const finishes: Parameters<SyncRunPorts['finishRun']>[0][] = [];
  const balances: Parameters<SyncRunPorts['storeAccountBalances']>[0][] = [];
  const claims: string[] = [];
  const w = {
    requests, raw, failures, resumes, finishes, balances, claims, connections,
    time: () => time, setTime: (ms: number) => { time = ms; },
    answer: async (p: Request): Promise<Answer> => p.kind === 'balances' ? goodBalances : goodPage,
  };
  const send = async (p: Request) => { requests.push({ ...p }); return w.answer(p); };
  const ports: SyncRunPorts = {
    now: () => new Date(at), elapsedMs: () => time,
    createRun: async () => 'invented-retry-run', listActiveConnections: async () => connections,
    markConnectionRejected: vi.fn(async () => {}),
    markConnectionExpired: async () => {}, claimConnectionAccess: async id => { claims.push(id); return { allowed: true }; },
    fetchBalances: p => send({ ...p, kind: 'balances' }) as ReturnType<SyncRunPorts['fetchBalances']>,
    fetchPage: p => send({ ...p, kind: p.transactionStatus === 'HOLD' ? 'hold' : 'booked' }),
    storeRawPayload: async p => { raw.push(p); return { ok: true }; },
    storeAccountBalances: async p => { balances.push(p); }, recordConnectionFailure: async p => { failures.push(p); },
    updateAccountResumeState: async p => { resumes.push(p); }, finishRun: async p => { finishes.push(p); },
    holdsEnabled: false, readPendingHolds: async () => [], readHoldPools: async () => ({ holds: [], booked: [] }),
    pairHold: async () => {}, expireHolds: async () => {},
  };
  return { ...w, ports, get answer() { return w.answer; }, set answer(fn) { w.answer = fn; } };
}
type World = ReturnType<typeof memory>;
const path = (kind: Kind, uid = 'one-u0') => `/accounts/${uid}/${kind === 'balances' ? 'balances' : kind === 'hold' ? 'transactions/holds' : 'transactions'}`;
const record = (kind: Kind, result = 'ok', uid = 'one-u0') => ({ endpoint: path(kind, uid), error_code: 'network_error', result });
async function execute(w: World) {
  const result = await runSync(w.ports);
  // R7: every attempted page index has at most one raw row, in EVERY scenario below.
  const keys = w.raw.map(p => `${p.connectionId}|${p.endpoint}|${p.pageIndex}`);
  expect(new Set(keys).size, 'R7: no duplicate raw page after a retry').toBe(keys.length);
  // AC60 and R4/R6: every reported failure has its matching last_error write.
  expect(result.connectionOutcomes.flatMap(o => o.failures.map(f => ({ connectionId: o.connection_id, errorCode: f.error_code, endpoint: f.endpoint })))).toEqual(w.failures);
  expect(w.finishes).toEqual([{ runId: result.runId, status: result.status, pagesFetched: result.pagesFetched, connectionOutcomes: result.connectionOutcomes, accessCount: result.accessesClaimed }]);
  return result;
}
function failOnce(w: World, kind: Kind, second: Answer = kind === 'balances' ? goodBalances : goodPage) {
  let n = 0;
  w.answer = async p => p.kind === kind ? (++n === 1 ? network : second) : p.kind === 'balances' ? goodBalances : goodPage;
}

describe('#264 R1 exact guard, both kinds', () => {
  for (const kind of ['balances', 'booked'] as const) {
    it.each([60000, 59999, 59900])(`${kind}: remaining %i after first failure`, async remaining => {
      const w = memory();
      // Start at 62 s remaining; fast 2 s failure crosses the exact retry boundary.
      w.setTime(58000);
      let n = 0;
      w.answer = async p => {
        if (p.kind !== kind) return p.kind === 'balances' ? goodBalances : goodPage;
        if (++n === 1) { w.setTime(120000 - remaining); return network; }
        return kind === 'balances' ? goodBalances : goodPage;
      };
      const r = await execute(w);
      const calls = w.requests.filter(p => p.kind === kind);
      expect(calls).toHaveLength(remaining === 60000 ? 2 : 1);
      expect(calls[0]?.timeoutMs).toBe(30000);
      if (remaining === 60000) {
        expect(calls[1]).toEqual(calls[0]); expect(calls[1]?.timeoutMs).toBe(30000);
        const start = w.requests.findIndex(p => p.kind === kind);
        expect(w.requests[start + 1], 'retry is the immediate next bank call').toEqual(calls[0]);
        expect(r.connectionOutcomes[0]?.retries).toEqual([record(kind)]);
        expect(r.status).toBe('completed');
      } else {
        expect(r.connectionOutcomes[0]).not.toHaveProperty('retries');
        expect(w.failures).toEqual([{ connectionId: 'one', errorCode: 'network_error', endpoint: path(kind) }]);
      }
    });
    it(`${kind}: a full 30s retry at the boundary leaves 30s and D6 can still start`, async () => {
      const w = memory([connection('first'), connection('last')]); let n = 0;
      w.answer = async p => {
        // Earlier connection uses 30 s; the last account's first attempt uses another 30 s.
        if (p.accountUid === 'first-u0' && p.kind === 'booked') w.setTime(30000);
        if (p.accountUid === 'last-u0' && p.kind === kind) {
          if (++n === 1) { w.setTime(60000); return network; }
          expect(p.timeoutMs).toBe(30000); w.setTime(90000);
        }
        return p.kind === 'balances' ? goodBalances : goodPage;
      };
      const r = await execute(w);
      expect(r.successfulConnectionIds).toEqual(['first', 'last']);
      expect(r.connectionOutcomes[1]?.retries).toEqual([record(kind, 'ok', 'last-u0')]);
      expect(120000 - w.time()).toBe(30000); expect(postRunStepMayStart(w.time())).toBe(true);
    });
  }
});

const failures: Answer[] = [
  { ok: false, errorCode: 'http_400', httpStatus: 400, body: { code: 'ASPSP_ERROR' } },
  { ok: false, errorCode: 'http_500', httpStatus: 500, body: {} },
  { ok: false, errorCode: 'http_429', httpStatus: 429, body: {} },
  { ok: false, errorCode: 'body_read_failed', httpStatus: 200 },
  { ok: false, errorCode: 'invalid_json', httpStatus: 200, body: { raw_text: 'invented malformed body' } },
  { ok: false, errorCode: 'time_budget' },
];
describe('#264 R2/R6 only network_error, never a third attempt', () => {
  for (const kind of ['balances', 'booked'] as const) for (const failure of failures) {
    if (failure.ok) continue;
    it(`${kind}: first ${failure.errorCode} is not retried`, async () => {
      const w = memory(); w.answer = async p => p.kind === kind ? failure : p.kind === 'balances' ? goodBalances : goodPage;
      const r = await execute(w);
      expect(w.requests.filter(p => p.kind === kind)).toHaveLength(1);
      expect(r.connectionOutcomes[0]).not.toHaveProperty('retries');
      expect(w.failures).toEqual([{ connectionId: 'one', errorCode: failure.errorCode, endpoint: path(kind) }]);
    });
    it(`${kind}: retry ${failure.errorCode} is final and records its own code`, async () => {
      const w = memory(); failOnce(w, kind, failure);
      const r = await execute(w);
      expect(w.requests.filter(p => p.kind === kind)).toHaveLength(2);
      expect(r.connectionOutcomes[0]?.retries).toEqual([record(kind, failure.errorCode)]);
      expect(w.failures).toEqual([{ connectionId: 'one', errorCode: failure.errorCode, endpoint: path(kind) }]);
      const rows = w.raw.filter(p => p.endpoint === path(kind));
      expect(rows).toHaveLength(failure.body === undefined ? 0 : 1);
      expect(r.status).toBe('failed');
    });
  }
});

describe('#264 R3/R5 connection budget', () => {
  it.each([
    { mode: 'two accounts', recovered: true }, { mode: 'balances then page', recovered: true },
    { mode: 'two accounts', recovered: false }, { mode: 'balances then page', recovered: false },
  ])('$mode, recovery=$recovered: retry spent on first error; second connection has its own', async ({ mode, recovered }) => {
    const w = memory([connection('one', mode === 'two accounts' ? 2 : 1), connection('two')]);
    const seen = new Map<string, number>();
    w.answer = async p => {
      const key = `${p.kind}:${p.accountUid}`; const n = (seen.get(key) ?? 0) + 1; seen.set(key, n);
      const fails = mode === 'two accounts' ? p.kind === 'booked' : p.kind === 'balances' || p.accountUid === 'one-u0' && p.kind === 'booked';
      const firstKind = mode === 'two accounts' ? 'booked' : 'balances';
      return fails && (n === 1 || !recovered && p.accountUid === 'one-u0' && p.kind === firstKind) ? network : p.kind === 'balances' ? goodBalances : goodPage;
    };
    const r = await execute(w);
    expect(seen.get(mode === 'two accounts' ? 'booked:one-u0' : 'balances:one-u0')).toBe(2);
    expect(seen.get(mode === 'two accounts' ? 'booked:one-u1' : 'booked:one-u0')).toBe(1);
    expect(r.connectionOutcomes.map(o => o.retries)).toEqual([[record(mode === 'two accounts' ? 'booked' : 'balances', recovered ? 'ok' : 'network_error')], [record(mode === 'two accounts' ? 'booked' : 'balances', 'ok', 'two-u0')]]);
    expect(r.successfulConnectionIds).toEqual(['two']); expect(w.failures).toHaveLength(recovered ? 1 : 2);
    expect(w.claims).toEqual(['one', 'two']); expect(r.accessesClaimed).toBe(2);
  });
  it('spent balances retry followed by hanging transactions: one failure, siblings still fetched', async () => {
    const w = memory([connection('one', 3)]); let n = 0;
    w.answer = async p => {
      if (p.kind === 'balances' && p.accountUid === 'one-u0' && ++n === 1) return network;
      if (p.kind === 'booked' && p.accountUid === 'one-u0') { w.setTime(30000); return network; }
      return p.kind === 'balances' ? goodBalances : goodPage;
    };
    const r = await execute(w);
    expect(w.requests.filter(p => p.kind === 'booked').map(p => p.accountUid)).toEqual(['one-u0', 'one-u1', 'one-u2']);
    expect(w.failures).toEqual([{ connectionId: 'one', errorCode: 'network_error', endpoint: path('booked') }]);
    expect(r.connectionOutcomes[0]?.retries).toEqual([record('balances')]);
  });
  it.each(['balances', 'booked'] as const)('%s recovery claims the same accesses as no retry', async kind => {
    const plain = memory([connection('one'), connection('two')]); const retried = memory([connection('one'), connection('two')]);
    failOnce(retried, kind);
    const a = await execute(plain); const b = await execute(retried);
    expect(plain.claims).toEqual(['one', 'two']); expect(retried.claims).toEqual(plain.claims);
    expect(b.accessesClaimed).toBe(a.accessesClaimed); expect(a.accessesClaimed).toBe(2);
  });
});

describe('#264 R4/R6/R7 downstream equivalence and throws', () => {
  it.each(['balances', 'booked'] as const)('%s recovery has exactly first-attempt effects', async kind => {
    const plain = memory(); const retried = memory(); failOnce(retried, kind);
    const a = await execute(plain); const b = await execute(retried);
    expect(retried.raw).toEqual(plain.raw); expect(retried.balances).toEqual(plain.balances);
    expect(retried.resumes).toEqual(plain.resumes); expect(retried.failures).toEqual([]);
    expect(b).toEqual({ ...a, connectionOutcomes: [{ ...a.connectionOutcomes[0], retries: [record(kind)] }] });
    expect(b.pagesFetched).toBe(1); expect(b.successfulConnectionIds).toEqual(['one']);
  });
  it('no retry: literal deep equality, no optional key, including skip and catch outcomes', async () => {
    const w = memory(); const r = await execute(w);
    expect(r.connectionOutcomes).toEqual([{ connection_id: 'one', pages_fetched: 1, failures: [], windows: [{ endpoint: path('booked'), date_from: '2029-12-24', resumed: false }] }]);
    for (const mode of ['expired', 'refused', 'no accounts', 'deadline', 'throw'] as const) {
      const c = connection(); const x = memory([c]);
      if (mode === 'expired') c.consentValidUntil = new Date('2020-01-01');
      if (mode === 'refused') x.ports.claimConnectionAccess = async () => ({ allowed: false });
      if (mode === 'no accounts') c.accounts = [];
      if (mode === 'deadline') x.setTime(119000);
      if (mode === 'throw') x.ports.claimConnectionAccess = async () => { throw Error('invented private diagnostic'); };
      expect((await execute(x)).connectionOutcomes[0]).not.toHaveProperty('retries');
    }
  });
  it.each(['balances', 'booked'] as const)('%s: retry throws, spent attempt is recorded, messages never escape', async kind => {
    const w = memory(); let n = 0;
    w.answer = async p => {
      if (p.kind === kind) { if (++n === 1) return network; throw Error('invented private diagnostic'); }
      return p.kind === 'balances' ? goodBalances : goodPage;
    };
    const r = await execute(w);
    expect(w.requests.filter(p => p.kind === kind)).toHaveLength(2);
    expect(r.connectionOutcomes[0]?.retries).toEqual([record(kind, 'unexpected_error')]);
    expect(w.failures).toEqual([{ connectionId: 'one', errorCode: 'unexpected_error', endpoint: path(kind) }]);
    expect(JSON.stringify([r, w.finishes, w.failures])).not.toContain('invented private diagnostic');
  });
  it('per-connection catch after recovery retains retries and durable pages', async () => {
    const w = memory(); failOnce(w, 'booked');
    // The stage-admission read is outside the account catches: force the outer isolation path.
    Object.defineProperty(w.ports, 'holdsEnabled', { get() { throw Error('invented private diagnostic'); } });
    const r = await execute(w);
    expect(r.connectionOutcomes).toEqual([{ connection_id: 'one', pages_fetched: 1, failures: [{ error_code: 'unexpected_error', endpoint: 'unknown' }], windows: [{ endpoint: path('booked'), date_from: '2029-12-24', resumed: false }], retries: [record('booked')] }]);
    expect(r.successfulConnectionIds).toEqual([]); expect(r.status).toBe('failed');
  });
  it('recovered middle page advances resume once; later network error does not retry', async () => {
    const w = memory(); const seen = new Map<string | null | undefined, number>();
    w.answer = async p => {
      if (p.kind === 'balances') return goodBalances;
      const n = (seen.get(p.continuationKey) ?? 0) + 1; seen.set(p.continuationKey, n);
      if (p.continuationKey === null) return { ...goodPage, body: { transactions: [], continuation_key: 'key-two' } };
      if (p.continuationKey === 'key-two' && n === 2) return { ...goodPage, body: { transactions: [], continuation_key: 'key-three' } };
      return network;
    };
    const r = await execute(w);
    expect(w.requests.filter(p => p.kind === 'booked').map(p => p.continuationKey)).toEqual([null, 'key-two', 'key-two', 'key-three']);
    expect(w.raw.filter(p => p.endpoint === path('booked')).map(p => p.pageIndex)).toEqual([0, 1]);
    expect(w.resumes.map(p => p.resumeContinuationKey)).toEqual(['key-two', 'key-three', 'key-three']);
    expect(r.pagesFetched).toBe(2); expect(w.failures).toHaveLength(1);
  });
  it('a recovered page durable before a normalisation throw still counts once', async () => {
    const w = memory(); failOnce(w, 'booked'); const store = w.ports.storeRawPayload;
    w.ports.storeRawPayload = async p => { const r = await store(p); if (p.endpoint === path('booked')) throw new RawPageStoredError(Error('invented private diagnostic')); return r; };
    const r = await execute(w);
    expect(r.pagesFetched).toBe(1); expect(r.connectionOutcomes[0]?.pages_fetched).toBe(1);
    expect(r.connectionOutcomes[0]?.retries).toEqual([record('booked')]); expect(r.status).toBe('failed');
  });
});

describe('#264 R8 holds never retry', () => {
  it('plenty of time: one hold network failure, connection still successful and no retries', async () => {
    const w = memory(); w.ports.holdsEnabled = true;
    w.answer = async p => p.kind === 'hold' ? network : p.kind === 'balances' ? goodBalances : goodPage;
    const r = await execute(w);
    expect(w.requests.filter(p => p.kind === 'hold')).toHaveLength(1);
    expect(r.connectionOutcomes[0]?.holds).toEqual({ pages_fetched: 0, failures: [{ error_code: 'network_error', endpoint: path('hold') }], dropped_booked_entries: 0, paired: 0, expired: 0 });
    expect(r.connectionOutcomes[0]).not.toHaveProperty('retries'); expect(w.failures).toEqual([]);
    expect(r.status).toBe('completed'); expect(r.successfulConnectionIds).toEqual(['one']);
  });
});

describe('#264 R9 resume and readers', () => {
  it.each(['http_400', 'network_error', 'http_429', 'http_500'] as const)('resumed first page retry returns %s', async code => {
    const c = connection(); c.accounts[0]!.resumeContinuationKey = 'invented-old-key'; c.accounts[0]!.resumeDateFrom = '2029-10-01';
    const w = memory([c]); failOnce(w, 'booked', code === 'network_error' ? network : { ok: false, errorCode: code, httpStatus: Number(code.slice(5)), body: { code: 'ASPSP_ERROR' } });
    const r = await execute(w); const calls = w.requests.filter(p => p.kind === 'booked');
    expect(calls).toHaveLength(2); expect(calls[1]).toEqual(calls[0]);
    expect(calls[0]).toMatchObject({ accountUid: 'one-u0', continuationKey: 'invented-old-key', dateFrom: '2029-10-01', transactionStatus: null, timeoutMs: 30000 });
    expect(w.resumes.at(-1)).toEqual({ accountId: 'one-a0', resumeContinuationKey: code === 'http_400' ? null : 'invented-old-key', resumeDateFrom: code === 'http_400' ? null : '2029-10-01' });
    expect(r.connectionOutcomes[0]?.retries).toEqual([record('booked', code)]);
  });
  it('retry with the same continuation key stops at existing 500-page ceiling', async () => {
    const c = connection(); c.accounts[0]!.resumeContinuationKey = 'same-key'; c.accounts[0]!.resumeDateFrom = '2029-10-01';
    const w = memory([c]); let n = 0;
    w.answer = async p => p.kind === 'balances' ? goodBalances : ++n === 1 ? network : { ...goodPage, body: { transactions: [], continuation_key: 'same-key' } };
    const r = await execute(w);
    expect(w.requests.filter(p => p.kind === 'booked')).toHaveLength(501);
    expect(r.pagesFetched).toBe(500); expect(w.raw.filter(p => p.endpoint === path('booked'))).toHaveLength(500);
    expect(w.failures).toEqual([{ connectionId: 'one', errorCode: 'page_limit_exceeded', endpoint: path('booked') }]);
    expect(w.resumes.at(-1)?.resumeContinuationKey).toBe('same-key');
  });
  it('health and push decisions read actual recovered outcomes as success (positive failure control)', async () => {
    const recovered = memory(); failOnce(recovered, 'booked'); const r = await execute(recovered);
    const failed = memory(); failed.answer = async p => p.kind === 'booked' ? network : goodBalances; const f = await execute(failed);
    const contexts = (result: typeof r) => {
      const now = new Date('2030-01-01T06:01:00Z');
      const connections = [{ id: 'one', institutionName: 'Lazur', createdAt: '2029-01-01T00:00:00Z', status: 'active' as const, consentValidUntil: '2035-01-01T00:00:00Z', lastSuccessfulSyncAt: result.status === 'completed' ? at : '2029-12-31T19:00:01Z', lastError: null }];
      const accounts = [{ id: 'one-a0', ebAccountUid: 'one-u0', connectionId: 'one', kind: 'current' }];
      const runs = [syncRunFromRow({ id: result.runId, started_at: at, status: result.status, connection_outcomes: result.connectionOutcomes })];
      const accesses = [{ connectionId: 'one', accessedAt: at }];
      const members = [{ userId: 'invented-member', largeSpendSince: null, settings: { enabled: { broken: true, new_rows: false, deadline: false, large_spend: false, month_ready: false }, newRowsMode: 'per_sync' as const, largeSpendThresholdMinor: 100000 } }];
      return { now, connections, accounts, runs, accesses, members, runId: result.runId };
    };
    expect(bankSyncContexts({ ...contexts(r), scheduleDead: false })[0]?.reading).toMatchObject({ kind: 'none', banner: null });
    expect(decideSyncFailures(contexts(r))).toEqual([]);
    expect(bankSyncContexts({ ...contexts(f), scheduleDead: false })[0]?.reading.kind).toBe('failure');
    expect(decideSyncFailures(contexts(f))).toHaveLength(1);
  });
});
