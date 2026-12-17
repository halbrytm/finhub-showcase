/**
 * Step 1.7 verifier tests, derived from AC16, AC19, AC35 and D1.7-A..F.
 *
 * Unit tests force failures through the dependency-free orchestration. The
 * database/HTTP tests call the real local Edge Function against an invented
 * bank stub. Every committed fixture is explicitly removed after its test;
 * transaction-only fixtures are rolled back.
 */
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import { promisify } from "node:util";

import type { Sql } from "postgres";
import { vi, afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  abandonCutoff,
  RUN_ABANDON_THRESHOLD_MS,
  runSync,
  type ConnectionToSync,
  type SyncRunPorts,
} from "../../supabase/functions/_shared/eb/syncRun.ts";
import { RawPageStoredError } from "../../supabase/functions/_shared/eb/pageChain.ts";
import { attempt, connect, inRolledBackTransaction } from "../rls/support.ts";
import {
  readLocalEdgeCredentials,
  type LocalEdgeCredentials,
} from "./local-edge-credentials.ts";

const STUB_PORT = 54390;
const execFileAsync = promisify(execFile);

interface StubRequest {
  path: string;
  query: URLSearchParams;
}

interface StubReply {
  status?: number;
  body: unknown;
}

let sql: Sql;
let server: Server;
let edgeCredentials: LocalEdgeCredentials;
let stubRequests: StubRequest[] = [];
let holdRequests: StubRequest[] = [];
let stubHandler: (request: StubRequest) => StubReply | Promise<StubReply> = () => ({
  body: { transactions: [] },
});
let baselineRunIds = new Set<string>();
const committedConnectionIds = new Set<string>();

beforeAll(async () => {
  sql = await connect();
  edgeCredentials = readLocalEdgeCredentials();
  server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", `http://127.0.0.1:${STUB_PORT}`);
      const seen = { path: url.pathname, query: url.searchParams };
      const isHold = url.searchParams.get("transaction_status") === "HOLD";
      (isHold ? holdRequests : stubRequests).push(seen);
      const reply = isHold ? { body: { transactions: [] } } : await stubHandler(seen);
      response.statusCode = reply.status ?? 200;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(reply.body));
    })().catch((error: unknown) => {
      response.statusCode = 500;
      response.end(JSON.stringify({ error: String(error) }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(STUB_PORT, "0.0.0.0", resolve);
  });
}, 30_000);

beforeEach(async () => {
  holdRequests = [];
  stubRequests = [];
  stubHandler = ({ path }) =>
    path.endsWith("/balances")
      ? { body: { balances: [] } }
      : { body: { transactions: [] } };
  const rows = await sql<{ id: string }[]>`select id from public.sync_runs`;
  baselineRunIds = new Set(rows.map(({ id }) => id));
});

afterEach(async () => {
  for (const request of holdRequests) {
    expect(request.query.get("transaction_status")).toBe("HOLD");
    expect(request.query.get("date_from")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  }
  for (const connectionId of committedConnectionIds) {
    await sql`
      delete from public.transactions
      where account_id in (select id from public.accounts where connection_id = ${connectionId})
    `;
    await sql`
      delete from public.balances
      where account_id in (select id from public.accounts where connection_id = ${connectionId})
    `;
    await sql`delete from public.raw_payloads where connection_id = ${connectionId}`;
    await sql`delete from public.connection_accesses where connection_id = ${connectionId}`;
    await sql`delete from public.accounts where connection_id = ${connectionId}`;
    await sql`delete from public.bank_connections where id = ${connectionId}`;
  }
  committedConnectionIds.clear();

  const runs = await sql<{ id: string }[]>`select id from public.sync_runs`;
  for (const { id } of runs) {
    if (!baselineRunIds.has(id)) await sql`delete from public.sync_runs where id = ${id}`;
  }
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (sql) await sql.end({ timeout: 5 });
});

function accountConnection(id: string, accountUid = `${id}-account`): ConnectionToSync {
  return {
    id,
    lastSuccessfulSyncAt: new Date("2029-01-01T00:00:00Z"),
    consentValidUntil: new Date("2099-01-01T00:00:00Z"),
    institutionName: "Orbita",
    accounts: [
      {
        id: `${id}-account-id`,
        ebAccountUid: accountUid,
        product: null,
        resumeContinuationKey: null,
        resumeDateFrom: null,
      },
    ],
  };
}

function expectedOutcome(
  id: string,
  pagesFetched: number,
  failures: Array<{ error_code: string; endpoint: string }> = [],
  chainStarted = true,
) {
  return {
    connection_id: id,
    pages_fetched: pagesFetched,
    failures,
    windows: chainStarted
      ? [{ endpoint: `/accounts/${id}-account/transactions`, date_from: "2028-12-25", resumed: false }]
      : [],
  };
}

function memoryPorts(connections: ConnectionToSync[]): SyncRunPorts & {
  events: string[];
  finishes: Parameters<SyncRunPorts["finishRun"]>[0][];
  failures: Parameters<SyncRunPorts["recordConnectionFailure"]>[0][];
} {
  const events: string[] = [];
  const expiredWrites: string[] = [];
  const finishes: Parameters<SyncRunPorts["finishRun"]>[0][] = [];
  const failures: Parameters<SyncRunPorts["recordConnectionFailure"]>[0][] = [];
  return {
    events,
    finishes,
    failures,
    now: () => new Date("2030-06-01T12:00:00Z"),
    createRun: async () => "invented-run",
    listActiveConnections: async () => connections,
    markConnectionRejected: vi.fn(async () => {}),
    markConnectionExpired: async (id) => { expiredWrites.push(id); },
    claimConnectionAccess: async (connectionId) => {
      events.push(`claim:${connectionId}`);
      return { allowed: true };
    },
    fetchBalances: async ({ accountUid }) => {
      events.push(`balance:${accountUid}`);
      return { ok: true, body: { balances: [] }, httpStatus: 200 };
    },
    storeAccountBalances: async ({ accountId }) => {
      events.push(`store-balance:${accountId}`);
    },
    fetchPage: async ({ accountUid }) => {
      events.push(`page:${accountUid}`);
      return { ok: true, body: { transactions: [] }, httpStatus: 200 };
    },
    storeRawPayload: async ({ connectionId, endpoint }) => {
      events.push(`store:${connectionId}:${endpoint}`);
      return { ok: true };
    },
    updateAccountResumeState: async ({ accountId }) => {
      events.push(`resume:${accountId}`);
    },
    recordConnectionFailure: async (failure) => {
      failures.push(structuredClone(failure));
    },
    holdsEnabled: true,
    readHoldPools: async () => ({ holds: [], booked: [] }),
    pairHold: async () => {},
    readPendingHolds: async () => [],
    expireHolds: async () => {},
    finishRun: async (finish) => {
      finishes.push(structuredClone(finish));
    },
  };
}

describe("AC19 and D1.7-C/D — failures are isolated and every created run finishes", () => {
  it("AC60 keeps a returned failure before a thrown failure, in last_error write order", async () => {
    const ports = memoryPorts([accountConnection("first")]);
    ports.fetchBalances = async () => ({ ok: false, errorCode: "http_503", body: { invented_private_detail: "do not store" }, httpStatus: 503 });
    ports.storeRawPayload = async ({ endpoint }) => {
      if (endpoint.endsWith("/transactions")) throw new Error("invented thrown private detail");
      return { ok: true };
    };

    const result = await runSync(ports);
    expect(result.status).toBe("failed");
    expect(ports.failures).toEqual([
      { connectionId: "first", errorCode: "http_503", endpoint: "/accounts/first-account/balances" },
      { connectionId: "first", errorCode: "unexpected_error", endpoint: "/accounts/first-account/transactions" },
    ]);
    expect(result.connectionOutcomes).toEqual([expectedOutcome("first", 0, [
      { error_code: "http_503", endpoint: "/accounts/first-account/balances" },
      { error_code: "unexpected_error", endpoint: "/accounts/first-account/transactions" },
    ])]);
    expect(JSON.stringify(result.connectionOutcomes)).not.toContain("private detail");
    expect(JSON.stringify(result.connectionOutcomes)).not.toContain("private_detail");
  });

  it("AC30/AC40: counts a stored page before normalisation fails, records failure, and resumes from the last reached key", async () => {
    const first = accountConnection("first");
    const ports = memoryPorts([first, accountConnection("second")]);
    let failedOnce = false;
    const seenKeys: Array<string | null> = [];
    ports.fetchPage = async ({ accountUid, continuationKey }) => {
      if (accountUid === "first-account") {
        seenKeys.push(continuationKey);
        if (continuationKey === null) {
          return { ok: true, body: { transactions: [], continuation_key: "invented-next-page" }, httpStatus: 200 };
        }
      }
      return { ok: true, body: { transactions: [] }, httpStatus: 200 };
    };
    ports.storeRawPayload = async ({ connectionId, endpoint }) => {
      if (connectionId === "first" && endpoint.endsWith("/transactions") && !failedOnce && seenKeys.length === 2) {
        failedOnce = true;
        throw new RawPageStoredError(new Error("invented normalisation failure"));
      }
      return { ok: true };
    };
    const resumeWrites: Array<{ key: string | null; dateFrom: string | null }> = [];
    ports.updateAccountResumeState = async ({ accountId, resumeContinuationKey, resumeDateFrom }) => {
      if (accountId === first.accounts[0]!.id) {
        resumeWrites.push({ key: resumeContinuationKey, dateFrom: resumeDateFrom });
        first.accounts[0]!.resumeContinuationKey = resumeContinuationKey;
        first.accounts[0]!.resumeDateFrom = resumeDateFrom;
      }
    };

    const failed = await runSync(ports);
    expect(failed).toMatchObject({ status: "failed", pagesFetched: 3,
      connectionOutcomes: [
        expectedOutcome("first", 2, [{ error_code: "unexpected_error", endpoint: "/accounts/first-account/transactions" }]),
        expectedOutcome("second", 1),
      ], successfulConnectionIds: ["second"] });
    expect(ports.failures).toEqual([expect.objectContaining({ connectionId: "first" })]);
    expect(resumeWrites).toHaveLength(1);
    expect(resumeWrites[0]?.key).toBe("invented-next-page");
    expect(resumeWrites[0]?.dateFrom).toBeTruthy();

    const resumed = await runSync(ports);
    expect(seenKeys).toEqual([null, "invented-next-page", "invented-next-page"]);
    expect(resumed.status).toBe("completed");
    expect(first.accounts[0]!.resumeContinuationKey).toBeNull();
  });

  it("AC30: does not count an ordinary error before a transaction raw insert", async () => {
    const ports = memoryPorts([accountConnection("first"), accountConnection("second")]);
    ports.storeRawPayload = async ({ connectionId, endpoint }) => {
      if (connectionId === "first" && endpoint.endsWith("/transactions")) {
        throw new Error("invented pre-insert failure");
      }
      return { ok: true };
    };
    const result = await runSync(ports);
    expect(result).toMatchObject({ status: "failed", pagesFetched: 1,
      connectionOutcomes: [
        expectedOutcome("first", 0, [{ error_code: "unexpected_error", endpoint: "/accounts/first-account/transactions" }]),
        expectedOutcome("second", 1),
      ], successfulConnectionIds: ["second"] });
    expect(ports.failures).toEqual([expect.objectContaining({ connectionId: "first" })]);
    expect(ports.finishes).toEqual([expect.objectContaining({ status: "failed", pagesFetched: 1 })]);
  });
  it("continues to the second connection when the first throws in a database write", async () => {
    const ports = memoryPorts([accountConnection("first"), accountConnection("second")]);
    ports.storeAccountBalances = async ({ accountId }) => {
      ports.events.push(`store-balance:${accountId}`);
      if (accountId === "first-account-id") throw new Error("invented database write failure");
    };

    const result = await runSync(ports);

    expect(ports.events).toContain("page:first-account");
    expect(ports.events).toContain("page:second-account");
    expect(ports.failures).toEqual([{ connectionId: "first", errorCode: "unexpected_error", endpoint: "/accounts/first-account/balances" }]);
    expect(result.status).toBe("failed");
    expect(result.successfulConnectionIds).toEqual(["second"]);
    expect(result.connectionOutcomes).toEqual([
      expectedOutcome("first", 1, [{ error_code: "unexpected_error", endpoint: "/accounts/first-account/balances" }]),
      expectedOutcome("second", 1),
    ]);
    expect(ports.finishes).toEqual([
      expect.objectContaining({ status: "failed", accessCount: 2 }),
    ]);
  });

  it("keeps already fetched pages in the failed connection's recorded page count when a later write throws", async () => {
    const ports = memoryPorts([accountConnection("first"), accountConnection("second")]);
    ports.fetchPage = async ({ accountUid, continuationKey }) => {
      ports.events.push(`page:${accountUid}:${continuationKey ?? "first"}`);
      if (accountUid === "first-account" && continuationKey === null) {
        return {
          ok: true,
          body: { transactions: [], continuation_key: "second-page" },
          httpStatus: 200,
        };
      }
      return { ok: true, body: { transactions: [] }, httpStatus: 200 };
    };
    ports.updateAccountResumeState = async ({ accountId, resumeContinuationKey }) => {
      if (accountId === "first-account-id" && resumeContinuationKey === "second-page") {
        throw new Error("invented resume-state write failure after page one was stored");
      }
    };

    const result = await runSync(ports);

    expect(ports.events).toContain("page:second-account:first");
    expect(result.connectionOutcomes).toEqual([
      expectedOutcome("first", 1, [{ error_code: "unexpected_error", endpoint: "/accounts/first-account/transactions" }]),
      expectedOutcome("second", 1),
    ]);
    expect(result.pagesFetched).toBe(2);
    expect(result.status).toBe("failed");
  });

  it("records failed and leaves every connection unsuccessful when every connection fails", async () => {
    const ports = memoryPorts([accountConnection("first"), accountConnection("second")]);
    ports.fetchPage = async () => ({ ok: false, errorCode: "invented_fetch_failure" });

    const result = await runSync(ports);

    expect(result.status).toBe("failed");
    expect(result.successfulConnectionIds).toEqual([]);
    expect(result.connectionOutcomes).toEqual([
      expectedOutcome("first", 0, [{ error_code: "invented_fetch_failure", endpoint: "/accounts/first-account/transactions" }]),
      expectedOutcome("second", 0, [{ error_code: "invented_fetch_failure", endpoint: "/accounts/second-account/transactions" }]),
    ]);
    expect(ports.finishes).toEqual([
      expect.objectContaining({ status: "failed", pagesFetched: 0, accessCount: 2 }),
    ]);
  });

  it("skips a budget-refused connection without failing or stopping the next one", async () => {
    const ports = memoryPorts([accountConnection("refused"), accountConnection("allowed")]);
    ports.claimConnectionAccess = async (connectionId) => {
      ports.events.push(`claim:${connectionId}`);
      return { allowed: connectionId !== "refused" };
    };

    const result = await runSync(ports);

    expect(ports.events).not.toContain("balance:refused-account");
    expect(ports.events).toContain("page:allowed-account");
    expect(result).toMatchObject({ status: "completed", accessesClaimed: 1 });
    expect(result.successfulConnectionIds).toEqual(["allowed"]);
  });

  it("AC44: finishes a no-connection run as nothing_synced with zero accesses", async () => {
    const ports = memoryPorts([]);

    const result = await runSync(ports);

    expect(result).toMatchObject({
      status: "nothing_synced",
      pagesFetched: 0,
      accessesClaimed: 0,
      connectionOutcomes: [],
      successfulConnectionIds: [],
    });
    expect(ports.finishes).toHaveLength(1);
    expect(ports.finishes[0]?.status).toBe("nothing_synced");
  });

  it("AC44: every budget refusal yields nothing_synced without a fetch", async () => {
    const ports = memoryPorts([accountConnection("first"), accountConnection("second")]);
    ports.claimConnectionAccess = async (id) => {
      ports.events.push(`claim:${id}`);
      return { allowed: false };
    };

    const result = await runSync(ports);

    expect(result).toMatchObject({
      status: "nothing_synced",
      accessesClaimed: 0,
      successfulConnectionIds: [],
      connectionOutcomes: [
        expectedOutcome("first", 0, [], false),
        expectedOutcome("second", 0, [], false),
      ],
    });
    expect(ports.events).toEqual(["claim:first", "claim:second"]);
    expect(ports.finishes[0]?.status).toBe("nothing_synced");
  });

  it("AC44: a successful connection with zero transaction pages is completed", async () => {
    // #196 (Codex A2-1) re-expressed this fixture: "zero transaction pages" used to be modelled
    // as a connection with no accounts, which #196 E3 now makes a `no_accounts` failure. The
    // intent — a connection that fetched nothing and failed nothing is completed — needs an
    // account whose fetches succeed and store no transaction page.
    const ports = memoryPorts([accountConnection("empty")]);
    ports.storeRawPayload = async ({ connectionId, endpoint }) => {
      ports.events.push(`store:${connectionId}:${endpoint}`);
      return { ok: true };
    };
    ports.fetchPage = async ({ accountUid }) => {
      ports.events.push(`page:${accountUid}`);
      return { ok: true, body: { transactions: [] }, httpStatus: 200 };
    };

    const result = await runSync(ports);

    expect(result).toMatchObject({
      status: "completed",
      accessesClaimed: 1,
      successfulConnectionIds: ["empty"],
    });
    expect(result.connectionOutcomes[0]?.failures).toEqual([]);
    expect(ports.finishes[0]?.status).toBe("completed");
  });

  describe("#196 E3 — a connection with no accounts is an error, decided before the access is claimed", () => {
    const emptyConnection = (id: string): ConnectionToSync => ({ ...accountConnection(id), accounts: [] });

    it("fails the run with no_accounts, claims no access, calls no bank, and is not successful", async () => {
      const ports = memoryPorts([emptyConnection("empty")]);

      const result = await runSync(ports);

      expect(result.status).toBe("failed");
      expect(result.accessesClaimed).toBe(0);
      expect(result.successfulConnectionIds).toEqual([]);
      expect(ports.events, "no claim, no balances, no page").toEqual([]);
      expect(result.connectionOutcomes).toHaveLength(1);
      expect(result.connectionOutcomes[0]).toMatchObject({ connection_id: "empty", pages_fetched: 0 });
      expect(result.connectionOutcomes[0]!.failures.map((f) => f.error_code)).toEqual(["no_accounts"]);
      expect(ports.failures).toEqual([expect.objectContaining({ connectionId: "empty", errorCode: "no_accounts" })]);
      expect(ports.finishes).toEqual([expect.objectContaining({ status: "failed", accessCount: 0 })]);
    });

    it("does not stop the next connection: it is claimed, fetched and successful", async () => {
      const ports = memoryPorts([emptyConnection("empty"), accountConnection("working")]);

      const result = await runSync(ports);

      expect(result.status).toBe("failed");
      expect(result.successfulConnectionIds).toEqual(["working"]);
      expect(result.accessesClaimed).toBe(1);
      expect(ports.events.filter((event) => event.startsWith("claim:"))).toEqual(["claim:working"]);
      expect(ports.events).toContain("page:working-account");
      expect(ports.failures.map((failure) => failure.connectionId)).toEqual(["empty"]);
    });

    it("an expired connection with no accounts is reported as expired, not as no_accounts", async () => {
      const expired: ConnectionToSync = {
        ...emptyConnection("expired-empty"),
        consentValidUntil: new Date("2030-05-01T00:00:00Z"),
      };
      const ports = memoryPorts([expired]);
      const marked: string[] = [];
      ports.markConnectionExpired = async (id) => {
        marked.push(id);
      };

      const result = await runSync(ports);

      expect(marked).toEqual(["expired-empty"]);
      expect(ports.failures).toEqual([]);
      expect(JSON.stringify(result.connectionOutcomes)).not.toContain("no_accounts");
      expect(result.status).toBe("nothing_synced");
      expect(ports.events).toEqual([]);
    });

    it("is still no_accounts when the run's deadline has already passed", async () => {
      // Adversarial: the deadline check (#154 D3) and #196 sit side by side; neither may claim.
      const ports = memoryPorts([emptyConnection("empty-late")]);
      ports.runDeadlineMs = 1;
      ports.elapsedMs = () => 10_000;

      const result = await runSync(ports);

      expect(ports.events.filter((event) => event.startsWith("claim:"))).toEqual([]);
      expect(result.accessesClaimed).toBe(0);
      expect(result.successfulConnectionIds).toEqual([]);
      expect(result.status).toBe("failed");
    });
  });

  it("still invokes finishRun with failed when listing connections throws", async () => {
    const ports = memoryPorts([]);
    ports.listActiveConnections = async () => {
      throw new Error("invented list failure");
    };

    const result = await runSync(ports);

    expect(result.status).toBe("failed");
    expect(ports.finishes).toEqual([
      expect.objectContaining({ status: "failed", connectionOutcomes: [] }),
    ]);
  });
});

describe("AC44 — sync run status is a database-enforced five-value vocabulary", () => {
  it("accepts the four prior statuses and nothing_synced, but refuses an unknown status", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      for (const status of ["running", "completed", "failed", "abandoned", "nothing_synced"]) {
        await tx`insert into public.sync_runs (status) values (${status})`;
      }
      const badInsert = await attempt(tx, (sp) =>
        sp`insert into public.sync_runs (status) values ('invented-fifth-status') returning id`,
      );
      const [running] = await tx<{ id: string }[]>`
        insert into public.sync_runs (status) values ('running') returning id
      `;
      if (!running) throw new Error("running fixture was not inserted");
      const badUpdate = await attempt(tx, (sp) =>
        sp`update public.sync_runs set status = 'invented-fifth-status' where id = ${running.id} returning id`,
      );

      expect(badInsert).toMatchObject({ refused: true, code: "23514" });
      expect(badUpdate).toMatchObject({ refused: true, code: "23514" });
    });
  });
});

describe("D1.7-B — only stale running rows are abandoned by the next run", () => {
  it("uses a named positive threshold and computes its boundary deterministically", () => {
    const now = new Date("2030-06-01T12:00:00Z");
    expect(RUN_ABANDON_THRESHOLD_MS).toBeGreaterThan(0);
    expect(abandonCutoff(now).getTime()).toBe(now.getTime() - RUN_ABANDON_THRESHOLD_MS);
  });

  it("abandons the old row, leaves the young row running, and does not abandon the new row", async () => {
    const [oldRun] = await sql<{ id: string }[]>`
      insert into public.sync_runs (status, started_at)
      values ('running', now() - interval '6 minutes') returning id
    `;
    const [youngRun] = await sql<{ id: string }[]>`
      insert into public.sync_runs (status, started_at)
      values ('running', now() - interval '4 minutes') returning id
    `;
    if (!oldRun || !youngRun) throw new Error("stale-run fixtures were not inserted");

    const response = await callSync({ connection_id: crypto.randomUUID() });
    expect(response.status).toBe(200);
    const allRuns = await sql<{ id: string; status: string }[]>`
      select id, status from public.sync_runs order by started_at
    `;
    const runs = allRuns.filter(({ id }) => !baselineRunIds.has(id));
    const byId = new Map(runs.map((run) => [run.id, run.status]));
    const newRuns = runs.filter(({ id }) => id !== oldRun.id && id !== youngRun.id);

    expect(byId.get(oldRun.id)).toBe("abandoned");
    expect(byId.get(youngRun.id)).toBe("running");
    expect(newRuns).toHaveLength(1);
    expect(newRuns[0]?.status).toBe("nothing_synced");
    expect(runs.filter(({ status }) => status === "abandoned")).toHaveLength(1);
  });
});

describe("AC16 — only a fully successful connection advances its sync time", () => {
  it("advances after an empty successful fetch", async () => {
    const fixture = await insertConnection("empty-success", "active", "2025-01-01T00:00:00Z");
    await insertAccount(fixture, "empty-success-account");

    const response = await callSync({ connection_id: fixture });
    const [connection] = await sql<{ last_successful_sync_at: Date | null }[]>`
      select last_successful_sync_at from public.bank_connections where id = ${fixture}
    `;

    expect(response.status).toBe(200);
    expect((await response.json()) as Record<string, unknown>).toMatchObject({ status: "completed" });
    expect((await newestNewRun())[0]?.status).toBe("completed");
    expect(stubRequests.map(({ path }) => path)).toEqual([
      "/accounts/empty-success-account/balances",
      "/accounts/empty-success-account/transactions",
    ]);
    expect(connection?.last_successful_sync_at?.getTime()).toBeGreaterThan(
      new Date("2025-01-01T00:00:00Z").getTime(),
    );
  });

  it("leaves the old time unchanged when a later page fails after page one succeeded", async () => {
    const original = new Date("2025-01-01T00:00:00Z");
    const fixture = await insertConnection("partial-failure", "active", original.toISOString());
    await insertAccount(fixture, "partial-failure-account");
    stubHandler = ({ path, query }) => {
      if (path.endsWith("/balances")) return { body: { balances: [] } };
      if (query.get("continuation_key") === null) {
        return { body: { transactions: [], continuation_key: "page-two" } };
      }
      return { status: 503, body: { error: "invented later-page failure" } };
    };

    const response = await callSync({ connection_id: fixture });
    const body = (await response.json()) as Record<string, unknown>;
    const [connection] = await sql<{ last_successful_sync_at: Date | null }[]>`
      select last_successful_sync_at from public.bank_connections where id = ${fixture}
    `;
    const [run] = await newestNewRun();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ status: "failed", pagesFetched: 1, accessesClaimed: 1 });
    expect(connection?.last_successful_sync_at?.toISOString()).toBe(original.toISOString());
    expect(run).toMatchObject({ status: "failed", pages_fetched: 1, access_count: 1 });
  });

  it("advances the successful first connection but not the failing second connection", async () => {
    const original = new Date("2025-01-01T00:00:00Z");
    const first = await insertConnection("first-success", "active", original.toISOString());
    const second = await insertConnection("second-failure", "active", original.toISOString());
    await insertAccount(first, "first-success-account");
    await insertAccount(second, "second-failure-account");
    stubHandler = ({ path }) =>
      path.includes("second-failure-account")
        ? { status: 502, body: { error: "invented failure" } }
        : path.endsWith("/balances")
          ? { body: { balances: [] } }
          : { body: { transactions: [] } };

    const response = await callSync();
    const rows = await sql<{ id: string; last_successful_sync_at: Date | null }[]>`
      select id, last_successful_sync_at from public.bank_connections
      where id in (${first}, ${second})
    `;
    const times = new Map(rows.map((row) => [row.id, row.last_successful_sync_at]));

    expect(response.status).toBe(200);
    expect((await response.json()) as Record<string, unknown>).toMatchObject({ status: "failed" });
    expect(times.get(first)?.getTime()).toBeGreaterThan(original.getTime());
    expect(times.get(second)?.toISOString()).toBe(original.toISOString());
  });
});

describe("AC45 — recovery clears only a fully successful connection's prior error", () => {
  const oldTime = "2025-01-01T00:00:00Z";
  const errorTime = "2025-01-02T00:00:00Z";

  async function giveOldError(id: string): Promise<void> {
    await sql`
      update public.bank_connections
      set last_error = 'invented old error', last_error_at = ${errorTime}
      where id = ${id}
    `;
  }

  async function state(id: string): Promise<{
    last_error: string | null;
    last_error_at: Date | null;
    last_successful_sync_at: Date | null;
  }> {
    const [row] = await sql<{
      last_error: string | null;
      last_error_at: Date | null;
      last_successful_sync_at: Date | null;
    }[]>`
      select last_error, last_error_at, last_successful_sync_at
      from public.bank_connections where id = ${id}
    `;
    if (!row) throw new Error("connection fixture disappeared");
    return row;
  }

  it("clears both error columns and advances sync time after a clean fetch", async () => {
    const id = await insertConnection("recovered", "active", oldTime);
    await insertAccount(id, "recovered-account");
    await giveOldError(id);

    const response = await callSync({ connection_id: id });
    const row = await state(id);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "completed" });
    expect(row.last_error).toBeNull();
    expect(row.last_error_at).toBeNull();
    expect(row.last_successful_sync_at?.getTime()).toBeGreaterThan(new Date(oldTime).getTime());
  });

  it("does not clear an error when this run's fetch fails", async () => {
    const id = await insertConnection("still-failed", "active", oldTime);
    await insertAccount(id, "still-failed-account");
    await giveOldError(id);
    stubHandler = () => ({ status: 503, body: { error: "invented bank refusal" } });

    const response = await callSync({ connection_id: id });
    const row = await state(id);

    expect(await response.json()).toMatchObject({ status: "failed" });
    expect((await newestNewRun())[0]?.status).toBe("failed");
    expect(row.last_error).not.toBeNull();
    expect(row.last_error_at).not.toBeNull();
    expect(row.last_successful_sync_at?.toISOString()).toBe(new Date(oldTime).toISOString());
  });

  it("leaves an old error untouched when the access budget refuses the connection", async () => {
    const id = await insertConnection("refused-error", "active", oldTime);
    await insertAccount(id, "refused-error-account");
    await giveOldError(id);
    for (let i = 0; i < 4; i++) {
      await sql`insert into public.connection_accesses (connection_id, accessed_at)
        values (${id}, now() - interval '1 hour')`;
    }

    const response = await callSync({ connection_id: id });
    const row = await state(id);

    expect(await response.json()).toMatchObject({ status: "nothing_synced", accessesClaimed: 0 });
    expect((await newestNewRun())[0]?.status).toBe("nothing_synced");
    expect(stubRequests).toEqual([]);
    expect(await accessCount(id)).toBe(4);
    expect(row.last_error).toBe("invented old error");
    expect(row.last_error_at?.toISOString()).toBe(new Date(errorTime).toISOString());
    expect(row.last_successful_sync_at?.toISOString()).toBe(new Date(oldTime).toISOString());
  });

  it("keeps an error written by one failed account despite another account succeeding", async () => {
    const id = await insertConnection("partial-account", "active", oldTime);
    await insertAccount(id, "partial-failing-account");
    await insertAccount(id, "partial-successful-account");
    stubHandler = ({ path }) => path.includes("partial-failing-account")
      ? { status: 503, body: { error: "invented account refusal" } }
      : path.endsWith("/balances")
        ? { body: { balances: [] } }
        : { body: { transactions: [] } };

    const response = await callSync({ connection_id: id });
    const row = await state(id);

    expect(await response.json()).toMatchObject({ status: "failed" });
    expect(stubRequests.some(({ path }) => path.includes("partial-successful-account"))).toBe(true);
    expect(row.last_error).not.toBeNull();
    expect(row.last_error_at).not.toBeNull();
    expect(row.last_successful_sync_at?.toISOString()).toBe(new Date(oldTime).toISOString());
  });

  it("clears only the successful connection in a mixed failed/successful run", async () => {
    const good = await insertConnection("mixed-good", "active", oldTime);
    const bad = await insertConnection("mixed-bad", "active", oldTime);
    await insertAccount(good, "mixed-good-account");
    await insertAccount(bad, "mixed-bad-account");
    await giveOldError(good);
    await giveOldError(bad);
    stubHandler = ({ path }) => path.includes("mixed-bad-account")
      ? { status: 503, body: { error: "invented mixed refusal" } }
      : path.endsWith("/balances")
        ? { body: { balances: [] } }
        : { body: { transactions: [] } };

    const response = await callSync();
    const goodRow = await state(good);
    const badRow = await state(bad);

    expect(await response.json()).toMatchObject({ status: "failed" });
    expect((await newestNewRun())[0]?.status).toBe("failed");
    expect(goodRow.last_error).toBeNull();
    expect(goodRow.last_error_at).toBeNull();
    expect(goodRow.last_successful_sync_at?.getTime()).toBeGreaterThan(new Date(oldTime).getTime());
    expect(badRow.last_error).not.toBeNull();
    expect(badRow.last_error_at).not.toBeNull();
    expect(badRow.last_successful_sync_at?.toISOString()).toBe(new Date(oldTime).toISOString());
  });
});

describe("AC35 and D1.7-E/F — the local shell trigger is gated, scoped and budgeted", () => {
  it("runs the actual shell command for only the requested active connection", async () => {
    const selected = await insertConnection("selected-shell", "active", null);
    const other = await insertConnection("other-shell", "active", null);
    await insertAccount(selected, "selected-shell-account");
    await insertAccount(other, "other-shell-account");

    const result = await runLocalTrigger(["--connection-id", selected]);

    expect(result.stdout).toContain("status=completed");
    expect(stubRequests.map(({ path }) => path)).toEqual([
      "/accounts/selected-shell-account/balances",
      "/accounts/selected-shell-account/transactions",
    ]);
    expect(await accessCount(selected)).toBe(1);
    expect(await accessCount(other)).toBe(0);
  });

  it("has the access committed and visible before the bank answers the first request", async () => {
    const selected = await insertConnection("commit-before-network", "active", null);
    await insertAccount(selected, "commit-before-network-account");
    const visibleCounts: number[] = [];
    stubHandler = async ({ path }) => {
      visibleCounts.push(await accessCount(selected));
      return path.endsWith("/balances")
        ? { body: { balances: [] } }
        : { body: { transactions: [] } };
    };

    await runLocalTrigger([`--connection-id=${selected}`]);

    expect(holdRequests).toHaveLength(1);
    expect(visibleCounts).toEqual([1, 1]);
  });

  it("refuses an exhausted connection without another claim or any bank call", async () => {
    const selected = await insertConnection("exhausted-shell", "active", null);
    await insertAccount(selected, "exhausted-shell-account");
    for (let index = 0; index < 4; index++) {
      await sql`
        insert into public.connection_accesses (connection_id, accessed_at)
        values (${selected}, now() - interval '1 hour')
      `;
    }

    let rejected: unknown;
    try {
      await runLocalTrigger(["--connection-id", selected]);
    } catch (error) {
      rejected = error;
    }
    expect(rejected).toMatchObject({
      code: 1,
      stdout: expect.stringContaining("wykorzystane dostępy=0"),
    });
    expect(rejected).toMatchObject({
      stdout: expect.stringContaining("status=nothing_synced"),
    });
    expect((await newestNewRun())[0]?.status).toBe("nothing_synced");
    expect(stubRequests).toEqual([]);
    expect(await accessCount(selected)).toBe(4);
  });

  it("refuses a valid single-connection body with no trigger header before creating any run", async () => {
    const selected = await insertConnection("browser-refused", "active", null);
    await insertAccount(selected, "browser-refused-account");
    const beforeRuns = await newRunCount();

    const response = await fetch(`${edgeCredentials.functionsUrl}/sync`, {
      method: "POST",
      headers: {
        apikey: edgeCredentials.publishableKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({ connection_id: selected }),
    });

    expect(response.status).toBe(403);
    expect(await response.text()).toBe("Forbidden");
    expect(await newRunCount()).toBe(beforeRuns);
    expect(await accessCount(selected)).toBe(0);
    expect(stubRequests).toEqual([]);
  });

  it("refuses malformed bodies instead of treating them as all-connections requests", async () => {
    const selected = await insertConnection("malformed-body", "active", null);
    await insertAccount(selected, "malformed-body-account");
    const bodies = ["{", "null", "[]", '"text"', "42", '{"connection_id":""}', '{"connection_id":7}'];

    for (const body of bodies) {
      const response = await callRawSync(body);
      expect(response.status, body).toBe(400);
      expect(await response.text(), body).toBe("Bad Request");
    }

    expect(await newRunCount()).toBe(0);
    expect(await accessCount(selected)).toBe(0);
    expect(stubRequests).toEqual([]);
  });

  it("accepts an empty body and ignores an unknown field, as documented request shapes", async () => {
    const empty = await callRawSync("");
    const extra = await callRawSync(JSON.stringify({ invented_extra: true }));

    expect(empty.status).toBe(200);
    expect(extra.status).toBe(200);
    expect(await newRunCount()).toBe(2);
  });

  it("AC44: an unscoped run with no active connections is nothing_synced in HTTP and storage", async () => {
    const active = await sql<{ count: number }[]>`
      select count(*)::int as count from public.bank_connections where status = 'active'
    `;
    expect(active[0]?.count).toBe(0);

    const response = await callSync();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "nothing_synced",
      pagesFetched: 0,
      accessesClaimed: 0,
      connectionOutcomes: [],
    });
    expect((await newestNewRun())[0]).toMatchObject({
      status: "nothing_synced", pages_fetched: 0, access_count: 0,
    });
    expect(stubRequests).toEqual([]);
  });

  it("AC44: treats nonexistent and inactive ids as nothing_synced zero-work runs", async () => {
    const inactive = await insertConnection("inactive-single", "expired", null);
    await insertAccount(inactive, "inactive-single-account");

    for (const connectionId of [crypto.randomUUID(), inactive]) {
      const response = await callSync({ connection_id: connectionId });
      expect(response.status).toBe(200);
      expect((await response.json()) as Record<string, unknown>).toMatchObject({
        status: "nothing_synced",
        pagesFetched: 0,
        accessesClaimed: 0,
        connectionOutcomes: [],
      });
      expect((await newestNewRun())[0]?.status).toBe("nothing_synced");
    }

    expect(await accessCount(inactive)).toBe(0);
    expect(stubRequests).toEqual([]);
  });
});

async function insertConnection(
  label: string,
  status: "active" | "expired" | "rejected",
  lastSuccessfulSyncAt: string | null,
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into public.bank_connections
      (institution_name, eb_session_id, consent_valid_until, status, last_successful_sync_at)
    values (
      ${`Lazur`},
      ${`invented-session-${label}-${crypto.randomUUID()}`},
      '2035-01-01T00:00:00Z',
      ${status},
      ${lastSuccessfulSyncAt}
    )
    returning id
  `;
  if (!row) throw new Error("connection fixture was not inserted");
  committedConnectionIds.add(row.id);
  return row.id;
}

async function insertAccount(connectionId: string, uid: string): Promise<void> {
  await sql`
    insert into public.accounts (connection_id, eb_account_uid, name, currency)
    values (${connectionId}, ${uid}, ${`Konto ${uid}`}, 'PLN')
  `;
}

async function callSync(body?: Record<string, unknown>): Promise<Response> {
  return fetch(`${edgeCredentials.functionsUrl}/sync`, {
    method: "POST",
    headers: {
      apikey: edgeCredentials.publishableKey,
      "x-finhub-sync-trigger": edgeCredentials.syncTriggerSecret,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function callRawSync(body: string): Promise<Response> {
  return fetch(`${edgeCredentials.functionsUrl}/sync`, {
    method: "POST",
    headers: {
      apikey: edgeCredentials.publishableKey,
      "x-finhub-sync-trigger": edgeCredentials.syncTriggerSecret,
      "content-type": "application/json",
    },
    body,
  });
}

async function runLocalTrigger(args: string[]): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(process.execPath, ["scripts/run-sync/index.ts", ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      FINHUB_SYNC_FUNCTIONS_URL: edgeCredentials.functionsUrl,
      FINHUB_SYNC_API_KEY: edgeCredentials.publishableKey,
      SYNC_TRIGGER_SECRET: edgeCredentials.syncTriggerSecret,
    },
  });
}

async function accessCount(connectionId: string): Promise<number> {
  const [row] = await sql<{ count: number }[]>`
    select count(*)::int as count from public.connection_accesses
    where connection_id = ${connectionId}
  `;
  if (!row) throw new Error("could not count accesses");
  return row.count;
}

async function newRunCount(): Promise<number> {
  const rows = await sql<{ id: string }[]>`select id from public.sync_runs`;
  return rows.filter(({ id }) => !baselineRunIds.has(id)).length;
}

async function newestNewRun(): Promise<
  { status: string; pages_fetched: number; access_count: number }[]
> {
  const rows = await sql<
    { id: string; status: string; pages_fetched: number; access_count: number }[]
  >`
    select id, status, pages_fetched, access_count
    from public.sync_runs order by started_at desc
  `;
  return rows.filter(({ id }) => !baselineRunIds.has(id)).slice(0, 1);
}
