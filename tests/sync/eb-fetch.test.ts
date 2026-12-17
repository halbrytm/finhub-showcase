/**
 * Step 1.4 verifier tests, derived from AC4, AC28, AC29, AC30, AC40,
 * AC15 clause 1, and decisions D1.4-A through D1.4-I.
 *
 * Unit tests exercise the dependency-free orchestration from the criteria's
 * point of view. Database and HTTP tests exercise the real migration and the
 * running Edge Function against an invented local bank stub. The committed
 * HTTP fixtures are explicitly deleted after each test.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import type { Sql, TransactionSql } from "postgres";
import { vi, afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  checkSyncTrigger,
  SYNC_TRIGGER_HEADER,
} from "../../supabase/functions/_shared/eb/callerAuth.ts";
import {
  MAX_PAGES_PER_ACCOUNT,
  runAccountPageChain,
  type FetchPageResult,
} from "../../supabase/functions/_shared/eb/pageChain.ts";
import {
  runSync,
  type ConnectionToSync,
  type SyncRunPorts,
} from "../../supabase/functions/_shared/eb/syncRun.ts";
import { computeWindowDateFrom } from "../../supabase/functions/_shared/eb/window.ts";
import { evaluateHealth } from "../../supabase/functions/_shared/health/freshness.ts";
import { syncCardProblems, syncCardState } from "../../supabase/functions/_shared/health/labels.ts";
import { deriveMerchantKey } from "../../supabase/functions/_shared/normalise/lazur.ts";
import { become, connect, createUser, inRolledBackTransaction, provision } from "../rls/support.ts";
import {
  readLocalEdgeCredentials,
  type LocalEdgeCredentials,
} from "./local-edge-credentials.ts";
// CZĘŚCI 3.4 (migration 20261109200600) revoked save_split and the member's split_save_requests insert: a member splits
// through save_czesci (tests/czesci-ui/split-seed.ts); the split here is a fixture, not the subject.
import { saveSplitAsMember } from "../czesci-ui/split-seed.ts";

const API_URL = "http://127.0.0.1:54321";
const STUB_PORT = 54390;

// Standard local Supabase demo JWT. It is a public local default, not a
// credential for any remote project.
const SERVICE_ROLE_JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";
let sql: Sql;
let server: Server;
let edgeCredentials: LocalEdgeCredentials;

interface StubRequest {
  path: string;
  query: URLSearchParams;
  authorization: string | undefined;
}

interface StubReply {
  status?: number;
  body?: unknown;
  rawBody?: string;
  contentType?: string;
}

let stubRequests: StubRequest[] = [];
let holdRequests: StubRequest[] = [];
let holdStubHandler: (request: StubRequest) => StubReply | Promise<StubReply> = () => ({ body: { transactions: [] } });
let stubHandler: (request: StubRequest) => StubReply | Promise<StubReply> = () => ({ body: { transactions: [] } });
const committedConnectionIds = new Set<string>();
const committedRunIds = new Set<string>();
const categoriseCategoryIds = new Set<string>();
const categoriseMerchantKeys = new Set<string>();
const closedMonths = new Set<string>();

beforeAll(async () => {
  sql = await connect();
  edgeCredentials = readLocalEdgeCredentials();
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${STUB_PORT}`);
    const seen: StubRequest = {
      path: url.pathname,
      query: url.searchParams,
      authorization: request.headers.authorization,
    };
    const isHold = seen.query.get("transaction_status") === "HOLD";
    (isHold ? holdRequests : stubRequests).push(seen);
    void Promise.resolve(isHold ? holdStubHandler(seen) : stubHandler(seen)).then((reply) => {
      response.statusCode = reply.status ?? 200;
      response.setHeader("content-type", reply.contentType ?? "application/json");
      response.end(reply.rawBody ?? JSON.stringify(reply.body));
    }).catch(() => {
      response.statusCode = 500;
      response.end(JSON.stringify({ error: "invented-stub-failure" }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(STUB_PORT, "0.0.0.0", resolve);
  });
}, 30_000);

afterEach(async () => {
  // Validate after cleanup: an assertion about a malformed request must not
  // strand committed fixtures and contaminate the next test run.
  const holdRequestsToValidate = [...holdRequests];
  stubRequests = [];
  holdRequests = [];
  holdStubHandler = () => ({ body: { transactions: [] } });
  stubHandler = () => ({ body: { transactions: [] } });
  if (!sql) return;
  for (const month of closedMonths) {
    await sql`delete from public.closed_months where month = ${month}::date`;
    // Closing and unlocking are logged by trigger; left behind, the two rows broke month-lock.test.ts
    // AC45 (exactly one log per close and unlock) whenever this file ran first.
    await sql`delete from public.activity_log where entity = 'month' and entity_id = ${month}`;
  }
  closedMonths.clear();
  // Edge Function calls commit independently, so these fixtures cannot use a
  // rolled-back transaction. Clean them in foreign-key order instead.
  for (const connectionId of committedConnectionIds) {
    await sql`delete from public.transactions where account_id in
      (select id from public.accounts where connection_id = ${connectionId})`;
    await sql`delete from public.raw_payloads where connection_id = ${connectionId}`;
    await sql`delete from public.connection_accesses where connection_id = ${connectionId}`;
    await sql`delete from public.accounts where connection_id = ${connectionId}`;
    await sql`delete from public.bank_connections where id = ${connectionId}`;
  }
  for (const runId of committedRunIds) {
    await sql`delete from public.sync_runs where id = ${runId}`;
  }
  for (const merchantKey of categoriseMerchantKeys) {
    await sql`delete from public.merchant_categories where merchant_key = ${merchantKey}`;
    await sql`delete from public.merchant_settings where merchant_key = ${merchantKey}`;
  }
  for (const categoryId of categoriseCategoryIds) {
    await sql`delete from public.categories where id = ${categoryId}`;
  }
  committedConnectionIds.clear();
  committedRunIds.clear();
  categoriseCategoryIds.clear();
  categoriseMerchantKeys.clear();
  for (const request of holdRequestsToValidate) {
    expect(request.path).toMatch(/^\/accounts\/.+\/transactions$/);
    expect(request.query.get("transaction_status")).toBe("HOLD");
    expect(request.query.get("date_from")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  }
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (sql) await sql.end({ timeout: 5 });
});

function baseConnections(): ConnectionToSync[] {
  return [
    {
      id: "connection-one",
      lastSuccessfulSyncAt: null,
      institutionName: "Orbita",
      consentValidUntil: new Date("2099-01-01T00:00:00Z"),
      accounts: [
        {
          id: "account-one",
          ebAccountUid: "uid-one",
          product: null,
          resumeContinuationKey: null,
          resumeDateFrom: null,
        },
      ],
    },
  ];
}

function expectedHolds(pagesFetched: number) {
  return { pages_fetched: pagesFetched, failures: [], dropped_booked_entries: 0, paired: 0, expired: 0 };
}

function expectedOutcome(connectionId: string, pagesFetched: number, uids: string[] = []) {
  return {
    connection_id: connectionId,
    pages_fetched: pagesFetched,
    failures: [],
    windows: uids.map((uid) => ({
      endpoint: `/accounts/${uid}/transactions`, date_from: "2028-06-01", resumed: false,
    })),
  };
}

function windowsSentToStub(uids: string[]) {
  return uids.map((uid) => {
    const endpoint = `/accounts/${uid}/transactions`;
    const first = stubRequests.find(({ path, query }) => path === endpoint && !query.has("continuation_key"));
    expect(first, `first request for ${endpoint}`).toBeDefined();
    const dateFrom = first!.query.get("date_from");
    expect(dateFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    return { endpoint, date_from: dateFrom, resumed: false };
  });
}

function memoryPorts(
  connections: ConnectionToSync[],
  fetchPage: SyncRunPorts["fetchPage"],
): SyncRunPorts & {
  claims: string[];
  stores: Parameters<SyncRunPorts["storeRawPayload"]>[0][];
  resumeWrites: Parameters<SyncRunPorts["updateAccountResumeState"]>[0][];
  failures: Parameters<SyncRunPorts["recordConnectionFailure"]>[0][];
  finishes: Parameters<SyncRunPorts["finishRun"]>[0][];
} {
  const claims: string[] = [];
  const stores: Parameters<SyncRunPorts["storeRawPayload"]>[0][] = [];
  const resumeWrites: Parameters<SyncRunPorts["updateAccountResumeState"]>[0][] = [];
  const failures: Parameters<SyncRunPorts["recordConnectionFailure"]>[0][] = [];
  const expiredWrites: string[] = [];
  const finishes: Parameters<SyncRunPorts["finishRun"]>[0][] = [];
  return {
    claims,
    stores,
    resumeWrites,
    failures,
    finishes,
    now: () => new Date("2030-06-01T12:00:00.000Z"),
    listActiveConnections: async () => connections,
    markConnectionRejected: vi.fn(async () => {}),
    markConnectionExpired: async (id) => { expiredWrites.push(id); },
    claimConnectionAccess: async (connectionId) => {
      claims.push(connectionId);
      return { allowed: true };
    },
    fetchBalances: async () => ({ ok: true, body: { balances: [] }, httpStatus: 200 }),
    storeAccountBalances: async () => {},
    fetchPage,
    storeRawPayload: async (params) => {
      stores.push(structuredClone(params));
      return { ok: true };
    },
    updateAccountResumeState: async (params) => {
      resumeWrites.push(structuredClone(params));
    },
    recordConnectionFailure: async (params) => {
      failures.push(structuredClone(params));
    },
    createRun: async () => "run-one",
    holdsEnabled: true,
    readHoldPools: async () => ({ holds: [], booked: [] }),
    pairHold: async () => {},
    readPendingHolds: async () => [],
    expireHolds: async () => {},
    finishRun: async (params) => {
      finishes.push(structuredClone(params));
    },
  };
}

describe("AC4 and AC29 — persist every response before following its page key", () => {
  it("stores unknown fields unchanged and follows a three-page chain, including an empty middle page", async () => {
    const events: string[] = [];
    const bodies = [
      { transactions: [{ invented: 1 }], continuation_key: "next-two", unknown_top: { keep: true } },
      { transactions: [], continuation_key: "next-three", unknown_empty_page: [1, 2] },
      { transactions: [{ invented: 3 }], final_unknown: "retained" },
    ];
    const requestedKeys: (string | null)[] = [];
    const stored: unknown[] = [];

    const outcome = await runAccountPageChain(
      {
        fetchPage: async ({ continuationKey }) => {
          requestedKeys.push(continuationKey);
          events.push(`fetch:${continuationKey ?? "first"}`);
          const body = bodies[requestedKeys.length - 1];
          if (body === undefined) throw new Error("unexpected fourth request");
          return { ok: true, body };
        },
        storePage: async ({ payload }) => {
          stored.push(structuredClone(payload));
          events.push(`store:${stored.length}`);
          return { ok: true };
        },
        recordProgress: async ({ continuationKey }) => {
          events.push(`progress:${continuationKey}`);
        },
      },
      { accountUid: "invented-account", dateFrom: "2028-06-02", startContinuationKey: null },
    );

    expect(requestedKeys).toEqual([null, "next-two", "next-three"]);
    expect(stored).toEqual(bodies);
    expect(events).toEqual([
      "fetch:first",
      "store:1",
      "progress:next-two",
      "fetch:next-two",
      "store:2",
      "progress:next-three",
      "fetch:next-three",
      "store:3",
    ]);
    expect(outcome).toMatchObject({ pagesFetched: 3, completed: true, errorCode: null });
  });

  it("does not derive or follow page 2's key when storing page 2 fails", async () => {
    const requests: (string | null)[] = [];
    const progress: string[] = [];
    let failedPageKeyReads = 0;
    const failedPage = { transactions: [] as unknown[] } as Record<string, unknown>;
    Object.defineProperty(failedPage, "continuation_key", {
      enumerable: true,
      get: () => {
        failedPageKeyReads++;
        return "must-not-be-followed";
      },
    });
    const bodyByKey = new Map<string | null, unknown>([
      [null, { transactions: [], continuation_key: "page-two" }],
      ["page-two", failedPage],
    ]);

    const outcome = await runAccountPageChain(
      {
        fetchPage: async ({ continuationKey }) => {
          requests.push(continuationKey);
          return { ok: true, body: bodyByKey.get(continuationKey) };
        },
        storePage: async ({ pageIndex }) =>
          pageIndex === 1 ? { ok: false, errorCode: "raw_payload_write_failed" } : { ok: true },
        recordProgress: async ({ continuationKey }) => {
          progress.push(continuationKey);
        },
      },
      { accountUid: "invented-account", dateFrom: "2028-06-02", startContinuationKey: null },
    );

    expect(requests).toEqual([null, "page-two"]);
    expect(progress).toEqual(["page-two"]);
    expect(failedPageKeyReads).toBe(0);
    expect(outcome).toMatchObject({
      pagesFetched: 1,
      completed: false,
      resumeContinuationKey: "page-two",
      errorCode: "raw_payload_write_failed",
    });
  });

  it("persists a non-2xx response body too, because AC4 says any response", async () => {
    const errorBody = {
      error: "invented-bank-error",
      unknown_detail: { must_be_retained: true },
    };
    const stored: unknown[] = [];

    await runAccountPageChain(
      {
        // The bank did respond. A failure result which cannot carry its body
        // cannot satisfy AC4, so the test supplies the body demanded by the
        // criterion even if the implementation's type currently omits it.
        fetchPage: async () =>
          ({ ok: false, errorCode: "http_500", body: errorBody }) as unknown as FetchPageResult,
        storePage: async ({ payload }) => {
          stored.push(payload);
          return { ok: true };
        },
        recordProgress: async () => {},
      },
      { accountUid: "invented-account", dateFrom: "2028-06-02", startContinuationKey: null },
    );

    expect(stored).toEqual([errorBody]);
  });
});

describe("AC40 — the reached point is durable and is actually resumed", () => {
  it("records progress before the next fetch, so a killed chain leaves a usable point", async () => {
    const durable: { continuationKey: string; dateFrom: string }[] = [];
    await expect(
      runAccountPageChain(
        {
          fetchPage: async () => ({
            ok: true,
            body: { transactions: [], continuation_key: "durable-next-page" },
          }),
          storePage: async () => ({ ok: true }),
          recordProgress: async (point) => {
            durable.push(point);
            throw new Error("invented worker termination between pages");
          },
        },
        { accountUid: "invented-account", dateFrom: "2027-04-05", startContinuationKey: null },
      ),
    ).rejects.toThrow("invented worker termination");

    expect(durable).toEqual([
      { continuationKey: "durable-next-page", dateFrom: "2027-04-05" },
    ]);
  });

  it("uses the stored key and stored window first, then clears both on completion", async () => {
    const connections = baseConnections();
    connections[0]!.accounts[0]!.resumeContinuationKey = "stored-next";
    connections[0]!.accounts[0]!.resumeDateFrom = "2024-02-03";
    connections[0]!.lastSuccessfulSyncAt = new Date("2029-12-20T00:00:00Z");
    const requests: { dateFrom: string; continuationKey: string | null }[] = [];
    const ports = memoryPorts(connections, async ({ dateFrom, continuationKey }) => {
      requests.push({ dateFrom, continuationKey });
      return { ok: true, body: { transactions: [] } };
    });

    await runSync(ports);

    expect(requests).toEqual([{ dateFrom: "2024-02-03", continuationKey: "stored-next" }]);
    expect(ports.resumeWrites.at(-1)).toEqual({
      accountId: "account-one",
      resumeContinuationKey: null,
      resumeDateFrom: null,
    });
  });

  it("keeps both values null when a fresh chain fails on its first fetch", async () => {
    const ports = memoryPorts(baseConnections(), async () => ({
      ok: false,
      errorCode: "network_error",
    }));

    await runSync(ports);

    expect(ports.resumeWrites).toEqual([
      { accountId: "account-one", resumeContinuationKey: null, resumeDateFrom: null },
    ]);
  });
});

describe("AC15 clause 1 and AC30 — one claim per connection and both page totals", () => {
  it("claims once for three account chains and records run and connection totals", async () => {
    const connections = baseConnections();
    connections[0]!.accounts.push(
      {
        id: "account-two",
        ebAccountUid: "uid-two",
        product: null,
        resumeContinuationKey: null,
        resumeDateFrom: null,
      },
      {
        id: "account-three",
        ebAccountUid: "uid-three",
        product: null,
        resumeContinuationKey: null,
        resumeDateFrom: null,
      },
    );
    const perAccountCalls = new Map<string, number>();
    const accessAndFetchOrder: string[] = [];
    const ports = memoryPorts(connections, async ({ accountUid }) => {
      accessAndFetchOrder.push(`fetch:${accountUid}`);
      const call = (perAccountCalls.get(accountUid) ?? 0) + 1;
      perAccountCalls.set(accountUid, call);
      return call === 1
        ? { ok: true, body: { transactions: [], continuation_key: `${accountUid}-last` } }
        : { ok: true, body: { transactions: [] } };
    });
    const claimConnectionAccess = ports.claimConnectionAccess;
    ports.claimConnectionAccess = async (connectionId) => {
      const result = await claimConnectionAccess(connectionId);
      accessAndFetchOrder.push(`claim-committed:${connectionId}`);
      return result;
    };

    const result = await runSync(ports);

    expect(ports.claims).toEqual(["connection-one"]);
    expect(accessAndFetchOrder[0]).toBe("claim-committed:connection-one");
    expect(result.accessesClaimed).toBe(1);
    expect(result.pagesFetched).toBe(6);
    expect(result.connectionOutcomes).toEqual([
      expectedOutcome("connection-one", 6, ["uid-one", "uid-two", "uid-three"]),
    ]);
    expect(ports.finishes).toEqual([
      expect.objectContaining({
        status: "completed",
        pagesFetched: 6,
        connectionOutcomes: [expectedOutcome("connection-one", 6, ["uid-one", "uid-two", "uid-three"])],
        accessCount: 1,
      }),
    ]);
    expect(ports.stores.map(({ endpoint, pageIndex }) => ({ endpoint, pageIndex }))).toEqual([
      { endpoint: "/accounts/uid-one/balances", pageIndex: 0 },
      { endpoint: "/accounts/uid-one/transactions", pageIndex: 0 },
      { endpoint: "/accounts/uid-one/transactions", pageIndex: 1 },
      { endpoint: "/accounts/uid-two/balances", pageIndex: 0 },
      { endpoint: "/accounts/uid-two/transactions", pageIndex: 0 },
      { endpoint: "/accounts/uid-two/transactions", pageIndex: 1 },
      { endpoint: "/accounts/uid-three/balances", pageIndex: 0 },
      { endpoint: "/accounts/uid-three/transactions", pageIndex: 0 },
      { endpoint: "/accounts/uid-three/transactions", pageIndex: 1 },
    ]);
  });

  it("keeps 3+5 pages distinguishable from the run total of 8", async () => {
    const connections = [
      ...baseConnections(),
      {
        id: "connection-two",
        lastSuccessfulSyncAt: null,
        consentValidUntil: new Date("2099-01-01T00:00:00Z"),
        institutionName: "Orbita",
        accounts: [
          {
            id: "account-two",
            ebAccountUid: "uid-two",
            product: null,
            resumeContinuationKey: null,
            resumeDateFrom: null,
          },
        ],
      },
    ];
    const calls = new Map<string, number>();
    const limits: Record<string, number> = { "uid-one": 3, "uid-two": 5 };
    const ports = memoryPorts(connections, async ({ accountUid }) => {
      const call = (calls.get(accountUid) ?? 0) + 1;
      calls.set(accountUid, call);
      return {
        ok: true,
        body:
          call < limits[accountUid]!
            ? { transactions: [], continuation_key: `${accountUid}-${call + 1}` }
            : { transactions: [] },
      };
    });

    const result = await runSync(ports);

    expect(result.pagesFetched).toBe(8);
    expect(result.connectionOutcomes).toEqual([
      expectedOutcome("connection-one", 3, ["uid-one"]),
      expectedOutcome("connection-two", 5, ["uid-two"]),
    ]);
  });

  it("makes zero bank calls when the connection budget is exhausted", async () => {
    let fetchCount = 0;
    const ports = memoryPorts(baseConnections(), async () => {
      fetchCount++;
      return { ok: true, body: { transactions: [] } };
    });
    ports.claimConnectionAccess = async (connectionId) => {
      ports.claims.push(connectionId);
      return { allowed: false };
    };

    const result = await runSync(ports);

    expect(fetchCount).toBe(0);
    expect(ports.stores).toEqual([]);
    expect(result.accessesClaimed).toBe(0);
    expect(result.connectionOutcomes).toEqual([
      expectedOutcome("connection-one", 0),
    ]);
  });
});

describe("D1.4-H and sibling-account behaviour", () => {
  it("stops at 500 pages as a recorded failure and retains the last reached key", async () => {
    let requests = 0;
    const progress: string[] = [];
    const outcome = await runAccountPageChain(
      {
        fetchPage: async () => {
          requests++;
          return {
            ok: true,
            // It would end only after page 501 if the ceiling were absent.
            body:
              requests <= MAX_PAGES_PER_ACCOUNT
                ? { transactions: [], continuation_key: `key-${requests}` }
                : { transactions: [] },
          };
        },
        storePage: async () => ({ ok: true }),
        recordProgress: async ({ continuationKey }) => {
          progress.push(continuationKey);
        },
      },
      { accountUid: "looping-account", dateFrom: "2028-01-01", startContinuationKey: null },
    );

    expect(requests).toBe(500);
    expect(progress).toHaveLength(500);
    expect(outcome).toEqual({
      pagesFetched: 500,
      completed: false,
      resumeContinuationKey: "key-500",
      resumeDateFrom: "2028-01-01",
      errorCode: "page_limit_exceeded",
    });
  });

  it("continues with account 3 after account 2 fails and records the connection failure", async () => {
    const connections = baseConnections();
    connections[0]!.accounts.push(
      {
        id: "account-two",
        ebAccountUid: "uid-two",
        product: null,
        resumeContinuationKey: null,
        resumeDateFrom: null,
      },
      {
        id: "account-three",
        ebAccountUid: "uid-three",
        product: null,
        resumeContinuationKey: null,
        resumeDateFrom: null,
      },
    );
    const seen: string[] = [];
    const ports = memoryPorts(connections, async ({ accountUid }) => {
      seen.push(accountUid);
      return accountUid === "uid-two"
        ? { ok: false, errorCode: "http_500" }
        : { ok: true, body: { transactions: [] } };
    });

    const result = await runSync(ports);

    expect(seen).toEqual(["uid-one", "uid-two", "uid-three"]);
    expect(result.status).toBe("failed");
    expect(result.pagesFetched).toBe(2);
    expect(ports.failures).toEqual([
      {
        connectionId: "connection-one",
        errorCode: "http_500",
        endpoint: "/accounts/uid-two/transactions",
      },
    ]);
  });
});

describe("D1.4-B schema and window rules", () => {
  it("has two nullable, paired resume columns on accounts", async () => {
    const columns = await sql<
      { column_name: string; data_type: string; is_nullable: string }[]
    >`
      select column_name, data_type, is_nullable
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'accounts'
        and column_name in ('resume_continuation_key', 'resume_date_from')
      order by column_name
    `;
    expect(columns).toEqual([
      { column_name: "resume_continuation_key", data_type: "text", is_nullable: "YES" },
      { column_name: "resume_date_from", data_type: "date", is_nullable: "YES" },
    ]);

    await inRolledBackTransaction(sql, async (tx) => {
      const connectionId = await insertCommittedConnection(tx, false);
      await expect(
        tx`
          insert into public.accounts
            (connection_id, eb_account_uid, name, currency,
             resume_continuation_key, resume_date_from)
          values (${connectionId}, 'paired-check', 'Konto wymyslone', 'PLN', 'key-only', null)
        `,
      ).rejects.toMatchObject({ code: "23514" });
    });
  });

  it("requires every raw payload fixture and writer to state the real HTTP status", async () => {
    const [column] = await sql<
      { data_type: string; is_nullable: string; column_default: string | null }[]
    >`
      select data_type, is_nullable, column_default
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'raw_payloads'
        and column_name = 'http_status'
    `;

    expect(column).toEqual({
      data_type: "integer",
      is_nullable: "NO",
      column_default: null,
    });
  });

  it("uses 730 days for a first run and seven days before the last successful run later", () => {
    expect(computeWindowDateFrom(null, new Date("2030-06-01T12:00:00Z"))).toBe("2028-06-01");
    expect(
      computeWindowDateFrom(
        new Date("2030-05-20T23:55:00Z"),
        new Date("2030-06-01T12:00:00Z"),
      ),
    ).toBe("2030-05-13");
  });
});

describe("D1.4-C, D1.4-A and D1.4-I — real Edge Function boundary", () => {
  it("keeps the Deno import, environment URL seam, and trigger gate before all I/O", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../../supabase/functions/sync/index.ts", import.meta.url)),
      "utf8",
    );
    expect(source).toContain('from "npm:@supabase/supabase-js@2.116.0"');
    expect(source).toContain('Deno.env.get("EB_BASE_URL") ?? "https://api.enablebanking.com"');
    const check = source.indexOf("checkSyncTrigger(");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(source.indexOf("createClient("));
    expect(check).toBeLessThan(source.indexOf("runSync(ports)"));
    expect(source).toContain('Deno.env.get(SYNC_TRIGGER_ENV_VAR)');
    expect(source).toContain('req.headers.get(SYNC_TRIGGER_HEADER)');
    expect(source).not.toContain("isServiceRoleCaller");
    expect(source).not.toContain("~/.config/finhub/");
  });

  it("has the gateway refuse a correct trigger with no platform key before our function", async () => {
    const beforeRows = await publicTableCounts(sql);
    const response = await fetch(`${edgeCredentials.functionsUrl}/sync`, {
      method: "POST",
      headers: { "x-finhub-sync-trigger": edgeCredentials.syncTriggerSecret },
    });
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(401);
    expect(body).toMatchObject({
      code: "UNAUTHORIZED_NO_AUTH_HEADER",
      message: "Missing authorization header",
    });
    // These are the gateway's JSON/code and not either response emitted by
    // sync (plain-text Forbidden / Server misconfigured).
    expect(stubRequests).toHaveLength(0);
    expect(await publicTableCounts(sql)).toEqual(beforeRows);
  });

  it("refuses wrong, missing and empty triggers and the old service-role-only path without I/O", async () => {
    const beforeRows = await publicTableCounts(sql);
    const cases: { name: string; headers: HeadersInit }[] = [
      {
        name: "wrong trigger",
        headers: {
          apikey: edgeCredentials.publishableKey,
          "x-finhub-sync-trigger": `${edgeCredentials.syncTriggerSecret}-wrong`,
        },
      },
      { name: "missing trigger", headers: { apikey: edgeCredentials.publishableKey } },
      {
        name: "empty trigger",
        headers: { apikey: edgeCredentials.publishableKey, "x-finhub-sync-trigger": "" },
      },
      {
        name: "legacy service role with no trigger",
        headers: {
          apikey: SERVICE_ROLE_JWT,
          authorization: `Bearer ${SERVICE_ROLE_JWT}`,
        },
      },
    ];

    for (const refusal of cases) {
      const response = await fetch(`${edgeCredentials.functionsUrl}/sync`, {
        method: "POST",
        headers: refusal.headers,
      });
      expect(response.status, refusal.name).toBe(403);
      expect(await response.text(), refusal.name).toBe("Forbidden");
    }
    expect(stubRequests).toHaveLength(0);
    expect(await publicTableCounts(sql)).toEqual(beforeRows);
  });

  it("#172 B1/B2: a real balances parse throw keeps both accounts' booked and hold chains", async () => {
    const uids = ["invented-172-one", "invented-172-two"];
    const fixture = await insertEdgeFixture(uids);
    let failedEndpoint: string | undefined;
    const malformed = { balances: [{ balance_type: "ITAV", balance_amount: { amount: "invented-invalid-amount", currency: "PLN" } }] };
    stubHandler = ({ path }) => {
      if (path.endsWith("/balances")) {
        // Fail whichever account the Edge Function actually lists first.
        failedEndpoint ??= path;
        return { body: path === failedEndpoint ? malformed : { balances: [] } };
      }
      return { body: { transactions: [] } };
    };
    const response = await callSync();
    expect(response.status).toBe(200);
    const result = await response.json();
    const runId = await rememberNewestRun();
    // The HTTP response omits runSync's internal successfulConnectionIds.
    // The persisted last_successful_sync_at assertion below proves exclusion.
    expect(result).toMatchObject({ status: "failed", pagesFetched: 2, accessesClaimed: 1 });
    expect(stubRequests.map(({ path }) => path)).toHaveLength(4);
    for (const uid of uids) {
      expect(stubRequests.map(({ path }) => path)).toContain(`/accounts/${uid}/balances`);
      expect(stubRequests.map(({ path }) => path)).toContain(`/accounts/${uid}/transactions`);
      expect(holdRequests.map(({ path }) => path)).toContain(`/accounts/${uid}/transactions`);
    }
    expect(holdRequests).toHaveLength(2);
    const [run] = await sql<{ status: string; connection_outcomes: unknown }[]>`
      select status, connection_outcomes from public.sync_runs where id = ${runId}`;
    expect(run).toMatchObject({ status: "failed", connection_outcomes: [{
      connection_id: fixture.connectionId, pages_fetched: 2,
      failures: [{ error_code: "unexpected_error", endpoint: failedEndpoint }],
      holds: { pages_fetched: 2, failures: [] },
    }] });
    const [connection] = await sql<{ last_error: string; last_successful_sync_at: Date | null }[]>`
      select last_error, last_successful_sync_at from public.bank_connections where id = ${fixture.connectionId}`;
    expect(connection).toEqual({ last_error: `unexpected_error ${failedEndpoint}`, last_successful_sync_at: null });
    const raw = await sql<{ endpoint: string; payload: unknown; http_status: number }[]>`
      select endpoint, payload, http_status from public.raw_payloads where connection_id = ${fixture.connectionId}`;
    expect(raw).toContainEqual({ endpoint: failedEndpoint, payload: malformed, http_status: 200 });
    expect(raw).toHaveLength(6);
    expect(JSON.stringify([result, run, connection])).not.toContain("invented-invalid-amount");
  });

  it("accepts a lowercase trigger header with a publishable key and claims once for three multi-page accounts", async () => {
    const accountUids = ["edge-account-one", "edge-account-two", "edge-account-three"];
    const fixture = await insertEdgeFixture(accountUids);
    stubHandler = ({ path, query }) =>
      path.endsWith("/balances")
        ? { body: { balances: [], invented_balance_field: `kept:${path}` } }
        : {
            body: query.get("continuation_key")
              ? { transactions: [], unknown_terminal_field: `kept:${path}` }
              : {
                  transactions: [{ invented_entry: path }],
                  continuation_key: `next:${path}`,
                  unknown_first_field: { kept: true },
                },
          };

    const response = await callSync();
    const body = (await response.json()) as Record<string, unknown>;
    const runId = await rememberNewestRun();
    const [run] = await sql<
      { status: string; pages_fetched: number; access_count: number; connection_outcomes: unknown }[]
    >`
      select status, pages_fetched, access_count, connection_outcomes
      from public.sync_runs where id = ${runId}
    `;
    const raw = await sql<
      { endpoint: string; page_index: number; payload: unknown; http_status: number }[]
    >`
      select endpoint, page_index, payload, http_status from public.raw_payloads
      where connection_id = ${fixture.connectionId}
      order by fetched_at, page_index
    `;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ status: "completed", pagesFetched: 6, accessesClaimed: 1 });
    const requested = stubRequests.map(({ path, query }) => [path, query.get("continuation_key")] as const);
    const expected = accountUids.flatMap((uid) => [
      [`/accounts/${uid}/balances`, null],
      [`/accounts/${uid}/transactions`, null],
      [`/accounts/${uid}/transactions`, `next:/accounts/${uid}/transactions`],
    ]);
    expect(requested.map((pair) => JSON.stringify(pair)).sort()).toEqual(
      expected.map((pair) => JSON.stringify(pair)).sort(),
    );
    for (const uid of accountUids) {
      expect(requested.filter(([path]) => path.startsWith(`/accounts/${uid}/`))).toEqual([
        [`/accounts/${uid}/balances`, null],
        [`/accounts/${uid}/transactions`, null],
        [`/accounts/${uid}/transactions`, `next:/accounts/${uid}/transactions`],
      ]);
    }
    expect(
      stubRequests
        .filter((request) => request.path.endsWith("/transactions"))
        .every((request) => request.query.has("date_from")),
    ).toBe(true);
    expect(
      stubRequests
        .filter((request) => request.path.endsWith("/balances"))
        .every((request) => request.query.size === 0),
    ).toBe(true);
    expect(stubRequests.every((request) => request.authorization?.startsWith("Bearer "))).toBe(true);
    expect(holdRequests).toHaveLength(3);
    expect(raw).toHaveLength(12);
    for (const uid of accountUids) {
      const balancesEndpoint = `/accounts/${uid}/balances`;
      expect(raw).toContainEqual({
        endpoint: balancesEndpoint,
        page_index: 0,
        http_status: 200,
        payload: { balances: [], invented_balance_field: `kept:${balancesEndpoint}` },
      });
      const endpoint = `/accounts/${uid}/transactions`;
      expect(raw).toContainEqual({
        endpoint,
        page_index: 0,
        http_status: 200,
        payload: {
          transactions: [{ invented_entry: endpoint }],
          continuation_key: `next:${endpoint}`,
          unknown_first_field: { kept: true },
        },
      });
      expect(raw).toContainEqual({
        endpoint,
        page_index: 1,
        http_status: 200,
        payload: { transactions: [], unknown_terminal_field: `kept:${endpoint}` },
      });
    }
    // The sync reads `accounts(...)` without an ORDER BY, so the order of `windows` is the planner's
    // choice (it changes after a truncate without ANALYZE). The criterion is which windows were
    // reported, not the sequence: compare both sides ordered by endpoint.
    const byEndpoint = (a: { endpoint: string }, b: { endpoint: string }) => a.endpoint.localeCompare(b.endpoint);
    expect({
      ...run,
      connection_outcomes: (run!.connection_outcomes as { windows: { endpoint: string }[] }[]).map((outcome) => ({
        ...outcome, windows: [...outcome.windows].sort(byEndpoint),
      })),
    }).toEqual({
      status: "completed",
      pages_fetched: 6,
      access_count: 1,
      connection_outcomes: [{ connection_id: fixture.connectionId, pages_fetched: 6,
        failures: [], windows: windowsSentToStub(accountUids).sort(byEndpoint), holds: expectedHolds(3) }],
    });
    expect(await accessCount(fixture.connectionId)).toBe(1);
  });

  it("receives the RPC table result as arrays with used 1..4, then a refusal", async () => {
    const fixture = await insertEdgeFixture([]);
    const results: unknown[] = [];

    for (let claimNumber = 0; claimNumber < 5; claimNumber++) {
      const response = await fetch(`${API_URL}/rest/v1/rpc/claim_connection_access`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${SERVICE_ROLE_JWT}`,
          apikey: SERVICE_ROLE_JWT,
          "content-type": "application/json",
        },
        body: JSON.stringify({ p_connection_id: fixture.connectionId }),
      });
      expect(response.status).toBe(200);
      results.push(await response.json());
    }

    expect(results.every(Array.isArray)).toBe(true);
    expect(results).toEqual([
      [expect.objectContaining({ allowed: true, used: 1, next_allowed_at: null })],
      [expect.objectContaining({ allowed: true, used: 2, next_allowed_at: null })],
      [expect.objectContaining({ allowed: true, used: 3, next_allowed_at: null })],
      [expect.objectContaining({ allowed: true, used: 4, next_allowed_at: null })],
      [expect.objectContaining({ allowed: false, used: 4 })],
    ]);
    expect(await accessCount(fixture.connectionId)).toBe(4);
  });

  it("skips an exhausted connection with zero bank requests", async () => {
    const fixture = await insertEdgeFixture(["budget-account"]);
    for (let index = 0; index < 4; index++) {
      await sql`
        insert into public.connection_accesses (connection_id, accessed_at)
        values (${fixture.connectionId}, now() - interval '1 hour')
      `;
    }

    const response = await callSync();
    const body = (await response.json()) as Record<string, unknown>;
    await rememberNewestRun();

    expect(response.status).toBe(200);
    expect(stubRequests).toHaveLength(0);
    expect(await accessCount(fixture.connectionId)).toBe(4);
    expect(body).toMatchObject({ pagesFetched: 0 });
    expect(body.connectionOutcomes).toEqual(
      expect.arrayContaining([{ connection_id: fixture.connectionId, pages_fetched: 0,
        failures: [], windows: [] }]),
    );
  });

  it("resumes with the stored key/window, never re-fetches page 1, then clears and starts fresh", async () => {
    const fixture = await insertEdgeFixture(["resume-account"]);
    stubHandler = ({ path, query }) => {
      if (path.endsWith("/balances")) return { body: { balances: [] } };
      return query.get("continuation_key") === null
        ? { body: { transactions: [], continuation_key: "resume-page-two" } }
        : { status: 503, body: { error: "invented interruption" } };
    };

    const firstResponse = await callSync();
    expect(firstResponse.status).toBe(200);
    await rememberNewestRun();
    expect(stubRequests.map(({ path, query }) => [path, query.get("continuation_key")])).toEqual([
      ["/accounts/resume-account/balances", null],
      ["/accounts/resume-account/transactions", null],
      ["/accounts/resume-account/transactions", "resume-page-two"],
    ]);
    const originalDateFrom = stubRequests[1]?.query.get("date_from");
    const [afterFailure] = await sql<
      { resume_continuation_key: string | null; resume_date_from: string | null }[]
    >`
      select resume_continuation_key, resume_date_from::text
      from public.accounts where connection_id = ${fixture.connectionId}
    `;
    expect(afterFailure).toEqual({
      resume_continuation_key: "resume-page-two",
      resume_date_from: originalDateFrom,
    });

    await sql`
      update public.bank_connections
      set last_successful_sync_at = now() - interval '30 days'
      where id = ${fixture.connectionId}
    `;
    stubRequests = [];
    stubHandler = ({ path }) =>
      path.endsWith("/balances")
        ? { body: { balances: [] } }
        : { body: { transactions: [] } };

    const secondResponse = await callSync();
    expect(secondResponse.status).toBe(200);
    await rememberNewestRun();
    expect(stubRequests.map(({ path, query }) => [path, query.get("continuation_key")])).toEqual([
      ["/accounts/resume-account/balances", null],
      ["/accounts/resume-account/transactions", "resume-page-two"],
    ]);
    expect(stubRequests[1]?.query.get("date_from")).toBe(originalDateFrom);
    const [afterCompletion] = await sql<
      { resume_continuation_key: string | null; resume_date_from: string | null }[]
    >`
      select resume_continuation_key, resume_date_from::text
      from public.accounts where connection_id = ${fixture.connectionId}
    `;
    expect(afterCompletion).toEqual({
      resume_continuation_key: null,
      resume_date_from: null,
    });

    stubRequests = [];
    const thirdResponse = await callSync();
    expect(thirdResponse.status).toBe(200);
    await rememberNewestRun();
    expect(stubRequests.map(({ path, query }) => [path, query.get("continuation_key")])).toEqual([
      ["/accounts/resume-account/balances", null],
      ["/accounts/resume-account/transactions", null],
    ]);
    expect(stubRequests[1]?.query.get("date_from")).not.toBe(originalDateFrom);
    expect(await accessCount(fixture.connectionId)).toBe(3);
  });
});

describe("AC28 and AC4 at the real HTTP boundary", () => {
  it("writes only code/id/path on a bank 500, while retaining that response as raw", async () => {
    const fixture = await insertEdgeFixture(["failing-account"]);
    const balancesSentinel = `BALANCE_RESPONSE_SECRET_${crypto.randomUUID()}`;
    const transactionsSentinel = `TRANSACTION_RESPONSE_SECRET_${crypto.randomUUID()}`;
    const fakeCredential = `FAKE_BEARER_${crypto.randomUUID()}`;
    const fakeRequestBody = `REQUEST_BODY_${crypto.randomUUID()}`;
    stubHandler = ({ path }) =>
      path.endsWith("/balances")
        ? {
            status: 500,
            body: {
              error: "invented balances refusal",
              balancesSentinel,
              fakeCredential,
              fakeRequestBody,
            },
          }
        : {
            status: 502,
            body: {
              error: "invented transactions refusal",
              transactionsSentinel,
              fakeCredential,
              fakeRequestBody,
            },
          };

    const logsBefore = edgeRuntimeLogs();
    const response = await callSync();
    const responseText = await response.text();
    await rememberNewestRun();
    const [connection] = await sql<{ last_error: string | null }[]>`
      select last_error from public.bank_connections where id = ${fixture.connectionId}
    `;
    const raw = await sql<{ endpoint: string; payload: unknown; http_status: number }[]>`
      select endpoint, payload, http_status from public.raw_payloads
      where connection_id = ${fixture.connectionId}
      order by endpoint
    `;
    const written = JSON.stringify({ responseText, lastError: connection?.last_error });
    const newRuntimeLogs = edgeRuntimeLogs().slice(logsBefore.length);

    expect(response.status).toBe(200);
    expect(connection?.last_error).toBe("http_502 /accounts/failing-account/transactions");
    expect(written).not.toContain(balancesSentinel);
    expect(written).not.toContain(transactionsSentinel);
    expect(written).not.toContain(fakeCredential);
    expect(written).not.toContain(fakeRequestBody);
    expect(written).not.toContain(SERVICE_ROLE_JWT);
    expect(written).not.toContain("Authorization");
    expect(newRuntimeLogs).not.toContain(balancesSentinel);
    expect(newRuntimeLogs).not.toContain(transactionsSentinel);
    expect(newRuntimeLogs).not.toContain(fakeCredential);
    expect(newRuntimeLogs).not.toContain(fakeRequestBody);
    expect(newRuntimeLogs).not.toContain(SERVICE_ROLE_JWT);
    expect(connection?.last_error).not.toContain("?");
    // AC4 says any response, not only a 2xx response.
    expect(raw).toEqual([
      {
        endpoint: "/accounts/failing-account/balances",
        http_status: 500,
        payload: {
          error: "invented balances refusal",
          balancesSentinel,
          fakeCredential,
          fakeRequestBody,
        },
      },
      {
        endpoint: "/accounts/failing-account/transactions",
        http_status: 502,
        payload: {
          error: "invented transactions refusal",
          transactionsSentinel,
          fakeCredential,
          fakeRequestBody,
        },
      },
      { endpoint: "/accounts/failing-account/transactions/holds", http_status: 200,
        payload: { transactions: [] } },
    ]);
  });

  it("stores a non-JSON 2xx body in full before recording invalid_json", async () => {
    const fixture = await insertEdgeFixture(["invalid-json-account"]);
    const responseText = `<html>${"x".repeat(9 * 1024)}</html>`;
    stubHandler = ({ path }) =>
      path.endsWith("/balances")
        ? { body: { balances: [] } }
        : {
            status: 200,
            rawBody: responseText,
            contentType: "text/html",
          };

    const response = await callSync();
    await rememberNewestRun();
    const [connection] = await sql<{ last_error: string | null }[]>`
      select last_error from public.bank_connections where id = ${fixture.connectionId}
    `;
    const [raw] = await sql<
      { payload: { raw_text: string }; http_status: number }[]
    >`
      select payload, http_status from public.raw_payloads
      where connection_id = ${fixture.connectionId}
        and endpoint = '/accounts/invalid-json-account/transactions'
    `;

    expect(response.status).toBe(200);
    expect(connection?.last_error).toBe(
      "invalid_json /accounts/invalid-json-account/transactions",
    );
    expect(raw?.http_status).toBe(200);
    // AC4 says "any response" and "verbatim" without a size exception.
    // The response body itself must survive intact; truncating at 8 KiB
    // would deliberately lose part of what arrived.
    expect(raw?.payload.raw_text).toBe(responseText);
  });
});

describe("step 4.4 — persisted run outcomes at the local Edge Function boundary", () => {
  it("AC60 retains both failures after a later success clears last_error, without bank detail", async () => {
    const fixture = await insertEdgeFixture(["invented-outage-account"]);
    const privateDetail = `INVENTED_PRIVATE_${crypto.randomUUID()}`;
    stubHandler = () => ({ status: 503, body: { message: privateDetail } });

    const firstResponse = await callSync();
    const firstBody = await firstResponse.json() as { status: string; connectionOutcomes: unknown };
    const firstRunId = await rememberNewestRun();
    const endpoint = "/accounts/invented-outage-account/transactions";
    const firstWindow = windowsSentToStub(["invented-outage-account"]);
    const failures = [
      { error_code: "http_503", endpoint: "/accounts/invented-outage-account/balances" },
      { error_code: "http_503", endpoint },
    ];
    const expected = [{ connection_id: fixture.connectionId, pages_fetched: 0,
      failures, windows: firstWindow, holds: expectedHolds(1) }];
    const [firstRun] = await sql<{ status: string; connection_outcomes: unknown }[]>`
      select status, connection_outcomes from public.sync_runs where id = ${firstRunId}`;
    const [failedConnection] = await sql<{ last_error: string | null }[]>`
      select last_error from public.bank_connections where id = ${fixture.connectionId}`;
    expect(firstResponse.status).toBe(200);
    expect(firstBody.status).toBe("failed");
    expect(firstBody.connectionOutcomes).toEqual(expected);
    expect(firstRun).toEqual({ status: "failed", connection_outcomes: expected });
    expect(failedConnection?.last_error).toBe(`http_503 ${endpoint}`);
    expect(JSON.stringify(firstRun?.connection_outcomes)).not.toContain(privateDetail);

    stubRequests = [];
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } }
      : { body: { transactions: [] } };
    const secondResponse = await callSync();
    const secondBody = await secondResponse.json() as { status: string; connectionOutcomes: unknown };
    const secondRunId = await rememberNewestRun();
    const [afterSuccess] = await sql<{ last_error: string | null }[]>`
      select last_error from public.bank_connections where id = ${fixture.connectionId}`;
    const [retained] = await sql<{ connection_outcomes: unknown }[]>`
      select connection_outcomes from public.sync_runs where id = ${firstRunId}`;
    expect(secondResponse.status).toBe(200);
    expect(secondBody.status).toBe("completed");
    expect(secondRunId).not.toBe(firstRunId);
    expect(secondBody.connectionOutcomes).toEqual([{ connection_id: fixture.connectionId,
      pages_fetched: 1, failures: [], windows: windowsSentToStub(["invented-outage-account"]), holds: expectedHolds(1) }]);
    expect(afterSuccess?.last_error).toBeNull();
    expect(retained?.connection_outcomes).toEqual(expected);
  });

  it.each(["malformed endpoint", "empty account uid", "embedded transactions segment", "account deleted between listing and page"] as const)(
    "AC61 counts a stored page and fails with its real endpoint when the %s cannot resolve",
    async (cause) => {
      const uid = cause === "malformed endpoint" ? "invented/odd-uid"
        : cause === "empty account uid" ? ""
          : cause === "embedded transactions segment" ? "invented/transactions" : "invented-deleted-uid";
      const fixture = await insertEdgeFixture([uid]);
      const endpoint = `/accounts/${uid}/transactions`;
      stubHandler = async ({ path }) => {
        if (path.endsWith("/balances")) return { body: { balances: [] } };
        if (cause === "account deleted between listing and page") {
          await sql`delete from public.accounts where connection_id = ${fixture.connectionId}`;
        }
        return { body: { transactions: [] } };
      };

      const response = await callSync();
      const body = await response.json() as { status: string; pagesFetched: number; connectionOutcomes: unknown };
      const runId = await rememberNewestRun();
      const [run] = await sql<{ status: string; connection_outcomes: unknown }[]>`
        select status, connection_outcomes from public.sync_runs where id = ${runId}`;
      const raw = await sql<{ endpoint: string; http_status: number; payload: unknown }[]>`
        select endpoint, http_status, payload from public.raw_payloads where connection_id = ${fixture.connectionId}`;
      const [connection] = await sql<{ last_error: string | null }[]>`
        select last_error from public.bank_connections where id = ${fixture.connectionId}`;
      const expected = [{ connection_id: fixture.connectionId, pages_fetched: 1,
        failures: [{ error_code: "unresolvable_account", endpoint }],
        windows: windowsSentToStub([uid]), holds: expectedHolds(0) }];
      expect(response.status).toBe(200);
      expect(body.pagesFetched).toBe(1);
      expect(raw).toContainEqual({ endpoint, http_status: 200, payload: { transactions: [] } });
      expect(raw).toContainEqual({ endpoint: `/accounts/${uid}/balances`, http_status: 200, payload: { balances: [] } });
      expect(body.status).toBe("failed");
      expect(body.connectionOutcomes).toEqual(expected);
      expect(run).toEqual({ status: "failed", connection_outcomes: expected });
      expect(connection?.last_error).toBe(`unresolvable_account ${endpoint}`);
      expect(holdRequests).toHaveLength(0);
      expect(expected[0]!.failures).toHaveLength(1); // odd balances endpoint is not a transactions failure
    },
  );

  it("AC61 fails an unparseable stored transactions page whose uid contains a slash and line break", async () => {
    const uid = "invented/\nlinebreak";
    const fixture = await insertEdgeFixture([uid]);
    const endpoint = `/accounts/${uid}/transactions`;
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } }
      : { body: { transactions: [] } };

    const response = await callSync();
    const body = await response.json() as { status: string; pagesFetched: number; connectionOutcomes: unknown };
    const runId = await rememberNewestRun();
    const [run] = await sql<{ status: string; connection_outcomes: unknown }[]>`
      select status, connection_outcomes from public.sync_runs where id = ${runId}`;
    const [connection] = await sql<{ last_error: string | null }[]>`
      select last_error from public.bank_connections where id = ${fixture.connectionId}`;
    const raw = await sql<{ endpoint: string; http_status: number; payload: unknown }[]>`
      select endpoint, http_status, payload from public.raw_payloads where connection_id = ${fixture.connectionId}`;
    const firstRequest = stubRequests.find(({ path }) => path === "/accounts/invented/linebreak/transactions");

    expect(response.status).toBe(200);
    expect(firstRequest?.query.get("date_from")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(raw).toContainEqual({ endpoint, http_status: 200, payload: { transactions: [] } });
    expect(body.pagesFetched).toBe(1);
    const expected = [{ connection_id: fixture.connectionId, pages_fetched: 1,
      failures: [{ error_code: "unresolvable_account", endpoint }],
      windows: [{ endpoint, date_from: firstRequest?.query.get("date_from"), resumed: false }], holds: expectedHolds(0) }];
    expect(body.status).toBe("failed");
    expect(body.connectionOutcomes).toEqual(expected);
    expect(run).toEqual({ status: "failed", connection_outcomes: expected });
    expect(connection?.last_error).toBe(`unresolvable_account ${endpoint}`);
    expect(holdRequests).toHaveLength(0);
  });

  it("AC60 keeps a balances refusal before a thrown unresolvable transactions page, in order", async () => {
    const fixture = await insertEdgeFixture([""]);
    const privateDetail = `INVENTED_PRIVATE_${crypto.randomUUID()}`;
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { status: 503, body: { message: privateDetail } }
      : { body: { transactions: [] } };

    const response = await callSync();
    const body = await response.json() as { status: string; pagesFetched: number; connectionOutcomes: unknown };
    const runId = await rememberNewestRun();
    const [run] = await sql<{ status: string; connection_outcomes: unknown }[]>`
      select status, connection_outcomes from public.sync_runs where id = ${runId}`;
    const [connection] = await sql<{ last_error: string | null }[]>`
      select last_error from public.bank_connections where id = ${fixture.connectionId}`;
    const raw = await sql<{ endpoint: string; http_status: number; payload: unknown }[]>`
      select endpoint, http_status, payload from public.raw_payloads where connection_id = ${fixture.connectionId}`;
    const expected = [{ connection_id: fixture.connectionId, pages_fetched: 1,
      failures: [
        { error_code: "http_503", endpoint: "/accounts//balances" },
        { error_code: "unresolvable_account", endpoint: "/accounts//transactions" },
      ],
      windows: windowsSentToStub([""]), holds: expectedHolds(0) }];

    expect(response.status).toBe(200);
    expect(body.status).toBe("failed");
    expect(body.pagesFetched).toBe(1);
    expect(body.connectionOutcomes).toEqual(expected);
    expect(run).toEqual({ status: "failed", connection_outcomes: expected });
    expect(connection?.last_error).toBe("unresolvable_account /accounts//transactions");
    expect(holdRequests).toHaveLength(0);
    expect(raw).toContainEqual({ endpoint: "/accounts//transactions", http_status: 200, payload: { transactions: [] } });
    expect(JSON.stringify(run?.connection_outcomes)).not.toContain(privateDetail);
  });

  it("AC62 records one exact first-request window per started account, including a stored resume", async () => {
    const fixture = await insertEdgeFixture(["invented-resumed-window", "invented-fresh-window"]);
    await sql`update public.accounts set resume_continuation_key = 'invented-page-two',
      resume_date_from = '2024-02-03' where connection_id = ${fixture.connectionId}
      and eb_account_uid = 'invented-resumed-window'`;
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } }
      : { body: { transactions: [] } };

    const response = await callSync();
    const body = await response.json() as { status: string; connectionOutcomes: unknown };
    const runId = await rememberNewestRun();
    const [run] = await sql<{ connection_outcomes: unknown }[]>`
      select connection_outcomes from public.sync_runs where id = ${runId}`;
    const firstRequest = stubRequests.find(({ path }) => path === "/accounts/invented-resumed-window/transactions");
    const freshRequest = stubRequests.find(({ path }) => path === "/accounts/invented-fresh-window/transactions");
    expect(stubRequests.filter(({ path }) => path.endsWith("/transactions"))).toHaveLength(2);
    expect(firstRequest?.query.get("continuation_key")).toBe("invented-page-two");
    expect(firstRequest?.query.get("date_from")).toBe("2024-02-03");
    expect(freshRequest?.query.get("continuation_key")).toBeNull();
    expect(freshRequest?.query.get("date_from")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const expected = [{ connection_id: fixture.connectionId, pages_fetched: 2, failures: [],
      windows: stubRequests.filter(({ path }) => path.endsWith("/transactions")).map(({ path, query }) => ({
        endpoint: path, date_from: query.get("date_from"), resumed: path === "/accounts/invented-resumed-window/transactions",
      })), holds: expectedHolds(2) }];
    expect(response.status).toBe(200);
    expect(body.status).toBe("completed");
    expect(body.connectionOutcomes).toEqual(expected);
    expect(run?.connection_outcomes).toEqual(expected);
  });
});

/**
 * #196 (Codex A2-1) E3, through the real local Edge Function and the invented bank stub above:
 * "a connection with no accounts is not counted as a successful sync — its outcome is an error
 * (`error_code: "no_accounts"`), so health turns red instead of green … The PSD2 access is not
 * spent on it." Plus the brief's: `last_successful_sync_at` not moved; an expired consent still
 * reported as expired. Fixtures are committed (the function commits on its own) and removed by
 * this file's afterEach via `committedConnectionIds` / `committedRunIds`.
 */
describe("#196 E3 — a connection with no accounts through the real Edge sync", () => {
  const NO_ACCOUNTS_LABEL = "bank nie udostępnił żadnych kont";

  async function connectionRow(connectionId: string) {
    const [row] = await sql<{
      id: string; institution_name: string; created_at: Date; status: "active" | "expired" | "rejected";
      consent_valid_until: Date; last_successful_sync_at: Date | null; last_error: string | null;
    }[]>`
      select id, institution_name, created_at, status, consent_valid_until, last_successful_sync_at, last_error
      from public.bank_connections where id = ${connectionId}`;
    if (!row) throw new Error("connection fixture vanished");
    return row;
  }

  async function healthOf(connectionId: string) {
    const row = await connectionRow(connectionId);
    const runs = await sql<{ started_at: Date }[]>`select started_at from public.sync_runs`;
    return evaluateHealth({
      connections: [{
        id: row.id, institutionName: row.institution_name, createdAt: row.created_at, status: row.status,
        consentValidUntil: row.consent_valid_until, lastSuccessfulSyncAt: row.last_successful_sync_at,
        lastError: row.last_error,
      }],
      runs: runs.map((run) => ({ startedAt: run.started_at })),
      now: new Date(),
    });
  }

  async function runAndRead() {
    const response = await callSync();
    const body = await response.json() as { status: string; accessesClaimed?: number };
    const runId = await rememberNewestRun();
    const [run] = await sql<{ status: string; access_count: number; connection_outcomes: unknown }[]>`
      select status, access_count, connection_outcomes from public.sync_runs where id = ${runId}`;
    return { response, body, run: run! };
  }

  type Outcome = { connection_id: string; pages_fetched: number; failures: { error_code: string }[] };

  it("a never-synced connection with no accounts: run failed, no_accounts, no access, no bank call, health red", async () => {
    const fixture = await insertEdgeFixture([]);

    const { response, body, run } = await runAndRead();
    const row = await connectionRow(fixture.connectionId);

    expect(response.status).toBe(200);
    expect(body.status).toBe("failed");
    expect(run.status).toBe("failed");
    const outcome = (run.connection_outcomes as Outcome[]).find((o) => o.connection_id === fixture.connectionId);
    expect(outcome?.failures.map((f) => f.error_code)).toEqual(["no_accounts"]);
    expect(outcome?.pages_fetched).toBe(0);
    expect(await accessCount(fixture.connectionId), "no PSD2 access spent").toBe(0);
    expect(run.access_count).toBe(0);
    expect(stubRequests, "no bank call").toHaveLength(0);
    expect(holdRequests).toHaveLength(0);
    expect(row.status).toBe("active");
    expect(row.last_error).toMatch(/^no_accounts( |$)/);
    expect(row.last_successful_sync_at).toBeNull();

    const health = await healthOf(fixture.connectionId);
    expect(health.banks[0]?.errorClass).toBe(NO_ACCOUNTS_LABEL);
    expect(syncCardState(health).tone).toBe("red");
    expect(syncCardProblems(health).map((p) => p.errorClass)).toEqual([NO_ACCOUNTS_LABEL]);
  });

  it("a recently synced connection that has lost its accounts: last_successful_sync_at not moved, health not green, labelled", async () => {
    const fixture = await insertEdgeFixture([]);
    const lastSuccess = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await sql`update public.bank_connections set last_successful_sync_at = ${lastSuccess}
      where id = ${fixture.connectionId}`;
    const before = (await connectionRow(fixture.connectionId)).last_successful_sync_at!;

    const { body } = await runAndRead();
    const row = await connectionRow(fixture.connectionId);

    expect(body.status).toBe("failed");
    expect(row.last_successful_sync_at?.toISOString()).toBe(before.toISOString());
    expect(row.last_error).toMatch(/^no_accounts( |$)/);
    expect(await accessCount(fixture.connectionId)).toBe(0);

    const health = await healthOf(fixture.connectionId);
    expect(health.banks[0]?.errorClass).toBe(NO_ACCOUNTS_LABEL);
    expect(syncCardState(health).tone, "never green").not.toBe("green");
    expect(syncCardProblems(health).map((p) => p.errorClass)).toEqual([NO_ACCOUNTS_LABEL]);
  });

  // /cto ruling 2026-10-29 (verdict `.ai/review/codex-a2-1.verdict.md`): E3's "red" follows §4.1 like every other
  // sync error — amber („Ostatnia próba nieudana”) while the last success is fresh, red once it is 13 h stale. The
  // verifier's literal reading (red at 2 h) is re-expressed here; a never-synced connection is red at once (above).
  it("E3 under §4.1: a no-accounts connection that synced two hours ago is amber, and red once 13 h stale", async () => {
    const fixture = await insertEdgeFixture([]);
    await sql`update public.bank_connections set last_successful_sync_at = now() - interval '2 hours'
      where id = ${fixture.connectionId}`;
    await runAndRead();
    expect(syncCardState(await healthOf(fixture.connectionId)).tone).toBe("amber");

    await sql`update public.bank_connections set last_successful_sync_at = now() - interval '14 hours'
      where id = ${fixture.connectionId}`;
    expect(syncCardState(await healthOf(fixture.connectionId)).tone).toBe("red");
  });

  it("an expired connection with no accounts is reported as expired, not as no_accounts", async () => {
    const fixture = await insertEdgeFixture([]);
    await sql`update public.bank_connections set consent_valid_until = now() - interval '1 day'
      where id = ${fixture.connectionId}`;

    const { body, run } = await runAndRead();
    const row = await connectionRow(fixture.connectionId);

    expect(row.status).toBe("expired");
    expect(row.last_error ?? "").not.toMatch(/no_accounts/);
    expect(JSON.stringify(run.connection_outcomes)).not.toContain("no_accounts");
    expect(body.status).toBe("nothing_synced");
    expect(await accessCount(fixture.connectionId)).toBe(0);
    expect(stubRequests).toHaveLength(0);
  });

  it("does not stop a working connection in the same run: it is claimed once and synced", async () => {
    const empty = await insertEdgeFixture([]);
    const working = await insertEdgeFixture(["invented-196-working"]);
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } }
      : { body: { transactions: [] } };

    const { body, run } = await runAndRead();
    const workingRow = await connectionRow(working.connectionId);

    expect(body.status).toBe("failed");
    expect(await accessCount(empty.connectionId)).toBe(0);
    expect(await accessCount(working.connectionId)).toBe(1);
    expect(run.access_count).toBe(1);
    expect(workingRow.last_error).toBeNull();
    expect(workingRow.last_successful_sync_at).not.toBeNull();
    expect(stubRequests.every(({ path }) => path.includes("invented-196-working"))).toBe(true);
  });
});

describe("sync trigger comparison and configuration", () => {
  it("accepts only the exact non-empty trigger", () => {
    const secret = "invented-sync-trigger-value";
    expect(checkSyncTrigger(secret, secret)).toBe("authorized");
    expect(checkSyncTrigger("invented-sync-trigger-valuE", secret)).toBe("refused");
    expect(checkSyncTrigger("shorter", secret)).toBe("refused");
    expect(checkSyncTrigger("", secret)).toBe("refused");
    expect(checkSyncTrigger(null, secret)).toBe("refused");
  });

  it("fails closed and distinguishes every missing or empty configured secret", () => {
    for (const configured of [undefined, null, ""] as const) {
      expect(checkSyncTrigger("invented-sync-trigger-value", configured)).toBe("misconfigured");
      expect(checkSyncTrigger("", configured)).toBe("misconfigured");
      expect(checkSyncTrigger(null, configured)).toBe("misconfigured");
    }
    expect(checkSyncTrigger(null, "configured-secret")).toBe("refused");
  });

  it("reads the trigger header case-insensitively by the HTTP Headers contract", () => {
    const headers = new Headers({ "x-finhub-sync-trigger": "invented-sync-trigger-value" });
    expect(headers.get(SYNC_TRIGGER_HEADER)).toBe("invented-sync-trigger-value");
    expect(checkSyncTrigger(headers.get(SYNC_TRIGGER_HEADER), "invented-sync-trigger-value")).toBe(
      "authorized",
    );
  });

  it("maps unconfigured and wrong-secret results to distinguishable HTTP responses", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../../supabase/functions/sync/index.ts", import.meta.url)),
      "utf8",
    );
    const gate = source.slice(source.indexOf("const syncTriggerCheck"), source.indexOf("const supabaseUrl"));
    expect(gate).toContain('syncTriggerCheck === "misconfigured"');
    expect(gate).toContain('new Response("Server misconfigured", { status: 500 })');
    expect(gate).toContain('syncTriggerCheck === "refused"');
    expect(gate).toContain('new Response("Forbidden", { status: 403 })');
  });

  it("makes test-env write a trigger and reject a stale container where it is absent", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../../scripts/test-env/index.ts", import.meta.url)),
      "utf8",
    );
    const readiness = source.slice(source.indexOf("function environmentReady"), source.indexOf("// ---------------------------------------------------------------------------\n// Reachability probe"));
    expect(readiness).toContain('env.get("SYNC_TRIGGER_SECRET")');
    expect(readiness).toContain("if (!syncTriggerSecret || syncTriggerSecret.length === 0) return false");
    const writer = source.slice(source.indexOf("function writeEnvFile"), source.indexOf("// ---------------------------------------------------------------------------\n// Restarting the stack"));
    expect(writer).toContain('`SYNC_TRIGGER_SECRET="${credentials.syncTriggerSecret}"`');
  });

  it("contains no content-dependent return after equal lengths are established", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../../supabase/functions/_shared/eb/callerAuth.ts", import.meta.url)),
      "utf8",
    );
    const triggerCheck = source.slice(
      source.indexOf("export function checkSyncTrigger"),
      source.indexOf("function constantTimeEquals"),
    );
    expect(triggerCheck).toContain("constantTimeEquals(headerValue, configuredSecret)");
    expect(triggerCheck).not.toContain("headerValue === configuredSecret");
    const functionBody = source.slice(source.indexOf("function constantTimeEquals"));
    const afterLengthGuard = functionBody.slice(functionBody.indexOf("if (a.length !== b.length)"));
    const loopBody = /for\s*\([^)]*\)\s*\{([^}]*)\}/.exec(afterLengthGuard)?.[1];
    expect(afterLengthGuard.match(/return/g)).toHaveLength(2);
    expect(afterLengthGuard).toContain("diff |=");
    expect(loopBody).toBeDefined();
    expect(loopBody).not.toContain("return");
  });
});

async function insertCommittedConnection(
  db: Sql | TransactionSql,
  remember = true,
): Promise<string> {
  const [row] = await db<{ id: string }[]>`
    insert into public.bank_connections
      (institution_name, eb_session_id, consent_valid_until, status)
    values (
      'Lazur',
      ${`edge-session-${crypto.randomUUID()}`},
      '2035-01-01T00:00:00Z',
      'active'
    )
    returning id
  `;
  if (!row) throw new Error("connection fixture was not inserted");
  if (remember) committedConnectionIds.add(row.id);
  return row.id;
}

async function insertEdgeFixture(accountUids: string[]): Promise<{ connectionId: string }> {
  const connectionId = await insertCommittedConnection(sql);
  for (const uid of accountUids) {
    await sql`
      insert into public.accounts (connection_id, eb_account_uid, name, currency)
      values (${connectionId}, ${uid}, ${`Konto ${uid}`}, 'PLN')
    `;
  }
  return { connectionId };
}

async function callSync(): Promise<Response> {
  return fetch(`${edgeCredentials.functionsUrl}/sync`, {
    method: "POST",
    headers: {
      apikey: edgeCredentials.publishableKey,
      // Deliberately lower-case: HTTP field names are case-insensitive.
      "x-finhub-sync-trigger": edgeCredentials.syncTriggerSecret,
    },
  });
}

function edgeRuntimeLogs(): string {
  return execFileSync("docker", ["logs", "supabase_edge_runtime_FinHubClaude"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function rememberNewestRun(): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    select id from public.sync_runs order by started_at desc limit 1
  `;
  if (!row) throw new Error("Edge Function did not create a sync run");
  committedRunIds.add(row.id);
  return row.id;
}

// Step 3.5b verifier fixtures. All bank text and database rows are invented.
// The live Edge Function talks only to the in-process stub above.
function categoriseCard(ref: string, merchant: string) {
  return {
    entry_reference: ref, status: "BOOK", booking_date: "2026-09-10",
    transaction_date: "2026-09-10", transaction_amount: { amount: "12.34", currency: "PLN" },
    credit_debit_indicator: "DBIT", remittance_information: [merchant],
  };
}

function categoriseTransfer(ref: string, merchant: string, title: string) {
  return {
    ...categoriseCard(ref, title), creditor: { name: merchant },
  };
}

async function categoriseSeedCategory(label: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into public.categories (name) values (${`Verifier ${label} ${crypto.randomUUID()}`})
    returning id`;
  if (!row) throw new Error("category fixture was not inserted");
  categoriseCategoryIds.add(row.id);
  return row.id;
}

async function categoriseSeedPair(
  merchantKey: string, categoryId: string, titleKey: string | null = null,
): Promise<void> {
  categoriseMerchantKeys.add(merchantKey);
  await sql`insert into public.merchant_categories (merchant_key, title_key, category_id, origin)
    values (${merchantKey}, ${titleKey}, ${categoryId}, 'user')`;
}

async function categoriseSeedSettings(
  merchantKey: string, isMixed: boolean, alwaysAsk: boolean,
): Promise<void> {
  categoriseMerchantKeys.add(merchantKey);
  await sql`insert into public.merchant_settings
    (merchant_key, is_mixed, mixed_source, always_ask)
    values (${merchantKey}, ${isMixed}, ${isMixed ? "user" : null}, ${alwaysAsk})`;
}

async function categoriseCallConnection(connectionId: string): Promise<{
  response: Response; body: Record<string, unknown>;
}> {
  const response = await fetch(`${edgeCredentials.functionsUrl}/sync`, {
    method: "POST",
    headers: {
      apikey: edgeCredentials.publishableKey,
      "x-finhub-sync-trigger": edgeCredentials.syncTriggerSecret,
      "content-type": "application/json",
    },
    body: JSON.stringify({ connection_id: connectionId }),
  });
  const body = (await response.json()) as Record<string, unknown>;
  // Edge requests commit their run independently; the top-level afterEach
  // must remove every run from a repeated-delivery test, not only its rows.
  await rememberNewestRun();
  return { response, body };
}

async function categoriseRows(connectionId: string) {
  return sql<{
    entry_reference: string; category_id: string | null; category_source: string | null;
    merchant_key: string | null; merchant_source: string | null;
  }[]>`
    select t.entry_reference, t.category_id, t.category_source, t.merchant_key, t.merchant_source
    from public.transactions t join public.accounts a on a.id = t.account_id
    where a.connection_id = ${connectionId}`;
}

describe("Sosna #80 AC40 — counterparty number through the real Edge sync", () => {
  it("stores both Lazur directions on new rows while ignoring the filled holder side", async () => {
    const { connectionId } = await insertEdgeFixture([`sosna-80-new-${crypto.randomUUID()}`]);
    const debitRef = `invented-debit-${crypto.randomUUID()}`;
    const creditRef = `invented-credit-${crypto.randomUUID()}`;
    const debitNumber = "1".repeat(26);
    const creditNumber = "3".repeat(26);
    const holder = { other: { identification: "2".repeat(26) } };
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } }
      : { body: { transactions: [
        { ...categoriseCard(debitRef, "Invented debit"),
          creditor_account: { other: { identification: debitNumber } }, debtor_account: holder },
        { ...categoriseCard(creditRef, "Invented credit"), credit_debit_indicator: "CRDT",
          debtor_account: { other: { identification: creditNumber } }, creditor_account: holder },
      ] } };
    expect((await categoriseCallConnection(connectionId)).body.status).toBe("completed");
    const rows = await sql<{ entry_reference: string; counterparty_number: string | null }[]>`
      select t.entry_reference, t.counterparty_number from public.transactions t
      join public.accounts a on a.id = t.account_id
      where a.connection_id = ${connectionId} order by t.entry_reference`;
    expect(Object.fromEntries(rows.map(row => [row.entry_reference, row.counterparty_number]))).toEqual({
      [debitRef]: `PL${debitNumber}`, [creditRef]: `PL${creditNumber}`,
    });
  }, 30_000);

  it("stores Lazur's counterparty number, fills a null on re-fetch, and does not erase it when the account object disappears", async () => {
    const { connectionId } = await insertEdgeFixture([`sosna-80-${crypto.randomUUID()}`]);
    const ref = `invented-counterparty-${crypto.randomUUID()}`;
    const digits = "1".repeat(26);
    let counterparty: unknown = null;
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } }
      : { body: { transactions: [{
        ...categoriseCard(ref, "Invented transfer"), creditor_account: counterparty,
        debtor_account: { other: { identification: "2".repeat(26) } },
      }] } };
    const rows = () => sql<{ counterparty_number: string | null }[]>`
      select t.counterparty_number from public.transactions t
      join public.accounts a on a.id = t.account_id
      where a.connection_id = ${connectionId} and t.entry_reference = ${ref}`;

    expect((await categoriseCallConnection(connectionId)).body.status).toBe("completed");
    expect(await rows()).toEqual([{ counterparty_number: null }]);
    counterparty = { iban: null, other: { identification: digits } };
    expect((await categoriseCallConnection(connectionId)).body.status).toBe("completed");
    expect(await rows()).toEqual([{ counterparty_number: `PL${digits}` }]);
    counterparty = null;
    expect((await categoriseCallConnection(connectionId)).body.status).toBe("completed");
    expect(await rows()).toEqual([{ counterparty_number: `PL${digits}` }]);
  }, 30_000);

  it("stores null for a new Orbita row even when an account-looking object is present", async () => {
    const { connectionId } = await insertEdgeFixture([`sosna-80-orbita-${crypto.randomUUID()}`]);
    await sql`update public.bank_connections set institution_name = 'Orbita' where id = ${connectionId}`;
    const ref = `invented-orbita-${crypto.randomUUID()}`;
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } }
      : { body: { transactions: [{
        ...categoriseCard(ref, "Invented Orbita"), value_date: "2026-09-10",
        creditor_account: { other: { identification: "1".repeat(26) } },
      }] } };
    expect((await categoriseCallConnection(connectionId)).body.status).toBe("completed");
    const rows = await sql<{ counterparty_number: string | null }[]>`
      select t.counterparty_number from public.transactions t
      join public.accounts a on a.id = t.account_id
      where a.connection_id = ${connectionId} and t.entry_reference = ${ref}`;
    expect(rows).toEqual([{ counterparty_number: null }]);
  }, 30_000);
});

describe("AC12 and AC13 — categorisation through the real sync on arrival", () => {
  it("finishes categorising page one before requesting the next page in the same run", async () => {
    const { connectionId } = await insertEdgeFixture([`categorise-${crypto.randomUUID()}`]);
    const categoryId = await categoriseSeedCategory("page boundary");
    await categoriseSeedPair("VERIFIER FIRST PAGE", categoryId);
    let pageTwoSawCategory = false;
    stubHandler = async ({ path, query }) => {
      if (path.endsWith("/balances")) return { body: { balances: [] } };
      if (!query.has("continuation_key")) return {
        body: { transactions: [categoriseCard("cat-first-page", "Verifier first page")],
          continuation_key: "invented-page-two" },
      };
      pageTwoSawCategory = (await categoriseRows(connectionId)).some((row) =>
        row.entry_reference === "cat-first-page" &&
        row.category_id === categoryId && row.category_source === "merchant");
      return { body: { transactions: [] } };
    };

    const { body } = await categoriseCallConnection(connectionId);
    expect(body).toMatchObject({ status: "completed", pagesFetched: 2 });
    expect(pageTwoSawCategory).toBe(true);
  }, 30_000);

  it("handles plain, mixed-title, always-ask and absent pairs in one page, including escaped keys and bulk chunks", async () => {
    const { connectionId } = await insertEdgeFixture([`categorise-${crypto.randomUUID()}`]);
    const plain = await categoriseSeedCategory("plain");
    const titled = await categoriseSeedCategory("title");
    const bulk = await categoriseSeedCategory("bulk");
    const special = await categoriseSeedCategory("special");
    await categoriseSeedPair("VERIFIER PLAIN", plain);
    await categoriseSeedPair("VERIFIER MIXED", plain);
    await categoriseSeedPair("VERIFIER MIXED", titled, "INVOICE #");
    await categoriseSeedSettings("VERIFIER MIXED", true, false);
    await categoriseSeedPair("VERIFIER ASK", plain);
    await categoriseSeedSettings("VERIFIER ASK", false, true);
    await categoriseSeedPair("VERIFIER BULK", bulk);

    const specialKeys = ['VERIFIER "QUOTE', "VERIFIER,COMMA", "VERIFIER(PAREN)",
      "VERIFIER\\SLASH", "VERIFIER ŻÓŁĆ"];
    for (const key of specialKeys) await categoriseSeedPair(key, special);
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const distinctKeys = Array.from({ length: 25 }, (_, i) => `VERIFIER KEY ${letters[i]}`);
    for (const key of distinctKeys) await categoriseSeedPair(key, bulk);

    const bankRows = [
      categoriseCard("cat-plain-card", "Verifier plain"),
      categoriseTransfer("cat-plain-transfer", "Verifier plain", "Any title 43"),
      categoriseTransfer("cat-mixed-title", "Verifier mixed", "Invoice 852"),
      categoriseTransfer("cat-mixed-unseen", "Verifier mixed", "Other payment 852"),
      categoriseCard("cat-mixed-card", "Verifier mixed"),
      categoriseCard("cat-always-ask", "Verifier ask"),
      categoriseCard("cat-no-pair", "Verifier absent"),
      ...specialKeys.map((key, i) => categoriseCard(`cat-special-${i}`, key)),
      ...distinctKeys.map((key, i) => categoriseCard(`cat-distinct-${i}`, key)),
      ...Array.from({ length: 55 }, (_, i) => categoriseCard(`cat-bulk-${i}`, "Verifier bulk")),
    ];
    expect(bankRows).toHaveLength(92);
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } }
      : { body: { transactions: bankRows } };

    const { response, body } = await categoriseCallConnection(connectionId);
    const rows = await categoriseRows(connectionId);
    const byRef = new Map(rows.map((row) => [row.entry_reference, row]));
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ status: "completed", pagesFetched: 1 });
    expect(rows).toHaveLength(bankRows.length);
    for (const ref of ["cat-plain-card", "cat-plain-transfer", "cat-mixed-card"]) {
      expect(byRef.get(ref), ref).toMatchObject({ category_id: plain, category_source: "merchant" });
    }
    expect(byRef.get("cat-mixed-title")).toMatchObject({ category_id: titled, category_source: "merchant" });
    for (const ref of ["cat-mixed-unseen", "cat-always-ask", "cat-no-pair"]) {
      expect(byRef.get(ref), ref).toMatchObject({ category_id: null, category_source: null });
    }
    for (let i = 0; i < specialKeys.length; i++) {
      expect(byRef.get(`cat-special-${i}`), specialKeys[i])
        .toMatchObject({ merchant_key: specialKeys[i], category_id: special, category_source: "merchant" });
    }
    for (let i = 0; i < distinctKeys.length; i++) {
      expect(byRef.get(`cat-distinct-${i}`), distinctKeys[i])
        .toMatchObject({ category_id: bulk, category_source: "merchant" });
    }
    for (let i = 0; i < 55; i++) {
      expect(byRef.get(`cat-bulk-${i}`), `bulk hit ${i}`)
        .toMatchObject({ category_id: bulk, category_source: "merchant" });
    }
  }, 30_000);
});

describe("AC14 — existing human and imported categories survive overlap re-delivery", () => {
  it("keeps an existing category and source even when the same bank rows are upserted again", async () => {
    const { connectionId } = await insertEdgeFixture([`categorise-${crypto.randomUUID()}`]);
    const automatic = await categoriseSeedCategory("automatic");
    const human = await categoriseSeedCategory("human");
    const imported = await categoriseSeedCategory("imported");
    await categoriseSeedPair("VERIFIER REDLIVERED", automatic);
    const bankRows = [
      categoriseCard("cat-overlap-manual", "Verifier redlivered"),
      categoriseCard("cat-overlap-import", "Verifier redlivered"),
    ];
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } }
      : { body: { transactions: bankRows } };

    const first = await categoriseCallConnection(connectionId);
    expect(first.response.status).toBe(200);
    expect(await categoriseRows(connectionId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ entry_reference: "cat-overlap-manual", category_id: automatic,
        category_source: "merchant" }),
      expect.objectContaining({ entry_reference: "cat-overlap-import", category_id: automatic,
        category_source: "merchant" }),
    ]));
    await sql`update public.transactions set category_id = ${human}, category_source = 'manual'
      where entry_reference = 'cat-overlap-manual' and account_id in
      (select id from public.accounts where connection_id = ${connectionId})`;
    await sql`update public.transactions set category_id = ${imported}, category_source = 'import'
      where entry_reference = 'cat-overlap-import' and account_id in
      (select id from public.accounts where connection_id = ${connectionId})`;

    const second = await categoriseCallConnection(connectionId);
    expect(second.response.status).toBe(200);
    expect(second.body).toMatchObject({ status: "completed", pagesFetched: 1 });
    expect(await categoriseRows(connectionId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ entry_reference: "cat-overlap-manual", category_id: human,
        category_source: "manual" }),
      expect.objectContaining({ entry_reference: "cat-overlap-import", category_id: imported,
        category_source: "import" }),
    ]));
  }, 30_000);
});

describe("categorisation failure after a durable page", () => {
  it("reports failure and counts the page rather than claiming an uncategorised upsert succeeded", async () => {
    const { connectionId } = await insertEdgeFixture([`categorise-${crypto.randomUUID()}`]);
    const categoryId = await categoriseSeedCategory("failure");
    await categoriseSeedPair("VERIFIER FAILURE", categoryId);
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } }
      : { body: { transactions: [categoriseCard("cat-query-failure", "Verifier failure")] } };

    let result: Awaited<ReturnType<typeof categoriseCallConnection>>;
    await sql`revoke select on public.merchant_settings from service_role`;
    try {
      result = await categoriseCallConnection(connectionId);
    } finally {
      await sql`grant select on public.merchant_settings to service_role`;
    }
    const runId = await rememberNewestRun();
    const [run] = await sql<{
      status: string; pages_fetched: number; connection_outcomes: unknown;
    }[]>`select status, pages_fetched, connection_outcomes from public.sync_runs where id = ${runId}`;
    const [raw] = await sql<{ count: number }[]>`
      select count(*)::int as count from public.raw_payloads
      where connection_id = ${connectionId} and endpoint like '%/transactions'`;
    if (!raw) throw new Error("raw payload count was not returned");
    expect(result.response.status).toBe(200);
    expect(result.body).toMatchObject({ status: "failed", pagesFetched: 1 });
    expect(run).toMatchObject({ status: "failed", pages_fetched: 1,
      connection_outcomes: [expect.objectContaining({
        connection_id: connectionId, pages_fetched: 1,
        failures: [expect.objectContaining({ error_code: "unexpected_error" })],
      })] });
    expect(raw.count).toBe(1);
    expect(await categoriseRows(connectionId)).toEqual([
      expect.objectContaining({ entry_reference: "cat-query-failure",
        category_id: null, category_source: null }),
    ]);
  }, 30_000);
});

async function publicTableCounts(db: Sql): Promise<Record<string, number>> {
  const [row] = await db<Record<string, number>[]>`
    select
      (select count(*)::int from public.household_members) as household_members,
      (select count(*)::int from public.connection_accesses) as connection_accesses,
      (select count(*)::int from public.bank_connections) as bank_connections,
      (select count(*)::int from public.accounts) as accounts,
      (select count(*)::int from public.balances) as balances,
      (select count(*)::int from public.raw_payloads) as raw_payloads,
      (select count(*)::int from public.transactions) as transactions,
      (select count(*)::int from public.categories) as categories,
      (select count(*)::int from public.merchant_categories) as merchant_categories,
      (select count(*)::int from public.sync_runs) as sync_runs
  `;
  if (!row) throw new Error("could not count public tables");
  return row;
}

async function accessCount(connectionId: string): Promise<number> {
  const [row] = await sql<{ count: number }[]>`
    select count(*)::int as count from public.connection_accesses
    where connection_id = ${connectionId}
  `;
  if (!row) throw new Error("access count failed");
  return row.count;
}

// Job 5 step 1.4: these expectations come from its ACs, not the sync's
// implementation. All bank pages and database rows are invented; the Edge
// Function reaches only the in-process stub above.
function holdDay(daysAgo: number): string {
  const day = new Date();
  day.setUTCHours(12, 0, 0, 0);
  day.setUTCDate(day.getUTCDate() - daysAgo);
  return day.toISOString().slice(0, 10);
}

function inventedHold(ref: string, date: string, amount = "12.34", merchant = "Invented hold shop") {
  return {
    entry_reference: ref, status: "HOLD", transaction_date: date,
    transaction_amount: { amount, currency: "PLN" },
    credit_debit_indicator: "DBIT", remittance_information: [merchant],
  };
}

function inventedBooked(ref: string, bookingDate: string, amount = "12.34", merchant = "Invented booked shop") {
  return {
    entry_reference: ref, status: "BOOK", booking_date: bookingDate,
    transaction_date: bookingDate, transaction_amount: { amount, currency: "PLN" },
    credit_debit_indicator: "DBIT", remittance_information: [merchant],
  };
}

async function holdRows(connectionId: string) {
  return sql<{
    id: string; account_uid: string; entry_reference: string; status: string;
    hold_state: string | null; paired_with: string | null; booking_date: string | null;
    transaction_date: string | null; transaction_date_resolved: string;
    amount_minor: string; category_id: string | null; category_source: string | null;
    excluded_from_totals: boolean; description_raw: string | null;
  }[]>`select t.id, a.eb_account_uid as account_uid, t.entry_reference, t.status,
       t.hold_state, t.paired_with, t.booking_date::text, t.transaction_date::text,
       t.transaction_date_resolved::text, t.amount_minor::text, t.category_id,
       t.category_source, t.excluded_from_totals, t.description_raw
       from public.transactions t join public.accounts a on a.id = t.account_id
       where a.connection_id = ${connectionId} order by t.entry_reference`;
}

// Round-2 fixtures, written directly as `postgres`. Every value is invented;
// the rows belong to a committed Edge fixture and are removed by afterEach.
async function seedAccountAndPayload(connectionId: string, uid: string): Promise<{ accountId: string; rawPayloadId: string }> {
  const [account] = await sql<{ id: string }[]>`select id from public.accounts
    where connection_id = ${connectionId} and eb_account_uid = ${uid}`;
  const [payload] = await sql<{ id: string }[]>`insert into public.raw_payloads
    (connection_id, endpoint, page_index, payload, http_status)
    values (${connectionId}, ${`/accounts/${uid}/transactions`}, 0, ${sql.json({ transactions: [] })}, 200)
    returning id`;
  return { accountId: account!.id, rawPayloadId: payload!.id };
}

async function seedBooked(
  accountId: string, rawPayloadId: string, ref: string, bookingDate: string, amountMinor: number, id?: string,
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`insert into public.transactions
    (id, account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
     status, amount_minor, currency, direction, raw_payload_id)
    values (coalesce(${id ?? null}::uuid, gen_random_uuid()), ${accountId}, ${ref}, ${bookingDate}, ${bookingDate}, ${bookingDate},
      'BOOK', ${amountMinor}, 'PLN', 'DBIT', ${rawPayloadId})
    returning id`;
  return row!.id;
}

async function seedHold(
  accountId: string, rawPayloadId: string, ref: string, purchaseDate: string, amountMinor: number, id?: string,
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`insert into public.transactions
    (id, account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
     status, amount_minor, currency, direction, raw_payload_id)
    values (coalesce(${id ?? null}::uuid, gen_random_uuid()), ${accountId}, ${ref}, null, ${purchaseDate}, ${purchaseDate},
      'HOLD', ${amountMinor}, 'PLN', 'DBIT', ${rawPayloadId})
    returning id`;
  return row!.id;
}

/** `count` rows of one shape with random ids (which sort strictly between
 * FIRST_ID and LAST_ID). */
async function seedMany(
  accountId: string, rawPayloadId: string, status: "BOOK" | "HOLD", count: number, date: string, amountMinor: number,
): Promise<string> {
  const prefix = `filler-${status}-${crypto.randomUUID()}-`;
  if (count <= 0) return prefix;
  await sql`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
     status, amount_minor, currency, direction, raw_payload_id)
    select ${accountId}, ${prefix} || n::text,
      case when ${status} = 'BOOK' then ${date}::date end, ${date}::date, ${date}::date,
      ${status}, ${amountMinor}, 'PLN', 'DBIT', ${rawPayloadId}
    from generate_series(1, ${count}::int) n`;
  return prefix;
}

/** The first and the last uuid in `id` order, so a candidate sits on the
 * first row of the first page or the last row of the last page. */
const FIRST_ID = "00000000-0000-4000-8000-000000000001";
const LAST_ID = "ffffffff-ffff-4fff-bfff-ffffffffffff";

function holdOutcome(body: Record<string, unknown>) {
  const outcomes = body.connectionOutcomes as Array<{ holds?: { paired: number; expired: number; failures: unknown[] } }>;
  expect(outcomes).toHaveLength(1);
  expect(outcomes[0]?.holds).toBeDefined();
  return outcomes[0]!.holds!;
}

function requireHoldRequest(uid: string, index = 0) {
  const request = holdRequests.filter(({ path }) => path === `/accounts/${uid}/transactions`)[index];
  expect(request).toBeDefined();
  expect(request!.query.get("transaction_status")).toBe("HOLD");
  expect(request!.query.get("date_from")).toBe(holdDay(30));
  expect(request!.query.get("continuation_key")).toBeNull();
  return request!;
}

describe("job 5 step 1.4 — HOLD fetch, storage, matching and expiry through the real Edge Function", () => {
  it("AC1/AC2: same access, raw HOLD page, one row updated without resetting pending or merchant memory", async () => {
    const uid = `invented-hold-${crypto.randomUUID()}`;
    const ref = `hold-${crypto.randomUUID()}`;
    const merchant = `Invented Hold Merchant ${crypto.randomUUID()}`;
    const categoryId = await categoriseSeedCategory("hold memory");
    await categoriseSeedPair(deriveMerchantKey(merchant), categoryId);
    const { connectionId } = await insertEdgeFixture([uid]);
    let amount = "12.34";
    holdStubHandler = () => ({ body: { transactions: [inventedHold(ref, holdDay(1), amount, merchant)] } });
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } } : { body: { transactions: [] } };

    const first = await categoriseCallConnection(connectionId);
    expect(first.response.status).toBe(200);
    expect(first.body).toMatchObject({ status: "completed", accessesClaimed: 1, pagesFetched: 1 });
    expect(stubRequests.map(({ path }) => path)).toEqual([`/accounts/${uid}/balances`, `/accounts/${uid}/transactions`]);
    const bookedRequest = stubRequests.find(({ path }) => path === `/accounts/${uid}/transactions`);
    expect(bookedRequest?.query.toString()).toBe(`date_from=${computeWindowDateFrom(null, new Date())}`);
    expect(bookedRequest?.authorization).toMatch(/^Bearer /);
    requireHoldRequest(uid);
    expect(holdRequests[0]?.query.toString()).toBe(`date_from=${holdDay(30)}&transaction_status=HOLD`);
    expect(holdRequests[0]?.authorization).toBe(bookedRequest?.authorization);
    expect(holdRequests).toHaveLength(1);
    expect(await accessCount(connectionId)).toBe(1);
    const firstRows = await holdRows(connectionId);
    const [firstRun] = await sql<{ without_merchant_count: number }[]>`select without_merchant_count from public.sync_runs order by started_at desc limit 1`;
    expect(firstRun?.without_merchant_count).toBe(0);
    expect(firstRows).toHaveLength(1);
    expect(firstRows[0]).toMatchObject({ entry_reference: ref, status: "HOLD", hold_state: "pending",
      booking_date: null, transaction_date: holdDay(1), transaction_date_resolved: holdDay(1),
      amount_minor: "1234", category_id: categoryId, category_source: "merchant" });
    const raw = await sql<{ endpoint: string; payload: unknown }[]>`select endpoint, payload from public.raw_payloads
      where connection_id = ${connectionId} and endpoint = ${`/accounts/${uid}/transactions/holds`}`;
    expect(raw).toHaveLength(1);
    expect(raw[0]?.payload).toEqual({ transactions: [inventedHold(ref, holdDay(1), "12.34", merchant)] });

    amount = "13.45";
    stubRequests = []; holdRequests = [];
    const second = await categoriseCallConnection(connectionId);
    expect(second.body).toMatchObject({ status: "completed", accessesClaimed: 1 });
    requireHoldRequest(uid);
    expect(await accessCount(connectionId)).toBe(2);
    const secondRows = await holdRows(connectionId);
    expect(secondRows).toHaveLength(1);
    expect(secondRows[0]).toMatchObject({ id: firstRows[0]!.id, status: "HOLD", hold_state: "pending",
      booking_date: null, amount_minor: "1345", category_id: categoryId, category_source: "merchant" });
  });

  it("AC3/AC4/AC5: pairs only mutually unique same-account purchases, leaving booked rows untouched", async () => {
    const a = `invented-pair-a-${crypto.randomUUID()}`;
    const b = `invented-pair-b-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([a, b]);
    const purchase = holdDay(1);
    const booking = holdDay(0);
    const unique = `a-unique-${crypto.randomUUID()}`;
    const duplicateHold1 = `a-double-h1-${crypto.randomUUID()}`;
    const duplicateHold2 = `a-double-h2-${crypto.randomUUID()}`;
    const twoBookedHold = `a-double-bh-${crypto.randomUUID()}`;
    const crossHold = `a-cross-${crypto.randomUUID()}`;
    const bookedUnique = `a-book-${crypto.randomUUID()}`;
    const bookedTwo1 = `a-book1-${crypto.randomUUID()}`;
    const bookedTwo2 = `a-book2-${crypto.randomUUID()}`;
    const bookedDoubleHold = `a-book3-${crypto.randomUUID()}`;
    const bookedCross = `b-book-${crypto.randomUUID()}`;
    stubHandler = ({ path }) => path.endsWith("/balances") ? { body: { balances: [] } }
      : path.includes(a) ? { body: { transactions: [
        inventedBooked(bookedUnique, booking, "11.11"),
        inventedBooked(bookedTwo1, booking, "22.22"),
        inventedBooked(bookedTwo2, booking, "22.22"),
        inventedBooked(bookedDoubleHold, booking, "33.33"),
      ] } } : { body: { transactions: [inventedBooked(bookedCross, booking, "44.44")] } };
    holdStubHandler = ({ path }) => path.includes(a) ? { body: { transactions: [
      inventedHold(unique, purchase, "11.11"),
      inventedHold(twoBookedHold, purchase, "22.22"),
      inventedHold(duplicateHold1, purchase, "33.33"),
      inventedHold(duplicateHold2, purchase, "33.33"),
      inventedHold(crossHold, purchase, "44.44"),
    ] } } : { body: { transactions: [] } };

    const response = await categoriseCallConnection(connectionId);
    expect(response.body).toMatchObject({ status: "completed", accessesClaimed: 1, pagesFetched: 2 });
    requireHoldRequest(a); requireHoldRequest(b);
    expect(await accessCount(connectionId)).toBe(1);
    const rows = await holdRows(connectionId);
    const byRef = new Map(rows.map((row) => [row.entry_reference, row]));
    expect(byRef.get(unique)).toMatchObject({ hold_state: "paired", paired_with: byRef.get(bookedUnique)?.id });
    expect(byRef.get(bookedUnique)).toMatchObject({ status: "BOOK", hold_state: null,
      transaction_date_resolved: booking, category_id: null, category_source: null, excluded_from_totals: false });
    for (const ref of [twoBookedHold, duplicateHold1, duplicateHold2, crossHold]) {
      expect(byRef.get(ref)).toMatchObject({ hold_state: "pending", paired_with: null });
    }
    expect(byRef.get(bookedCross)).toMatchObject({ status: "BOOK", hold_state: null });
    expect(response.body.connectionOutcomes).toEqual([expect.objectContaining({
      holds: expect.objectContaining({ paired: 1, expired: 0, failures: [] }),
    })]);

    // AC2 also applies after a pair: a later bank correction may update
    // fields, but must not erase the pair or change its target.
    holdStubHandler = ({ path }) => path.includes(a)
      ? { body: { transactions: [inventedHold(unique, purchase, "11.12")] } }
      : { body: { transactions: [] } };
    await categoriseCallConnection(connectionId);
    const pairedAgain = (await holdRows(connectionId)).find((row) => row.entry_reference === unique);
    expect(pairedAgain).toMatchObject({ hold_state: "paired", paired_with: byRef.get(bookedUnique)?.id,
      amount_minor: "1112" });
  });

  it("AC6/AC7 and fix #54: a failed HOLD fetch pairs but expires none; a completed empty fetch expires an older pending hold", async () => {
    const uid = `invented-expire-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    const pairRef = `hold-pair-${crypto.randomUUID()}`;
    const vanishRef = `hold-vanish-${crypto.randomUUID()}`;
    const oldRef = `hold-old-${crypto.randomUUID()}`;
    holdStubHandler = () => ({ body: { transactions: [
      inventedHold(pairRef, holdDay(1), "18.18"),
      inventedHold(vanishRef, holdDay(1), "19.19"),
      inventedHold(oldRef, holdDay(31), "20.20"),
    ] } });
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } } : { body: { transactions: [] } };
    await categoriseCallConnection(connectionId);
    expect((await holdRows(connectionId)).filter((row) => row.status === "HOLD")).toHaveLength(3);

    const bookedRef = `book-after-failure-${crypto.randomUUID()}`;
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } } : { body: { transactions: [inventedBooked(bookedRef, holdDay(0), "18.18")] } };
    holdStubHandler = () => ({ status: 500, body: { error: "invented optional endpoint failure" } });
    const failed = await categoriseCallConnection(connectionId);
    expect(failed.body).toMatchObject({ status: "completed" });
    expect(failed.body.connectionOutcomes).toEqual([expect.objectContaining({
      failures: [], holds: expect.objectContaining({ paired: 1, expired: 0,
        failures: [{ error_code: "http_500", endpoint: `/accounts/${uid}/transactions/holds` }] }),
    })]);
    const afterFailed = new Map((await holdRows(connectionId)).map((row) => [row.entry_reference, row]));
    expect(afterFailed.get(pairRef)).toMatchObject({ hold_state: "paired", paired_with: afterFailed.get(bookedRef)?.id });
    expect(afterFailed.get(vanishRef)?.hold_state).toBe("pending");
    expect(afterFailed.get(oldRef)?.hold_state).toBe("pending");
    const [state] = await sql<{ last_error: string | null; last_successful_sync_at: Date | null }[]>`
      select last_error, last_successful_sync_at from public.bank_connections where id = ${connectionId}`;
    expect(state?.last_error).toBeNull();
    expect(state?.last_successful_sync_at).not.toBeNull();
    const [run] = await sql<{ status: string }[]>`select status from public.sync_runs order by started_at desc limit 1`;
    expect(run?.status).toBe("completed");

    holdStubHandler = () => ({ body: { transactions: [] } });
    const completed = await categoriseCallConnection(connectionId);
    expect(completed.body).toMatchObject({ status: "completed" });
    const afterCompleted = new Map((await holdRows(connectionId)).map((row) => [row.entry_reference, row]));
    expect(afterCompleted.get(vanishRef)?.hold_state).toBe("expired");
    expect(afterCompleted.get(oldRef)?.hold_state).toBe("expired");

    holdStubHandler = () => ({ body: { transactions: [inventedHold(vanishRef, holdDay(1), "19.20")] } });
    await categoriseCallConnection(connectionId);
    const afterRedelivery = new Map((await holdRows(connectionId)).map((row) => [row.entry_reference, row]));
    expect(afterRedelivery.get(vanishRef)).toMatchObject({ hold_state: "expired", amount_minor: "1920" });
  });

  it("AC9/AC10: a booked row from the preceding run pairs in a closed month, byte-identical on the booked side", async () => {
    const uid = `invented-closed-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    const bookedRef = `book-closed-${crypto.randomUUID()}`;
    const holdRef = `hold-closed-${crypto.randomUUID()}`;
    // The last day of the preceding UTC month is always closeable, including
    // on the 1st–3rd when holdDay(2) can still be in the current month.
    const today = new Date();
    const bookingDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0, 12));
    const booking = bookingDate.toISOString().slice(0, 10);
    bookingDate.setUTCDate(bookingDate.getUTCDate() - 1);
    const holdDate = bookingDate.toISOString().slice(0, 10);
    const month = `${booking.slice(0, 7)}-01`;
    await sql`insert into public.closed_months (month, closed_by) values (${month}::date, ${crypto.randomUUID()})`;
    closedMonths.add(month);
    let sendBooked = true;
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } }
      : { body: { transactions: sendBooked ? [inventedBooked(bookedRef, booking, "27.27")] : [] } };
    holdStubHandler = () => ({ body: { transactions: [] } });
    const first = await categoriseCallConnection(connectionId);
    expect(first.body).toMatchObject({ status: "completed" });
    const before = (await holdRows(connectionId)).find((row) => row.entry_reference === bookedRef);
    expect(before).toBeDefined();
    expect(before?.hold_state).toBeNull();
    const [bookedBeforeAllColumns] = await sql`select t.* from public.transactions t
      where t.id = ${before!.id}`;

    sendBooked = false;
    holdStubHandler = () => ({ body: { transactions: [inventedHold(holdRef, holdDate, "27.27")] } });
    const second = await categoriseCallConnection(connectionId);
    expect(second.body).toMatchObject({ status: "completed" });
    const after = await holdRows(connectionId);
    const bookedAfter = after.find((row) => row.entry_reference === bookedRef);
    const holdAfter = after.find((row) => row.entry_reference === holdRef);
    expect(holdAfter).toMatchObject({ hold_state: "paired", paired_with: before?.id });
    expect(bookedAfter).toEqual(before);
    const [bookedAfterAllColumns] = await sql`select t.* from public.transactions t
      where t.id = ${before!.id}`;
    expect(bookedAfterAllColumns).toEqual(bookedBeforeAllColumns);
    const [closed] = await sql<{ month: string }[]>`select month::text from public.closed_months where month = ${month}::date`;
    expect(closed?.month).toBe(month);
  });

  it("decision 3: a HOLD entry colliding with a stored BOOK is dropped, counted, and does not demote it", async () => {
    const uid = `invented-collision-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    const ref = `same-ref-${crypto.randomUUID()}`;
    let sendBooked = true;
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } }
      : { body: { transactions: sendBooked ? [inventedBooked(ref, holdDay(0))] : [] } };
    holdStubHandler = () => ({ body: { transactions: [] } });
    await categoriseCallConnection(connectionId);
    const [bookedBefore] = await sql`select t.* from public.transactions t
      where t.account_id in (select id from public.accounts where connection_id = ${connectionId})
        and t.entry_reference = ${ref}`;
    sendBooked = false;
    holdStubHandler = () => ({ body: { transactions: [inventedHold(ref, holdDay(0))] } });
    const result = await categoriseCallConnection(connectionId);
    expect(result.body).toMatchObject({ status: "completed" });
    expect((await holdRows(connectionId))).toHaveLength(1);
    expect((await holdRows(connectionId))[0]).toMatchObject({ entry_reference: ref, status: "BOOK", hold_state: null });
    const [bookedAfter] = await sql`select t.* from public.transactions t
      where t.account_id in (select id from public.accounts where connection_id = ${connectionId})
        and t.entry_reference = ${ref}`;
    expect(bookedAfter).toEqual(bookedBefore);
    expect(result.body.connectionOutcomes).toEqual([expect.objectContaining({
      holds: expect.objectContaining({ dropped_booked_entries: 1, failures: [] }),
    })]);
  });

  it("a merchantless HOLD does not increment the booked-only without_merchant_count", async () => {
    const uid = `invented-no-merchant-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    const ref = `no-merchant-${crypto.randomUUID()}`;
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } } : { body: { transactions: [] } };
    holdStubHandler = () => ({ body: { transactions: [{
      ...inventedHold(ref, holdDay(1)), remittance_information: [],
    }] } });
    const result = await categoriseCallConnection(connectionId);
    expect(result.body).toMatchObject({ status: "completed" });
    expect((await holdRows(connectionId))[0]).toMatchObject({ status: "HOLD", hold_state: "pending" });
    const [run] = await sql<{ without_merchant_count: number }[]>`select without_merchant_count
      from public.sync_runs order by started_at desc limit 1`;
    expect(run?.without_merchant_count).toBe(0);
  });
});

describe("job 5 step 1.4 — hold-stage boundaries and rollback", () => {
  // Round 2: decision 6 (booking date as a stand-in) is withdrawn. AC3's own
  // words are "a booked row INSERTED within the last 3 days", so the boundary
  // is on `transactions.inserted_at` against the run's instant. The run's
  // instant is `sync_runs.started_at` (the run is created with it); the bank
  // stub pins `inserted_at` from it after the run exists and before the pool
  // is read. Both booked rows are dated today, so the booking date cannot be
  // what decides.
  it("AC3 insertion boundary: inserted_at exactly the run instant minus 3 days is eligible; 3 days plus 1 ms is not", async () => {
    const uid = `invented-boundary-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    const { accountId, rawPayloadId } = await seedAccountAndPayload(connectionId, uid);
    const eligibleBook = await seedBooked(accountId, rawPayloadId, `edge-book-${crypto.randomUUID()}`, holdDay(0), 8181);
    const olderBook = await seedBooked(accountId, rawPayloadId, `older-book-${crypto.randomUUID()}`, holdDay(0), 8282);
    // Far in the past until the stub pins them, so a missed pin fails the
    // eligible half instead of passing silently.
    await sql`update public.transactions set inserted_at = '2000-01-01T00:00:00Z' where id in (${eligibleBook}, ${olderBook})`;
    const eligibleHold = `eligible-hold-${crypto.randomUUID()}`;
    const olderHold = `older-hold-${crypto.randomUUID()}`;
    let pinnedRun: { id: string; started_at: string } | undefined;
    stubHandler = async ({ path }) => {
      if (path.endsWith("/balances")) return { body: { balances: [] } };
      if (!pinnedRun) {
        const [run] = await sql<{ id: string; started_at: string }[]>`select id, started_at::text
          from public.sync_runs where status = 'running' order by started_at desc limit 1`;
        pinnedRun = run;
        await sql`update public.transactions set inserted_at = ${run!.started_at}::timestamptz - interval '3 days'
          where id = ${eligibleBook}`;
        await sql`update public.transactions set inserted_at = ${run!.started_at}::timestamptz - interval '3 days 1 millisecond'
          where id = ${olderBook}`;
      }
      return { body: { transactions: [] } };
    };
    holdStubHandler = () => ({ body: { transactions: [
      inventedHold(eligibleHold, holdDay(1), "81.81"),
      inventedHold(olderHold, holdDay(1), "82.82"),
    ] } });
    const result = await categoriseCallConnection(connectionId);
    expect(result.body).toMatchObject({ status: "completed" });
    expect(pinnedRun).toBeDefined();
    const [newest] = await sql<{ id: string }[]>`select id from public.sync_runs order by started_at desc limit 1`;
    expect(newest?.id).toBe(pinnedRun!.id);
    const [pins] = await sql<{ eligible_exact: boolean; older_exact: boolean }[]>`select
      (select inserted_at from public.transactions where id = ${eligibleBook})
        = ${pinnedRun!.started_at}::timestamptz - interval '3 days' as eligible_exact,
      (select inserted_at from public.transactions where id = ${olderBook})
        = ${pinnedRun!.started_at}::timestamptz - interval '3 days 1 millisecond' as older_exact`;
    expect(pins).toEqual({ eligible_exact: true, older_exact: true });
    expect(result.body.connectionOutcomes).toEqual([expect.objectContaining({
      holds: expect.objectContaining({ paired: 1, failures: [] }),
    })]);
    const byRef = new Map((await holdRows(connectionId)).map((row) => [row.entry_reference, row]));
    expect(byRef.get(eligibleHold)).toMatchObject({ hold_state: "paired", paired_with: eligibleBook });
    expect(byRef.get(olderHold)).toMatchObject({ hold_state: "pending", paired_with: null });
  });

  it("adversarial, sub-millisecond: inserted_at 3 days plus 1 microsecond before the run instant is not within the last 3 days", async () => {
    const uid = `invented-boundary-us-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    const { accountId, rawPayloadId } = await seedAccountAndPayload(connectionId, uid);
    const justOut = await seedBooked(accountId, rawPayloadId, `just-out-${crypto.randomUUID()}`, holdDay(0), 8585);
    const justIn = await seedBooked(accountId, rawPayloadId, `just-in-${crypto.randomUUID()}`, holdDay(0), 8686);
    await sql`update public.transactions set inserted_at = '2000-01-01T00:00:00Z' where id in (${justOut}, ${justIn})`;
    const outHold = `out-hold-${crypto.randomUUID()}`;
    const inHold = `in-hold-${crypto.randomUUID()}`;
    let pinned = false;
    stubHandler = async ({ path }) => {
      if (path.endsWith("/balances")) return { body: { balances: [] } };
      if (!pinned) {
        const [run] = await sql<{ started_at: string }[]>`select started_at::text
          from public.sync_runs where status = 'running' order by started_at desc limit 1`;
        await sql`update public.transactions set inserted_at = ${run!.started_at}::timestamptz - interval '3 days 1 microsecond'
          where id = ${justOut}`;
        await sql`update public.transactions set inserted_at = ${run!.started_at}::timestamptz - interval '3 days' + interval '1 microsecond'
          where id = ${justIn}`;
        pinned = true;
      }
      return { body: { transactions: [] } };
    };
    holdStubHandler = () => ({ body: { transactions: [
      inventedHold(outHold, holdDay(1), "85.85"),
      inventedHold(inHold, holdDay(1), "86.86"),
    ] } });
    await categoriseCallConnection(connectionId);
    expect(pinned).toBe(true);
    const byRef = new Map((await holdRows(connectionId)).map((row) => [row.entry_reference, row]));
    expect(byRef.get(inHold)).toMatchObject({ hold_state: "paired", paired_with: justIn });
    expect(byRef.get(outHold)).toMatchObject({ hold_state: "pending", paired_with: null });
  });

  it("AC3 literal insertion time: a row inserted now but booked four days ago still pairs within a 0–3 day purchase window", async () => {
    const uid = `invented-inserted-now-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    const bookedRef = `book-inserted-now-${crypto.randomUUID()}`;
    const holdRef = `hold-before-book-${crypto.randomUUID()}`;
    stubHandler = ({ path }) => path.endsWith("/balances") ? { body: { balances: [] } }
      : { body: { transactions: [inventedBooked(bookedRef, holdDay(4), "83.83")] } };
    holdStubHandler = () => ({ body: { transactions: [inventedHold(holdRef, holdDay(5), "83.83")] } });
    await categoriseCallConnection(connectionId);
    const byRef = new Map((await holdRows(connectionId)).map((row) => [row.entry_reference, row]));
    expect(byRef.get(holdRef)).toMatchObject({ hold_state: "paired", paired_with: byRef.get(bookedRef)?.id });
  });

  it("rollback switch: a disabled hold stage makes no HOLD fetch, pool read, pair or expiry call", async () => {
    const connection = baseConnections()[0]!;
    connection.institutionName = "Lazur";
    const seen: string[] = [];
    const ports = memoryPorts([connection], async ({ transactionStatus }) => {
      seen.push(transactionStatus ?? "BOOK");
      return { ok: true, body: { transactions: [] }, httpStatus: 200 };
    });
    ports.holdsEnabled = false;
    ports.readHoldPools = async () => { throw new Error("disabled stage read pools"); };
    ports.readPendingHolds = async () => { throw new Error("disabled stage read pending"); };
    ports.pairHold = async () => { throw new Error("disabled stage paired"); };
    ports.expireHolds = async () => { throw new Error("disabled stage expired"); };
    const result = await runSync(ports);
    expect(seen).toEqual(["BOOK"]);
    expect(result.status).toBe("completed");
    expect(result.connectionOutcomes[0]).not.toHaveProperty("holds");
  });

  it("AC7: a thrown HOLD store failure still pairs stored candidates, but expires nothing and does not fail booked success", async () => {
    const connection = baseConnections()[0]!;
    connection.institutionName = "Lazur";
    const events: string[] = [];
    const ports = memoryPorts([connection], async () => ({ ok: true, body: { transactions: [] }, httpStatus: 200 }));
    const originalStore = ports.storeRawPayload;
    ports.storeRawPayload = async (params) => {
      if (params.endpoint.endsWith("/holds")) throw new Error("invented store failure");
      return originalStore(params);
    };
    ports.readHoldPools = async () => ({ holds: [{ id: "hold", accountId: "account-one", direction: "DBIT",
      currency: "PLN", amountMinor: 101, merchantKey: null, transactionDateResolved: "2030-05-31" }],
    booked: [{ id: "book", accountId: "account-one", direction: "DBIT", currency: "PLN",
      amountMinor: 101, merchantKey: null, bookingDate: "2030-06-01", counterpartyNumber: null, eligibleForPairing: true }] });
    ports.pairHold = async () => { events.push("pair"); };
    ports.readPendingHolds = async () => { events.push("read pending"); return []; };
    const result = await runSync(ports);
    expect(events).toEqual(["read pending", "pair"]);
    expect(result.status).toBe("completed");
    expect(result.successfulConnectionIds).toEqual(["connection-one"]);
    expect(result.connectionOutcomes[0]?.holds).toMatchObject({ paired: 1, expired: 0,
      failures: [{ error_code: "unexpected_error", endpoint: "unknown" }] });
    expect(ports.failures).toEqual([]);
  });
});

describe("job 5 step 1.4 — adversarial hold pages", () => {
  it.each([undefined, ""])("a HOLD with missing or empty entry_reference (%j) is isolated, raw-stored and expires nothing", async (reference) => {
    const uid = `invented-missing-ref-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    const priorRef = `prior-${crypto.randomUUID()}`;
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } } : { body: { transactions: [] } };
    holdStubHandler = () => ({ body: { transactions: [inventedHold(priorRef, holdDay(1))] } });
    await categoriseCallConnection(connectionId);
    const malformed = { ...inventedHold(`ignored-${crypto.randomUUID()}`, holdDay(1)), entry_reference: reference };
    holdStubHandler = () => ({ body: { transactions: [malformed] } });
    const result = await categoriseCallConnection(connectionId);
    expect(result.body).toMatchObject({ status: "completed" });
    expect(result.body.connectionOutcomes).toEqual([expect.objectContaining({
      failures: [], holds: expect.objectContaining({ expired: 0, failures: [expect.objectContaining({ error_code: "unexpected_error" })] }),
    })]);
    expect((await holdRows(connectionId)).find((row) => row.entry_reference === priorRef)?.hold_state).toBe("pending");
    const [raw] = await sql<{ payload: unknown }[]>`select payload from public.raw_payloads
      where connection_id = ${connectionId} and endpoint = ${`/accounts/${uid}/transactions/holds`}
      order by fetched_at desc limit 1`;
    expect(raw?.payload).toEqual({ transactions: [malformed] });
  });

  it("the same HOLD on two pages is stored once and the completed chain keeps it pending", async () => {
    const uid = `invented-paged-hold-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    const ref = `two-pages-${crypto.randomUUID()}`;
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } } : { body: { transactions: [] } };
    holdStubHandler = ({ query }) => query.get("continuation_key") === null
      ? { body: { transactions: [inventedHold(ref, holdDay(1), "51.51")], continuation_key: "invented-next" } }
      : { body: { transactions: [inventedHold(ref, holdDay(1), "51.52")] } };
    const result = await categoriseCallConnection(connectionId);
    expect(result.body).toMatchObject({ status: "completed", accessesClaimed: 1 });
    expect(holdRequests).toHaveLength(2);
    expect(holdRequests[1]?.query.get("continuation_key")).toBe("invented-next");
    expect(holdRequests.every(({ query }) => query.get("transaction_status") === "HOLD" && query.get("date_from") === holdDay(30))).toBe(true);
    expect((await holdRows(connectionId))).toEqual([expect.objectContaining({ entry_reference: ref, hold_state: "pending", amount_minor: "5152" })]);
    expect(result.body.connectionOutcomes).toEqual([expect.objectContaining({
      holds: expect.objectContaining({ pages_fetched: 2, failures: [] }),
    })]);
  });

  it("a 429 on account two stops further bank calls, but account one's expiry and both accounts' stored-hold pairing still run", async () => {
    const first = baseConnections()[0]!;
    first.institutionName = "Lazur";
    first.accounts.push({ id: "account-two", ebAccountUid: "uid-two", product: null,
      resumeContinuationKey: null, resumeDateFrom: null });
    first.accounts.push({ id: "account-three", ebAccountUid: "uid-three", product: null,
      resumeContinuationKey: null, resumeDateFrom: null });
    const events: string[] = [];
    const ports = memoryPorts([first], async ({ accountUid, transactionStatus }) => {
      events.push(`${transactionStatus ?? "BOOK"}:${accountUid}`);
      if (transactionStatus === "HOLD" && accountUid === "uid-two") {
        return { ok: false, errorCode: "http_429", body: { error: "invented-limit" }, httpStatus: 429 };
      }
      return { ok: true, body: { transactions: [] }, httpStatus: 200 };
    });
    ports.readHoldPools = async ({ accountId }) => ({
      holds: [{ id: `hold-${accountId}`, accountId, direction: "DBIT", currency: "PLN",
        amountMinor: 100, merchantKey: null, transactionDateResolved: "2030-05-31" }],
      booked: [{ id: `book-${accountId}`, accountId, direction: "DBIT", currency: "PLN",
        amountMinor: 100, merchantKey: null, bookingDate: "2030-06-01", counterpartyNumber: null, eligibleForPairing: true }],
    });
    ports.pairHold = async ({ holdId }) => { events.push(`pair:${holdId}`); };
    ports.readPendingHolds = async ({ accountId }) => {
      events.push(`pending:${accountId}`);
      return [{ id: `missing-${accountId}`, entryReference: `missing-${accountId}`,
        transactionDateResolved: "2030-05-31" }];
    };
    ports.expireHolds = async ({ holdIds }) => { events.push(`expire:${holdIds.join(",")}`); };
    const result = await runSync(ports);
    expect(events).toEqual([
      "BOOK:uid-one", "BOOK:uid-two", "BOOK:uid-three",
      "pending:account-one", "HOLD:uid-one", "pending:account-two", "HOLD:uid-two",
      "pair:hold-account-one", "expire:missing-account-one",
      "pair:hold-account-two", "pair:hold-account-three",
    ]);
    expect(result).toMatchObject({ status: "failed", accessesClaimed: 1, pagesFetched: 3, successfulConnectionIds: [] });
    expect(result.connectionOutcomes[0]?.holds).toMatchObject({ paired: 3, expired: 1 });
    expect(ports.failures).toEqual([{ connectionId: "connection-one", errorCode: "http_429",
      endpoint: "/accounts/uid-two/transactions/holds" }]);
  });
});

describe("job 5 step 1.4 — bounded pool adversary", () => {
  it("AC5: more than 1000 booked rows cannot hide a second candidate behind PostgREST's result cap", async () => {
    const uid = `invented-large-pool-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    const holdRef = `hold-large-${crypto.randomUUID()}`;
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } } : { body: { transactions: [] } };
    holdStubHandler = () => ({ body: { transactions: [inventedHold(holdRef, holdDay(1), "77.77")] } });
    await categoriseCallConnection(connectionId);
    const [source] = await sql<{ account_id: string; raw_payload_id: string }[]>`
      select t.account_id, t.raw_payload_id from public.transactions t
      where t.entry_reference = ${holdRef}`;
    expect(source).toBeDefined();
    const targetRef = `candidate-early-${crypto.randomUUID()}`;
    const rivalRef = `candidate-late-${crypto.randomUUID()}`;
    // Extreme UUIDs put the candidates at opposite ends of an index scan;
    // insertion order puts them at opposite ends of a heap scan too. A
    // capped, unordered 1000-row read of the 1001-row pool can miss one.
    const targetId = "00000000-0000-4000-8000-000000000001";
    const rivalId = "ffffffff-ffff-4fff-bfff-ffffffffffff";
    await sql`insert into public.transactions
      (id, account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
       status, amount_minor, currency, direction, raw_payload_id)
      values (${targetId}, ${source!.account_id}, ${targetRef}, ${holdDay(0)}, ${holdDay(0)}, ${holdDay(0)},
        'BOOK', 7777, 'PLN', 'DBIT', ${source!.raw_payload_id})`;
    await sql`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
       status, amount_minor, currency, direction, raw_payload_id)
      select ${source!.account_id}, ${`filler-${crypto.randomUUID()}-`} || n::text,
        ${holdDay(0)}::date, ${holdDay(0)}::date, ${holdDay(0)}::date,
        'BOOK', 9999, 'PLN', 'DBIT', ${source!.raw_payload_id}
      from generate_series(1, 999) n`;
    await sql`insert into public.transactions
      (id, account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
       status, amount_minor, currency, direction, raw_payload_id)
      values (${rivalId}, ${source!.account_id}, ${rivalRef}, ${holdDay(0)}, ${holdDay(0)}, ${holdDay(0)},
        'BOOK', 7777, 'PLN', 'DBIT', ${source!.raw_payload_id})`;
    const [count] = await sql<{ n: number }[]>`select count(*)::int as n from public.transactions
      where account_id = ${source!.account_id} and status = 'BOOK'`;
    expect(count?.n).toBe(1001);
    await categoriseCallConnection(connectionId);
    const hold = (await holdRows(connectionId)).find((row) => row.entry_reference === holdRef);
    expect(hold).toMatchObject({ hold_state: "pending", paired_with: null });
  });
});

describe("job 5 step 1.4 — failure isolation comparison and bank scope", () => {
  it("AC7: an otherwise identical booked run has the same success, status and booked outcome after a HOLD 500", async () => {
    async function run(holdFails: boolean) {
      const connection = baseConnections()[0]!;
      connection.institutionName = "Lazur";
      const ports = memoryPorts([connection], async ({ transactionStatus }) => transactionStatus === "HOLD" && holdFails
        ? { ok: false, errorCode: "http_500", body: { error: "invented" }, httpStatus: 500 }
        : { ok: true, body: { transactions: [] }, httpStatus: 200 });
      ports.readPendingHolds = async () => [{ id: "invented-pending", entryReference: "invented-pending",
        transactionDateResolved: "2030-05-31" }];
      return { result: await runSync(ports), ports };
    }
    const healthy = await run(false);
    const failed = await run(true);
    expect(failed.result.status).toBe(healthy.result.status);
    expect(failed.result.successfulConnectionIds).toEqual(healthy.result.successfulConnectionIds);
    expect(failed.result.pagesFetched).toBe(healthy.result.pagesFetched);
    expect(failed.result.accessesClaimed).toBe(healthy.result.accessesClaimed);
    expect(failed.result.connectionOutcomes[0]).toMatchObject({
      connection_id: healthy.result.connectionOutcomes[0]?.connection_id,
      pages_fetched: healthy.result.connectionOutcomes[0]?.pages_fetched,
      failures: healthy.result.connectionOutcomes[0]?.failures,
      windows: healthy.result.connectionOutcomes[0]?.windows,
      holds: { expired: 0, failures: [{ error_code: "http_500", endpoint: "/accounts/uid-one/transactions/holds" }] },
    });
    expect(failed.ports.failures).toEqual([]);
  });

  it("Orbita makes no HOLD request and retains the pre-hold outcome shape", async () => {
    const connection = baseConnections()[0]!;
    connection.institutionName = "Orbita";
    const statuses: Array<"HOLD" | null> = [];
    const ports = memoryPorts([connection], async ({ transactionStatus }) => {
      statuses.push(transactionStatus);
      return { ok: true, body: { transactions: [] }, httpStatus: 200 };
    });
    ports.readHoldPools = async () => { throw new Error("Orbita read HOLD pools"); };
    ports.readPendingHolds = async () => { throw new Error("Orbita read pending holds"); };
    const result = await runSync(ports);
    expect(statuses).toEqual([null]);
    expect(result.connectionOutcomes).toEqual([expectedOutcome("connection-one", 1, ["uid-one"])]);
  });

  it("a real Orbita connection makes no HOLD HTTP request and has no holds outcome", async () => {
    const uid = `invented-orbita-${crypto.randomUUID()}`;
    const [connection] = await sql<{ id: string }[]>`insert into public.bank_connections
      (institution_name, eb_session_id, consent_valid_until, status)
      values ('Orbita', ${`invented-orbita-session-${crypto.randomUUID()}`},
        '2035-01-01T00:00:00Z', 'active') returning id`;
    expect(connection).toBeDefined();
    committedConnectionIds.add(connection!.id);
    await sql`insert into public.accounts (connection_id, eb_account_uid, name, currency)
      values (${connection!.id}, ${uid}, 'Invented Orbita', 'PLN')`;
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } } : { body: { transactions: [] } };
    const run = await categoriseCallConnection(connection!.id);
    expect(run.body).toMatchObject({ status: "completed", accessesClaimed: 1 });
    expect(stubRequests.map(({ path }) => path)).toEqual([
      `/accounts/${uid}/balances`, `/accounts/${uid}/transactions`,
    ]);
    expect(holdRequests).toEqual([]);
    expect(run.body.connectionOutcomes).toEqual([{
      connection_id: connection!.id, pages_fetched: 1, failures: [],
      windows: windowsSentToStub([uid]),
    }]);
  });
});

// ---------------------------------------------------------------------------
// Round 2 (job 5 step 1.4): `transactions.inserted_at` and paged pool reads.
// ---------------------------------------------------------------------------

async function insertedAt(ids: string[]): Promise<Map<string, string>> {
  // As text: microsecond precision, no JavaScript Date rounding.
  const rows = await sql<{ id: string; inserted_at: string }[]>`select id, inserted_at::text
    from public.transactions where id = any(${ids}::uuid[])`;
  return new Map(rows.map((row) => [row.id, row.inserted_at]));
}

describe("job 5 step 1.4 round 2 — the sync never writes inserted_at (job 2 §6.1)", () => {
  it("a booked row and a hold keep inserted_at through re-delivery with changed bank fields, pairing and expiry", async () => {
    const uid = `invented-inserted-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    const pairedBook = `ins-book-paired-${crypto.randomUUID()}`;
    const plainBook = `ins-book-plain-${crypto.randomUUID()}`;
    const pairedHold = `ins-hold-paired-${crypto.randomUUID()}`;
    const vanishingHold = `ins-hold-vanish-${crypto.randomUUID()}`;
    let merchant = "Invented booked shop";
    let holdAmount = "62.62";
    let sendHolds = true;
    stubHandler = ({ path }) => path.endsWith("/balances") ? { body: { balances: [] } }
      : { body: { transactions: [
        inventedBooked(pairedBook, holdDay(1), "61.61", merchant),
        inventedBooked(plainBook, holdDay(1), "63.63", merchant),
      ] } };
    holdStubHandler = () => ({ body: { transactions: sendHolds ? [
      inventedHold(pairedHold, holdDay(2), "61.61"),
      inventedHold(vanishingHold, holdDay(2), holdAmount),
    ] : [] } });

    // Run 1: everything is inserted; one hold pairs.
    const first = await categoriseCallConnection(connectionId);
    expect(first.body).toMatchObject({ status: "completed" });
    const rows1 = new Map((await holdRows(connectionId)).map((row) => [row.entry_reference, row]));
    expect(rows1.size).toBe(4);
    const ids = [pairedBook, plainBook, pairedHold, vanishingHold].map((ref) => rows1.get(ref)!.id);
    expect(rows1.get(pairedHold)).toMatchObject({ hold_state: "paired", paired_with: rows1.get(pairedBook)!.id });
    const before = await insertedAt(ids);
    expect([...before.values()].every((value) => typeof value === "string" && value.length > 0)).toBe(true);
    const [run1] = await sql<{ started_at: string }[]>`select started_at::text from public.sync_runs
      order by started_at desc limit 1`;

    // Run 2: the same four entries re-delivered (an overlapping window), with
    // changed bank fields so the upsert's conflict update certainly fires.
    merchant = "Invented booked shop renamed";
    holdAmount = "62.63";
    const second = await categoriseCallConnection(connectionId);
    expect(second.body).toMatchObject({ status: "completed" });
    const rows2 = new Map((await holdRows(connectionId)).map((row) => [row.entry_reference, row]));
    expect(rows2.size).toBe(4);
    expect(rows2.get(plainBook)!.id).toBe(rows1.get(plainBook)!.id);
    expect(rows2.get(plainBook)!.description_raw).not.toBe(rows1.get(plainBook)!.description_raw);
    expect(rows2.get(vanishingHold)).toMatchObject({ id: rows1.get(vanishingHold)!.id, amount_minor: "6263", hold_state: "pending" });
    expect(await insertedAt(ids)).toEqual(before);
    // A rewrite would have stamped run 2's own instant, which is later.
    const [run2] = await sql<{ started_at: string; later: boolean }[]>`select started_at::text,
      started_at > ${run1!.started_at}::timestamptz as later from public.sync_runs order by started_at desc limit 1`;
    expect(run2?.later).toBe(true);

    // Run 3: the holds are gone from a completed fetch; the pending one expires.
    sendHolds = false;
    const third = await categoriseCallConnection(connectionId);
    expect(third.body).toMatchObject({ status: "completed" });
    const rows3 = new Map((await holdRows(connectionId)).map((row) => [row.entry_reference, row]));
    expect(rows3.get(vanishingHold)?.hold_state).toBe("expired");
    expect(rows3.get(pairedHold)?.hold_state).toBe("paired");
    expect(await insertedAt(ids)).toEqual(before);
  });
});

describe("job 5 step 1.4 round 2 — AC5 and AC6 see the whole pool: every paged read, at and past each page boundary", () => {
  // 500 and 1000 put the decisive row as the LAST row of a full page; 501
  // and 1001 put it alone on a page of its own; 1500 is three full pages.
  const SIZES = [500, 501, 1000, 1001, 1500];

  async function largeFixture() {
    const uid = `invented-paged-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    const { accountId, rawPayloadId } = await seedAccountAndPayload(connectionId, uid);
    stubHandler = ({ path }) => path.endsWith("/balances")
      ? { body: { balances: [] } } : { body: { transactions: [] } };
    holdStubHandler = () => ({ body: { transactions: [] } });
    return { uid, connectionId, accountId, rawPayloadId };
  }

  it.each(SIZES)("booked pool of exactly %i rows: the rival on the last row still makes AC5 pair neither; without it, the hold pairs", async (size) => {
    for (const rivalMatches of [true, false]) {
      const { connectionId, accountId, rawPayloadId } = await largeFixture();
      const holdRef = `paged-hold-${crypto.randomUUID()}`;
      const holdId = await seedHold(accountId, rawPayloadId, holdRef, holdDay(1), 7777);
      holdStubHandler = () => ({ body: { transactions: [inventedHold(holdRef, holdDay(1), "77.77")] } });
      const target = await seedBooked(accountId, rawPayloadId, `t-${crypto.randomUUID()}`, holdDay(0), 7777, FIRST_ID);
      await seedMany(accountId, rawPayloadId, "BOOK", size - 2, holdDay(0), 9999);
      await seedBooked(accountId, rawPayloadId, `r-${crypto.randomUUID()}`, holdDay(0), rivalMatches ? 7777 : 9998, LAST_ID);
      const [count] = await sql<{ n: number }[]>`select count(*)::int as n from public.transactions
        where account_id = ${accountId} and status = 'BOOK'`;
      expect(count?.n).toBe(size);
      const result = await categoriseCallConnection(connectionId);
      expect(holdOutcome(result.body).failures).toEqual([]);
      const [hold] = await sql<{ hold_state: string; paired_with: string | null }[]>`select hold_state, paired_with
        from public.transactions where id = ${holdId}`;
      if (rivalMatches) {
        expect(hold, `size ${size}, rival present`).toEqual({ hold_state: "pending", paired_with: null });
      } else {
        expect(hold, `size ${size}, control`).toEqual({ hold_state: "paired", paired_with: target });
      }
      // The two fixtures share LAST_ID and FIRST_ID; clear the first now.
      await sql`delete from public.transactions where account_id = ${accountId}`;
    }
  }, 60_000);

  it.each(SIZES)("candidate-hold pool of exactly %i pending holds: a rival hold on the last row still makes AC5 pair neither; without it, the booked row pairs", async (size) => {
    for (const rivalMatches of [true, false]) {
      const { connectionId, accountId, rawPayloadId } = await largeFixture();
      const target = await seedHold(accountId, rawPayloadId, `th-${crypto.randomUUID()}`, holdDay(1), 6666, FIRST_ID);
      await seedMany(accountId, rawPayloadId, "HOLD", size - 2, holdDay(1), 9999);
      const rival = await seedHold(accountId, rawPayloadId, `rh-${crypto.randomUUID()}`, holdDay(1), rivalMatches ? 6666 : 9998, LAST_ID);
      const booked = await seedBooked(accountId, rawPayloadId, `b-${crypto.randomUUID()}`, holdDay(0), 6666);
      const [count] = await sql<{ n: number }[]>`select count(*)::int as n from public.transactions
        where account_id = ${accountId} and status = 'HOLD' and hold_state = 'pending'`;
      expect(count?.n).toBe(size);
      // A failed hold fetch expires nothing (AC7) but still pairs against the
      // stored holds, so the pool keeps exactly `size` candidates.
      holdStubHandler = () => ({ status: 500, body: { error: "invented" } });
      const result = await categoriseCallConnection(connectionId);
      const holds = holdOutcome(result.body);
      expect(holds.failures).toEqual([expect.objectContaining({ error_code: "http_500" })]);
      const states = await sql<{ id: string; hold_state: string; paired_with: string | null }[]>`select id, hold_state, paired_with
        from public.transactions where id in (${target}, ${rival})`;
      const byId = new Map(states.map((row) => [row.id, row]));
      if (rivalMatches) {
        expect(holds.paired, `size ${size}, rival present`).toBe(0);
        expect(byId.get(target)).toMatchObject({ hold_state: "pending", paired_with: null });
        expect(byId.get(rival)).toMatchObject({ hold_state: "pending", paired_with: null });
      } else {
        expect(holds.paired, `size ${size}, control`).toBe(1);
        expect(byId.get(target)).toMatchObject({ hold_state: "paired", paired_with: booked });
      }
      await sql`delete from public.transactions where account_id = ${accountId}`;
    }
  }, 60_000);

  it.each(SIZES)("pending pool of exactly %i holds: AC6 expires every absent one, including the last row, and keeps the fetched one", async (size) => {
    const { connectionId, accountId, rawPayloadId } = await largeFixture();
    const keptRef = `kept-${crypto.randomUUID()}`;
    const kept = await seedHold(accountId, rawPayloadId, keptRef, holdDay(2), 4444, FIRST_ID);
    await seedMany(accountId, rawPayloadId, "HOLD", size - 2, holdDay(2), 9999);
    const last = await seedHold(accountId, rawPayloadId, `last-${crypto.randomUUID()}`, holdDay(2), 4545, LAST_ID);
    holdStubHandler = () => ({ body: { transactions: [inventedHold(keptRef, holdDay(2), "44.44")] } });
    const result = await categoriseCallConnection(connectionId);
    const holds = holdOutcome(result.body);
    expect(holds.failures).toEqual([]);
    expect(holds.expired).toBe(size - 1);
    const [counts] = await sql<{ pending: number; expired: number }[]>`select
      count(*) filter (where hold_state = 'pending')::int as pending,
      count(*) filter (where hold_state = 'expired')::int as expired
      from public.transactions where account_id = ${accountId} and status = 'HOLD'`;
    expect(counts).toEqual({ pending: 1, expired: size - 1 });
    const states = await sql<{ id: string; hold_state: string }[]>`select id, hold_state
      from public.transactions where id in (${kept}, ${last})`;
    expect(new Map(states.map((row) => [row.id, row.hold_state]))).toEqual(new Map([[kept, "pending"], [last, "expired"]]));
  }, 60_000);

  it.each(SIZES)("paired-hold pool of exactly %i: a booked row already paired by the last paired hold stays out of the uniqueness count, so a new hold pairs its one real candidate", async (size) => {
    const { connectionId, accountId, rawPayloadId } = await largeFixture();
    // `size` booked rows, each paired by its own paired hold. The one taken
    // by the last paired hold in id order matches the new hold's key.
    const taken = await seedBooked(accountId, rawPayloadId, `taken-${crypto.randomUUID()}`, holdDay(0), 5555);
    const bookedPrefix = await seedMany(accountId, rawPayloadId, "BOOK", size - 1, holdDay(0), 9999);
    const holdPrefix = await seedMany(accountId, rawPayloadId, "HOLD", size - 1, holdDay(1), 9999);
    const lastPaired = await seedHold(accountId, rawPayloadId, `last-paired-${crypto.randomUUID()}`, holdDay(1), 5555, LAST_ID);
    // As `postgres`, which the hold-state trigger exempts by design.
    await sql`update public.transactions h set hold_state = 'paired', paired_with = b.id
      from public.transactions b
      where h.account_id = ${accountId} and b.account_id = ${accountId}
        and h.entry_reference like ${`${holdPrefix}%`} and b.entry_reference like ${`${bookedPrefix}%`}
        and substr(h.entry_reference, ${holdPrefix.length + 1}) = substr(b.entry_reference, ${bookedPrefix.length + 1})`;
    await sql`update public.transactions set hold_state = 'paired', paired_with = ${taken} where id = ${lastPaired}`;
    const [count] = await sql<{ n: number }[]>`select count(*)::int as n from public.transactions
      where account_id = ${accountId} and status = 'HOLD' and hold_state = 'paired' and paired_with is not null`;
    expect(count?.n).toBe(size);
    const real = await seedBooked(accountId, rawPayloadId, `real-${crypto.randomUUID()}`, holdDay(0), 5555);
    const newRef = `new-hold-${crypto.randomUUID()}`;
    holdStubHandler = () => ({ body: { transactions: [inventedHold(newRef, holdDay(1), "55.55")] } });
    const result = await categoriseCallConnection(connectionId);
    const holds = holdOutcome(result.body);
    expect(holds.failures).toEqual([]);
    expect(holds.paired).toBe(1);
    const [fresh] = await sql<{ hold_state: string; paired_with: string | null }[]>`select hold_state, paired_with
      from public.transactions where account_id = ${accountId} and entry_reference = ${newRef}`;
    expect(fresh).toEqual({ hold_state: "paired", paired_with: real });
    const [still] = await sql<{ paired_with: string }[]>`select paired_with from public.transactions where id = ${lastPaired}`;
    expect(still?.paired_with).toBe(taken);
  }, 60_000);
});


// Split #90: the real running Edge Function, not a simulated update. Four deliveries use the
// invented bank stub and the four available local-test accesses, never a real bank.
describe("split-s1 AC27/AC28 — split through the real Edge sync", () => {
  it("same amount and positive remainder preserve parts/category; exact zero drops once with app source", async () => {
    const { connectionId } = await insertEdgeFixture([`split-edge-${crypto.randomUUID()}`]);
    const remainder = await categoriseSeedCategory("split remainder"), extra = await categoriseSeedCategory("split extra"), remembered = await categoriseSeedCategory("split memory");
    await categoriseSeedPair("INVENTED SPLIT EDGE SHOP", remembered);
    let amount = "12.34", userId = "", transactionId = "";
    stubHandler = ({ path }) => path.endsWith("/balances") ? { body: { balances: [] } } : { body: { transactions: [{ ...categoriseCard("invented-split-edge", "Invented split edge shop"), transaction_amount: { amount, currency: "PLN" } }] } };
    try {
      expect((await categoriseCallConnection(connectionId)).response.status).toBe(200);
      transactionId = (await sql`select t.id from public.transactions t join public.accounts a on a.id = t.account_id where a.connection_id = ${connectionId}`)[0]!.id as string;
      await sql.begin(async tx => {
        userId = await createUser(tx, "split-edge-member"); await provision(tx, userId);
        await become(tx, "authenticated", userId);
        await saveSplitAsMember(tx, transactionId, remainder, [{ categoryId: extra, amountMinor: 600 }]);
      });
      const saved = await sql`select * from public.transaction_split_parts where transaction_id = ${transactionId}`;
      const logCount = (await sql`select count(*)::int as n from public.activity_log where entity_id = ${transactionId}`)[0]!.n;
      expect((await categoriseCallConnection(connectionId)).response.status).toBe(200);
      expect(await sql`select * from public.transaction_split_parts where transaction_id = ${transactionId}`).toEqual(saved);
      expect((await sql`select count(*)::int as n from public.activity_log where entity_id = ${transactionId}`)[0]!.n).toBe(logCount);
      amount = "12.35";
      expect((await categoriseCallConnection(connectionId)).response.status).toBe(200);
      expect(await sql`select * from public.transaction_split_parts where transaction_id = ${transactionId}`).toEqual(saved);
      amount = "6.00";
      expect((await categoriseCallConnection(connectionId)).response.status).toBe(200);
      expect(await sql`select * from public.transaction_split_parts where transaction_id = ${transactionId}`).toEqual([]);
      expect((await sql`select category_id, category_source from public.transactions where id = ${transactionId}`)[0]).toEqual({ category_id: remainder, category_source: "manual" });
      expect(await sql`select old_value, new_value, source from public.activity_log where entity_id = ${transactionId} and field = 'split' order by id`).toEqual([
        { old_value: [], new_value: [{ categoryId: extra, amountMinor: 600 }], source: "manual" },
        { old_value: [{ categoryId: extra, amountMinor: 600 }], new_value: [], source: "app" },
      ]);
    } finally {
      if (userId) { await sql`delete from public.household_members where user_id = ${userId}`; await sql`delete from auth.users where id = ${userId}`; }
      if (transactionId) await sql`delete from public.activity_log where entity_id = ${transactionId}`;
    }
  }, 30_000);
});

// #101 C1/C2, verifier: actual HTTP -> mapper -> database pool -> matcher -> pair_hold.
// An invented bank account number is deliberately supplied on the direction's counterparty side.
describe("hold-match-card-101 — real Edge Function regression", () => {
  const number = "PL00000000000000000000000000";

  async function visibleRefs(accountId: string): Promise<string[]> {
    // Use the application's shared visibility filter through real PostgREST, not a copy of it.
    const { createClient } = await import("@supabase/supabase-js");
    const { visibleTransactions } = await import("../../src/lib/transakcje/visibility.ts");
    const client = createClient(API_URL, SERVICE_ROLE_JWT, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await visibleTransactions(client.from("transactions").select("entry_reference"))
      .eq("account_id", accountId);
    expect(error).toBeNull();
    return data!.map(row => row.entry_reference as string).sort();
  }

  it.each(["DBIT", "CRDT"] as const)("C1/C2 %s: transfer alone leaves pending; later card pairs without hiding transfer; replay is idempotent", async direction => {
    const uid = `invented-101-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    const h = `invented-101-hold-${crypto.randomUUID()}`;
    const t = `invented-101-transfer-${crypto.randomUUID()}`;
    const b = `invented-101-card-${crypto.randomUUID()}`;
    let sendCard = false;
    const transfer = {
      ...inventedBooked(t, holdDay(1), "41.23"), credit_debit_indicator: direction,
      [direction === "DBIT" ? "creditor_account" : "debtor_account"]: { iban: null, other: { identification: number.slice(2) } },
    };
    stubHandler = ({ path }) => path.endsWith("/balances") ? { body: { balances: [] } }
      : { body: { transactions: [transfer, ...(sendCard ? [{ ...inventedBooked(b, holdDay(0), "41.23"), credit_debit_indicator: direction }] : [])] } };
    holdStubHandler = () => ({ body: { transactions: [{ ...inventedHold(h, holdDay(1), "41.23"), credit_debit_indicator: direction }] } });

    const first = await categoriseCallConnection(connectionId);
    expect(first.response.status).toBe(200);
    expect(first.body.status).toBe("completed");
    expect(holdOutcome(first.body)).toMatchObject({ paired: 0, expired: 0, failures: [] });
    const before = new Map((await holdRows(connectionId)).map(row => [row.entry_reference, row]));
    expect(before.size).toBe(2);
    expect(before.get(h)).toMatchObject({ hold_state: "pending", paired_with: null });
    const [storedTransfer] = await sql`select account_id, counterparty_number, hold_state, paired_with
      from public.transactions where id = ${before.get(t)!.id}`;
    expect(storedTransfer).toMatchObject({ counterparty_number: number, hold_state: null, paired_with: null });
    expect(await visibleRefs(storedTransfer!.account_id as string)).toEqual([h, t].sort());

    sendCard = true;
    const second = await categoriseCallConnection(connectionId);
    expect(second.response.status).toBe(200);
    expect(holdOutcome(second.body)).toMatchObject({ paired: 1, expired: 0, failures: [] });
    const after = new Map((await holdRows(connectionId)).map(row => [row.entry_reference, row]));
    expect(after.size).toBe(3);
    expect(after.get(h)).toMatchObject({ id: before.get(h)!.id, hold_state: "paired", paired_with: after.get(b)!.id });
    expect(after.get(t)).toMatchObject({ id: before.get(t)!.id, hold_state: null, paired_with: null });
    expect(await visibleRefs(storedTransfer!.account_id as string)).toEqual([b, t].sort());

    const third = await categoriseCallConnection(connectionId);
    expect(third.response.status).toBe(200);
    expect(holdOutcome(third.body)).toMatchObject({ paired: 0, failures: [] });
    expect(await holdRows(connectionId)).toEqual([...after.values()]);
    expect(await visibleRefs(storedTransfer!.account_id as string)).toEqual([b, t].sort());
  });

  it("C1/C2: same delivery contains hold, card and IBAN transfer; transfer is excluded before uniqueness", async () => {
    const uid = `invented-101-together-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    stubHandler = ({ path }) => path.endsWith("/balances") ? { body: { balances: [] } }
      : { body: { transactions: [inventedBooked("invented-101-card", holdDay(0)), {
        ...inventedBooked("invented-101-transfer", holdDay(0)), creditor_account: { iban: number },
      }] } };
    holdStubHandler = () => ({ body: { transactions: [inventedHold("invented-101-hold", holdDay(1))] } });
    const run = await categoriseCallConnection(connectionId);
    expect(run.response.status).toBe(200);
    expect(holdOutcome(run.body)).toMatchObject({ paired: 1, expired: 0, failures: [] });
    const rows = new Map((await holdRows(connectionId)).map(row => [row.entry_reference, row]));
    expect(rows.size).toBe(3);
    expect(rows.get("invented-101-hold")).toMatchObject({ hold_state: "paired", paired_with: rows.get("invented-101-card")!.id });
    const [transfer] = await sql`select account_id, counterparty_number, paired_with from public.transactions
      where id = ${rows.get("invented-101-transfer")!.id}`;
    expect(transfer).toMatchObject({ counterparty_number: number, paired_with: null });
    expect(await visibleRefs(transfer!.account_id as string)).toEqual(["invented-101-card", "invented-101-transfer"]);
  });
});

describe("hold-match-card-101 — C3 expired-hold boundary through Edge", () => {
  // C3 says UNCHANGED. The original hold-sync brief explicitly chose a seven-day
  // purchase-date proxy (.ai/archive/review/job5-1.4-hold-sync.md, decision 2).
  // Both holds below expired just one run ago, regardless of their purchase age.
  // The initial verifier expectation that the four-day purchase must stay expired
  // conflated expiry age with purchase age; its failing output is retained in the report.
  it("recently expired holds purchased 3 and 4 days ago both retain the pre-101 repair behavior", async () => {
    const uid = `invented-101-expiry-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    let sendHolds = true, sendBooks = false;
    stubHandler = ({ path }) => path.endsWith("/balances") ? { body: { balances: [] } }
      : { body: { transactions: sendBooks ? [
        inventedBooked("invented-101-recent-book", holdDay(0), "71.11"),
        inventedBooked("invented-101-old-book", holdDay(1), "72.22"),
      ] : [] } };
    holdStubHandler = () => ({ body: { transactions: sendHolds ? [
      inventedHold("invented-101-recent-hold", holdDay(3), "71.11"),
      inventedHold("invented-101-old-hold", holdDay(4), "72.22"),
    ] : [] } });
    expect((await categoriseCallConnection(connectionId)).response.status).toBe(200);
    sendHolds = false;
    const expired = await categoriseCallConnection(connectionId);
    expect(holdOutcome(expired.body)).toMatchObject({ paired: 0, expired: 2, failures: [] });
    expect((await holdRows(connectionId)).every(row => row.hold_state === "expired")).toBe(true);
    sendBooks = true;
    const repaired = await categoriseCallConnection(connectionId);
    expect(repaired.response.status).toBe(200);
    expect(holdOutcome(repaired.body)).toMatchObject({ paired: 2, expired: 0, failures: [] });
    const rows = new Map((await holdRows(connectionId)).map(row => [row.entry_reference, row]));
    expect(rows.size).toBe(4);
    expect(rows.get("invented-101-recent-hold")).toMatchObject({ hold_state: "paired", paired_with: rows.get("invented-101-recent-book")!.id });
    expect(rows.get("invented-101-old-hold")).toMatchObject({ hold_state: "paired", paired_with: rows.get("invented-101-old-book")!.id });
  });
});

// Lazur early-stop E1/E3/E6: the real local HTTP -> raw -> normalise -> DB path.
// Uses this file's stub and explicit fixture cleanup, never a bank host.
describe('Lazur early stop at the local HTTP boundary', () => {
  it('stores and normalises the stopping page, clears resume state and records exactly three booked pages', async () => {
    const uid = `invented-early-stop-${crypto.randomUUID()}`;
    const { connectionId } = await insertEdgeFixture([uid]);
    // Fixed invented window, independent of the test runner's current day.
    await sql`update public.bank_connections set last_successful_sync_at = '2030-03-08T13:00:00Z'
      where id = ${connectionId}`;
    const entry = (ref: string, date: string) => ({
      entry_reference: `${uid}-${ref}`, status: 'BOOK', booking_date: date,
      transaction_date: date, transaction_amount: { amount: '43.21', currency: 'PLN' },
      credit_debit_indicator: 'DBIT', remittance_information: ['Invented early-stop merchant'],
    });
    const pages = [
      { transactions: [entry('new', '2030-03-03')], continuation_key: 'early-k1' },
      { transactions: [entry('old', '2030-02-28'), entry('equal', '2030-03-01')], continuation_key: 'early-k2' },
      { transactions: [entry('stop', '2030-02-27')], continuation_key: 'early-k3' },
      { transactions: [entry('unfetched', '2030-02-26')] },
    ];
    let i = 0;
    stubHandler = ({ path }) => path.endsWith('/balances')
      ? { body: { balances: [] } } : { body: pages[i++] };
    const response = await callSync();
    // Remember before assertions so failures still get cleaned up by afterEach.
    const runId = await rememberNewestRun();
    expect(response.status).toBe(200);
    const body = await response.json();
    const expectedOutcome = { connection_id: connectionId, pages_fetched: 3, failures: [],
      windows: [{ endpoint: `/accounts/${uid}/transactions`, date_from: '2030-03-01', resumed: false }] };
    expect(body).toMatchObject({ status: 'completed', pagesFetched: 3,
      connectionOutcomes: [expect.objectContaining(expectedOutcome)] });
    const bookedRequests = stubRequests.filter(r => r.path.endsWith('/transactions'));
    expect(bookedRequests.map(r => [r.query.get('continuation_key'), r.query.get('date_from')])).toEqual([
      [null, '2030-03-01'], ['early-k1', '2030-03-01'], ['early-k2', '2030-03-01'],
    ]);
    const raw = await sql<{ page_index: number; payload: unknown }[]>`
      select page_index, payload from public.raw_payloads
      where connection_id = ${connectionId} and endpoint = ${`/accounts/${uid}/transactions`}
      order by page_index`;
    expect(raw).toEqual(pages.slice(0, 3).map((payload, page_index) => ({ page_index, payload })));
    const normalised = await sql<{ entry_reference: string; amount_minor: string; page_index: number }[]>`
      select t.entry_reference, t.amount_minor::text, r.page_index
      from public.transactions t join public.accounts a on a.id = t.account_id
      join public.raw_payloads r on r.id = t.raw_payload_id
      where a.connection_id = ${connectionId} order by t.entry_reference`;
    expect(normalised).toEqual([
      { entry_reference: `${uid}-equal`, amount_minor: '4321', page_index: 1 },
      { entry_reference: `${uid}-new`, amount_minor: '4321', page_index: 0 },
      { entry_reference: `${uid}-old`, amount_minor: '4321', page_index: 1 },
      { entry_reference: `${uid}-stop`, amount_minor: '4321', page_index: 2 },
    ]);
    const [account] = await sql<{ resume_continuation_key: string | null; resume_date_from: string | null }[]>`
      select resume_continuation_key, resume_date_from::text from public.accounts
      where connection_id = ${connectionId}`;
    expect(account).toEqual({ resume_continuation_key: null, resume_date_from: null });
    const [connection] = await sql<{ last_error: string | null }[]>`
      select last_error from public.bank_connections where id = ${connectionId}`;
    expect(connection?.last_error).toBeNull();
    const [run] = await sql<{ status: string; pages_fetched: number; connection_outcomes: unknown }[]>`
      select status, pages_fetched, connection_outcomes from public.sync_runs where id = ${runId}`;
    expect(run).toMatchObject({ status: 'completed', pages_fetched: 3,
      connection_outcomes: [expect.objectContaining(expectedOutcome)] });
  });
});
