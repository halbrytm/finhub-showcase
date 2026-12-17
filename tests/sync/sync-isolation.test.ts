/** Step 2.2: AC18, AC19, and the existing non-429 sibling-account contract. */
import { createServer, type Server } from "node:http";
import type { Sql } from "postgres";
import { vi, afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { runSync, type ConnectionToSync, type SyncRunPorts } from "../../supabase/functions/_shared/eb/syncRun.ts";
import { connect } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "./local-edge-credentials.ts";

function connection(id: string, accounts = 1): ConnectionToSync {
  return {
    id, lastSuccessfulSyncAt: new Date("2026-01-01T00:00:00Z"),
    consentValidUntil: new Date("2099-01-01T00:00:00Z"),
    institutionName: "Orbita",
    accounts: Array.from({ length: accounts }, (_, index) => ({
      id: `${id}-account-${index + 1}`, ebAccountUid: `${id}-uid-${index + 1}`,
      product: null, resumeContinuationKey: null, resumeDateFrom: null,
    })),
  };
}

function expectedOutcome(id: string, pagesFetched: number, startedUids: string[], failures: Array<{ error_code: string; endpoint: string }> = []) {
  return {
    connection_id: id, pages_fetched: pagesFetched, failures,
    windows: startedUids.map((uid) => ({
      endpoint: `/accounts/${uid}/transactions`, date_from: "2025-12-25", resumed: false,
    })),
  };
}

function fixture(connections: ConnectionToSync[]) {
  const calls: string[] = [];
  const expiredWrites: string[] = [];
  const failures: Parameters<SyncRunPorts["recordConnectionFailure"]>[0][] = [];
  const resumes: Parameters<SyncRunPorts["updateAccountResumeState"]>[0][] = [];
  const raw: Parameters<SyncRunPorts["storeRawPayload"]>[0][] = [];
  const finishes: Parameters<SyncRunPorts["finishRun"]>[0][] = [];
  const ports: SyncRunPorts = {
    now: () => new Date("2026-09-25T12:00:00Z"),
    createRun: async () => "invented-run",
    listActiveConnections: async () => connections,
    markConnectionRejected: vi.fn(async () => {}),
    markConnectionExpired: async (id) => { expiredWrites.push(id); },
    claimConnectionAccess: async () => ({ allowed: true }),
    fetchBalances: async ({ accountUid }) => {
      calls.push(`balances:${accountUid}`);
      return { ok: true, body: { balances: [] }, httpStatus: 200 };
    },
    storeAccountBalances: async () => {},
    fetchPage: async ({ accountUid, continuationKey }) => {
      calls.push(`page:${accountUid}:${continuationKey ?? "first"}`);
      return { ok: true, body: { transactions: [] }, httpStatus: 200 };
    },
    storeRawPayload: async (value) => { raw.push(value); return { ok: true }; },
    updateAccountResumeState: async (value) => {
      resumes.push({ ...value });
      const account = connections.flatMap((item) => item.accounts).find((item) => item.id === value.accountId);
      if (!account) throw new Error("fixture account missing");
      account.resumeContinuationKey = value.resumeContinuationKey;
      account.resumeDateFrom = value.resumeDateFrom;
    },
    recordConnectionFailure: async (value) => { failures.push(value); },
    holdsEnabled: true,
    readHoldPools: async () => ({ holds: [], booked: [] }),
    pairHold: async () => {},
    readPendingHolds: async () => [],
    expireHolds: async () => {},
    finishRun: async (value) => { finishes.push(value); },
  };
  return { ports, calls, failures, resumes, raw, finishes };
}

describe("AC18 — a 429 ends only its connection without retry and records its endpoint", () => {
  it.each(["first", "second"] as const)("balances 429 on the %s account prevents its transactions and every later account", async (which) => {
    const f = fixture([connection("bad", 3), connection("good")]);
    const failingUid = `bad-uid-${which === "first" ? 1 : 2}`;
    f.ports.fetchBalances = async ({ accountUid }) => {
      f.calls.push(`balances:${accountUid}`);
      return accountUid === failingUid
        ? { ok: false, errorCode: "http_429", body: { code: "invented-unrelated" }, httpStatus: 429 }
        : { ok: true, body: { balances: [] }, httpStatus: 200 };
    };
    const result = await runSync(f.ports);
    expect(f.calls.filter((call) => call.includes("bad-uid"))).toEqual(which === "first"
      ? ["balances:bad-uid-1"]
      : ["balances:bad-uid-1", "page:bad-uid-1:first", "balances:bad-uid-2"]);
    expect(f.failures).toEqual([{ connectionId: "bad", errorCode: "http_429", endpoint: `/accounts/${failingUid}/balances` }]);
    expect(f.raw.some((item) => item.endpoint === `/accounts/${failingUid}/balances` && item.httpStatus === 429)).toBe(true);
    expect(result.status).toBe("failed");
    expect(result.successfulConnectionIds).toEqual(["good"]);
    expect(result.connectionOutcomes).toEqual([
      expectedOutcome("bad", which === "first" ? 0 : 1,
        which === "first" ? [] : ["bad-uid-1"],
        [{ error_code: "http_429", endpoint: `/accounts/${failingUid}/balances` }]),
      expectedOutcome("good", 1, ["good-uid-1"]),
    ]);
    expect(f.finishes[0]?.status).toBe("failed");
  });

  it.each(["first", "middle", "last"] as const)("transactions 429 on %s page keeps stored pages and stops sibling accounts", async (position) => {
    const f = fixture([connection("bad", 2), connection("good")]);
    const terminalPage = position === "first" ? 0 : position === "middle" ? 1 : 2;
    const keys = [null, "invented-key-2", "invented-key-3"];
    f.ports.fetchPage = async ({ accountUid, continuationKey }) => {
      f.calls.push(`page:${accountUid}:${continuationKey ?? "first"}`);
      if (accountUid !== "bad-uid-1") return { ok: true, body: { transactions: [] }, httpStatus: 200 };
      const page = keys.indexOf(continuationKey);
      if (page === terminalPage) return { ok: false, errorCode: "http_429", body: { code: "invented-other-error" }, httpStatus: 429 };
      return { ok: true, body: { transactions: [], continuation_key: keys[page + 1] }, httpStatus: 200 };
    };
    const result = await runSync(f.ports);
    expect(f.calls.filter((call) => call.includes("bad-uid"))).toEqual([
      "balances:bad-uid-1",
      ...keys.slice(0, terminalPage + 1).map((key) => `page:bad-uid-1:${key ?? "first"}`),
    ]);
    expect(f.failures).toEqual([{ connectionId: "bad", errorCode: "http_429", endpoint: "/accounts/bad-uid-1/transactions" }]);
    expect(f.raw.filter((item) => item.connectionId === "bad" && item.endpoint.endsWith("/transactions"))).toHaveLength(terminalPage + 1);
    expect(f.raw.filter((item) => item.connectionId === "bad" && item.endpoint.endsWith("/transactions")).at(-1)?.httpStatus).toBe(429);
    expect(result.status).toBe("failed");
    expect(result.pagesFetched).toBe(terminalPage + 1);
    expect(result.connectionOutcomes).toEqual([
      expectedOutcome("bad", terminalPage, ["bad-uid-1"],
        [{ error_code: "http_429", endpoint: "/accounts/bad-uid-1/transactions" }]),
      expectedOutcome("good", 1, ["good-uid-1"]),
    ]);
    expect(f.resumes.filter((item) => item.accountId === "bad-account-1").at(-1)).toMatchObject({
      resumeContinuationKey: terminalPage === 0 ? null : keys[terminalPage],
    });
  });

  it("the next run resumes at the reached key, not page one", async () => {
    const bad = connection("bad", 2);
    const f = fixture([bad]);
    let rateLimited = true;
    f.ports.fetchPage = async ({ accountUid, continuationKey }) => {
      f.calls.push(`page:${accountUid}:${continuationKey ?? "first"}`);
      if (accountUid === "bad-uid-2") return { ok: true, body: { transactions: [] }, httpStatus: 200 };
      if (continuationKey === null) return { ok: true, body: { transactions: [], continuation_key: "invented-next" }, httpStatus: 200 };
      if (rateLimited) return { ok: false, errorCode: "http_429", body: { code: "invented" }, httpStatus: 429 };
      return { ok: true, body: { transactions: [] }, httpStatus: 200 };
    };
    expect((await runSync(f.ports)).status).toBe("failed");
    expect(bad.accounts[0]?.resumeContinuationKey).toBe("invented-next");
    const oldDate = bad.accounts[0]?.resumeDateFrom;
    expect(oldDate).toBeTruthy();
    rateLimited = false;
    f.calls.length = 0;
    const resumedRun = await runSync(f.ports);
    expect(resumedRun.status).toBe("completed");
    expect(resumedRun.connectionOutcomes).toEqual([{
      connection_id: "bad", pages_fetched: 2, failures: [], windows: [
        { endpoint: "/accounts/bad-uid-1/transactions", date_from: oldDate, resumed: true },
        { endpoint: "/accounts/bad-uid-2/transactions", date_from: "2025-12-25", resumed: false },
      ],
    }]);
    expect(f.calls).toEqual([
      "balances:bad-uid-1", "page:bad-uid-1:invented-next",
      "balances:bad-uid-2", "page:bad-uid-2:first",
    ]);
    expect(bad.accounts[0]).toMatchObject({ resumeContinuationKey: null, resumeDateFrom: null });
  });

  it("two rate-limited connections both fail and the run finishes failed", async () => {
    const f = fixture([connection("one", 2), connection("two", 2)]);
    f.ports.fetchBalances = async ({ accountUid }) => {
      f.calls.push(`balances:${accountUid}`);
      return { ok: false, errorCode: "http_429", body: {}, httpStatus: 429 };
    };
    const result = await runSync(f.ports);
    expect(f.calls).toEqual(["balances:one-uid-1", "balances:two-uid-1"]);
    expect(f.failures).toHaveLength(2);
    expect(result).toMatchObject({ status: "failed", successfulConnectionIds: [] });
    expect(f.finishes[0]?.status).toBe("failed");
  });
});

describe("AC19 — the other connection completes irrespective of order or failure kind", () => {
  it.each(["429", "5xx", "network", "timeout", "write"] as const)("isolates %s failure in either order", async (kind) => {
    for (const badFirst of [true, false]) {
      const f = fixture(badFirst ? [connection("bad"), connection("good")] : [connection("good"), connection("bad")]);
      if (kind === "write") {
        f.ports.storeAccountBalances = async ({ accountId }) => { if (accountId === "bad-account-1") throw new Error("invented write failure"); };
      } else if (kind === "timeout") {
        f.ports.fetchBalances = async ({ accountUid }) => {
          f.calls.push(`balances:${accountUid}`);
          if (accountUid === "bad-uid-1") throw new Error("invented timeout");
          return { ok: true, body: { balances: [] }, httpStatus: 200 };
        };
      } else {
        f.ports.fetchPage = async ({ accountUid }) => {
          f.calls.push(`page:${accountUid}:first`);
          if (accountUid === "bad-uid-1") return kind === "network"
            ? { ok: false, errorCode: "network_error" }
            : { ok: false, errorCode: kind === "429" ? "http_429" : "http_503", body: {}, httpStatus: kind === "429" ? 429 : 503 };
          return { ok: true, body: { transactions: [] }, httpStatus: 200 };
        };
      }
      const result = await runSync(f.ports);
      expect(f.calls).toContain("page:good-uid-1:first");
      if (kind === "timeout" || kind === "write") expect(f.calls).toContain("page:bad-uid-1:first");
      expect(result.status).toBe("failed");
      expect(result.successfulConnectionIds).toEqual(["good"]);
      expect(result.connectionOutcomes).toEqual((badFirst ? ["bad", "good"] : ["good", "bad"]).map((id) => ({
        ...expectedOutcome(id, id === "good" || kind === "timeout" || kind === "write" ? 1 : 0,
          [`${id}-uid-1`],
          id === "good" ? [] : [{
            error_code: kind === "timeout" || kind === "write" ? "unexpected_error" : kind === "429" ? "http_429" : kind === "5xx" ? "http_503" : "network_error",
            endpoint: kind === "timeout" || kind === "write" ? "/accounts/bad-uid-1/balances" : "/accounts/bad-uid-1/transactions",
          }]),
        ...(id === "bad" && kind === "network" ? { retries: [{
          endpoint: "/accounts/bad-uid-1/transactions", error_code: "network_error", result: "network_error",
        }] } : {}),
      })));
      expect(f.failures).toEqual([expect.objectContaining({ connectionId: "bad", errorCode: kind === "write" || kind === "timeout" ? "unexpected_error" : kind === "429" ? "http_429" : kind === "5xx" ? "http_503" : "network_error" })]);
      expect(f.finishes[0]?.status).toBe("failed");
    }
  });
});

describe("non-429 regression — a failed second account does not skip account three", () => {
  it.each(["balances", "transactions"] as const)("503 on %s leaves siblings running", async (at) => {
    const f = fixture([connection("same", 3)]);
    if (at === "balances") f.ports.fetchBalances = async ({ accountUid }) => {
      f.calls.push(`balances:${accountUid}`);
      return accountUid === "same-uid-2"
        ? { ok: false, errorCode: "http_503", body: { code: "ASPSP_RATE_LIMIT_EXCEEDED" }, httpStatus: 503 }
        : { ok: true, body: { balances: [] }, httpStatus: 200 };
    };
    else f.ports.fetchPage = async ({ accountUid }) => {
      f.calls.push(`page:${accountUid}:first`);
      return accountUid === "same-uid-2"
        ? { ok: false, errorCode: "http_503", body: { code: "ASPSP_RATE_LIMIT_EXCEEDED" }, httpStatus: 503 }
        : { ok: true, body: { transactions: [] }, httpStatus: 200 };
    };
    const result = await runSync(f.ports);
    expect(f.calls).toContain("balances:same-uid-3");
    expect(f.calls).toContain("page:same-uid-3:first");
    expect(f.failures).toEqual([{ connectionId: "same", errorCode: "http_503", endpoint: `/accounts/same-uid-2/${at}` }]);
    expect(result).toMatchObject({ status: "failed", pagesFetched: at === "balances" ? 3 : 2, successfulConnectionIds: [] });
  });
});

describe("AC18/AC19 at the local Edge Function and database boundary", () => {
  const port = 54390;
  const originalTime = "2026-01-01T00:00:00Z";
  let sql: Sql;
  let server: Server;
  let credentials: LocalEdgeCredentials;
  let requests: Array<{ path: string; key: string | null }> = [];
  let holdRequests: URL[] = [];
  let reply: (path: string, key: string | null) => { status?: number; body?: unknown; disconnect?: boolean } | Promise<{ status?: number; body?: unknown; disconnect?: boolean }> = () => ({ body: { transactions: [] } });
  let baselineRuns = new Set<string>();
  const insertedConnections = new Set<string>();

  beforeAll(async () => {
    sql = await connect();
    credentials = readLocalEdgeCredentials();
    server = createServer((request, response) => {
      void (async () => {
        const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
        const key = url.searchParams.get("continuation_key");
        const isHold = url.searchParams.get("transaction_status") === "HOLD";
        if (isHold) holdRequests.push(url);
        else requests.push({ path: url.pathname, key });
        const result = isHold ? { body: { transactions: [] } } : await reply(url.pathname, key);
        if (result.disconnect) { request.socket.destroy(); return; }
        response.statusCode = result.status ?? 200;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(result.body));
      })().catch(() => { response.statusCode = 500; response.end(JSON.stringify({ code: "invented-stub-failure" })); });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "0.0.0.0", resolve);
    });
  }, 30_000);

  afterEach(async () => {
    for (const url of holdRequests) {
      expect(url.searchParams.get("transaction_status")).toBe("HOLD");
      expect(url.searchParams.get("date_from")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    holdRequests = [];
    for (const id of insertedConnections) {
      await sql`delete from public.transactions where account_id in (select id from public.accounts where connection_id = ${id})`;
      await sql`delete from public.balances where account_id in (select id from public.accounts where connection_id = ${id})`;
      await sql`delete from public.raw_payloads where connection_id = ${id}`;
      await sql`delete from public.connection_accesses where connection_id = ${id}`;
      await sql`delete from public.accounts where connection_id = ${id}`;
      await sql`delete from public.bank_connections where id = ${id}`;
    }
    insertedConnections.clear();
    const runs = await sql<{ id: string }[]>`select id from public.sync_runs`;
    for (const run of runs) if (!baselineRuns.has(run.id)) await sql`delete from public.sync_runs where id = ${run.id}`;
    requests = [];
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (sql) await sql.end({ timeout: 5 });
  });

  async function addConnection(label: string, accounts: string[]) {
    const [row] = await sql<{ id: string }[]>`
      insert into public.bank_connections (institution_name, eb_session_id, consent_valid_until, status, last_successful_sync_at)
      values ('Lazur', ${`invented-isolation-${label}-${crypto.randomUUID()}`}, '2035-01-01T00:00:00Z', 'active', ${originalTime}) returning id`;
    if (!row) throw new Error("invented connection missing");
    insertedConnections.add(row.id);
    for (const uid of accounts) await sql`
      insert into public.accounts (connection_id, eb_account_uid, name, currency)
      values (${row.id}, ${uid}, ${`Invented ${uid}`}, 'PLN')`;
    return row.id;
  }

  async function callSync() {
    const response = await fetch(`${credentials.functionsUrl}/sync`, {
      method: "POST",
      headers: { apikey: credentials.publishableKey, "x-finhub-sync-trigger": credentials.syncTriggerSecret },
    });
    expect(response.status).toBe(200);
    return response.json() as Promise<{ status: string; pagesFetched: number; connectionOutcomes: unknown }>;
  }

  function inventedTransaction(ref: string) {
    return {
      booking_date: "2026-04-06", transaction_date: "2026-04-05", value_date: "2026-04-04",
      entry_reference: ref, status: "BOOK", transaction_amount: { amount: "12.34", currency: "PLN" },
      credit_debit_indicator: "DBIT", remittance_information: ["Invented merchant", "Invented purchase"],
    };
  }

  async function state(id: string) {
    const [row] = await sql<{ last_error: string | null; last_successful_sync_at: Date | null }[]>`
      select last_error, last_successful_sync_at from public.bank_connections where id = ${id}`;
    if (!row) throw new Error("invented connection missing");
    return row;
  }

  it("HTTP 429 with an unrelated body on the first balances request stops its connection but persists the healthy connection's transaction", async () => {
    baselineRuns = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((row) => row.id));
    const bad = await addConnection("bad-balances", ["invented-bad-balances", "invented-bad-sibling"]);
    const good = await addConnection("good-balances", ["invented-good-balances"]);
    reply = (path) => path === "/accounts/invented-bad-balances/balances"
      ? { status: 429, body: { code: "SOMETHING_ELSE", detail: "invented no secret" } }
      : path.endsWith("/balances") ? { body: { balances: [] } }
      : { body: { transactions: [inventedTransaction("invented-good-after-balances-429")] } };

    const result = await callSync();
    expect(requests.filter((item) => item.path.includes("invented-bad"))).toEqual([
      { path: "/accounts/invented-bad-balances/balances", key: null },
    ]);
    expect(requests.filter((item) => item.path.includes("invented-good"))).toEqual([
      { path: "/accounts/invented-good-balances/balances", key: null },
      { path: "/accounts/invented-good-balances/transactions", key: null },
    ]);
    expect(result.status).toBe("failed");
    expect(await state(bad)).toMatchObject({ last_error: "http_429 /accounts/invented-bad-balances/balances", last_successful_sync_at: new Date(originalTime) });
    expect((await state(good)).last_successful_sync_at?.getTime()).toBeGreaterThan(new Date(originalTime).getTime());
    const [landed] = await sql<{ count: number }[]>`select count(*)::int as count from public.transactions
      where account_id in (select id from public.accounts where connection_id = ${good})
      and entry_reference = 'invented-good-after-balances-429'`;
    expect(landed?.count).toBe(1);
    const [run] = await sql<{ status: string; connection_outcomes: unknown }[]>`select status, connection_outcomes from public.sync_runs order by started_at desc limit 1`;
    expect(run?.status).toBe("failed");
    expect(run?.connection_outcomes).toEqual(expect.arrayContaining([
      { connection_id: bad, pages_fetched: 0,
        failures: [{ error_code: "http_429", endpoint: "/accounts/invented-bad-balances/balances" }],
        windows: [], holds: { pages_fetched: 0, failures: [], dropped_booked_entries: 0, paired: 0, expired: 0 } },
      { connection_id: good, pages_fetched: 1, failures: [],
        windows: [{ endpoint: "/accounts/invented-good-balances/transactions", date_from: "2025-12-25", resumed: false }],
        holds: { pages_fetched: 1, failures: [], dropped_booked_entries: 0, paired: 0, expired: 0 } },
    ]));
  });

  it("HTTP 429 mid-chain stores earlier pages and resumes at the saved key on the next run", async () => {
    baselineRuns = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((row) => row.id));
    // The sync reads a connection's accounts with no ORDER BY: heap (insertion) order with fresh planner
    // statistics, `eb_account_uid` order after a truncate without ANALYZE. This test is about the account
    // after the 429 being skipped, so the later account's uid must sort after the failing one's too —
    // both orders then put "invented-bad-page" first.
    const bad = await addConnection("bad-page", ["invented-bad-page", "invented-bad-zafter"]);
    const good = await addConnection("good-page", ["invented-good-page"]);
    let rateLimited = true;
    reply = (path, key) => {
      if (path.endsWith("/balances")) return { body: { balances: [] } };
      if (path.includes("invented-bad-page")) {
        if (key === null) return { body: { transactions: [inventedTransaction("invented-page-before-429")], continuation_key: "invented-resume-key" } };
        if (rateLimited) return { status: 429, body: { code: "SOMETHING_ELSE" } };
        return { body: { transactions: [] } };
      }
      return { body: { transactions: path.includes("invented-good") ? [inventedTransaction("invented-good-after-page-429")] : [] } };
    };
    const first = await callSync();
    expect(first).toMatchObject({ status: "failed", pagesFetched: 2 });
    expect(requests.filter((item) => item.path.includes("invented-bad"))).toEqual([
      { path: "/accounts/invented-bad-page/balances", key: null },
      { path: "/accounts/invented-bad-page/transactions", key: null },
      { path: "/accounts/invented-bad-page/transactions", key: "invented-resume-key" },
    ]);
    expect((await state(bad)).last_error).toBe("http_429 /accounts/invented-bad-page/transactions");
    expect((await state(bad)).last_successful_sync_at?.toISOString()).toBe(new Date(originalTime).toISOString());
    expect((await state(good)).last_successful_sync_at?.getTime()).toBeGreaterThan(new Date(originalTime).getTime());
    const [saved] = await sql<{ resume_continuation_key: string | null; resume_date_from: string | null }[]>`
      select resume_continuation_key, resume_date_from from public.accounts
      where connection_id = ${bad} and eb_account_uid = 'invented-bad-page'`;
    expect(saved?.resume_continuation_key).toBe("invented-resume-key");
    expect(saved?.resume_date_from).not.toBeNull();
    const [raw] = await sql<{ count: number }[]>`select count(*)::int as count from public.raw_payloads
      where connection_id = ${bad} and endpoint = '/accounts/invented-bad-page/transactions'`;
    expect(raw?.count).toBe(2);
    const [stored] = await sql<{ count: number }[]>`select count(*)::int as count from public.transactions
      where account_id in (select id from public.accounts where connection_id = ${bad})
      and entry_reference = 'invented-page-before-429'`;
    expect(stored?.count).toBe(1);
    const [goodStored] = await sql<{ count: number }[]>`select count(*)::int as count from public.transactions
      where account_id in (select id from public.accounts where connection_id = ${good})
      and entry_reference = 'invented-good-after-page-429'`;
    expect(goodStored?.count).toBe(1);

    rateLimited = false;
    requests = [];
    const second = await callSync();
    expect(second.status).toBe("completed");
    expect(requests.filter((item) => item.path === "/accounts/invented-bad-page/transactions")).toEqual([
      { path: "/accounts/invented-bad-page/transactions", key: "invented-resume-key" },
    ]);
  });

  it("HTTP 503 with ASPSP_RATE_LIMIT_EXCEEDED in its body is not treated as a 429", async () => {
    baselineRuns = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((row) => row.id));
    const bad = await addConnection("status-only", ["invented-first-503", "invented-second-503", "invented-third-503"]);
    const good = await addConnection("other-503", ["invented-healthy-503"]);
    reply = (path) => path === "/accounts/invented-second-503/transactions"
      ? { status: 503, body: { code: "ASPSP_RATE_LIMIT_EXCEEDED" } }
      : path.endsWith("/balances") ? { body: { balances: [] } }
      : { body: { transactions: [inventedTransaction(`invented-${path}`)] } };

    const result = await callSync();
    expect(result.status).toBe("failed");
    expect(requests.map((item) => item.path)).toEqual(expect.arrayContaining([
      "/accounts/invented-third-503/balances", "/accounts/invented-third-503/transactions",
      "/accounts/invented-healthy-503/transactions",
    ]));
    expect((await state(bad)).last_error).toBe("http_503 /accounts/invented-second-503/transactions");
    expect((await state(bad)).last_successful_sync_at?.toISOString()).toBe(new Date(originalTime).toISOString());
    expect((await state(good)).last_successful_sync_at?.getTime()).toBeGreaterThan(new Date(originalTime).getTime());
    const [landed] = await sql<{ count: number }[]>`select count(*)::int as count from public.transactions
      where account_id in (select id from public.accounts where connection_id = ${good})`;
    expect(landed?.count).toBe(1);
  });

  it("a transport failure on one connection still stores the other's transaction and advances only its sync time", async () => {
    baselineRuns = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((row) => row.id));
    const bad = await addConnection("network-bad", ["invented-network-bad"]);
    const good = await addConnection("network-good", ["invented-network-good"]);
    reply = (path) => path === "/accounts/invented-network-bad/balances"
      ? { disconnect: true }
      : path.endsWith("/balances") ? { body: { balances: [] } }
      : { body: { transactions: [inventedTransaction(`invented-${path}`)] } };

    expect((await callSync()).status).toBe("failed");
    expect((await state(bad)).last_error).toContain("network_error");
    expect((await state(bad)).last_successful_sync_at?.toISOString()).toBe(new Date(originalTime).toISOString());
    expect((await state(good)).last_successful_sync_at?.getTime()).toBeGreaterThan(new Date(originalTime).getTime());
    const [landed] = await sql<{ count: number }[]>`select count(*)::int as count from public.transactions
      where account_id in (select id from public.accounts where connection_id = ${good})`;
    expect(landed?.count).toBe(1);
  });

  it("a thrown database write failure on one connection does not prevent the other's transaction", async () => {
    baselineRuns = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((row) => row.id));
    const bad = await addConnection("write-bad", ["invented-write-bad"]);
    const good = await addConnection("write-good", ["invented-write-good"]);
    reply = async (path) => {
      if (path === "/accounts/invented-write-bad/balances") {
        // Invalidate this invented account after the run listed it. The raw
        // payload remains storable by connection; the nonempty balances
        // upsert now fails the real account foreign key.
        await sql`delete from public.accounts where connection_id = ${bad}`;
        return { body: { balances: [{ balance_type: "ITAV", balance_amount: { amount: "10.00", currency: "PLN" } }] } };
      }
      return path.endsWith("/balances") ? { body: { balances: [] } }
        : { body: { transactions: [inventedTransaction(`invented-${path}`)] } };
    };

    const result = await callSync();
    expect(result).toMatchObject({ status: "failed", pagesFetched: 2 });
    expect(requests).toContainEqual({ path: "/accounts/invented-write-bad/transactions", key: null });
    expect(result.connectionOutcomes).toEqual(expect.arrayContaining([
      expect.objectContaining({ connection_id: bad, failures: [
        { error_code: "unexpected_error", endpoint: "/accounts/invented-write-bad/balances" },
        { error_code: "unresolvable_account", endpoint: "/accounts/invented-write-bad/transactions" },
      ] }),
    ]));
    // The original deletion fixture is unchanged: B2 now reaches the booked
    // chain, which durably stores its page, then correctly refuses a missing
    // account (AC61). Its later error becomes last_error, not the balances one.
    expect((await state(bad)).last_error).toBe("unresolvable_account /accounts/invented-write-bad/transactions");
    expect((await state(bad)).last_successful_sync_at?.toISOString()).toBe(new Date(originalTime).toISOString());
    expect((await state(good)).last_successful_sync_at?.getTime()).toBeGreaterThan(new Date(originalTime).getTime());
    const [landed] = await sql<{ count: number }[]>`select count(*)::int as count from public.transactions
      where account_id in (select id from public.accounts where connection_id = ${good})`;
    expect(landed?.count).toBe(1);
  });
});
