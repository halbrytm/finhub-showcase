/**
 * Independent verifier tests for spec step 1.5.
 *
 * Expectations come from AC3, AC6, AC7, AC8, AC10, AC11, AC31, AC42 and
 * decisions D1.5-A through D1.5-G. Every transaction value below is invented.
 * The HTTP test commits fixtures because the Edge Function uses another
 * database connection; afterEach removes every row it created. Unit-only tests
 * make no database changes.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";

import type { Sql } from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  deriveMerchantKey,
  NORMALISED_WINDOW_START,
  normaliseLazurPage,
} from "../supabase/functions/_shared/normalise/lazur.ts";
import {
  toUpsertRow,
  type NormalisedTransaction,
} from "../supabase/functions/_shared/normalise/transaction.ts";
import { connect } from "./rls/support.ts";
import {
  readLocalEdgeCredentials,
  type LocalEdgeCredentials,
} from "./sync/local-edge-credentials.ts";

const API_URL = "http://127.0.0.1:54321";
const STUB_PORT = 54390;

// Public local Supabase demo key, not a remote credential.
const SERVICE_ROLE_JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

const CONTEXT = {
  accountId: "11111111-1111-4111-8111-111111111111",
  rawPayloadId: "22222222-2222-4222-8222-222222222222",
};

interface InventedTransaction {
  booking_date?: string;
  transaction_date?: string;
  value_date?: string;
  entry_reference?: string;
  status?: string;
  transaction_amount?: { amount: unknown; currency?: unknown };
  credit_debit_indicator?: string;
  remittance_information?: unknown[];
  creditor?: { name?: unknown };
  debtor?: { name?: unknown };
}

function inventedTransaction(
  overrides: InventedTransaction = {},
): Record<string, unknown> {
  return {
    booking_date: "2026-04-06",
    transaction_date: "2026-04-05",
    value_date: "2026-04-04",
    entry_reference: `invented-entry-${crypto.randomUUID()}`,
    status: "BOOK",
    transaction_amount: { amount: "123.45", currency: "EUR" },
    credit_debit_indicator: "DBIT",
    remittance_information: ["Wymyślony sklep 123", "Zakup kartą"],
    ...overrides,
  };
}

function normaliseOne(overrides: InventedTransaction = {}): NormalisedTransaction {
  const result = normaliseLazurPage(
    { transactions: [inventedTransaction(overrides)] },
    CONTEXT,
  );
  expect(result.transactions).toHaveLength(1);
  return result.transactions[0]!;
}

describe("AC6 — Lazur dates are retained and resolved using the bank-specific rule", () => {
  it("retains all three received fields and resolves from transaction_date, not booking_date", () => {
    const row = normaliseOne({
      booking_date: "2026-03-09",
      transaction_date: "2026-03-07",
      value_date: "2026-03-08",
    });

    expect(row).toMatchObject({
      bookingDate: "2026-03-09",
      transactionDate: "2026-03-07",
      valueDate: "2026-03-08",
      transactionDateResolved: "2026-03-07",
    });
  });

  it("uses booking_date when transaction_date is absent (invented fixture-only path)", () => {
    const row = normaliseOne({
      booking_date: "2026-03-11",
      transaction_date: undefined,
      value_date: "2026-03-10",
    });

    expect(row.transactionDate).toBeNull();
    expect(row.bookingDate).toBe("2026-03-11");
    expect(row.transactionDateResolved).toBe("2026-03-11");
  });
});

describe("AC7 and D1.5-C — the named inclusive resolved-date window", () => {
  it("keeps the exact boundary and excludes the preceding day", () => {
    expect(NORMALISED_WINDOW_START).toBe("2026-01-01");

    const result = normaliseLazurPage(
      {
        transactions: [
          inventedTransaction({
            entry_reference: "invented-on-boundary",
            transaction_date: "2026-01-01",
          }),
          inventedTransaction({
            entry_reference: "invented-before-boundary",
            transaction_date: "2025-12-31",
          }),
        ],
      },
      CONTEXT,
    );

    expect(result.transactions.map((row) => row.entryReference)).toEqual([
      "invented-on-boundary",
    ]);
  });

  it("applies the window to the resolved fallback date rather than another bank date", () => {
    const result = normaliseLazurPage(
      {
        transactions: [
          inventedTransaction({
            entry_reference: "invented-fallback-in-window",
            transaction_date: undefined,
            booking_date: "2026-01-02",
            value_date: "2025-01-02",
          }),
        ],
      },
      CONTEXT,
    );

    expect(result.transactions[0]?.transactionDateResolved).toBe("2026-01-02");
  });
});

describe("AC42 — only BOOK is normalised", () => {
  it("drops every other status (invented fixture-only path)", () => {
    for (const status of ["PDNG", "RJCT", "CANC", "INFO", "OTHR", undefined]) {
      const result = normaliseLazurPage(
        { transactions: [inventedTransaction({ status })] },
        CONTEXT,
      );
      expect(result).toEqual({ transactions: [], withoutMerchantCount: 0 });
    }
  });
});

describe("AC8, AC10 and AC11 — merchant extraction and key", () => {
  it.each(["", "   ", "\t"])("treats a blank counterparty %j as absent on both directions", (blank) => {
    for (const [direction, party] of [["DBIT", "creditor"], ["CRDT", "debtor"]] as const) {
      const row = normaliseOne({
        credit_debit_indicator: direction,
        [party]: { name: blank },
        remittance_information: ["Wymyślony opis awaryjny", "Wymyślona operacja"],
      });
      expect(row.merchantDisplay).toBe("Wymyślony opis awaryjny");
      expect(row.operationType).toBe("Wymyślona operacja");
    }
  });

  it.each(["DBIT", "CRDT"] as const)("keeps a non-blank %s counterparty with surrounding spaces", (direction) => {
    const row = normaliseOne({
      credit_debit_indicator: direction,
      [direction === "DBIT" ? "creditor" : "debtor"]: { name: "  Wymyślony odbiorca  " },
      remittance_information: ["Wymyślony opis, który nie jest kontrahentem"],
    });
    expect(row.merchantDisplay).toBe("  Wymyślony odbiorca  ");
  });

  it("uses the creditor as merchant for a debit", () => {
    const row = normaliseOne({
      credit_debit_indicator: "DBIT",
      creditor: { name: "Wymyślony odbiorca" },
      remittance_information: ["Wymyślony tytuł obciążenia", "Płatność wymyślona"],
    });

    expect(row.merchantDisplay).toBe("Wymyślony odbiorca");
    expect(row.operationType).toBe("Płatność wymyślona");
  });

  it("uses the debtor as merchant for a credit", () => {
    const row = normaliseOne({
      credit_debit_indicator: "CRDT",
      debtor: { name: "Wymyślony nadawca" },
      remittance_information: ["Wymyślony tytuł uznania", "Przelew wymyślony"],
    });

    expect(row.merchantDisplay).toBe("Wymyślony nadawca");
    expect(row.operationType).toBe("Przelew wymyślony");
  });

  it("falls back to the first description element when neither counterparty is present", () => {
    const row = normaliseOne({ remittance_information: ["Wymyślony sklep kartowy"] });

    expect(row.merchantDisplay).toBe("Wymyślony sklep kartowy");
    expect(row.operationType).toBeNull();
  });

  it.each([
    {
      direction: "DBIT" as const,
      parties: { debtor: { name: "Niewłaściwa strona obciążenia" } },
    },
    {
      direction: "CRDT" as const,
      parties: { creditor: { name: "Niewłaściwa strona uznania" } },
    },
  ])("ignores a counterparty on the wrong side of a $direction", ({ direction, parties }) => {
    const row = normaliseOne({
      credit_debit_indicator: direction,
      remittance_information: ["Wymyślony opis awaryjny"],
      ...parties,
    });

    expect(row.merchantDisplay).toBe("Wymyślony opis awaryjny");
  });

  it("upper-cases letters", () => {
    expect(deriveMerchantKey("sklep alfa")).toBe("SKLEP ALFA");
  });

  it("replaces each whole run of digits with one #", () => {
    expect(deriveMerchantKey("SKLEP 12 / 345")).toBe("SKLEP # / #");
  });

  it("collapses all whitespace and trims the result (D1.5-D)", () => {
    expect(deriveMerchantKey("  SKLEP\t\tALFA\n BETA  ")).toBe("SKLEP ALFA BETA");
  });

  it("stores a missing merchant as null and counts it (invented fixture-only path)", () => {
    const result = normaliseLazurPage(
      {
        transactions: [
          inventedTransaction({
            entry_reference: "invented-empty-merchant",
            remittance_information: [""],
          }),
        ],
      },
      CONTEXT,
    );

    expect(result.transactions[0]).toMatchObject({
      merchantDisplay: null,
      merchantKey: null,
      operationType: null,
    });
    expect(result.withoutMerchantCount).toBe(1);
  });
});

describe("D1.5-A, D1.5-B, D1.5-E and D1.5-G — pure exact mapping", () => {
  it("is deterministic and does not mutate its page input", () => {
    const page = { transactions: [inventedTransaction()] };
    const before = structuredClone(page);

    expect(normaliseLazurPage(page, CONTEXT)).toEqual(normaliseLazurPage(page, CONTEXT));
    expect(page).toEqual(before);
  });

  it("contains no fetch, database call, clock, parseFloat or Number conversion", () => {
    const mapperPath = fileURLToPath(
      new URL("../supabase/functions/_shared/normalise/lazur.ts", import.meta.url),
    );
    const source = readFileSync(mapperPath, "utf8");
    const executableSource = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");

    expect(executableSource).not.toMatch(/\bfetch\s*\(/);
    // Supabase database calls have `.from("table")`; do not confuse them
    // with the pure built-in `Array.from(iterable)` used by the mapper.
    expect(executableSource).not.toMatch(/\.from\s*\(\s*["'`]/);
    expect(executableSource).not.toMatch(/\b(?:Date\.now|new\s+Date)\s*\(/);
    expect(executableSource).not.toMatch(/\bparseFloat\s*\(/);
    expect(executableSource).not.toMatch(/\bNumber\s*\(/);
  });

  it("turns the exact decimal text into minor units without using its sign for direction", () => {
    const debit = normaliseOne({
      transaction_amount: { amount: "00012.30", currency: "CZK" },
      credit_debit_indicator: "DBIT",
    });
    const credit = normaliseOne({
      transaction_amount: { amount: "12.30", currency: "USD" },
      credit_debit_indicator: "CRDT",
    });

    expect(debit).toMatchObject({ amountMinor: 1230, currency: "CZK", direction: "DBIT" });
    expect(credit).toMatchObject({ amountMinor: 1230, currency: "USD", direction: "CRDT" });
  });

  it.each(["12.3", "12.345", "-12.30", ""])(
    "throws instead of coercing malformed amount text %j",
    (amount) => {
      expect(() =>
        normaliseLazurPage(
          { transactions: [inventedTransaction({ transaction_amount: { amount, currency: "PLN" } })] },
          CONTEXT,
        ),
      ).toThrow();
    },
  );

  it("throws when the amount is a JSON number rather than text", () => {
    expect(() =>
      normaliseLazurPage(
        {
          transactions: [
            inventedTransaction({ transaction_amount: { amount: 12.3, currency: "PLN" } }),
          ],
        },
        CONTEXT,
      ),
    ).toThrow();
  });

  it("refuses validly shaped minor units that exceed Number's exact range", () => {
    // 9,007,199,254,740,993 minor units fits Postgres bigint but is one
    // above JavaScript's largest exactly representable integer. D1.5-B says
    // an exact text amount must not pass through an inexact representation.
    expect(() =>
      normaliseLazurPage(
        {
          transactions: [
            inventedTransaction({
              transaction_amount: { amount: "90071992547409.93", currency: "PLN" },
            }),
          ],
        },
        CONTEXT,
      ),
    ).toThrow(/exact integer range/);
  });

  it("reads currency from each payload rather than assuming PLN", () => {
    expect(normaliseOne({ transaction_amount: { amount: "1.00", currency: "GBP" } }).currency).toBe(
      "GBP",
    );
  });
});

describe("AC3 and AC31 — duplicate handling and the exact upsert object", () => {
  it("keeps one same-page duplicate and lets the last occurrence win", () => {
    const result = normaliseLazurPage(
      {
        transactions: [
          inventedTransaction({
            entry_reference: "invented-duplicate",
            transaction_amount: { amount: "1.00", currency: "PLN" },
            remittance_information: ["Pierwsza wersja"],
          }),
          inventedTransaction({
            entry_reference: "invented-duplicate",
            transaction_amount: { amount: "2.00", currency: "PLN" },
            remittance_information: ["Ostatnia wersja"],
          }),
        ],
      },
      CONTEXT,
    );

    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0]).toMatchObject({
      amountMinor: 200,
      merchantDisplay: "Ostatnia wersja",
    });
  });

  it("never puts category_id or category_source in the object sent to upsert", () => {
    const upsert = toUpsertRow(normaliseOne());

    expect(upsert).not.toHaveProperty("category_id");
    expect(upsert).not.toHaveProperty("category_source");
  });
});

describe("adversarial page shapes", () => {
  it.each([{}, { transactions: [] }, { transactions: null }, null])(
    "treats an empty or missing transactions array as an empty page",
    (page) => {
      expect(normaliseLazurPage(page, CONTEXT)).toEqual({
        transactions: [],
        withoutMerchantCount: 0,
      });
    },
  );
});

let sql: Sql;
let server: Server | undefined;
let replyBody: unknown = { transactions: [] };
let holdRequests: URL[] = [];
let endToEndSkipReason: string | null = null;
let edgeCredentials: LocalEdgeCredentials;
const createdConnectionIds = new Set<string>();
const createdCategoryIds = new Set<string>();
const createdRunIds = new Set<string>();

beforeAll(async () => {
  sql = await connect();
  edgeCredentials = readLocalEdgeCredentials();
  const [existing] = await sql<{ count: string }[]>`
    select count(*)::text as count from public.bank_connections
  `;
  if (Number(existing?.count ?? "0") > 0) {
    endToEndSkipReason =
      "end-to-end sync skipped: the local database contains a bank connection this test did not " +
      "create, and the sync intentionally processes every active connection. Run this block only " +
      "against an empty isolated test database; refusing prevents PSD2 access use and fixture writes " +
      "against the owner's connection.";
    // Vitest suppresses console output from a green suite by default. Write
    // directly so the safety skip and its remedy remain visible in the
    // required `npm test -- normalise-lazur` output.
    process.stderr.write(`[normalise-lazur] ${endToEndSkipReason}\n`);
    return;
  }
  const createdServer = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${STUB_PORT}`);
    const path = url.pathname;
    const isHold = url.searchParams.get("transaction_status") === "HOLD";
    if (isHold) holdRequests.push(url);
    response.statusCode = 200;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(path.endsWith("/balances") ? { balances: [] }
      : isHold ? { transactions: [] } : replyBody));
  });
  server = createdServer;
  await new Promise<void>((resolve, reject) => {
    createdServer.once("error", reject);
    createdServer.listen(STUB_PORT, "0.0.0.0", resolve);
  });
}, 30_000);

beforeEach(() => {
  replyBody = { transactions: [] };
  holdRequests = [];
});

afterEach(async () => {
  for (const request of holdRequests) {
    expect(request.pathname).toMatch(/^\/accounts\/.+\/transactions$/);
    expect(request.searchParams.get("transaction_status")).toBe("HOLD");
    expect(request.searchParams.get("date_from")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  }
  if (!sql) return;

  for (const connectionId of createdConnectionIds) {
    await sql`delete from public.transactions where account_id in (
      select id from public.accounts where connection_id = ${connectionId}
    )`;
    await sql`delete from public.raw_payloads where connection_id = ${connectionId}`;
    await sql`delete from public.connection_accesses where connection_id = ${connectionId}`;
    await sql`delete from public.accounts where connection_id = ${connectionId}`;
    await sql`delete from public.bank_connections where id = ${connectionId}`;
  }
  for (const categoryId of createdCategoryIds) {
    await sql`delete from public.categories where id = ${categoryId}`;
  }
  for (const runId of createdRunIds) {
    await sql`delete from public.sync_runs where id = ${runId}`;
  }

  createdConnectionIds.clear();
  createdCategoryIds.clear();
  createdRunIds.clear();
});

afterAll(async () => {
  const activeServer = server;
  if (activeServer) {
    await new Promise<void>((resolve) => activeServer.close(() => resolve()));
  }
  if (sql) await sql.end({ timeout: 5 });
});

async function insertEdgeFixture(): Promise<{
  connectionId: string;
  accountId: string;
  accountUid: string;
}> {
  const accountUid = `invented-account-${crypto.randomUUID()}`;
  const [connection] = await sql<{ id: string }[]>`
    insert into public.bank_connections
      (institution_name, eb_session_id, consent_valid_until, status)
    values (
      'Lazur',
      ${`invented-session-${crypto.randomUUID()}`},
      '2035-01-01T00:00:00Z',
      'active'
    )
    returning id
  `;
  if (!connection) throw new Error("invented connection was not inserted");
  createdConnectionIds.add(connection.id);

  const [account] = await sql<{ id: string }[]>`
    insert into public.accounts
      (connection_id, eb_account_uid, name, product, currency, kind)
    values (
      ${connection.id}, ${accountUid}, 'Konto wymyślone', 'Produkt wymyślony', 'PLN', 'current'
    )
    returning id
  `;
  if (!account) throw new Error("invented account was not inserted");
  return { connectionId: connection.id, accountId: account.id, accountUid };
}

async function callSync(): Promise<Response> {
  const before = new Set(
    (await sql<{ id: string }[]>`select id from public.sync_runs`).map((row) => row.id),
  );
  const response = await fetch(`${edgeCredentials.functionsUrl}/sync`, {
    method: "POST",
    headers: {
      apikey: edgeCredentials.publishableKey,
      "x-finhub-sync-trigger": edgeCredentials.syncTriggerSecret,
    },
  });
  const after = await sql<{ id: string }[]>`select id from public.sync_runs`;
  for (const run of after) {
    if (!before.has(run.id)) createdRunIds.add(run.id);
  }
  return response;
}

async function postTransactionUpsert(row: Record<string, unknown>): Promise<Response> {
  return fetch(`${API_URL}/rest/v1/transactions?on_conflict=account_id%2Centry_reference`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${SERVICE_ROLE_JWT}`,
      apikey: SERVICE_ROLE_JWT,
      "content-type": "application/json",
      prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify([row]),
  });
}

describe("AC3 and AC31 at the real PostgREST upsert boundary", () => {
  it("updates payload columns without duplicating the row or replacing its manual category", async () => {
    const fixture = await insertEdgeFixture();
    const entryReference = "invented-repeat-through-postgrest";
    const firstPayload = {
      transactions: [
        inventedTransaction({
          entry_reference: entryReference,
          transaction_amount: { amount: "10.00", currency: "EUR" },
          remittance_information: ["Wymyślony pierwszy opis"],
        }),
      ],
    };
    const [firstRaw] = await sql<{ id: string }[]>`
      insert into public.raw_payloads
        (connection_id, endpoint, page_index, payload, http_status)
      values (
        ${fixture.connectionId},
        ${`/accounts/${fixture.accountUid}/transactions`},
        0,
        ${sql.json(JSON.parse(JSON.stringify(firstPayload)))},
        200
      )
      returning id
    `;
    if (!firstRaw) throw new Error("invented first raw page was not inserted");

    const [firstRow] = normaliseLazurPage(firstPayload, {
      accountId: fixture.accountId,
      rawPayloadId: firstRaw.id,
    }).transactions;
    if (!firstRow) throw new Error("invented first transaction was not normalised");
    expect((await postTransactionUpsert(toUpsertRow(firstRow))).ok).toBe(true);

    const [category] = await sql<{ id: string }[]>`
      insert into public.categories (name, active, is_own_transfer)
      values (${`Kategoria wymyślona ${crypto.randomUUID()}`}, true, false)
      returning id
    `;
    if (!category) throw new Error("invented category was not inserted");
    createdCategoryIds.add(category.id);
    await sql`
      update public.transactions
      set category_id = ${category.id}, category_source = 'manual'
      where account_id = ${fixture.accountId} and entry_reference = ${entryReference}
    `;

    const secondPayload = {
      transactions: [
        inventedTransaction({
          entry_reference: entryReference,
          transaction_amount: { amount: "11.11", currency: "GBP" },
          remittance_information: ["Wymyślony opis zmieniony przez bank"],
        }),
      ],
    };
    const [secondRaw] = await sql<{ id: string }[]>`
      insert into public.raw_payloads
        (connection_id, endpoint, page_index, payload, http_status)
      values (
        ${fixture.connectionId},
        ${`/accounts/${fixture.accountUid}/transactions`},
        0,
        ${sql.json(JSON.parse(JSON.stringify(secondPayload)))},
        200
      )
      returning id
    `;
    if (!secondRaw) throw new Error("invented second raw page was not inserted");

    const [secondRow] = normaliseLazurPage(secondPayload, {
      accountId: fixture.accountId,
      rawPayloadId: secondRaw.id,
    }).transactions;
    if (!secondRow) throw new Error("invented second transaction was not normalised");
    expect((await postTransactionUpsert(toUpsertRow(secondRow))).ok).toBe(true);

    const rows = await sql<
      {
        amount_minor: string;
        currency: string;
        description_raw: string | null;
        category_id: string | null;
        category_source: string | null;
      }[]
    >`
      select amount_minor::text, currency, description_raw, category_id, category_source
      from public.transactions
      where account_id = ${fixture.accountId} and entry_reference = ${entryReference}
    `;

    expect(rows).toEqual([
      {
        amount_minor: "1111",
        currency: "GBP",
        description_raw: "Wymyślony opis zmieniony przez bank",
        category_id: category.id,
        category_source: "manual",
      },
    ]);
  });
});

describe("real sync wiring — raw retention, dedup, category safety and run total", () => {
  it("retains filtered rows raw, upserts repeats, preserves manual category, and counts empty merchants", async ({
    skip,
  }) => {
    if (endToEndSkipReason !== null) skip(endToEndSkipReason);

    const fixture = await insertEdgeFixture();
    const retainedEntry = "invented-retained-entry";
    const emptyMerchantEntry = "invented-empty-entry";
    const beforeWindowEntry = "invented-before-window";
    const pendingEntry = "invented-pending-entry";

    const firstPage = {
      invented_top_level: { retained: true },
      transactions: [
        inventedTransaction({
          entry_reference: retainedEntry,
          transaction_amount: { amount: "10.00", currency: "EUR" },
          remittance_information: ["Sklep wymyślony 10", "Pierwszy opis"],
        }),
        inventedTransaction({
          entry_reference: emptyMerchantEntry,
          transaction_date: undefined,
          booking_date: "2026-01-01",
          transaction_amount: { amount: "2.00", currency: "PLN" },
          remittance_information: [""],
        }),
        inventedTransaction({
          entry_reference: beforeWindowEntry,
          transaction_date: "2025-12-31",
        }),
        inventedTransaction({ entry_reference: pendingEntry, status: "PDNG" }),
      ],
    };
    replyBody = firstPage;

    const firstResponse = await callSync();
    expect(firstResponse.status).toBe(200);

    const firstRows = await sql<
      {
        entry_reference: string;
        amount_minor: string;
        currency: string;
        transaction_date: string | null;
        transaction_date_resolved: string;
      }[]
    >`
      select entry_reference, amount_minor::text, currency,
             transaction_date::text, transaction_date_resolved::text
      from public.transactions
      where account_id = ${fixture.accountId}
      order by entry_reference
    `;
    const [firstRaw] = await sql<{ payload: unknown }[]>`
      select payload from public.raw_payloads
      where connection_id = ${fixture.connectionId}
        and endpoint = ${`/accounts/${fixture.accountUid}/transactions`}
    `;
    const [firstRun] = await sql<{ without_merchant_count: number }[]>`
      select without_merchant_count from public.sync_runs order by started_at desc limit 1
    `;

    expect(firstRows).toHaveLength(2);
    expect(firstRows).toContainEqual({
      entry_reference: emptyMerchantEntry,
      amount_minor: "200",
      currency: "PLN",
      transaction_date: null,
      transaction_date_resolved: "2026-01-01",
    });
    expect(firstRows).toContainEqual(
      expect.objectContaining({
        entry_reference: retainedEntry,
        amount_minor: "1000",
        currency: "EUR",
      }),
    );
    expect(firstRows.some((row) => row.entry_reference === beforeWindowEntry)).toBe(false);
    expect(firstRows.some((row) => row.entry_reference === pendingEntry)).toBe(false);
    expect(firstRaw?.payload).toEqual(firstPage);
    expect(firstRun?.without_merchant_count).toBe(1);

    const [category] = await sql<{ id: string }[]>`
      insert into public.categories (name, active, is_own_transfer)
      values (${`Kategoria wymyślona ${crypto.randomUUID()}`}, true, false)
      returning id
    `;
    if (!category) throw new Error("invented category was not inserted");
    createdCategoryIds.add(category.id);
    await sql`
      update public.transactions
      set category_id = ${category.id}, category_source = 'manual'
      where account_id = ${fixture.accountId} and entry_reference = ${retainedEntry}
    `;

    const secondPage = structuredClone(firstPage);
    secondPage.transactions[0] = inventedTransaction({
      entry_reference: retainedEntry,
      transaction_amount: { amount: "11.11", currency: "GBP" },
      remittance_information: ["Sklep wymyślony 11", "Opis zmieniony przez bank"],
    });
    replyBody = secondPage;

    const secondResponse = await callSync();
    expect(secondResponse.status).toBe(200);

    const rowsAfterRepeat = await sql<
      {
        entry_reference: string;
        amount_minor: string;
        currency: string;
        category_id: string | null;
        category_source: string | null;
        description_raw: string | null;
      }[]
    >`
      select entry_reference, amount_minor::text, currency, category_id,
             category_source, description_raw
      from public.transactions
      where account_id = ${fixture.accountId}
      order by entry_reference
    `;
    const retainedAfterRepeat = rowsAfterRepeat.find(
      (row) => row.entry_reference === retainedEntry,
    );
    const rawsAfterRepeat = await sql<{ endpoint: string; payload: unknown }[]>`
      select endpoint, payload from public.raw_payloads
      where connection_id = ${fixture.connectionId}
      order by fetched_at, endpoint
    `;
    const [secondRun] = await sql<{ without_merchant_count: number }[]>`
      select without_merchant_count from public.sync_runs order by started_at desc limit 1
    `;

    expect(rowsAfterRepeat).toHaveLength(2);
    expect(retainedAfterRepeat).toMatchObject({
      amount_minor: "1111",
      currency: "GBP",
      category_id: category.id,
      category_source: "manual",
      description_raw: "Sklep wymyślony 11 / Opis zmieniony przez bank",
    });
    expect(rawsAfterRepeat).toEqual([
      { endpoint: `/accounts/${fixture.accountUid}/balances`, payload: { balances: [] } },
      { endpoint: `/accounts/${fixture.accountUid}/transactions`, payload: firstPage },
      { endpoint: `/accounts/${fixture.accountUid}/transactions/holds`, payload: { transactions: [] } },
      { endpoint: `/accounts/${fixture.accountUid}/balances`, payload: { balances: [] } },
      { endpoint: `/accounts/${fixture.accountUid}/transactions`, payload: secondPage },
      { endpoint: `/accounts/${fixture.accountUid}/transactions/holds`, payload: { transactions: [] } },
    ]);
    expect(holdRequests).toHaveLength(2);
    expect(secondRun?.without_merchant_count).toBe(1);
  });
});
