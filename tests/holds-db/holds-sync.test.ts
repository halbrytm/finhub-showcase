/** AC4a against the real local sync/upsert and an invented in-process bank. */
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { connect } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";

let sql: Sql;
let server: Server;
let credentials: LocalEdgeCredentials;
let bookedRef = "";
let bookedDate = "";
let uid = "";
const port = 54390;

function day(ago: number) {
  const date = new Date();
  date.setUTCHours(12, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() - ago);
  return date.toISOString().slice(0, 10);
}

beforeAll(async () => {
  sql = await connect();
  credentials = readLocalEdgeCredentials();
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
    response.setHeader("content-type", "application/json");
    if (url.pathname.endsWith("/balances")) {
      response.end(JSON.stringify({ balances: [] }));
    } else if (url.searchParams.get("transaction_status") === "HOLD") {
      response.end(JSON.stringify({ transactions: [] }));
    } else {
      response.end(JSON.stringify({ transactions: [{
        entry_reference: bookedRef, status: "BOOK", booking_date: bookedDate,
        transaction_date: bookedDate,
        transaction_amount: { amount: "43.21", currency: "PLN" },
        credit_debit_indicator: "DBIT", remittance_information: ["Invented renamed paper shop"],
      }] }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", resolve);
  });
}, 30_000);
afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (sql) await sql.end({ timeout: 5 });
});

describe("job 5 step 2.2 real sync", () => {
  it("AC4a: re-delivery of the booked entry preserves all four carries", async () => {
    uid = `invented-carry-${crypto.randomUUID()}`;
    bookedRef = `invented-book-${crypto.randomUUID()}`;
    bookedDate = day(1);
    const holdDate = day(2);
    let connection = "";
    let category = "";
    const priorRunIds = (await sql<{ id: string }[]>`select id from public.sync_runs`).map(row => row.id);
    try {
      await sql`update private.carry_settings set carry = true`;
      const [cat] = await sql<{ id: string }[]>`insert into public.categories (name)
        values (${`Invented paper category ${crypto.randomUUID()}`}) returning id`;
      const categoryId = cat!.id;
      category = categoryId;
      const [conn] = await sql<{ id: string }[]>`insert into public.bank_connections
        (institution_name, eb_session_id, consent_valid_until, status)
        values ('Lazur', ${`invented-session-${crypto.randomUUID()}`}, '2035-01-01T00:00:00Z', 'active') returning id`;
      connection = conn!.id;
      const [account] = await sql<{ id: string }[]>`insert into public.accounts
        (connection_id, eb_account_uid, name, currency)
        values (${connection}, ${uid}, 'Invented test account', 'PLN') returning id`;
      const [payload] = await sql<{ id: string }[]>`insert into public.raw_payloads
        (connection_id, endpoint, page_index, payload, http_status)
        values (${connection}, ${`/accounts/${uid}/transactions`}, 0, ${sql.json({ transactions: [] })}, 200)
        returning id`;
      const [hold] = await sql<{ id: string }[]>`insert into public.transactions
        (account_id, entry_reference, transaction_date, transaction_date_resolved, status,
         amount_minor, currency, direction, raw_payload_id, category_id, category_source, excluded_from_totals)
        values (${account!.id}, ${`invented-hold-${crypto.randomUUID()}`}, ${holdDate}, ${holdDate},
          'HOLD', 4321, 'PLN', 'DBIT', ${payload!.id}, ${categoryId}, 'manual', true) returning id`;
      const [booked] = await sql<{ id: string }[]>`insert into public.transactions
        (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status,
         amount_minor, currency, direction, raw_payload_id)
        values (${account!.id}, ${bookedRef}, ${bookedDate}, ${bookedDate}, ${bookedDate},
          'BOOK', 4321, 'PLN', 'DBIT', ${payload!.id}) returning id`;
      const inventedMember = crypto.randomUUID();
      const carriedInstant = `${holdDate}T10:00:00Z`;
      await sql`update public.transactions set inserted_at = ${carriedInstant} where id = ${hold!.id}`;
      await sql`insert into public.transaction_comments (transaction_id, body, updated_by)
        values (${hold!.id}, 'Invented sync note', ${inventedMember})`;
      await sql`insert into public.transaction_cleared (user_id, transaction_id, cleared_at)
        values (${inventedMember}, ${hold!.id}, ${carriedInstant})`;
      await sql.begin(async tx => {
        await tx`set local role service_role`;
        await tx`select public.pair_hold(${hold!.id}::uuid, ${booked!.id}::uuid)`;
      });
      const [before] = await sql<{ category_id: string; category_source: string; excluded_from_totals: boolean;
        transaction_date_resolved: string; description_raw: string | null }[]>`
        select category_id, category_source, excluded_from_totals, transaction_date_resolved::text,
          description_raw from public.transactions where id = ${booked!.id}`;
      expect(before).toMatchObject({ category_id: categoryId, category_source: "manual",
        excluded_from_totals: true, transaction_date_resolved: holdDate });
      const [beforeJob2] = await sql<{ inserted_at: string }[]>`
        select inserted_at::text from public.transactions where id = ${booked!.id}`;
      const [beforeComment] = await sql<{ body: string; updated_by: string }[]>`
        select body, updated_by from public.transaction_comments where transaction_id = ${booked!.id}`;
      const beforeCleared = await sql<{ user_id: string; cleared_at: string }[]>`
        select user_id, cleared_at::text from public.transaction_cleared where transaction_id = ${booked!.id}`;
      expect(new Date(beforeJob2!.inserted_at).toISOString()).toBe(new Date(carriedInstant).toISOString());
      expect(beforeComment).toEqual({ body: 'Invented sync note', updated_by: inventedMember });
      expect(beforeCleared).toEqual([{ user_id: inventedMember, cleared_at: beforeJob2!.inserted_at }]);
      const response = await fetch(`${credentials.functionsUrl}/sync`, {
        method: "POST",
        headers: { apikey: credentials.publishableKey,
          "x-finhub-sync-trigger": credentials.syncTriggerSecret, "content-type": "application/json" },
        body: JSON.stringify({ connection_id: connection }),
      });
      const result = await response.json() as { status?: string };
      expect(response.status).toBe(200);
      expect(result.status).toBe("completed");
      const [after] = await sql<typeof before[]>`select category_id, category_source,
        excluded_from_totals, transaction_date_resolved::text, description_raw
        from public.transactions where id = ${booked!.id}`;
      expect(after).toMatchObject({ category_id: categoryId, category_source: "manual",
        excluded_from_totals: true, transaction_date_resolved: holdDate });
      expect(after?.description_raw).not.toBe(before?.description_raw);
      const [afterJob2] = await sql<{ inserted_at: string }[]>`
        select inserted_at::text from public.transactions where id = ${booked!.id}`;
      const [afterComment] = await sql<{ body: string; updated_by: string }[]>`
        select body, updated_by from public.transaction_comments where transaction_id = ${booked!.id}`;
      const afterCleared = await sql<{ user_id: string; cleared_at: string }[]>`
        select user_id, cleared_at::text from public.transaction_cleared where transaction_id = ${booked!.id}`;
      expect(afterJob2).toEqual(beforeJob2);
      expect(afterComment).toEqual(beforeComment);
      expect(afterCleared).toEqual(beforeCleared);
    } finally {
      if (connection) {
        await sql`delete from public.transactions where account_id in (select id from public.accounts where connection_id = ${connection})`;
        await sql`delete from public.raw_payloads where connection_id = ${connection}`;
        await sql`delete from public.connection_accesses where connection_id = ${connection}`;
        await sql`delete from public.accounts where connection_id = ${connection}`;
        await sql`delete from public.bank_connections where id = ${connection}`;
      }
      await sql`delete from public.sync_runs where id <> all(${priorRunIds}::uuid[])`;
      await sql`update private.carry_settings set carry = false`;
      if (category) await sql`delete from public.categories where id = ${category}`;
    }
  });
});
