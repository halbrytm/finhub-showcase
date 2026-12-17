/** E1–E6: independent examples from the early-stop acceptance brief. No I/O. */
import { describe, expect, it, vi } from 'vitest';
import {
  runAccountPageChain, RawPageStoredError,
  type PageChainPorts, type PageChainParams,
} from '../../supabase/functions/_shared/eb/pageChain.ts';
import {
  runSync, type ConnectionToSync, type SyncRunPorts,
} from '../../supabase/functions/_shared/eb/syncRun.ts';
import { computeWindowDateFrom } from '../../supabase/functions/_shared/eb/window.ts';

const D = '2030-03-01';
const endpoint = '/accounts/invented-uid/transactions';
const row = (booking_date: unknown) => ({ booking_date });
const page = (dates: unknown[], key: string | null = 'next') => ({
  transactions: dates.map(row), ...(key === null ? {} : { continuation_key: key }),
});
const example = () => [
  page(['2030-03-03', D], 'k1'),
  page(['2030-02-28', D], 'k2'),
  page(['2030-02-28', '2030-02-27'], 'k3'),
  page(['2030-02-26'], null),
];

function chain(bodies: unknown[], overrides: Partial<PageChainParams> = {}) {
  let index = 0;
  const ports: PageChainPorts = {
    fetchPage: vi.fn<PageChainPorts['fetchPage']>(async () => {
      if (index >= bodies.length) throw new Error('unexpected extra fetch');
      return { ok: true, body: bodies[index++], httpStatus: 200 };
    }),
    storePage: vi.fn<PageChainPorts['storePage']>(async () => ({ ok: true })),
    recordProgress: vi.fn(async () => {}),
  };
  return { ports, run: () => runAccountPageChain(ports, {
    accountUid: 'invented-uid', dateFrom: D, startContinuationKey: null,
    stopWhenPageWhollyOlder: true, ...overrides,
  }) };
}

function memory(institutionName = 'Lazur') {
  const connection: ConnectionToSync = {
    id: 'invented-connection', institutionName,
    lastSuccessfulSyncAt: new Date('2030-03-08T13:00:00Z'),
    consentValidUntil: new Date('2035-01-01T00:00:00Z'),
    accounts: [{ id: 'invented-account', ebAccountUid: 'invented-uid', product: null,
      resumeContinuationKey: null, resumeDateFrom: null }],
  };
  const requests: Parameters<SyncRunPorts['fetchPage']>[0][] = [];
  const stored: Parameters<SyncRunPorts['storeRawPayload']>[0][] = [];
  const resumes: Parameters<SyncRunPorts['updateAccountResumeState']>[0][] = [];
  const failures: Parameters<SyncRunPorts['recordConnectionFailure']>[0][] = [];
  const finishes: Parameters<SyncRunPorts['finishRun']>[0][] = [];
  const queues = { booked: example(), hold: example() };
  const indices = { booked: 0, hold: 0 };
  const ports: SyncRunPorts = {
    now: () => new Date('2030-03-10T12:00:00Z'), elapsedMs: () => 0,
    createRun: async () => 'invented-run', listActiveConnections: async () => [connection],
    markConnectionRejected: vi.fn(async () => {}),
    markConnectionExpired: async () => {}, claimConnectionAccess: async () => ({ allowed: true }),
    fetchBalances: async () => ({ ok: true, body: { balances: [] }, httpStatus: 200 }),
    storeAccountBalances: async () => {},
    fetchPage: async p => {
      requests.push(p);
      const kind = p.transactionStatus === 'HOLD' ? 'hold' : 'booked';
      const i = indices[kind]++;
      if (i >= queues[kind].length) throw new Error('unexpected extra fetch');
      return { ok: true, body: queues[kind][i], httpStatus: 200 };
    },
    storeRawPayload: async p => { stored.push(p); return { ok: true }; },
    updateAccountResumeState: async p => { resumes.push(p); },
    recordConnectionFailure: async p => { failures.push(p); },
    finishRun: async p => { finishes.push(p); },
    holdsEnabled: false, readPendingHolds: async () => [],
    readHoldPools: async () => ({ holds: [], booked: [] }),
    pairHold: async () => {}, expireHolds: async () => {},
  };
  return { connection, requests, stored, resumes, failures, finishes, queues, ports };
}

describe('Lazur early stop E1/E6: wholly older, not straddling', () => {
  it('stores exactly pages 0–2, completes without error and clears the resume pair', async () => {
    const w = chain(example());
    expect(await w.run()).toEqual({ pagesFetched: 3, completed: true,
      resumeContinuationKey: null, resumeDateFrom: null, errorCode: null });
    expect(vi.mocked(w.ports.fetchPage).mock.calls.map(([p]) => p)).toEqual([
      { accountUid: 'invented-uid', dateFrom: D, continuationKey: null },
      { accountUid: 'invented-uid', dateFrom: D, continuationKey: 'k1' },
      { accountUid: 'invented-uid', dateFrom: D, continuationKey: 'k2' },
    ]);
    expect(vi.mocked(w.ports.storePage).mock.calls.map(([p]) => p)).toEqual(
      example().slice(0, 3).map((payload, pageIndex) => ({ payload, pageIndex, httpStatus: 200 })),
    );
    expect(vi.mocked(w.ports.recordProgress).mock.calls.map(([p]) => p)).toEqual([
      { continuationKey: 'k1', dateFrom: D }, { continuationKey: 'k2', dateFrom: D },
    ]);
  });

  it('run counts the stopped booked chain as success and persists three pages, window and null/null', async () => {
    const w = memory();
    const result = await runSync(w.ports);
    expect(result.status).toBe('completed');
    expect(result.successfulConnectionIds).toEqual(['invented-connection']);
    expect(result.pagesFetched).toBe(3);
    expect(result.connectionOutcomes).toEqual([{ connection_id: 'invented-connection',
      pages_fetched: 3, failures: [], windows: [{ endpoint, date_from: D, resumed: false }] }]);
    expect(w.requests.map(p => p.continuationKey)).toEqual([null, 'k1', 'k2']);
    expect(w.requests.every(p => p.dateFrom === D && p.transactionStatus === null)).toBe(true);
    expect(w.stored.filter(p => p.endpoint === endpoint).map(p => p.payload)).toEqual(example().slice(0, 3));
    expect(w.resumes).toEqual([
      { accountId: 'invented-account', resumeContinuationKey: 'k1', resumeDateFrom: D },
      { accountId: 'invented-account', resumeContinuationKey: 'k2', resumeDateFrom: D },
      { accountId: 'invented-account', resumeContinuationKey: null, resumeDateFrom: null },
    ]);
    expect(w.failures).toEqual([]);
    expect(w.finishes).toEqual([{ runId: 'invented-run', status: 'completed', pagesFetched: 3,
      connectionOutcomes: result.connectionOutcomes, accessCount: 1 }]);
  });

  it('a wholly older first page is a valid one-page completion', async () => {
    const w = chain([page(['2030-02-28']), page([], null)]);
    expect(await w.run()).toEqual({ pagesFetched: 1, completed: true,
      resumeContinuationKey: null, resumeDateFrom: null, errorCode: null });
    expect(w.ports.fetchPage).toHaveBeenCalledTimes(1);
    expect(w.ports.storePage).toHaveBeenCalledTimes(1);
  });
});

const doubtful: [string, unknown][] = [
  ['empty entries', { transactions: [] }], ['missing transactions', {}],
  ['null transactions', { transactions: null }], ['non-array transactions', { transactions: {} }],
  ['missing date', { transactions: [row('2030-02-28'), {}] }],
  ...[null, 'not-a-date', '', 20290228, '2029-02-29', '2028-02-30', '2029-13-01',
    '2029-00-10', '2029-01-00', '2029-2-01', '2029-02-01T00:00:00Z'].map(
    value => [`invalid date ${JSON.stringify(value)}`, { transactions: [row('2030-02-28'), row(value)] }] as [string, unknown]),
  ['null entry', { transactions: [row('2030-02-28'), null] }],
  ['primitive entry', { transactions: [row('2030-02-28'), 7] }],
  ['equal boundary', { transactions: [row('2030-02-28'), row(D)] }],
  ['newer at end', { transactions: [row('2030-02-28'), row('2030-03-02')] }],
  ['different date field is not evidence', { transactions: [{ transaction_date: '2029-02-01', value_date: '2029-02-01' }] }],
];
describe('Lazur early stop E2: when in doubt keep paging', () => {
  it.each(doubtful)('%s does not stop the chain', async (_name, body) => {
    const first = { ...(body as object), continuation_key: 'next' };
    const w = chain([first, page([D], null)]);
    expect(await w.run()).toMatchObject({ completed: true, pagesFetched: 2, errorCode: null });
    expect(w.ports.fetchPage).toHaveBeenCalledTimes(2);
    expect(w.ports.storePage).toHaveBeenCalledTimes(2);
  });
  it('never-wholly-older pages run through to their natural end', async () => {
    const bodies = doubtful.map(([, body], i) => ({ ...(body as object), continuation_key: `k${i}` }));
    const w = chain([...bodies, page([D], null)]);
    expect(await w.run()).toMatchObject({ completed: true, pagesFetched: bodies.length + 1 });
  });
  it.each([
    ['2030-01-01', '2029-12-31'], ['2028-03-01', '2028-02-29'], ['2030-03-01', '2030-02-28'],
  ])('calendar ordering: %s follows %s', async (dateFrom, older) => {
    const w = chain([page([older]), page([], null)], { dateFrom });
    expect(await w.run()).toMatchObject({ pagesFetched: 1, completed: true });
  });
  it.each(['not-a-date', '2030-02-29'])('invalid window %s cannot establish an early stop', async dateFrom => {
    const w = chain([page(['2029-01-01']), page([], null)], { dateFrom });
    expect(await w.run()).toMatchObject({ pagesFetched: 2, completed: true });
  });
});

describe('Lazur early stop E3: store before deciding', () => {
  it('does not inspect the stopping page or finish until its async store resolves', async () => {
    let stored = false;
    let entered!: () => void;
    let release!: () => void;
    const storing = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const body = { continuation_key: 'must-not-follow', get transactions() {
      expect(stored, 'date predicate must not read the body before durable storage').toBe(true);
      return [row('2030-02-28')];
    } };
    const w = chain([body, page([], null)]);
    w.ports.storePage = vi.fn<PageChainPorts['storePage']>(async () => { entered(); await gate; stored = true; return { ok: true }; });
    let finished = false;
    const pending = w.run().then(result => { finished = true; return result; });
    await Promise.race([storing, pending.then(() => { throw new Error('completed before storage began'); })]);
    expect(finished).toBe(false);
    expect(w.ports.fetchPage).toHaveBeenCalledTimes(1);
    release();
    expect(await pending).toMatchObject({ completed: true, pagesFetched: 1 });
  });
  it('an HTTP failure with a wholly older body is still a failure, not early completion', async () => {
    const body = page(['2030-02-28']);
    const w = chain([body], { startContinuationKey: 'stored-key' });
    w.ports.fetchPage = vi.fn<PageChainPorts['fetchPage']>(async () => ({ ok: false, errorCode: 'http_500', body, httpStatus: 500 }));
    expect(await w.run()).toEqual({ completed: false, pagesFetched: 0, errorCode: 'http_500',
      resumeContinuationKey: 'stored-key', resumeDateFrom: D });
    expect(w.ports.storePage).toHaveBeenCalledWith({ pageIndex: 0, payload: body, httpStatus: 500 });
    expect(w.ports.recordProgress).not.toHaveBeenCalled();
  });
  it('a wholly older first page whose store fails is not completed', async () => {
    const w = chain([page(['2030-02-28'])]);
    w.ports.storePage = vi.fn<PageChainPorts['storePage']>(async () => ({ ok: false, errorCode: 'invented_store_failure' }));
    expect(await w.run()).toEqual({ completed: false, pagesFetched: 0, errorCode: 'invented_store_failure',
      resumeContinuationKey: null, resumeDateFrom: null });
  });
  it('a stopping page store failure keeps the previous resume point and is not completion', async () => {
    const w = chain(example());
    w.ports.storePage = vi.fn<PageChainPorts['storePage']>(async p => p.pageIndex === 2
      ? { ok: false, errorCode: 'invented_store_failure' } : { ok: true });
    expect(await w.run()).toEqual({ completed: false, pagesFetched: 2,
      errorCode: 'invented_store_failure', resumeContinuationKey: 'k2', resumeDateFrom: D });
    expect(w.ports.fetchPage).toHaveBeenCalledTimes(3);
  });
  it.each(['returned', 'normalisation throws'] as const)('run fails if stopping page storage fails: %s', async mode => {
    const w = memory();
    const store = w.ports.storeRawPayload;
    w.ports.storeRawPayload = async p => {
      if (p.endpoint === endpoint && p.pageIndex === 2) {
        if (mode === 'normalisation throws') throw new RawPageStoredError(new Error('invented mapper failure'));
        return { ok: false, errorCode: 'invented_store_failure' };
      }
      return store(p);
    };
    const r = await runSync(w.ports);
    expect(r.status).toBe('failed');
    expect(r.successfulConnectionIds).toEqual([]);
    expect(w.failures).toHaveLength(1);
    expect(w.requests).toHaveLength(3);
    expect(w.resumes).not.toContainEqual({ accountId: 'invented-account', resumeContinuationKey: null, resumeDateFrom: null });
  });
});

describe('Lazur early stop E4/E5: original windows and strict routing', () => {
  it('resumes against stored window, not the recomputed newer window', async () => {
    const w = memory();
    w.connection.accounts[0]!.resumeContinuationKey = 'stored-key';
    w.connection.accounts[0]!.resumeDateFrom = '2030-02-01';
    w.queues.booked = [page(['2030-02-15'], 'next'), page(['2030-01-31'], 'ignored'), page([], null)];
    const r = await runSync(w.ports);
    expect(w.requests.map(p => [p.dateFrom, p.continuationKey])).toEqual([
      ['2030-02-01', 'stored-key'], ['2030-02-01', 'next'],
    ]);
    expect(r.connectionOutcomes[0]?.windows).toEqual([{ endpoint, date_from: '2030-02-01', resumed: true }]);
    expect(r.status).toBe('completed');
    expect(w.resumes.at(-1)).toEqual({ accountId: 'invented-account', resumeContinuationKey: null, resumeDateFrom: null });
  });
  it('first run uses the first-run 730-day window on every page and stops against it', async () => {
    const w = memory(); w.connection.lastSuccessfulSyncAt = null;
    // Independently counted: 2030-03-10 minus 730 days = 2028-03-10.
    const firstFrom = '2028-03-10';
    expect(computeWindowDateFrom(null, w.ports.now(), 'Lazur')).toBe(firstFrom);
    w.queues.booked = [page([firstFrom], 'next'), page(['2028-03-09'], 'ignored'), page([], null)];
    const r = await runSync(w.ports);
    expect(w.requests.map(p => p.dateFrom)).toEqual([firstFrom, firstFrom]);
    expect(r.connectionOutcomes[0]?.windows).toEqual([{ endpoint, date_from: firstFrom, resumed: false }]);
    expect(r.pagesFetched).toBe(2); expect(r.status).toBe('completed');
  });
  it.each(['Orbita', 'Iskra Bank', 'Other invented bank', 'lazur', 'LAZUR', 'Lazur ', 'Lazur S.A.'])('%s booked chain does not stop early', async name => {
    const w = memory(name);
    const r = await runSync(w.ports);
    expect(w.requests.map(p => p.continuationKey)).toEqual([null, 'k1', 'k2', 'k3']);
    const expectedFrom = computeWindowDateFrom(w.connection.lastSuccessfulSyncAt, w.ports.now(), name);
    expect(expectedFrom).toBe(D);
    expect(w.requests.map(p => p.dateFrom)).toEqual([D, D, D, D]);
    expect(r.pagesFetched).toBe(4); expect(r.status).toBe('completed');
  });
  it.each([false, undefined])('page-chain opt-in %s preserves the natural end', async stopWhenPageWhollyOlder => {
    const w = chain(example(), { stopWhenPageWhollyOlder });
    expect(await w.run()).toMatchObject({ completed: true, pagesFetched: 4 });
  });
  it('Lazur hold chain follows every page even if page zero looks wholly older', async () => {
    const w = memory(); w.ports.holdsEnabled = true;
    w.queues.hold = [page(['2029-01-01'], 'h1'), page(['2029-01-01'], 'h2'), page([], null)];
    const r = await runSync(w.ports);
    expect(w.requests.filter(p => p.transactionStatus === null)).toHaveLength(3);
    const holds = w.requests.filter(p => p.transactionStatus === 'HOLD');
    expect(holds.map(p => p.continuationKey)).toEqual([null, 'h1', 'h2']);
    // Unchanged hold window: 30 days before injected today, not booked D.
    expect(holds.map(p => p.dateFrom)).toEqual(['2030-02-08', '2030-02-08', '2030-02-08']);
    expect(w.stored.filter(p => p.endpoint === `${endpoint}/holds`).map(p => p.payload)).toEqual(w.queues.hold);
    expect(r.connectionOutcomes[0]?.holds).toMatchObject({ pages_fetched: 3, failures: [] });
    expect(r.pagesFetched).toBe(3); expect(r.status).toBe('completed');
    expect(w.failures).toEqual([]);
  });
});
