/** X1–X3/X6: invented bank answers, independent acceptance examples, no I/O. */
import { describe, expect, it } from 'vitest';
import { runSync, type ConnectionToSync, type SyncRunPorts } from '../../supabase/functions/_shared/eb/syncRun.ts';
import { isExpiredSessionResponse } from '../../supabase/functions/_shared/eb/expiredSession.ts';
import { consentLevel } from '../../supabase/functions/_shared/health/consentLevel.ts';
import { connectionBadge } from '../../supabase/functions/_shared/health/labels.ts';
import { evaluateBankSync } from '../../supabase/functions/_shared/health/syncBanner.ts';

const now = new Date('2030-01-01T06:00:00Z');
const expiredBody = { code: 401, error: 'EXPIRED_SESSION', detail: null, message: 'Session is expired' };
const refusal = { ok: false, errorCode: 'http_401', httpStatus: 401, body: expiredBody } as const;
const kinds = ['balances', 'booked', 'hold'] as const;
type Kind = typeof kinds[number];
type Request = { kind: Kind; accountUid: string; timeoutMs: number; continuationKey?: string | null };
type Answer = Awaited<ReturnType<SyncRunPorts['fetchPage']>>;
function connection(id = 'one', count = 2): ConnectionToSync {
  return { id, institutionName: 'Lazur', lastSuccessfulSyncAt: new Date('2029-12-31T12:00:00Z'), consentValidUntil: new Date('2099-01-01'),
    accounts: Array.from({ length: count }, (_, i) => ({ id: `${id}-a${i}`, ebAccountUid: `${id}-u${i}`, product: null, resumeContinuationKey: null, resumeDateFrom: null })) };
}
function good(p: Request): Answer { return { ok: true, httpStatus: 200, body: p.kind === 'balances' ? { balances: [] } : { transactions: [] } }; }
function world(connections = [connection()]) {
  const requests: Request[] = [], rejected: string[] = [], claims: string[] = [];
  const raw: Parameters<SyncRunPorts['storeRawPayload']>[0][] = [];
  const failures: Parameters<SyncRunPorts['recordConnectionFailure']>[0][] = [];
  const finishes: Parameters<SyncRunPorts['finishRun']>[0][] = [];
  const w = { time: 0, requests, rejected, claims, raw, failures, finishes, answer: async (p: Request): Promise<Answer> => good(p) };
  const send = async (p: Request) => { requests.push(p); return w.answer(p); };
  const ports: SyncRunPorts = {
    now: () => now, elapsedMs: () => w.time, createRun: async () => 'invented-expired-run', listActiveConnections: async () => connections,
    markConnectionExpired: async () => {}, markConnectionRejected: async id => { rejected.push(id); },
    claimConnectionAccess: async id => { claims.push(id); return { allowed: true }; },
    fetchBalances: p => send({ ...p, kind: 'balances' }) as ReturnType<SyncRunPorts['fetchBalances']>,
    fetchPage: p => send({ ...p, kind: p.transactionStatus === 'HOLD' ? 'hold' : 'booked' }),
    storeRawPayload: async p => { raw.push(p); return { ok: true }; }, storeAccountBalances: async () => {},
    recordConnectionFailure: async p => { failures.push(p); }, updateAccountResumeState: async () => {},
    finishRun: async p => { finishes.push(p); }, holdsEnabled: true, readPendingHolds: async () => [],
    readHoldPools: async () => ({ holds: [], booked: [] }), pairHold: async () => {}, expireHolds: async () => {},
  };
  return { w, ports };
}
const endpoint = (kind: Kind) => `/accounts/one-u0/${kind === 'balances' ? 'balances' : kind === 'hold' ? 'transactions/holds' : 'transactions'}`;

describe('expired session X1/X2', () => {
  for (const kind of kinds) it(`${kind}: rejects once, records failure, stops this connection, continues next`, async () => {
    const { w, ports } = world([connection(), connection('two', 1)]);
    w.answer = async p => p.kind === kind && p.accountUid === 'one-u0' ? refusal : good(p);
    const r = await runSync(ports);
    expect(w.rejected).toEqual(['one']);
    expect(r.status).toBe('failed');
    expect(w.failures).toEqual([{ connectionId: 'one', errorCode: 'http_401', endpoint: endpoint(kind) }]);
    expect(r.connectionOutcomes[0]?.failures).toEqual([{ error_code: 'http_401', endpoint: endpoint(kind) }]);
    expect(r.successfulConnectionIds).toEqual(['two']);
    const failedAt = w.requests.findIndex(p => p.kind === kind && p.accountUid === 'one-u0');
    expect(failedAt).toBeGreaterThanOrEqual(0);
    expect(w.requests.slice(failedAt + 1).map(p => p.accountUid)).not.toContain('one-u0');
    expect(w.requests.slice(failedAt + 1).map(p => p.accountUid)).not.toContain('one-u1');
    expect(w.requests.filter(p => p.accountUid === 'two-u0').map(p => p.kind)).toEqual([...kinds]);
    expect(w.finishes[0]?.status).toBe('failed');
    if (kind === 'balances') expect(w.requests[0]?.kind).toBe('balances');
  });

  it('booked page 0 remains durable when page 1 expires; no page 2 or sibling', async () => {
    const { w, ports } = world();
    const page0 = { transactions: [], continuation_key: 'invented-next' };
    w.answer = async p => p.kind !== 'booked' ? good(p) : p.continuationKey === null
      ? { ok: true, httpStatus: 200, body: page0 } : refusal;
    const r = await runSync(ports);
    expect(w.requests.map(p => p.kind)).toEqual(['balances', 'booked', 'booked']);
    expect(w.raw.filter(p => p.endpoint === endpoint('booked'))).toEqual([
      { connectionId: 'one', endpoint: endpoint('booked'), pageIndex: 0, payload: page0, httpStatus: 200 },
      { connectionId: 'one', endpoint: endpoint('booked'), pageIndex: 1, payload: expiredBody, httpStatus: 401 },
    ]);
    expect(r.pagesFetched).toBe(1); expect(w.rejected).toEqual(['one']);
  });

  it.each(['balances', 'booked'] as const)('%s retry: final 401 still rejects once and stops siblings', async kind => {
    const { w, ports } = world(); let n = 0;
    w.answer = async p => p.kind === kind ? ++n === 1 ? { ok: false, errorCode: 'network_error' } : refusal : good(p);
    const r = await runSync(ports);
    expect(w.requests.filter(p => p.kind === kind)).toHaveLength(2);
    expect(w.rejected).toEqual(['one']); expect(r.status).toBe('failed');
    expect(w.requests.every(p => p.accountUid === 'one-u0')).toBe(true);
    expect(r.connectionOutcomes[0]?.retries).toEqual([{ endpoint: endpoint(kind), error_code: 'network_error', result: 'http_401' }]);
    expect(w.failures).toEqual([{ connectionId: 'one', errorCode: 'http_401', endpoint: endpoint(kind) }]);
  });

  it.each(kinds)('%s deadline edge: a body arriving at deadline is still a rejection', async kind => {
    const { w, ports } = world();
    w.answer = async p => { if (p.kind !== kind) return good(p); w.time = 120000; return refusal; };
    // Admission has exactly the minimum 5 s; body, not the clock, determines the failure.
    w.time = 115000;
    const r = await runSync(ports);
    expect(w.rejected).toEqual(['one']); expect(r.status).toBe('failed');
    expect(w.failures[0]?.errorCode).toBe('http_401');
    expect(w.requests.at(-1)?.timeoutMs).toBe(5000);
  });

  for (const kind of kinds) for (const breaks of ['raw store', 'failure record'] as const)
    it(`${kind}: ${breaks} throws after refusal; no further bank call and one rejection`, async () => {
      const { w, ports } = world();
      w.answer = async p => p.kind === kind ? refusal : good(p);
      if (breaks === 'raw store') {
        const original = ports.storeRawPayload;
        ports.storeRawPayload = async p => { if (p.httpStatus === 401) throw Error('invented storage fault'); return original(p); };
      } else ports.recordConnectionFailure = async () => { throw Error('invented record fault'); };
      const r = await runSync(ports);
      expect(w.rejected).toEqual(['one']); expect(r.status).toBe('failed');
      const i = w.requests.findIndex(p => p.kind === kind);
      expect(w.requests.slice(i + 1)).toEqual([]);
    });
});

const negatives = [
  ['another error', 401, { error: 'UNAUTHORIZED' }], ['no body', 401, undefined],
  ['non JSON raw wrapper', 401, { raw_text: 'EXPIRED_SESSION' }], ['non JSON string', 401, 'EXPIRED_SESSION'],
  ['array', 401, [{ error: 'EXPIRED_SESSION' }]], ['null', 401, null], ['numeric error', 401, { error: 401 }],
  ['array error', 401, { error: ['EXPIRED_SESSION'] }], ['object error', 401, { error: { value: 'EXPIRED_SESSION' } }],
  ['case mismatch', 401, { error: 'expired_session' }], ['whitespace', 401, { error: 'EXPIRED_SESSION ' }],
  ['403', 403, expiredBody], ['429', 429, expiredBody], ['500', 500, expiredBody],
] as const;
describe('expired session X3 narrow', () => {
  for (const kind of kinds) for (const [name, status, body] of negatives)
    it(`${kind}: ${name} retains existing failure/continuation behaviour`, async () => {
      expect(isExpiredSessionResponse(status, body)).toBe(false);
      const { w, ports } = world();
      const code = `http_${status}`;
      w.answer = async p => p.kind === kind && p.accountUid === 'one-u0'
        ? { ok: false, errorCode: code, httpStatus: status, ...(body === undefined ? {} : { body }) } : good(p);
      const r = await runSync(ports);
      expect(w.rejected).toEqual([]);
      // Ordinary hold failures stay advisory; a 429 stops/fails the connection in every kind.
      const failsConnection = kind !== 'hold' || status === 429;
      expect(r.status).toBe(failsConnection ? 'failed' : 'completed');
      expect(w.failures).toEqual(failsConnection ? [{ connectionId: 'one', errorCode: code, endpoint: endpoint(kind) }] : []);
      expect(r.successfulConnectionIds).toEqual(failsConnection ? [] : ['one']);
      expect(w.requests.some(p => p.accountUid === 'one-u1' && p.kind === kind)).toBe(status !== 429);
      if (kind === 'balances') expect(w.requests.some(p => p.kind === 'booked')).toBe(status !== 429);
    });
  it('200 with EXPIRED_SESSION in a successful body never rejects', async () => {
    const { w, ports } = world();
    w.answer = async p => ({ ...good(p), body: { ...(good(p) as { body: object }).body, ...expiredBody } });
    expect((await runSync(ports)).status).toBe('completed'); expect(w.rejected).toEqual([]);
  });
});

describe('expired session X6 reachable screen states', () => {
  it('a status produced by runSync reads expired / odrzucona / fallback-1, despite future consent', async () => {
    const { w, ports } = world([connection('one', 1)]);
    w.answer = async () => refusal;
    await runSync(ports);
    expect(w.rejected).toEqual(['one']);
    const c = { id: w.rejected[0]!, institutionName: 'Lazur', createdAt: '2029-01-01', status: 'rejected' as const,
      consentValidUntil: '2099-01-01', lastSuccessfulSyncAt: '2029-12-31' };
    const level = consentLevel(c, now);
    expect(level).toBe('expired');
    expect(connectionBadge({ status: c.status, consentLevel: level, consentDays: 20000 })).toBe('odrzucona');
    expect(evaluateBankSync({ connection: c, accounts: [], runs: [], accessedAt: [], scheduleDead: false, now }).kind).toBe('fallback-1');
  });
});
