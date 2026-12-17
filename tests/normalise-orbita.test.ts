/** Step 2.1 verification. All bank pages and identifiers below are invented. */
import { createServer, type Server } from "node:http";
import type { Sql } from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { normaliseLazurPage } from "../supabase/functions/_shared/normalise/lazur.ts";
import { mapperFor } from "../supabase/functions/_shared/normalise/mapper.ts";
import { normaliseOrbitaPage } from "../supabase/functions/_shared/normalise/orbita.ts";
import { toUpsertRow } from "../supabase/functions/_shared/normalise/transaction.ts";
import { connect } from "./rls/support.ts";
import { ERROR_CLASS, errorClassOf } from "../supabase/functions/_shared/health/errorClass.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "./sync/local-edge-credentials.ts";

const context = {
  accountId: "11111111-1111-4111-8111-111111111111",
  rawPayloadId: "22222222-2222-4222-8222-222222222222",
};
function tx(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    entry_reference: `invented-orbita-${crypto.randomUUID()}`,
    booking_date: "2026-01-09",
    transaction_date: "2026-01-08",
    value_date: "2026-01-07",
    status: "BOOK",
    credit_debit_indicator: "DBIT",
    transaction_amount: { amount: "12.34", currency: "PLN" },
    creditor: { name: "Invented Creditor" },
    debtor: { name: "Invented Debtor" },
    remittance_information: ["Invented fallback", "Not the operation type"],
    bank_transaction_code: { code: "INVENTED_CODE" },
    ...overrides,
  };
}
function one(overrides: Record<string, unknown> = {}) {
  const result = normaliseOrbitaPage({ transactions: [tx(overrides)] }, context);
  expect(result.transactions).toHaveLength(1);
  return result.transactions[0]!;
}

describe("AC6 and D1 — bank-specific dates and common result", () => {
  it("resolves Orbita from value_date, while the same fields resolve Lazur from transaction_date", () => {
    const payload = { transactions: [tx()] };
    expect(normaliseOrbitaPage(payload, context).transactions[0]).toMatchObject({
      bookingDate: "2026-01-09", transactionDate: "2026-01-08", valueDate: "2026-01-07",
      transactionDateResolved: "2026-01-07",
    });
    expect(normaliseLazurPage(payload, context).transactions[0]?.transactionDateResolved).toBe("2026-01-08");
  });
  it("falls back to booking_date and stores absent bank date fields as null", () => {
    const row = one({ transaction_date: undefined, value_date: undefined });
    expect(row).toMatchObject({ bookingDate: "2026-01-09", transactionDate: null,
      valueDate: null, transactionDateResolved: "2026-01-09" });
  });
  it("uses the same upsert shape without category fields", () => {
    const row = toUpsertRow(one());
    expect(row).toMatchObject({ booking_date: "2026-01-09", value_date: "2026-01-07",
      transaction_date_resolved: "2026-01-07" });
    expect(row).not.toHaveProperty("category_id");
    expect(row).not.toHaveProperty("category_source");
  });
});

describe("AC9, AC10 and §7.2 — Orbita merchant, key and operation type", () => {
  it.each(["DBIT", "CRDT"])("prefers creditor for %s regardless of direction", (direction) => {
    expect(one({ credit_debit_indicator: direction })).toMatchObject({
      merchantDisplay: "Invented Creditor", merchantKey: "INVENTED CREDITOR",
      operationType: "INVENTED_CODE", direction,
    });
  });
  it.each([undefined, { name: "" }, "not an object", { name: null }])(
    "falls back to first remittance when creditor has no non-empty name (%j)", (creditor) => {
      expect(one({ creditor })).toMatchObject({ merchantDisplay: "Invented fallback",
        merchantKey: "INVENTED FALLBACK" });
    },
  );
  it("treats whitespace-only creditor.name as empty and uses remittance", () => {
    expect(one({ creditor: { name: "   \t " } }).merchantDisplay).toBe("Invented fallback");
  });
  it("keeps display as written and collapses each digit run and whitespace in the key", () => {
    expect(one({ creditor: { name: "  Invented\tShop 12345   Apt 67  " } })).toMatchObject({
      merchantDisplay: "  Invented\tShop 12345   Apt 67  ",
      merchantKey: "INVENTED SHOP # APT #",
    });
  });
  it.each([[], undefined])("stores null and counts missing merchant (%j)", (remittance) => {
    const result = normaliseOrbitaPage({ transactions: [tx({ creditor: undefined,
      remittance_information: remittance })] }, context);
    expect(result.transactions[0]).toMatchObject({ merchantDisplay: null, merchantKey: null });
    expect(result.withoutMerchantCount).toBe(1);
  });
  it("takes operation type only from bank_transaction_code.code", () => {
    expect(one({ bank_transaction_code: undefined }).operationType).toBeNull();
    expect(one({ bank_transaction_code: { code: "OTHER_CODE" } }).operationType).toBe("OTHER_CODE");
  });
});

describe("AC2, AC3, AC7, AC11 and AC42 adversarial rows", () => {
  it("excludes a 2025 value-date row even if booking_date is in 2026", () => {
    expect(normaliseOrbitaPage({ transactions: [tx({ value_date: "2025-12-31",
      booking_date: "2026-01-02" })] }, context).transactions).toEqual([]);
    expect(one({ value_date: "2026-01-01" }).transactionDateResolved).toBe("2026-01-01");
  });
  it.each(["PDNG", "HOLD"])("retains %s in raw only, never normalises", (status) => {
    expect(normaliseOrbitaPage({ transactions: [tx({ status })] }, context)).toEqual({
      transactions: [], withoutMerchantCount: 0,
    });
  });
  it("deduplicates one-page entry references and counts only the final missing merchant", () => {
    const result = normaliseOrbitaPage({ transactions: [
      tx({ entry_reference: "invented-duplicate", creditor: { name: "First" } }),
      tx({ entry_reference: "invented-duplicate", creditor: undefined, remittance_information: [] }),
    ] }, context);
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0]?.merchantDisplay).toBeNull();
    expect(result.withoutMerchantCount).toBe(1);
  });
  it("rejects excessive decimal precision rather than rounding a monetary value", () => {
    expect(() => one({ transaction_amount: { amount: "1.23456789", currency: "PLN" } })).toThrow();
  });
  it("keeps unsigned amount and direction separate", () => {
    expect(one({ credit_debit_indicator: "CRDT" })).toMatchObject({ amountMinor: 1234,
      direction: "CRDT" });
    expect(() => one({ credit_debit_indicator: "OTHER" })).toThrow();
  });
});

describe("D3 — mapper selection", () => {
  it("selects each bank explicitly and never falls back for an unknown name", () => {
    expect(mapperFor("Orbita")).toBe(normaliseOrbitaPage);
    expect(mapperFor("Lazur")).toBe(normaliseLazurPage);
    expect(() => mapperFor("Invented Bank")).toThrow();
  });
});

const stubPort = 54390;
let db: Sql;
let server: Server;
let credentials: LocalEdgeCredentials;
const fixtureConnections = new Set<string>();
const fixtureCategories = new Set<string>();
let baselineRuns = new Set<string>();
const responses = new Map<string, unknown>();
const firstTransactionDates = new Map<string, string | null>();

beforeAll(async () => {
  db = await connect();
  baselineRuns = new Set((await db<{ id: string }[]>`select id from public.sync_runs`).map(r => r.id));
  const [connectionCount] = await db<{ count: string }[]>`select count(*)::text as count from public.bank_connections`;
  if (connectionCount?.count !== "0") throw new Error("Refusing sync test: local bank_connections is not empty");
  credentials = readLocalEdgeCredentials();
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${stubPort}`);
    const path = url.pathname;
    if (path.endsWith("/transactions") && !firstTransactionDates.has(path)) {
      firstTransactionDates.set(path, url.searchParams.get("date_from"));
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(path.endsWith("/balances") ? { balances: [] } :
      responses.get(path) ?? { transactions: [] }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(stubPort, "0.0.0.0", resolve);
  });
}, 30_000);

afterEach(async () => {
  if (!db) return;
  responses.clear();
  firstTransactionDates.clear();
  for (const id of fixtureConnections) {
    await db`delete from public.transactions where account_id in
      (select id from public.accounts where connection_id = ${id})`;
    await db`delete from public.raw_payloads where connection_id = ${id}`;
    await db`delete from public.connection_accesses where connection_id = ${id}`;
    await db`delete from public.accounts where connection_id = ${id}`;
    await db`delete from public.bank_connections where id = ${id}`;
  }
  fixtureConnections.clear();
  for (const id of fixtureCategories) await db`delete from public.categories where id = ${id}`;
  fixtureCategories.clear();
  const rows = await db<{ id: string }[]>`select id from public.sync_runs`;
  for (const row of rows) if (!baselineRuns.has(row.id)) {
    await db`delete from public.sync_runs where id = ${row.id}`;
  }
});
afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (db) await db.end({ timeout: 5 });
});

async function connection(name: string, uid: string) {
  const [row] = await db<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status)
    values (${name}, ${`invented-session-${crypto.randomUUID()}`}, '2035-01-01T00:00:00Z', 'active')
    returning id`;
  fixtureConnections.add(row!.id);
  const [account] = await db<{ id: string }[]>`insert into public.accounts
    (connection_id, eb_account_uid, name, currency)
    values (${row!.id}, ${uid}, 'Invented account', 'PLN') returning id`;
  return { connectionId: row!.id, accountId: account!.id };
}

it("D3 end-to-end: Orbita fields land, unknown bank fails after raw storage, another connection completes", async () => {
  const orbitaUid = `invented-orbita-${crypto.randomUUID()}`;
  const unknownUid = `invented-unknown-${crypto.randomUUID()}`;
  const orbita = await connection("Orbita", orbitaUid);
  const unknown = await connection("Invented Bank", unknownUid);
  const orbitaEntry = `invented-entry-${crypto.randomUUID()}`;
  const noMerchantEntry = `invented-empty-merchant-${crypto.randomUUID()}`;
  const unknownEntry = `invented-entry-${crypto.randomUUID()}`;
  const orbitaPage = { transactions: [
    tx({ entry_reference: orbitaEntry, creditor: { name: "Invented creditor 123" } }),
    tx({ entry_reference: noMerchantEntry, creditor: undefined, remittance_information: [] }),
  ] };
  const unknownPage = { transactions: [tx({ entry_reference: unknownEntry })] };
  responses.set(`/accounts/${orbitaUid}/transactions`, orbitaPage);
  responses.set(`/accounts/${unknownUid}/transactions`, unknownPage);

  const response = await fetch(`${credentials.functionsUrl}/sync`, {
    method: "POST", headers: { apikey: credentials.publishableKey,
      "x-finhub-sync-trigger": credentials.syncTriggerSecret },
  });
  expect(response.status).toBe(200);
  expect((await response.json()) as Record<string, unknown>).toMatchObject({ status: "failed" });
  const [landed] = await db<{ booking_date: string; transaction_date: string;
    value_date: string; transaction_date_resolved: string; merchant_display: string;
    merchant_key: string; operation_type: string }[]>`
    select booking_date::text, transaction_date::text, value_date::text,
      transaction_date_resolved::text, merchant_display, merchant_key, operation_type
    from public.transactions where account_id = ${orbita.accountId} and entry_reference = ${orbitaEntry}`;
  expect(landed).toMatchObject({ booking_date: "2026-01-09",
    transaction_date: "2026-01-08", value_date: "2026-01-07",
    transaction_date_resolved: "2026-01-07",
    merchant_display: "Invented creditor 123", merchant_key: "INVENTED CREDITOR #",
    operation_type: "INVENTED_CODE" });
  const [noMerchant] = await db<{ merchant_display: string | null; merchant_key: string | null }[]>`
    select merchant_display, merchant_key from public.transactions
    where account_id = ${orbita.accountId} and entry_reference = ${noMerchantEntry}`;
  expect(noMerchant).toEqual({ merchant_display: null, merchant_key: null });
  const [unknownCount] = await db<{ count: string }[]>`select count(*)::text as count
    from public.transactions where account_id = ${unknown.accountId}`;
  expect(unknownCount?.count).toBe("0");
  const [raw] = await db<{ payload: unknown }[]>`select payload from public.raw_payloads
    where connection_id = ${unknown.connectionId} and endpoint = ${`/accounts/${unknownUid}/transactions`}`;
  expect(raw?.payload).toEqual(unknownPage);
  const [failed] = await db<{ last_error: string | null; last_successful_sync_at: Date | null }[]>`
    select last_error, last_successful_sync_at from public.bank_connections where id = ${unknown.connectionId}`;
  expect(failed?.last_error).toBe(`unexpected_error /accounts/${unknownUid}/transactions`);
  expect(failed?.last_successful_sync_at).toBeNull();
  const [succeeded] = await db<{ last_error: string | null; last_successful_sync_at: Date | null }[]>`
    select last_error, last_successful_sync_at from public.bank_connections where id = ${orbita.connectionId}`;
  expect(succeeded?.last_error).toBeNull();
  expect(succeeded?.last_successful_sync_at).not.toBeNull();
  const runs = await db<{ id: string; without_merchant_count: number;
    connection_outcomes: unknown }[]>`
    select id, without_merchant_count, connection_outcomes from public.sync_runs`;
  const [run] = runs.filter(r => !baselineRuns.has(r.id));
  expect(run?.without_merchant_count).toBe(1);
  expect(firstTransactionDates.get(`/accounts/${unknownUid}/transactions`)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(firstTransactionDates.get(`/accounts/${orbitaUid}/transactions`)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(run?.connection_outcomes).toEqual(expect.arrayContaining([
    { connection_id: unknown.connectionId, pages_fetched: 1,
      failures: [{ error_code: "unexpected_error", endpoint: `/accounts/${unknownUid}/transactions` }],
      windows: [{ endpoint: `/accounts/${unknownUid}/transactions`,
        date_from: firstTransactionDates.get(`/accounts/${unknownUid}/transactions`), resumed: false }] },
    { connection_id: orbita.connectionId, pages_fetched: 1, failures: [],
      windows: [{ endpoint: `/accounts/${orbitaUid}/transactions`,
        date_from: firstTransactionDates.get(`/accounts/${orbitaUid}/transactions`), resumed: false }] },
  ]));

  const [category] = await db<{ id: string }[]>`insert into public.categories
    (name, active, is_own_transfer)
    values (${`Invented category ${crypto.randomUUID()}`}, true, false) returning id`;
  fixtureCategories.add(category!.id);
  await db`update public.transactions set category_id = ${category!.id}, category_source = 'manual'
    where account_id = ${orbita.accountId} and entry_reference = ${orbitaEntry}`;
  responses.set(`/accounts/${orbitaUid}/transactions`, { transactions: [
    tx({ entry_reference: orbitaEntry, creditor: { name: "Invented changed creditor" },
      transaction_amount: { amount: "56.78", currency: "PLN" } }),
    tx({ entry_reference: noMerchantEntry, creditor: undefined, remittance_information: [] }),
  ] });
  const repeat = await fetch(`${credentials.functionsUrl}/sync`, {
    method: "POST", headers: { apikey: credentials.publishableKey,
      "x-finhub-sync-trigger": credentials.syncTriggerSecret,
      "content-type": "application/json" },
    body: JSON.stringify({ connection_id: orbita.connectionId }),
  });
  expect(repeat.status).toBe(200);
  expect((await repeat.json()) as Record<string, unknown>).toMatchObject({ status: "completed" });
  const rowsAfterRepeat = await db<{ amount_minor: string; merchant_display: string;
    category_id: string | null; category_source: string | null }[]>`
    select amount_minor::text, merchant_display, category_id, category_source
    from public.transactions where account_id = ${orbita.accountId} and entry_reference = ${orbitaEntry}`;
  expect(rowsAfterRepeat).toEqual([{
    amount_minor: "5678", merchant_display: "Invented changed creditor",
    category_id: category!.id, category_source: "manual",
  }]);
}, 30_000);


it.each([1, 2])("sync errors §6 C1/C2: %i normalisation throws persist account paths, without losing a sibling", async (badCount) => {
  const uids = Array.from({ length: 3 }, () => `invented-endpoint-${crypto.randomUUID()}`);
  const first = await connection("Orbita", uids[0]!);
  const accountIds = [first.accountId];
  for (const uid of uids.slice(1)) {
    const [account] = await db<{ id: string }[]>`insert into public.accounts
      (connection_id, eb_account_uid, name, currency)
      values (${first.connectionId}, ${uid}, 'Invented sibling', 'PLN') returning id`;
    accountIds.push(account!.id);
  }
  const expectedFailures = uids.slice(0, badCount).map(uid => ({
    error_code: "unexpected_error", endpoint: `/accounts/${uid}/transactions`,
  }));
  for (const [i, uid] of uids.entries()) {
    responses.set(`/accounts/${uid}/transactions`, { transactions: [tx(i < badCount
      ? { transaction_amount: { amount: "invented-invalid-amount", currency: "PLN" } }
      : {})] });
  }
  const response = await fetch(`${credentials.functionsUrl}/sync`, {
    method: "POST", headers: { apikey: credentials.publishableKey,
      "x-finhub-sync-trigger": credentials.syncTriggerSecret },
  });
  expect(response.status).toBe(200);
  // Wait for the sync's own completion before inspecting its durable writes.
  expect(await response.json()).toMatchObject({ status: "failed" });
  const rows = await db<{ connection_outcomes: Array<{
    connection_id: string; pages_fetched: number;
    failures: Array<{ error_code: string; endpoint: string }>;
  }> }[]>`select connection_outcomes from public.sync_runs where id not in
    (select id from public.sync_runs where id = any(${[...baselineRuns]}::uuid[]))`;
  expect(rows).toHaveLength(1);
  const outcome = rows[0]?.connection_outcomes.find(o => o.connection_id === first.connectionId);
  expect(outcome?.pages_fetched).toBe(3);
  expect(outcome?.failures).toHaveLength(badCount);
  expect(outcome?.failures).toEqual(expect.arrayContaining(expectedFailures));
  const [stored] = await db<{ last_error: string; last_successful_sync_at: Date | null }[]>`
    select last_error, last_successful_sync_at from public.bank_connections where id = ${first.connectionId}`;
  const lastFailure = outcome!.failures.at(-1)!;
  expect(stored?.last_error).toBe(`${lastFailure.error_code} ${lastFailure.endpoint}`);
  expect(errorClassOf(stored!.last_error)).toBe(ERROR_CLASS.UNKNOWN);
  expect(stored?.last_successful_sync_at).toBeNull();
  for (const [i, accountId] of accountIds.entries()) {
    const [count] = await db<{ count: number }[]>`select count(*)::integer as count
      from public.transactions where account_id = ${accountId}`;
    expect(count?.count).toBe(i < badCount ? 0 : 1);
    const [raw] = await db<{ count: number }[]>`select count(*)::integer as count
      from public.raw_payloads where connection_id = ${first.connectionId}
      and endpoint = ${`/accounts/${uids[i]}/transactions`}`;
    expect(raw?.count).toBe(1);
  }
});
