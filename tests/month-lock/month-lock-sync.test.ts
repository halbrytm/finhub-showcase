/** Soft close AC3: the running Edge Function against an invented in-process bank.
 * This file uses the same fixed local stub port as the existing sync suite;
 * Vitest runs files serially. All committed fixtures are explicitly removed.
 */
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql } from "postgres";
import { connect } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";

let sql: Sql;
let server: Server;
let credentials: LocalEdgeCredentials;
const STUB_PORT = 54390;
const rows: unknown[] = [];

beforeAll(async () => {
  sql = await connect();
  credentials = readLocalEdgeCredentials();
  server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(request.url?.endsWith("/balances")
      ? { balances: [] }
      : { transactions: rows }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(STUB_PORT, "0.0.0.0", resolve);
  });
}, 30_000);
afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (sql) await sql.end({ timeout: 5 });
});

it("AC3: a late known-merchant row in a closed month is categorised like its open-month twin", async () => {
  const suffix = [...crypto.randomUUID().replaceAll("-", "").slice(0, 8)]
    .map((digit) => String.fromCharCode(65 + Number.parseInt(digit, 16))).join("");
  const merchant = `VERIFIER LOCK SHOP ${suffix}`;
  const mixedMerchant = `VERIFIER MIXED SHOP ${suffix}`;
  const askMerchant = `VERIFIER ASK SHOP ${suffix}`;
  const session = `invented-lock-session-${crypto.randomUUID()}`;
  const uid = `invented-lock-account-${crypto.randomUUID()}`;
  const closedRef = `invented-closed-${crypto.randomUUID()}`;
  const openRef = `invented-open-${crypto.randomUUID()}`;
  const mixedRef = `invented-mixed-${crypto.randomUUID()}`;
  const askRef = `invented-ask-${crypto.randomUUID()}`;
  let connectionId: string | undefined;
  let categoryId: string | undefined;
  let closedMonth: string | undefined;
  let runId: string | undefined;
  const passName = "soft_close_categorise_skipped_rows";
  const markerExisted = (await sql`select name from private.one_time_passes where name = ${passName}`).length > 0;
  try {
    await sql`insert into private.one_time_passes (name) values (${passName}) on conflict do nothing`;
    const [d] = await sql<{ closed: string; closed_day: string; open_day: string }[]>`
      select to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month')::date, 'YYYY-MM-DD') as closed,
        to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month' + interval '2 days')::date, 'YYYY-MM-DD') as closed_day,
        to_char(date_trunc('month', now() at time zone 'Europe/Warsaw')::date, 'YYYY-MM-DD') as open_day`;
    if (!d) throw new Error("clock fixture missing");
    closedMonth = d.closed;
    const [category] = await sql<{ id: string }[]>`insert into public.categories (name)
      values (${`Invented lock category ${suffix}`}) returning id`;
    if (!category) throw new Error("category fixture missing");
    categoryId = category.id;
    await sql`insert into public.merchant_categories (merchant_key, category_id, origin)
      values (${merchant}, ${categoryId}, 'user')`;
    await sql`insert into public.merchant_categories (merchant_key, category_id, origin)
      values (${mixedMerchant}, ${categoryId}, 'user'), (${askMerchant}, ${categoryId}, 'user')`;
    await sql`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source, always_ask)
      values (${mixedMerchant}, true, 'user', false), (${askMerchant}, false, null, true)`;
    const [connection] = await sql<{ id: string }[]>`insert into public.bank_connections
      (institution_name, eb_session_id, consent_valid_until, status)
      values ('Lazur', ${session}, '2035-01-01T00:00:00Z', 'active') returning id`;
    if (!connection) throw new Error("connection fixture missing");
    connectionId = connection.id;
    await sql`insert into public.accounts (connection_id, eb_account_uid, name, currency)
      values (${connectionId}, ${uid}, 'Invented local account', 'PLN')`;
    await sql`insert into public.closed_months (month, closed_by)
      values (${closedMonth}, ${crypto.randomUUID()})`;
    rows.push(...[ [closedRef, d.closed_day, merchant], [openRef, d.open_day, merchant],
      [mixedRef, d.closed_day, mixedMerchant], [askRef, d.closed_day, askMerchant] ].map(([ref, day, key]) => ({
      entry_reference: ref, status: "BOOK", booking_date: day, transaction_date: day,
      transaction_amount: { amount: "12.34", currency: "PLN" },
      credit_debit_indicator: "DBIT",
      remittance_information: [ref === mixedRef ? "Invented unseen invoice 881" : key],
      ...(ref === mixedRef ? { creditor: { name: mixedMerchant } } : {}),
    })));

    const response = await fetch(`${credentials.functionsUrl}/sync`, {
      method: "POST",
      headers: { apikey: credentials.publishableKey,
        "x-finhub-sync-trigger": credentials.syncTriggerSecret,
        "content-type": "application/json" },
      body: JSON.stringify({ connection_id: connectionId }),
    });
    const body = (await response.json()) as Record<string, unknown>;
    const [run] = await sql<{ id: string; status: string }[]>`
      select id, status from public.sync_runs order by started_at desc limit 1`;
    runId = run?.id;
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ status: "completed", pagesFetched: 1 });
    expect(run?.status).toBe("completed");
    const saved = await sql<{ id: string; entry_reference: string; category_id: string | null;
      category_source: string | null; transaction_date_resolved: string }[]>`
      select t.id, t.entry_reference, t.category_id, t.category_source,
        to_char(t.transaction_date_resolved, 'YYYY-MM-DD') as transaction_date_resolved
        from public.transactions t join public.accounts a on a.id = t.account_id
        where a.connection_id = ${connectionId} order by t.entry_reference`;
    expect(saved).toHaveLength(4);
    const byRef = new Map(saved.map((row) => [row.entry_reference, row]));
    expect(byRef.get(closedRef)).toMatchObject({ category_id: categoryId, category_source: "merchant",
      transaction_date_resolved: d.closed_day });
    expect(byRef.get(openRef)).toMatchObject({ category_id: categoryId, category_source: "merchant",
      transaction_date_resolved: d.open_day });
    expect(byRef.get(mixedRef)).toMatchObject({ category_id: null, category_source: null,
      transaction_date_resolved: d.closed_day });
    expect(byRef.get(askRef)).toMatchObject({ category_id: null, category_source: null,
      transaction_date_resolved: d.closed_day });
    const log = async (id: string) => sql<{ actor: string | null; field: string;
      old_value: unknown; new_value: unknown; source: string }[]>`
      select actor, field, old_value, new_value, source from public.activity_log
      where entity = 'transaction' and entity_id = ${id} order by id`;
    expect(await log(byRef.get(closedRef)!.id)).toEqual(await log(byRef.get(openRef)!.id));
    expect(await log(byRef.get(closedRef)!.id)).toEqual([
      { actor: null, field: "category_id", old_value: null, new_value: categoryId, source: "merchant" },
    ]);
    expect(await log(byRef.get(mixedRef)!.id)).toEqual([]);
    expect(await log(byRef.get(askRef)!.id)).toEqual([]);
  } finally {
    rows.length = 0;
    if (connectionId) {
      await sql`delete from public.activity_log where entity = 'transaction' and entity_id in
        (select t.id::text from public.transactions t join public.accounts a on a.id = t.account_id
          where a.connection_id = ${connectionId})`;
      await sql`delete from public.transactions where account_id in
        (select id from public.accounts where connection_id = ${connectionId})`;
      await sql`delete from public.raw_payloads where connection_id = ${connectionId}`;
      await sql`delete from public.connection_accesses where connection_id = ${connectionId}`;
      await sql`delete from public.accounts where connection_id = ${connectionId}`;
      await sql`delete from public.bank_connections where id = ${connectionId}`;
    }
    if (runId) await sql`delete from public.sync_runs where id = ${runId}`;
    if (closedMonth) {
      await sql`delete from public.closed_months where month = ${closedMonth}`;
      await sql`delete from public.activity_log where entity = 'month' and entity_id = ${closedMonth}`;
    }
    await sql`delete from public.merchant_settings where merchant_key in (${mixedMerchant}, ${askMerchant})`;
    await sql`delete from public.merchant_categories where merchant_key in (${merchant}, ${mixedMerchant}, ${askMerchant})`;
    await sql`delete from public.activity_log where entity = 'merchant_setting'
      and entity_id in (${mixedMerchant}, ${askMerchant})`;
    await sql`delete from public.activity_log where entity = 'merchant_category'
      and (old_value ->> 'merchant_key' in (${merchant}, ${mixedMerchant}, ${askMerchant})
        or new_value ->> 'merchant_key' in (${merchant}, ${mixedMerchant}, ${askMerchant}))`;
    if (categoryId) {
      await sql`delete from public.categories where id = ${categoryId}`;
      await sql`delete from public.activity_log where entity = 'category' and entity_id = ${categoryId}`;
    }
    if (!markerExisted) await sql`delete from private.one_time_passes where name = ${passName}`;
  }
}, 30_000);
