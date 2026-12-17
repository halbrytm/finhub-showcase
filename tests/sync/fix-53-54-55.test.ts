import { vi, describe, expect, it } from "vitest";
import { RawPageStoredError, runAccountPageChain } from "../../supabase/functions/_shared/eb/pageChain.ts";
import { runSync, type ConnectionToSync, type SyncRunPorts } from "../../supabase/functions/_shared/eb/syncRun.ts";
import { computeWindowDateFrom } from "../../supabase/functions/_shared/eb/window.ts";
import { evaluateHealth } from "../../supabase/functions/_shared/health/freshness.ts";

const now = new Date("2026-10-02T12:00:00Z");
function connection(bank = "Orbita", count = 3): ConnectionToSync {
  return { id: "invented-connection", institutionName: bank,
    lastSuccessfulSyncAt: new Date("2026-09-30T12:00:00Z"),
    consentValidUntil: new Date("2099-01-01T00:00:00Z"),
    accounts: Array.from({ length: count }, (_, i) => ({
      id: `invented-account-${i + 1}`, ebAccountUid: `invented-uid-${i + 1}`,
      product: null, resumeContinuationKey: null, resumeDateFrom: null,
    })) };
}
function fixture(bank = "Orbita", count = 3) {
  const c = connection(bank, count);
  const calls: Array<{ uid: string; key: string | null; date: string; status: string | null }> = [];
  const stored: string[] = [];
  const failed: Array<{ errorCode: string; endpoint: string }> = [];
  const holdDates: string[] = [];
  const expired: string[] = [];
  const claims: string[] = [];
  const paired: string[] = [];
  const ports: SyncRunPorts = {
    now: () => now, createRun: async () => "invented-run", listActiveConnections: async () => [c],
    markConnectionRejected: vi.fn(async () => {}),
    markConnectionExpired: async () => {},
    claimConnectionAccess: async (id) => { claims.push(id); return { allowed: true }; },
    fetchBalances: async () => ({ ok: true, body: { balances: [] }, httpStatus: 200 }),
    storeAccountBalances: async () => {},
    fetchPage: async ({ accountUid, continuationKey, dateFrom, transactionStatus }) => {
      calls.push({ uid: accountUid, key: continuationKey, date: dateFrom, status: transactionStatus });
      if (transactionStatus === "HOLD") holdDates.push(dateFrom);
      return { ok: true, body: { transactions: [] }, httpStatus: 200 };
    },
    storeRawPayload: async ({ endpoint }) => { stored.push(endpoint); return { ok: true }; },
    updateAccountResumeState: async ({ accountId, resumeContinuationKey, resumeDateFrom }) => {
      const account = c.accounts.find((a) => a.id === accountId)!;
      account.resumeContinuationKey = resumeContinuationKey;
      account.resumeDateFrom = resumeDateFrom;
    },
    recordConnectionFailure: async ({ errorCode, endpoint }) => { failed.push({ errorCode, endpoint }); },
    holdsEnabled: true, readPendingHolds: async () => [],
    readHoldPools: async () => ({ holds: [], booked: [] }),
    pairHold: async () => { paired.push("called"); },
    expireHolds: async ({ holdIds }) => { expired.push(...holdIds); },
    finishRun: async () => {},
  };
  return { c, ports, calls, stored, failed, claims, holdDates, expired, paired };
}

describe("fix #53 — an account's thrown transaction failure", () => {
  it("skips every hold-stage operation for the thrown account, while both siblings get HOLD fetches", async () => {
    const f = fixture("Lazur");
    const pendingReads: string[] = [];
    const poolReads: string[] = [];
    f.ports.storeRawPayload = async ({ endpoint }) => {
      f.stored.push(endpoint);
      if (endpoint === "/accounts/invented-uid-2/transactions") {
        throw new RawPageStoredError(new Error("invented malformed page"));
      }
      return { ok: true };
    };
    f.ports.readPendingHolds = async ({ accountId }) => {
      pendingReads.push(accountId);
      return [];
    };
    f.ports.readHoldPools = async ({ accountId }) => {
      poolReads.push(accountId);
      return { holds: [], booked: [] };
    };
    const result = await runSync(f.ports);
    expect(f.calls.filter((call) => call.status === null).map((call) => call.uid)).toEqual([
      "invented-uid-1", "invented-uid-2", "invented-uid-3",
    ]);
    expect(f.calls.filter((call) => call.status === "HOLD").map((call) => call.uid)).toEqual([
      "invented-uid-1", "invented-uid-3",
    ]);
    expect(pendingReads).toEqual(["invented-account-1", "invented-account-3"]);
    expect(poolReads).toEqual(["invented-account-1", "invented-account-3"]);
    expect(result).toMatchObject({ status: "failed", accessesClaimed: 1, pagesFetched: 3 });
    expect(result.connectionOutcomes[0]?.holds).toMatchObject({ pages_fetched: 2, failures: [], paired: 0, expired: 0 });
    expect(result.connectionOutcomes[0]?.failures).toEqual([{ error_code: "unexpected_error", endpoint: "/accounts/invented-uid-2/transactions" }]);
  });

  it("keeps accounts 1 and 3, records the failed connection, and claims only one access", async () => {
    const f = fixture();
    f.ports.storeRawPayload = async ({ endpoint }) => {
      f.stored.push(endpoint);
      if (endpoint === "/accounts/invented-uid-2/transactions") {
        throw new RawPageStoredError(new Error("invented malformed payload"));
      }
      return { ok: true };
    };
    const result = await runSync(f.ports);
    expect(f.calls.filter((x) => x.status === null).map((x) => x.uid)).toEqual([
      "invented-uid-1", "invented-uid-2", "invented-uid-3",
    ]);
    expect(f.stored.filter((x) => x.endsWith("/transactions"))).toEqual([
      "/accounts/invented-uid-1/transactions", "/accounts/invented-uid-2/transactions",
      "/accounts/invented-uid-3/transactions",
    ]);
    expect(result).toMatchObject({ status: "failed", pagesFetched: 3, accessesClaimed: 1,
      successfulConnectionIds: [] });
    expect(f.claims).toEqual([f.c.id]);
    expect(result.connectionOutcomes[0]?.failures).toEqual([{ error_code: "unexpected_error", endpoint: "/accounts/invented-uid-2/transactions" }]);
    expect(f.failed).toEqual([{ errorCode: "unexpected_error", endpoint: "/accounts/invented-uid-2/transactions" }]);
    expect(evaluateHealth({ now, runs: [{ startedAt: now }], connections: [{
      id: f.c.id, institutionName: "Orbita", createdAt: new Date("2026-09-01T00:00:00Z"),
      status: "active", consentValidUntil: f.c.consentValidUntil,
      lastSuccessfulSyncAt: f.c.lastSuccessfulSyncAt,
      lastError: `${f.failed[0]!.errorCode} ${f.failed[0]!.endpoint}`,
    }] }).alarm).toBe(true);
  });

  it("a 429 on account 1 stops accounts 2 and 3 without a second access", async () => {
    const f = fixture();
    f.ports.fetchPage = async ({ accountUid, dateFrom, continuationKey, transactionStatus }) => {
      f.calls.push({ uid: accountUid, date: dateFrom, key: continuationKey, status: transactionStatus });
      return { ok: false, errorCode: "http_429", body: {}, httpStatus: 429 };
    };
    const result = await runSync(f.ports);
    expect(f.calls.map((x) => x.uid)).toEqual(["invented-uid-1"]);
    expect(result).toMatchObject({ status: "failed", accessesClaimed: 1 });
    expect(f.failed).toEqual([{ errorCode: "http_429", endpoint: "/accounts/invented-uid-1/transactions" }]);
  });

  it("after two stored pages, a throw keeps the last durable key; the next run resumes without re-storing them", async () => {
    const f = fixture("Orbita", 1);
    let fail = true;
    const rows = new Set<string>();
    f.ports.fetchPage = async ({ accountUid, continuationKey, dateFrom, transactionStatus }) => {
      f.calls.push({ uid: accountUid, key: continuationKey, date: dateFrom, status: transactionStatus });
      const next = continuationKey === null ? "invented-second" : continuationKey === "invented-second" ? "invented-third" : null;
      return { ok: true, body: { transactions: [{ entry_reference: `invented-row-${continuationKey ?? "first"}` }], ...(next ? { continuation_key: next } : {}) }, httpStatus: 200 };
    };
    f.ports.storeRawPayload = async ({ endpoint, payload }) => {
      f.stored.push(endpoint);
      if (fail && f.stored.filter((x) => x.endsWith("/transactions")).length === 3) {
        throw new RawPageStoredError(new Error("invented parse failure"));
      }
      if (endpoint.endsWith("/transactions")) {
        for (const row of (payload as { transactions: Array<{ entry_reference: string }> }).transactions) rows.add(row.entry_reference);
      }
      return { ok: true };
    };
    const first = await runSync(f.ports);
    expect(first).toMatchObject({ status: "failed", pagesFetched: 3, accessesClaimed: 1 });
    expect(f.c.accounts[0]).toMatchObject({ resumeContinuationKey: "invented-third", resumeDateFrom: "2026-09-23" });
    fail = false;
    const second = await runSync(f.ports);
    expect(second.status).toBe("completed");
    expect(f.calls.map((x) => x.key)).toEqual([null, "invented-second", "invented-third", "invented-third"]);
    expect([...rows].sort()).toEqual(["invented-row-first", "invented-row-invented-second", "invented-row-invented-third"]);
    expect(f.c.accounts[0]).toMatchObject({ resumeContinuationKey: null, resumeDateFrom: null });
  });
});

describe("fix #54 — pending holds widen one account's fetch", () => {
  it("fetches a 50-day-old pending hold and expires it only when absent; 120-day hold expires outright", async () => {
    for (const present of [false, true]) {
      const f = fixture("Lazur", 1);
      f.ports.readPendingHolds = async () => [
        { id: "invented-50", entryReference: "invented-ref-50", transactionDateResolved: "2026-08-13" },
        { id: "invented-120", entryReference: "invented-ref-120", transactionDateResolved: "2026-06-04" },
      ];
      const original = f.ports.fetchPage;
      f.ports.fetchPage = async (params) => params.transactionStatus === "HOLD" && present
        ? (f.holdDates.push(params.dateFrom), { ok: true, body: { transactions: [{ status: "HOLD", entry_reference: "invented-ref-50" }, { status: "HOLD", entry_reference: "invented-ref-120" }] }, httpStatus: 200 })
        : original(params);
      const result = await runSync(f.ports);
      expect(f.holdDates).toEqual(["2026-07-05"]);
      expect(f.expired.sort()).toEqual(present ? ["invented-120"] : ["invented-120", "invented-50"]);
      expect(result.connectionOutcomes[0]?.holds?.expired).toBe(present ? 1 : 2);
    }
  });

  it("a failed hold fetch expires nothing, even beyond 89 days", async () => {
    const f = fixture("Lazur", 1);
    f.ports.readPendingHolds = async () => [{ id: "invented-old", entryReference: "invented-ref", transactionDateResolved: "2026-06-04" }];
    const original = f.ports.fetchPage;
    f.ports.fetchPage = async (params) => params.transactionStatus === "HOLD"
      ? { ok: false, errorCode: "http_500", body: {}, httpStatus: 500 } : original(params);
    const result = await runSync(f.ports);
    expect(f.expired).toEqual([]);
    expect(result.connectionOutcomes[0]?.holds?.expired).toBe(0);
  });

  it("when the pending read fails, uses 30 days, records it, does not expire, and still reaches pairing", async () => {
    const f = fixture("Lazur", 1);
    f.ports.readPendingHolds = async () => { throw new Error("invented read failure"); };
    f.ports.readHoldPools = async () => ({
      holds: [{ id: "invented-hold", accountId: "invented-account-1", direction: "DBIT", currency: "PLN", amountMinor: 1234, merchantKey: null, transactionDateResolved: "2026-10-01" }],
      booked: [{ id: "invented-booked", accountId: "invented-account-1", direction: "DBIT", currency: "PLN", amountMinor: 1234, merchantKey: null, bookingDate: "2026-10-02", counterpartyNumber: null, eligibleForPairing: true }],
    });
    const result = await runSync(f.ports);
    expect(f.holdDates).toEqual(["2026-09-02"]);
    expect(f.expired).toEqual([]);
    expect(f.paired).toEqual(["called"]);
    expect(result.connectionOutcomes[0]?.holds?.failures).toEqual([{ error_code: "hold_expiry_failed", endpoint: "read_pending_holds" }]);
  });
});

describe("fix #55 — refused stored continuation key", () => {
  it.each([400, 404, 410, 429, 500])("HTTP %i on first resumed request has the specified key lifetime and no retry", async (status) => {
    const f = fixture("Orbita", 2);
    f.c.accounts[0]!.resumeContinuationKey = "invented-stale";
    f.c.accounts[0]!.resumeDateFrom = "2026-07-01";
    f.ports.fetchPage = async ({ accountUid, dateFrom, continuationKey, transactionStatus }) => {
      f.calls.push({ uid: accountUid, date: dateFrom, key: continuationKey, status: transactionStatus });
      return accountUid === "invented-uid-1"
        ? { ok: false, errorCode: `http_${status}`, body: {}, httpStatus: status }
        : { ok: true, body: { transactions: [] }, httpStatus: 200 };
    };
    const result = await runSync(f.ports);
    const keep = status === 429 || status === 500;
    expect(f.c.accounts[0]).toMatchObject({
      resumeContinuationKey: keep ? "invented-stale" : null,
      resumeDateFrom: keep ? "2026-07-01" : null,
    });
    expect(f.calls.filter((x) => x.uid === "invented-uid-1")).toHaveLength(1);
    expect(f.calls.some((x) => x.uid === "invented-uid-2")).toBe(status !== 429);
    expect(result.connectionOutcomes[0]?.failures).toEqual([{ error_code: `http_${status}`, endpoint: "/accounts/invented-uid-1/transactions" }]);
    if (!keep) {
      f.calls.length = 0;
      f.ports.fetchPage = async (params) => { f.calls.push({ uid: params.accountUid, date: params.dateFrom, key: params.continuationKey, status: params.transactionStatus }); return { ok: true, body: { transactions: [] }, httpStatus: 200 }; };
      await runSync(f.ports);
      expect(f.calls.find((x) => x.uid === "invented-uid-1")).toMatchObject({ key: null, date: computeWindowDateFrom(f.c.lastSuccessfulSyncAt, now) });
    }
  });

  it("a later-page 4xx on a fresh chain retains the last reached key", async () => {
    const calls: Array<string | null> = [];
    const result = await runAccountPageChain({
      fetchPage: async ({ continuationKey }) => {
        calls.push(continuationKey);
        return continuationKey === null
          ? { ok: true, body: { transactions: [], continuation_key: "invented-next" }, httpStatus: 200 }
          : { ok: false, errorCode: "http_404", body: {}, httpStatus: 404 };
      },
      storePage: async () => ({ ok: true }), recordProgress: async () => {},
    }, { accountUid: "invented", dateFrom: "2026-09-23", startContinuationKey: null });
    expect(calls).toEqual([null, "invented-next"]);
    expect(result).toMatchObject({ completed: false, resumeContinuationKey: "invented-next", resumeDateFrom: "2026-09-23", errorCode: "http_404" });
  });
});
