/** Sync errors told apart, task 1: assertions from brief criteria 1–4 and spec §6.
 * Pure orchestration tests: no bank, filesystem credentials, or database writes.
 * Real persistence is also asserted in normalise-orbita.test.ts against the local edge stub.
 */
import { vi, describe, expect, it } from "vitest";
import { RawPageStoredError, UnresolvableAccountError } from "../../supabase/functions/_shared/eb/pageChain.ts";
import { runSync, type ConnectionToSync, type SyncRunPorts } from "../../supabase/functions/_shared/eb/syncRun.ts";
import { ERROR_CLASS, errorClassOf } from "../../supabase/functions/_shared/health/errorClass.ts";

function fixture() {
  const connection: ConnectionToSync = {
    id: "invented-connection", institutionName: "Orbita", lastSuccessfulSyncAt: null,
    consentValidUntil: new Date("2099-01-01T00:00:00Z"),
    accounts: ["alpha", "beta", "gamma"].map((name) => ({
      id: `invented-local-${name}`, ebAccountUid: `invented-eb-${name}`, product: null,
      resumeContinuationKey: null, resumeDateFrom: null,
    })),
  };
  const pages: string[] = [];
  const failures: Parameters<SyncRunPorts["recordConnectionFailure"]>[0][] = [];
  const finishes: Parameters<SyncRunPorts["finishRun"]>[0][] = [];
  const ports: SyncRunPorts = {
    now: () => new Date("2030-01-01T07:00:00Z"), elapsedMs: () => 0,
    createRun: async () => "invented-run", listActiveConnections: async () => [connection],
    markConnectionRejected: vi.fn(async () => {}),
    markConnectionExpired: async () => {}, claimConnectionAccess: async () => ({ allowed: true }),
    fetchBalances: async () => ({ ok: true, body: { balances: [] }, httpStatus: 200 }),
    storeAccountBalances: async () => {},
    fetchPage: async ({ accountUid }) => {
      pages.push(accountUid);
      return { ok: true, body: { transactions: [] }, httpStatus: 200 };
    },
    storeRawPayload: async () => ({ ok: true }), updateAccountResumeState: async () => {},
    recordConnectionFailure: async (failure) => { failures.push(structuredClone(failure)); },
    holdsEnabled: false, readHoldPools: async () => ({ holds: [], booked: [] }),
    pairHold: async () => {}, readPendingHolds: async () => [], expireHolds: async () => {},
    finishRun: async (finish) => { finishes.push(structuredClone(finish)); },
  };
  return { connection, ports, pages, failures, finishes };
}

const alphaPath = "/accounts/invented-eb-alpha/transactions";
const betaPath = "/accounts/invented-eb-beta/transactions";
const allUids = ["invented-eb-alpha", "invented-eb-beta", "invented-eb-gamma"];

describe("sync errors told apart §6 — account endpoint attribution", () => {
  it.each([
    ["store rejection", new Error("invented private detail"), 2],
    ["normalisation after raw storage", new RawPageStoredError(new Error("invented private detail")), 3],
    ["non-Error throw", null, 2],
    ["untrusted error-shaped object", { errorCode: "http_429", endpoint: "/invented-wrong", message: "invented private detail" }, 2],
  ] as const)("C1/C2: %s names A and does not fail B or C", async (_label, thrown, count) => {
    const f = fixture();
    f.ports.storeRawPayload = async ({ endpoint }) => {
      if (endpoint === alphaPath) throw thrown;
      return { ok: true };
    };
    const result = await runSync(f.ports);
    expect(result.status).toBe("failed");
    expect(f.pages).toEqual(allUids);
    expect(result.pagesFetched).toBe(count);
    expect(result.successfulConnectionIds).toEqual([]);
    expect(result.connectionOutcomes[0]?.failures).toEqual([
      { error_code: "unexpected_error", endpoint: alphaPath },
    ]);
    expect(f.failures).toEqual([
      { connectionId: f.connection.id, errorCode: "unexpected_error", endpoint: alphaPath },
    ]);
    expect(f.finishes).toEqual([expect.objectContaining({ connectionOutcomes: result.connectionOutcomes })]);
    expect(JSON.stringify(f.finishes)).not.toContain("invented private detail");
    expect(errorClassOf(`unexpected_error ${alphaPath}`)).toBe(ERROR_CLASS.UNKNOWN);
  });

  it("C2: two throwing accounts keep their own paths, while the third completes", async () => {
    const f = fixture();
    f.ports.storeRawPayload = async ({ endpoint }) => {
      if (endpoint === alphaPath || endpoint === betaPath) throw new Error("invented failure");
      return { ok: true };
    };
    const result = await runSync(f.ports);
    expect(f.pages).toEqual(allUids);
    expect(result.pagesFetched).toBe(1);
    expect(result.connectionOutcomes[0]?.failures).toEqual([
      { error_code: "unexpected_error", endpoint: alphaPath },
      { error_code: "unexpected_error", endpoint: betaPath },
    ]);
    expect(f.failures).toEqual([
      { connectionId: f.connection.id, errorCode: "unexpected_error", endpoint: alphaPath },
      { connectionId: f.connection.id, errorCode: "unexpected_error", endpoint: betaPath },
    ]);
    expect(f.finishes[0]?.connectionOutcomes).toEqual(result.connectionOutcomes);
  });

  it("C1: a resume-state read throws before the chain starts, still naming A", async () => {
    const f = fixture();
    Object.defineProperty(f.connection.accounts[0]!, "resumeContinuationKey", {
      get() { throw new Error("invented resume read failure"); },
    });
    const result = await runSync(f.ports);
    expect(f.pages).toEqual(allUids.slice(1));
    expect(result.connectionOutcomes[0]?.failures).toEqual([
      { error_code: "unexpected_error", endpoint: alphaPath },
    ]);
    expect(f.failures).toEqual([
      { connectionId: f.connection.id, errorCode: "unexpected_error", endpoint: alphaPath },
    ]);
    expect(result.connectionOutcomes[0]?.windows.map((window) => window.endpoint)).toEqual([
      betaPath, "/accounts/invented-eb-gamma/transactions",
    ]);
  });

  it.each([false, true])("C3: UnresolvableAccountError keeps its own endpoint (wrapped=%s)", async (wrapped) => {
    const f = fixture();
    // Deliberately different from A's path: preserving a carried path is observable.
    const carriedPath = "/accounts/invented-carried-uid/transactions";
    const error = new UnresolvableAccountError("invented unresolvable detail", carriedPath);
    f.ports.storeRawPayload = async ({ endpoint }) => {
      if (endpoint === alphaPath) throw wrapped ? new RawPageStoredError(error) : error;
      return { ok: true };
    };
    const result = await runSync(f.ports);
    expect(f.pages).toEqual(allUids);
    expect(result.connectionOutcomes[0]?.failures).toEqual([
      { error_code: "unresolvable_account", endpoint: carriedPath },
    ]);
    expect(f.failures).toEqual([
      { connectionId: f.connection.id, errorCode: "unresolvable_account", endpoint: carriedPath },
    ]);
    expect(errorClassOf(`unresolvable_account ${carriedPath}`)).toBe(ERROR_CLASS.UNKNOWN);
  });

  it("C4: a connection access-claim throw stays unknown, not an account's endpoint", async () => {
    const f = fixture();
    f.ports.claimConnectionAccess = async () => { throw new Error("invented claim failure"); };
    const result = await runSync(f.ports);
    expect(f.pages).toEqual([]);
    expect(result.status).toBe("failed");
    expect(result.connectionOutcomes[0]?.failures).toEqual([
      { error_code: "unexpected_error", endpoint: "unknown" },
    ]);
    expect(f.failures).toEqual([
      { connectionId: f.connection.id, errorCode: "unexpected_error", endpoint: "unknown" },
    ]);
    expect(f.finishes[0]?.connectionOutcomes).toEqual(result.connectionOutcomes);
  });
});
