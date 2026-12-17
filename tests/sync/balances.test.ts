/**
 * Independent verifier tests for step 1.6. Expectations come from AC1, AC4,
 * AC15, AC32 (second sentence), AC33, AC34 and decisions D1.6-A/B/C/F/I.
 * Every bank value is invented. Edge-Function fixtures commit because the
 * function uses another database connection; afterEach deletes every row.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";

import type { Sql } from "postgres";
import { vi, afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  determineAccountKind,
  parseBalancesResponse,
} from "../../supabase/functions/_shared/eb/balances.ts";
import {
  runSync,
  type ConnectionToSync,
  type SyncRunPorts,
} from "../../supabase/functions/_shared/eb/syncRun.ts";
import { connect } from "../rls/support.ts";
import {
  readLocalEdgeCredentials,
  type LocalEdgeCredentials,
} from "./local-edge-credentials.ts";

const STUB_PORT = 54390;

interface StubRequest {
  path: string;
  query: URLSearchParams;
}

interface StubReply {
  status?: number;
  body?: unknown;
  rawBody?: string;
  contentType?: string;
}

function inventedBalance(
  balanceType: string,
  amount: unknown,
  currency: unknown = "PLN",
  referenceDate: unknown = null,
): Record<string, unknown> {
  return {
    name: `Wymyślone saldo ${balanceType}`,
    balance_type: balanceType,
    balance_amount: { amount, currency },
    reference_date: referenceDate,
    last_change_date_time: null,
    last_committed_transaction: null,
  };
}

describe("AC1, AC33 and D1.6-A/B — exact balance parsing", () => {
  it("converts decimal text to signed integer minor units and keeps the bank date or null", () => {
    const result = parseBalancesResponse(
      {
        balances: [
          inventedBalance("ITBD", "-12.34", "PLN", null),
          inventedBalance("ITAV", "2718.28", "EUR", "2032-04-05"),
        ],
      },
      "KARTA Wymyślona",
    );

    expect(result.balances).toEqual([
      { balanceType: "ITBD", amountMinor: -1234, currency: "PLN", referenceDate: null },
      {
        balanceType: "ITAV",
        amountMinor: 271828,
        currency: "EUR",
        referenceDate: "2032-04-05",
      },
    ]);
  });

  it.each(["12.345", "12,34", "12", 1234, undefined])(
    "refuses malformed amount %j rather than rounding or coercing it",
    (amount) => {
      const entry = inventedBalance("ITAV", amount);
      if (amount === undefined) delete entry.balance_amount;
      expect(() => parseBalancesResponse({ balances: [entry] }, null)).toThrow();
    },
  );

  it("refuses minor units above Number.MAX_SAFE_INTEGER", () => {
    expect(() =>
      parseBalancesResponse(
        { balances: [inventedBalance("ITAV", "90071992547409.93")] },
        null,
      ),
    ).toThrow(/exact integer range/);
  });

  it("ignores unsupported types and deterministically lets the last repeated type win", () => {
    const result = parseBalancesResponse(
      {
        balances: [
          inventedBalance("ITAV", "1.00"),
          inventedBalance("CLBD", "999.99"),
          inventedBalance("ITAV", "2.00", "GBP", "2033-01-02"),
        ],
      },
      null,
    );

    expect(result.balances).toEqual([
      {
        balanceType: "ITAV",
        amountMinor: 200,
        currency: "GBP",
        referenceDate: "2033-01-02",
      },
    ]);
  });

  it.each([{}, { balances: [] }, { balances: null }, null])(
    "treats an empty or absent balances array as no balances",
    (body) => {
      expect(parseBalancesResponse(body, "VISA Wymyślona")).toEqual({
        balances: [],
        kind: "current",
      });
    },
  );

  it("contains no I/O, clock, parseFloat or Number conversion", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../../supabase/functions/_shared/eb/balances.ts", import.meta.url)),
      "utf8",
    );
    const executable = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(executable).not.toMatch(/\bfetch\s*\(/);
    expect(executable).not.toMatch(/\.from\s*\(\s*["'`]/);
    expect(executable).not.toMatch(/\b(?:Date\.now|new\s+Date)\s*\(/);
    expect(executable).not.toMatch(/\bparseFloat\s*\(/);
    expect(executable).not.toMatch(/\bNumber\s*\(/);
  });
});

describe("AC34 and D1.6-C — both balance types and a card-naming product are required", () => {
  it.each([
    [true, true, "KARTA KREDYTOWA", "card"],
    [true, true, "RACHUNEK BIEŻĄCY", "current"],
    [false, true, "KARTA KREDYTOWA", "current"],
    [false, false, "VISA GOLD", "current"],
    [true, true, null, "current"],
    [true, true, "", "current"],
  ] as const)(
    "ITBD=%s ITAV=%s product=%j produces %s",
    (hasITBD, hasITAV, product, expected) => {
      expect(determineAccountKind({ hasITBD, hasITAV, product })).toBe(expected);
    },
  );
});

describe("AC4, D1.6-F and D1.6-I — orchestration contract", () => {
  it("awaits raw persistence before reading balances, then continues to transactions", async () => {
    let rawStored = false;
    let transactionsFetched = false;
    const body: Record<string, unknown> = {};
    Object.defineProperty(body, "balances", {
      enumerable: true,
      get() {
        if (!rawStored) throw new Error("balances were derived before raw persistence");
        return [inventedBalance("ITAV", "3.21")];
      },
    });
    const ports = unitPorts({
      fetchBalances: async () => ({ ok: true, body, httpStatus: 207 }),
      storeRawPayload: async ({ endpoint, payload, httpStatus }) => {
        if (endpoint.endsWith("/balances")) {
          expect(endpoint).toBe("/accounts/invented-account/balances");
          expect(payload).toBe(body);
          expect(httpStatus).toBe(207);
          rawStored = true;
        } else {
          expect(endpoint).toBe("/accounts/invented-account/transactions");
          expect(payload).toEqual({ transactions: [] });
          expect(httpStatus).toBe(200);
        }
        return { ok: true };
      },
      fetchPage: async () => {
        transactionsFetched = true;
        return { ok: true, body: { transactions: [] }, httpStatus: 200 };
      },
    });

    await runSync(ports);
    expect(rawStored).toBe(true);
    expect(transactionsFetched).toBe(true);
  });

  it("records distinguishable balance and transaction failures with only code/id/path", async () => {
    const ports = unitPorts({
      fetchBalances: async () => ({
        ok: false,
        errorCode: "http_500",
        body: { private_detail: "invented-private-balance-body" },
        httpStatus: 500,
      }),
      fetchPage: async () => ({
        ok: false,
        errorCode: "http_502",
        body: { private_detail: "invented-private-transaction-body" },
        httpStatus: 502,
      }),
    });

    const result = await runSync(ports);

    expect(result.status).toBe("failed");
    expect(ports.failures).toEqual([
      {
        connectionId: "invented-connection",
        errorCode: "http_500",
        endpoint: "/accounts/invented-account/balances",
      },
      {
        connectionId: "invented-connection",
        errorCode: "http_502",
        endpoint: "/accounts/invented-account/transactions",
      },
    ]);
    expect(JSON.stringify(ports.failures)).not.toContain("private_detail");
  });

  it("keeps both balance ports mandatory at compile time and calls the fetch once per account", async () => {
    type BalancePortsAreRequired =
      undefined extends SyncRunPorts["fetchBalances"] ? false
        : undefined extends SyncRunPorts["storeAccountBalances"] ? false
          : true;
    const balancePortsAreRequired: BalancePortsAreRequired = true;
    let calls = 0;
    const ports = unitPorts({
      fetchBalances: async () => {
        calls++;
        return { ok: true, body: { balances: [] }, httpStatus: 200 };
      },
    });

    await runSync(ports);
    expect(balancePortsAreRequired).toBe(true);
    expect(calls).toBe(1);
  });

  it("claims one access for a connection with two balance calls and two transaction chains", async () => {
    let claims = 0;
    let balanceCalls = 0;
    let transactionCalls = 0;
    const accounts: ConnectionToSync["accounts"] = [
      {
        id: "invented-account-one",
        ebAccountUid: "invented-uid-one",
        product: null,
        resumeContinuationKey: null,
        resumeDateFrom: null,
      },
      {
        id: "invented-account-two",
        ebAccountUid: "invented-uid-two",
        product: null,
        resumeContinuationKey: null,
        resumeDateFrom: null,
      },
    ];
    const ports = unitPorts({
      listActiveConnections: async () => [
        { id: "invented-connection", lastSuccessfulSyncAt: null, consentValidUntil: new Date("2099-01-01T00:00:00Z"), institutionName: "Orbita", accounts },
      ],
      claimConnectionAccess: async () => {
        claims++;
        return { allowed: true };
      },
      fetchBalances: async () => {
        balanceCalls++;
        return { ok: true, body: { balances: [] }, httpStatus: 200 };
      },
      fetchPage: async () => {
        transactionCalls++;
        return { ok: true, body: { transactions: [] }, httpStatus: 200 };
      },
    });

    const result = await runSync(ports);
    expect(claims).toBe(1);
    expect(balanceCalls).toBe(2);
    expect(transactionCalls).toBe(2);
    expect(result.accessesClaimed).toBe(1);
  });
});

function unitPorts(
  overrides: Partial<SyncRunPorts> = {},
): SyncRunPorts & { failures: Parameters<SyncRunPorts["recordConnectionFailure"]>[0][] } {
  const failures: Parameters<SyncRunPorts["recordConnectionFailure"]>[0][] = [];
  const expiredWrites: string[] = [];
  const connection: ConnectionToSync = {
    id: "invented-connection",
    lastSuccessfulSyncAt: null,
    consentValidUntil: new Date("2099-01-01T00:00:00Z"),
    institutionName: "Orbita",
    accounts: [
      {
        id: "invented-account-id",
        ebAccountUid: "invented-account",
        product: "KARTA WYMYŚLONA",
        resumeContinuationKey: null,
        resumeDateFrom: null,
      },
    ],
  };
  return {
    failures,
    now: () => new Date("2034-03-04T05:06:07Z"),
    listActiveConnections: async () => [connection],
    markConnectionRejected: vi.fn(async () => {}),
    markConnectionExpired: async (id) => { expiredWrites.push(id); },
    claimConnectionAccess: async () => ({ allowed: true }),
    fetchBalances: async () => ({ ok: true, body: { balances: [] }, httpStatus: 200 }),
    storeAccountBalances: async () => {},
    fetchPage: async () => ({ ok: true, body: { transactions: [] }, httpStatus: 200 }),
    storeRawPayload: async () => ({ ok: true }),
    updateAccountResumeState: async () => {},
    recordConnectionFailure: async (failure) => {
      failures.push(structuredClone(failure));
    },
    createRun: async () => "invented-run",
    finishRun: async () => {},
    holdsEnabled: true,
    readHoldPools: async () => ({ holds: [], booked: [] }),
    pairHold: async () => {},
    readPendingHolds: async () => [],
    expireHolds: async () => {},
    ...overrides,
  };
}

let sql: Sql;
let server: Server;
let edgeCredentials: LocalEdgeCredentials;
let stubRequests: StubRequest[] = [];
let holdRequests: StubRequest[] = [];
let stubHandler: (request: StubRequest) => StubReply = ({ path }) =>
  path.endsWith("/balances")
    ? { body: { balances: [] } }
    : { body: { transactions: [] } };
const connectionIds = new Set<string>();
const runIds = new Set<string>();

beforeAll(async () => {
  sql = await connect();
  edgeCredentials = readLocalEdgeCredentials();
  const [existing] = await sql<{ count: number }[]>`
    select count(*)::int as count from public.bank_connections
  `;
  if ((existing?.count ?? 0) !== 0) {
    throw new Error("balances verification requires the empty isolated local test database");
  }

  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${STUB_PORT}`);
    const seen = { path: url.pathname, query: url.searchParams };
    const isHold = seen.query.get("transaction_status") === "HOLD";
    (isHold ? holdRequests : stubRequests).push(seen);
    const reply = isHold ? { body: { transactions: [] } } : stubHandler(seen);
    response.statusCode = reply.status ?? 200;
    response.setHeader("content-type", reply.contentType ?? "application/json");
    response.end(reply.rawBody ?? JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(STUB_PORT, "0.0.0.0", resolve);
  });
}, 30_000);

afterEach(async () => {
  for (const request of holdRequests) {
    expect(request.query.get("transaction_status")).toBe("HOLD");
    expect(request.query.get("date_from")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  }
  holdRequests = [];
  stubRequests = [];
  stubHandler = ({ path }) =>
    path.endsWith("/balances")
      ? { body: { balances: [] } }
      : { body: { transactions: [] } };
  if (!sql) return;
  for (const connectionId of connectionIds) {
    await sql`delete from public.transactions where account_id in (
      select id from public.accounts where connection_id = ${connectionId}
    )`;
    await sql`delete from public.balances where account_id in (
      select id from public.accounts where connection_id = ${connectionId}
    )`;
    await sql`delete from public.raw_payloads where connection_id = ${connectionId}`;
    await sql`delete from public.connection_accesses where connection_id = ${connectionId}`;
    await sql`delete from public.accounts where connection_id = ${connectionId}`;
    await sql`delete from public.bank_connections where id = ${connectionId}`;
  }
  for (const runId of runIds) {
    await sql`delete from public.sync_runs where id = ${runId}`;
  }
  connectionIds.clear();
  runIds.clear();
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (sql) await sql.end({ timeout: 5 });
});

interface AccountFixture {
  id: string;
  uid: string;
  name: string;
  product: string | null;
  currency: string;
}

async function insertFixture(
  accounts: { uid: string; name: string; product: string | null; currency: string; kind: string }[],
): Promise<{ connectionId: string; accounts: AccountFixture[] }> {
  const [connection] = await sql<{ id: string }[]>`
    insert into public.bank_connections
      (institution_name, eb_session_id, consent_valid_until, status)
    values (
      'Lazur',
      ${`invented-balance-session-${crypto.randomUUID()}`},
      '2038-01-01T00:00:00Z',
      'active'
    )
    returning id
  `;
  if (!connection) throw new Error("invented balance connection was not inserted");
  connectionIds.add(connection.id);

  const inserted: AccountFixture[] = [];
  for (const account of accounts) {
    const [row] = await sql<{ id: string }[]>`
      insert into public.accounts
        (connection_id, eb_account_uid, name, product, currency, kind)
      values (
        ${connection.id}, ${account.uid}, ${account.name}, ${account.product},
        ${account.currency}, ${account.kind}
      )
      returning id
    `;
    if (!row) throw new Error("invented balance account was not inserted");
    inserted.push({ id: row.id, ...account });
  }
  return { connectionId: connection.id, accounts: inserted };
}

async function callSync(): Promise<{ response: Response; body: Record<string, unknown> }> {
  const before = new Set((await sql<{ id: string }[]>`select id from public.sync_runs`).map((r) => r.id));
  const response = await fetch(`${edgeCredentials.functionsUrl}/sync`, {
    method: "POST",
    headers: {
      apikey: edgeCredentials.publishableKey,
      "x-finhub-sync-trigger": edgeCredentials.syncTriggerSecret,
    },
  });
  const body = (await response.json()) as Record<string, unknown>;
  for (const row of await sql<{ id: string }[]>`select id from public.sync_runs`) {
    if (!before.has(row.id)) runIds.add(row.id);
  }
  return { response, body };
}

describe("real Edge Function — AC1/4/15/32/33/34 and D1.6-A/B/C", () => {
  it("stores/upserts exact balances, raw responses and kind without overwriting bootstrap fields", async () => {
    const fixture = await insertFixture([
      {
        uid: "invented-card-both",
        name: "Pierwotna nazwa karty",
        product: "KARTA KREDYTOWA WYMYŚLONA",
        currency: "PLN",
        kind: "current",
      },
      {
        uid: "invented-current-both",
        name: "Pierwotny rachunek",
        product: "RACHUNEK BIEŻĄCY WYMYŚLONY",
        currency: "EUR",
        kind: "card",
      },
      {
        uid: "invented-card-one",
        name: "Pierwotna karta z jednym saldem",
        product: "VISA WYMYŚLONA",
        currency: "GBP",
        kind: "card",
      },
      {
        uid: "invented-empty-product",
        name: "Pierwotne konto bez produktu",
        product: null,
        currency: "USD",
        kind: "card",
      },
    ]);

    const balanceBodies = new Map<string, Record<string, unknown>>([
      [
        "invented-card-both",
        {
          name: "Nazwa z późniejszej odpowiedzi — nie nadpisuj",
          product: "RACHUNEK Z ODPOWIEDZI — NIE NADPISUJ",
          currency: "CHF",
          invented_unknown: { retained: true },
          balances: [
            inventedBalance("ITBD", "-12.34", "PLN", null),
            inventedBalance("CLBD", "999.99", "PLN", "2031-01-01"),
            inventedBalance("ITAV", "2718.28", "EUR", "2032-04-05"),
          ],
        },
      ],
      [
        "invented-current-both",
        {
          name: "Inna nazwa banku",
          product: "VISA Z ODPOWIEDZI",
          currency: "JPY",
          balances: [
            inventedBalance("ITBD", "20.00", "EUR", null),
            inventedBalance("ITAV", "21.00", "EUR", null),
          ],
        },
      ],
      [
        "invented-card-one",
        { balances: [inventedBalance("ITAV", "30.00", "GBP", "2032-06-07")] },
      ],
      ["invented-empty-product", { balances: [] }],
    ]);
    stubHandler = ({ path }) => {
      const match = /^\/accounts\/([^/]+)\/(balances|transactions)$/.exec(path);
      if (!match) return { status: 404, body: { error: "invented unknown path" } };
      return match[2] === "balances"
        ? { body: balanceBodies.get(match[1]!) }
        : { body: { transactions: [] } };
    };

    const first = await callSync();
    expect(first.response.status).toBe(200);
    expect(first.body).toMatchObject({ status: "completed", accessesClaimed: 1 });

    const accountsAfterFirst = await sql<
      { eb_account_uid: string; name: string; product: string | null; currency: string; kind: string }[]
    >`
      select eb_account_uid, name, product, currency::text, kind
      from public.accounts where connection_id = ${fixture.connectionId}
      order by eb_account_uid
    `;
    expect(accountsAfterFirst).toEqual([
      {
        eb_account_uid: "invented-card-both",
        name: "Pierwotna nazwa karty",
        product: "KARTA KREDYTOWA WYMYŚLONA",
        currency: "PLN",
        kind: "card",
      },
      {
        eb_account_uid: "invented-card-one",
        name: "Pierwotna karta z jednym saldem",
        product: "VISA WYMYŚLONA",
        currency: "GBP",
        kind: "current",
      },
      {
        eb_account_uid: "invented-current-both",
        name: "Pierwotny rachunek",
        product: "RACHUNEK BIEŻĄCY WYMYŚLONY",
        currency: "EUR",
        kind: "current",
      },
      {
        eb_account_uid: "invented-empty-product",
        name: "Pierwotne konto bez produktu",
        product: null,
        currency: "USD",
        kind: "current",
      },
    ]);

    const cardId = fixture.accounts.find((account) => account.uid === "invented-card-both")!.id;
    const firstBalances = await sql<
      { balance_type: string; amount_minor: string; currency: string; reference_date: string | null }[]
    >`
      select balance_type, amount_minor::text, currency::text, reference_date::text
      from public.balances where account_id = ${cardId}
      order by balance_type
    `;
    expect(firstBalances).toEqual([
      { balance_type: "ITAV", amount_minor: "271828", currency: "EUR", reference_date: "2032-04-05" },
      { balance_type: "ITBD", amount_minor: "-1234", currency: "PLN", reference_date: null },
    ]);
    const [rawCard] = await sql<{ payload: unknown; http_status: number; page_index: number }[]>`
      select payload, http_status, page_index from public.raw_payloads
      where connection_id = ${fixture.connectionId}
        and endpoint = '/accounts/invented-card-both/balances'
    `;
    expect(rawCard).toEqual({ payload: balanceBodies.get("invented-card-both"), http_status: 200, page_index: 0 });
    expect(await accessCount(fixture.connectionId)).toBe(1);

    balanceBodies.set("invented-card-both", {
      balances: [
        inventedBalance("ITBD", "-98.76", "PLN", null),
        inventedBalance("ITAV", "2222.22", "EUR", "2032-05-06"),
      ],
    });
    balanceBodies.set("invented-current-both", {
      balances: [
        inventedBalance("ITBD", "40.00", "EUR", null),
        inventedBalance("ITAV", "41.00", "EUR", null),
      ],
    });

    const second = await callSync();
    expect(second.response.status).toBe(200);
    const afterRepeat = await sql<
      { balance_type: string; amount_minor: string; currency: string; reference_date: string | null }[]
    >`
      select balance_type, amount_minor::text, currency::text, reference_date::text
      from public.balances where account_id = ${cardId}
      order by balance_type
    `;
    expect(afterRepeat).toEqual([
      { balance_type: "ITAV", amount_minor: "222222", currency: "EUR", reference_date: "2032-05-06" },
      { balance_type: "ITBD", amount_minor: "-9876", currency: "PLN", reference_date: null },
    ]);
    expect(await sql<{ count: number }[]>`
      select count(*)::int as count from public.balances where account_id = ${cardId}
    `).toEqual([{ count: 2 }]);
    expect(await accessCount(fixture.connectionId)).toBe(2);
    const paths = stubRequests.map(({ path }) => path);
    const uids = ["invented-card-both", "invented-current-both", "invented-card-one", "invented-empty-product"];
    const expectedPaths = uids.flatMap((uid) => [
      `/accounts/${uid}/balances`, `/accounts/${uid}/transactions`,
      `/accounts/${uid}/balances`, `/accounts/${uid}/transactions`,
    ]);
    expect([...paths].sort()).toEqual(expectedPaths.sort());
    for (const uid of uids) {
      expect(paths.filter((path) => path.startsWith(`/accounts/${uid}/`))).toEqual([
        `/accounts/${uid}/balances`, `/accounts/${uid}/transactions`,
        `/accounts/${uid}/balances`, `/accounts/${uid}/transactions`,
      ]);
    }
  });

  it("re-evaluates card kind on every run instead of leaving it sticky", async () => {
    const fixture = await insertFixture([
      {
        uid: "invented-nonsticky-card",
        name: "Wymyślona karta niestała",
        product: "MASTERCARD WYMYŚLONA",
        currency: "PLN",
        kind: "current",
      },
    ]);
    let responseBalances = [
      inventedBalance("ITBD", "10.00"),
      inventedBalance("ITAV", "5.00"),
    ];
    stubHandler = ({ path }) =>
      path.endsWith("/balances")
        ? { body: { balances: responseBalances } }
        : { body: { transactions: [] } };

    await callSync();
    expect(await accountKind(fixture.accounts[0]!.id)).toBe("card");
    responseBalances = [inventedBalance("ITAV", "4.00")];
    await callSync();
    expect(await accountKind(fixture.accounts[0]!.id)).toBe("current");
  });
});

describe("real Edge Function — AC4 and D1.6-F failure handling", () => {
  it("stores JSON and HTML refusals, derives neither, and still processes transactions and siblings", async () => {
    const fixture = await insertFixture([
      {
        uid: "invented-json-failure",
        name: "Konto awarii JSON",
        product: "KARTA WYMYŚLONA",
        currency: "PLN",
        kind: "card",
      },
      {
        uid: "invented-html-failure",
        name: "Konto awarii HTML",
        product: "KARTA WYMYŚLONA",
        currency: "PLN",
        kind: "card",
      },
      {
        uid: "invented-after-failures",
        name: "Konto po awariach",
        product: null,
        currency: "EUR",
        kind: "card",
      },
    ]);
    const jsonFailure = { error: "invented refusal", private_detail: "must stay raw only" };
    const htmlFailure = "<html>invented balance refusal</html>";
    stubHandler = ({ path }) => {
      if (path === "/accounts/invented-json-failure/balances") {
        return { status: 500, body: jsonFailure };
      }
      if (path === "/accounts/invented-html-failure/balances") {
        return { status: 502, rawBody: htmlFailure, contentType: "text/html" };
      }
      if (path === "/accounts/invented-after-failures/balances") {
        return { body: { balances: [inventedBalance("ITAV", "7.89", "EUR", null)] } };
      }
      return { body: { transactions: [] } };
    };

    const result = await callSync();
    expect(result.response.status).toBe(200);
    expect(result.body).toMatchObject({ status: "failed", accessesClaimed: 1 });
    const paths = stubRequests.map(({ path }) => path);
    const uids = ["invented-json-failure", "invented-html-failure", "invented-after-failures"];
    const expectedPaths = uids.flatMap((uid) => [
      `/accounts/${uid}/balances`, `/accounts/${uid}/transactions`,
    ]);
    expect([...paths].sort()).toEqual(expectedPaths.sort());
    for (const uid of uids) {
      expect(paths.filter((path) => path.startsWith(`/accounts/${uid}/`))).toEqual([
        `/accounts/${uid}/balances`, `/accounts/${uid}/transactions`,
      ]);
    }

    const rows = await sql<{ endpoint: string; payload: unknown; http_status: number }[]>`
      select endpoint, payload, http_status from public.raw_payloads
      where connection_id = ${fixture.connectionId} and endpoint like '%/balances'
      order by endpoint
    `;
    expect(rows).toEqual([
      {
        endpoint: "/accounts/invented-after-failures/balances",
        payload: { balances: [inventedBalance("ITAV", "7.89", "EUR", null)] },
        http_status: 200,
      },
      {
        endpoint: "/accounts/invented-html-failure/balances",
        payload: { raw_text: htmlFailure },
        http_status: 502,
      },
      {
        endpoint: "/accounts/invented-json-failure/balances",
        payload: jsonFailure,
        http_status: 500,
      },
    ]);
    expect(await sql<{ count: number }[]>`
      select count(*)::int as count from public.balances
      where account_id in (${fixture.accounts[0]!.id}, ${fixture.accounts[1]!.id})
    `).toEqual([{ count: 0 }]);
    expect(await accountKind(fixture.accounts[0]!.id)).toBe("card");
    expect(await accountKind(fixture.accounts[1]!.id)).toBe("card");
    expect(await accountKind(fixture.accounts[2]!.id)).toBe("current");
    const [connection] = await sql<{ last_error: string | null }[]>`
      select last_error from public.bank_connections where id = ${fixture.connectionId}
    `;
    // `last_error` is the connection's last failure, and the order the sync walks its accounts in is
    // the planner's (no ORDER BY: insertion order with fresh statistics, `eb_account_uid` order after a
    // truncate without ANALYZE). So the expectation is the last failing balances request the stub saw.
    const failureStatus: Record<string, number> = {
      "/accounts/invented-json-failure/balances": 500,
      "/accounts/invented-html-failure/balances": 502,
    };
    const lastFailing = paths.filter((path) => path in failureStatus).at(-1)!;
    expect(connection?.last_error).toBe(`http_${failureStatus[lastFailing]} ${lastFailing}`);
    expect(connection?.last_error).not.toContain("private_detail");
    expect(connection?.last_error).not.toContain("?");
    expect(await accessCount(fixture.connectionId)).toBe(1);
  });
});

async function accessCount(connectionId: string): Promise<number> {
  const [row] = await sql<{ count: number }[]>`
    select count(*)::int as count from public.connection_accesses
    where connection_id = ${connectionId}
  `;
  if (!row) throw new Error("balance access count failed");
  return row.count;
}

async function accountKind(accountId: string): Promise<string> {
  const [row] = await sql<{ kind: string }[]>`
    select kind from public.accounts where id = ${accountId}
  `;
  if (!row) throw new Error("balance account kind was not found");
  return row.kind;
}
