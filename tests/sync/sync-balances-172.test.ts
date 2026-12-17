/** #172 B1–B3. Invented port fixtures only; no network or database. */
import { vi, describe, expect, it } from "vitest";
import { runSync, type ConnectionToSync, type SyncRunPorts } from "../../supabase/functions/_shared/eb/syncRun.ts";

function fixture() {
  const connection: ConnectionToSync = {
    id: "invented-connection", institutionName: "Lazur",
    lastSuccessfulSyncAt: new Date("2026-01-01T00:00:00Z"),
    consentValidUntil: new Date("2099-01-01T00:00:00Z"),
    accounts: [1, 2].map((n) => ({
      id: `account-${n}`, ebAccountUid: `uid-${n}`, product: null,
      resumeContinuationKey: null, resumeDateFrom: null,
    })),
  };
  const events: string[] = [];
  const failures: Parameters<SyncRunPorts["recordConnectionFailure"]>[0][] = [];
  const finishes: Parameters<SyncRunPorts["finishRun"]>[0][] = [];
  const raw: Parameters<SyncRunPorts["storeRawPayload"]>[0][] = [];
  const ports: SyncRunPorts = {
    now: () => new Date("2026-10-30T12:00:00Z"), elapsedMs: () => 0,
    createRun: async () => "invented-run", listActiveConnections: async () => [connection],
    markConnectionRejected: vi.fn(async () => {}),
    markConnectionExpired: async () => {}, claimConnectionAccess: async () => ({ allowed: true }),
    fetchBalances: async ({ accountUid }) => {
      events.push(`balances:${accountUid}`);
      return { ok: true, body: { balances: [] }, httpStatus: 200 };
    },
    storeAccountBalances: async ({ accountId }) => { events.push(`balance-store:${accountId}`); },
    storeRawPayload: async (p) => {
      raw.push(p);
      // An await boundary ensures the parser must wait for completion, not just invocation.
      await Promise.resolve();
      events.push(`raw:${p.endpoint}`);
      return { ok: true };
    },
    fetchPage: async ({ accountUid, transactionStatus }) => {
      events.push(`${transactionStatus === "HOLD" ? "hold" : "booked"}:${accountUid}`);
      return { ok: true, body: { transactions: [] }, httpStatus: 200 };
    },
    updateAccountResumeState: async () => {},
    recordConnectionFailure: async (f) => { failures.push(f); },
    holdsEnabled: true,
    readPendingHolds: async ({ accountId }) => { events.push(`pending:${accountId}`); return []; },
    readHoldPools: async ({ accountId }) => { events.push(`pairing:${accountId}`); return { holds: [], booked: [] }; },
    pairHold: async () => {}, expireHolds: async () => {},
    finishRun: async (f) => { finishes.push(f); },
  };
  return { ports, events, failures, finishes, raw };
}

const endpoint = (n: number) => `/accounts/uid-${n}/balances`;
const privateMessage = "invented private exception detail";

function expectBothAccounts(events: string[]) {
  for (const n of [1, 2]) {
    expect(events).toContain(`balances:uid-${n}`);
    expect(events).toContain(`booked:uid-${n}`);
    expect(events).toContain(`hold:uid-${n}`);
    expect(events).toContain(`pending:account-${n}`);
    expect(events).toContain(`pairing:account-${n}`);
  }
}

describe("#172 B1/B2 — a balances throw stays inside its account", () => {
  for (const position of [1, 2]) {
    it.each(["fetch", "raw store", "parse", "balances store"] as const)(
      `%s throw on account ${position} of the only connection keeps both booked chains and hold stages`, async (at) => {
        const f = fixture();
        const fetchBalances = f.ports.fetchBalances;
        const storeRaw = f.ports.storeRawPayload;
        const storeBalances = f.ports.storeAccountBalances;
        f.ports.fetchBalances = async (p) => {
          const normal = await fetchBalances(p);
          if (p.accountUid !== `uid-${position}`) return normal;
          if (at === "fetch") throw new Error(privateMessage);
          if (at === "parse") return {
            ok: true, httpStatus: 200,
            body: { balances: [{ balance_type: "ITAV", balance_amount: { amount: privateMessage, currency: "PLN" } }] },
          };
          return normal;
        };
        f.ports.storeRawPayload = async (p) => {
          if (at === "raw store" && p.endpoint === endpoint(position)) throw new Error(privateMessage);
          return storeRaw(p);
        };
        f.ports.storeAccountBalances = async (p) => {
          if (at === "balances store" && p.accountId === `account-${position}`) throw new Error(privateMessage);
          return storeBalances(p);
        };

        const result = await runSync(f.ports);
        expect(result).toMatchObject({ status: "failed", pagesFetched: 2, accessesClaimed: 1, successfulConnectionIds: [] });
        expect(result.connectionOutcomes).toHaveLength(1);
        expect(result.connectionOutcomes[0]).toMatchObject({
          connection_id: "invented-connection", pages_fetched: 2,
          failures: [{ error_code: "unexpected_error", endpoint: endpoint(position) }],
          holds: { pages_fetched: 2, failures: [] },
        });
        expect(f.failures).toEqual([{ connectionId: "invented-connection", errorCode: "unexpected_error", endpoint: endpoint(position) }]);
        expect(f.finishes).toEqual([expect.objectContaining({ status: "failed", pagesFetched: 2, accessCount: 1 })]);
        expect(JSON.stringify([result, f.failures, f.finishes])).not.toContain(privateMessage);
        expectBothAccounts(f.events);
        expect(f.events).toContain(`balance-store:account-${position === 1 ? 2 : 1}`);
        if (at === "fetch" || at === "raw store") expect(f.raw.some((p) => p.endpoint === endpoint(position))).toBe(false);
        else expect(f.raw.some((p) => p.endpoint === endpoint(position))).toBe(true);
        if (at === "parse") expect(f.events).not.toContain(`balance-store:account-${position}`);
      },
    );
  }

  it.each([null, "invented thrown text", { code: "invented private arbitrary code", message: privateMessage }])(
    "does not disclose a non-Error thrown value (%j)", async (thrown) => {
      const f = fixture();
      f.ports.fetchBalances = async ({ accountUid }) => {
        f.events.push(`balances:${accountUid}`);
        if (accountUid === "uid-1") throw thrown;
        return { ok: true, body: { balances: [] }, httpStatus: 200 };
      };
      const result = await runSync(f.ports);
      expect(result.connectionOutcomes[0]?.failures).toEqual([{ error_code: "unexpected_error", endpoint: endpoint(1) }]);
      expect(f.failures).toEqual([{ connectionId: "invented-connection", errorCode: "unexpected_error", endpoint: endpoint(1) }]);
      expectBothAccounts(f.events);
    },
  );

  it("B3/AC4 awaits raw persistence before the parser reads even a throwing shape", async () => {
    const f = fixture();
    const body = { get balances(): unknown[] {
      expect(f.events).toContain(`raw:${endpoint(1)}`);
      f.events.push("parse:uid-1");
      throw new Error(privateMessage);
    } };
    f.ports.fetchBalances = async ({ accountUid }) => {
      f.events.push(`balances:${accountUid}`);
      return { ok: true, body: accountUid === "uid-1" ? body : { balances: [] }, httpStatus: 200 };
    };
    const result = await runSync(f.ports);
    expect(f.events).toContain("parse:uid-1");
    expect(f.events.indexOf(`raw:${endpoint(1)}`)).toBeLessThan(f.events.indexOf("parse:uid-1"));
    expect(result.connectionOutcomes[0]?.failures).toEqual([{ error_code: "unexpected_error", endpoint: endpoint(1) }]);
    expectBothAccounts(f.events);
  });

  it("a failure-recorder throw retains both distinct errors but does not count the connection twice", async () => {
    const f = fixture();
    f.ports.fetchBalances = async ({ accountUid }) => {
      f.events.push(`balances:${accountUid}`);
      return accountUid === "uid-1" ? { ok: false, errorCode: "http_503", httpStatus: 503, body: {} }
        : { ok: true, body: { balances: [] }, httpStatus: 200 };
    };
    f.ports.recordConnectionFailure = async (failure) => {
      f.failures.push(failure);
      if (failure.errorCode === "http_503") throw new Error(privateMessage);
    };
    const result = await runSync(f.ports);
    expect(result.connectionOutcomes).toHaveLength(1);
    expect(result.connectionOutcomes[0]?.failures).toEqual([
      { error_code: "http_503", endpoint: endpoint(1) },
      { error_code: "unexpected_error", endpoint: endpoint(1) },
    ]);
    expect(f.failures.map((f) => f.errorCode)).toEqual(["http_503", "unexpected_error"]);
    expect(result).toMatchObject({ status: "failed", accessesClaimed: 1, successfulConnectionIds: [] });
    expect(f.finishes).toHaveLength(1);
    expectBothAccounts(f.events);
  });
});

describe("#172 B3 — terminal balances refusals still stop the connection when bookkeeping throws", () => {
  it.each(["raw store", "failure recorder"] as const)("429 still stops all bank calls after a %s throw", async (at) => {
    const f = fixture();
    f.ports.fetchBalances = async ({ accountUid }) => {
      f.events.push(`balances:${accountUid}`);
      return { ok: false, errorCode: "http_429", httpStatus: 429, body: {} };
    };
    if (at === "raw store") f.ports.storeRawPayload = async () => { throw new Error(privateMessage); };
    else f.ports.recordConnectionFailure = async () => { throw new Error(privateMessage); };
    const result = await runSync(f.ports);
    expect(f.events.filter((event) => /^(balances|booked|hold):/.test(event))).toEqual(["balances:uid-1"]);
    expect(result.status).toBe("failed");
  });

  it("the deadline-cut account and untouched sibling have no hold stage even if failure recording throws", async () => {
    const f = fixture();
    let elapsed = 115000;
    f.ports.elapsedMs = () => elapsed;
    f.ports.fetchBalances = async ({ accountUid }) => {
      f.events.push(`balances:${accountUid}`);
      elapsed = 120000;
      return { ok: false, errorCode: "network_error" };
    };
    f.ports.recordConnectionFailure = async () => { throw new Error(privateMessage); };
    const result = await runSync(f.ports);
    expect(result.connectionOutcomes[0]?.failures).toContainEqual({ error_code: "time_budget", endpoint: endpoint(1) });
    expect(f.events.filter((event) => /^(pending|pairing):/.test(event))).toEqual([]);
    expect(result.status).toBe("failed");
  });
});
