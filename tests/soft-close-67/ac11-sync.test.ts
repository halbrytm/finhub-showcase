/** Soft-close AC11 against the local Edge Function and invented bank stub only. */
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql } from "postgres";
import { become, connect, createUser, provision } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";

const PASS = "soft_close_categorise_skipped_rows";
const bankRows: unknown[] = [];
let sql: Sql;
let server: Server;
let credentials: LocalEdgeCredentials;
beforeAll(async () => {
  sql = await connect();
  credentials = readLocalEdgeCredentials();
  server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(request.url?.endsWith("/balances") ? { balances: [] } : { transactions: bankRows }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(54390, "0.0.0.0", resolve);
  });
}, 30_000);
afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (sql) await sql.end({ timeout: 5 });
});

async function sync(connectionId: string) {
  const response = await fetch(`${credentials.functionsUrl}/sync`, {
    method: "POST",
    headers: { apikey: credentials.publishableKey,
      "x-finhub-sync-trigger": credentials.syncTriggerSecret,
      "content-type": "application/json" },
    body: JSON.stringify({ connection_id: connectionId }),
  });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

it("AC11: read failure leaves no marker; retry categorises over 1000 skipped rows once and logs like arrival", async () => {
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
  const merchant = `INVENTED SOFT PASS ${[...suffix].map(digit =>
    String.fromCharCode(65 + Number.parseInt(digit, 16))).join("")}`;
  const prefix = `invented-soft-pass-${suffix}-`;
  const arrivalRef = `${prefix}arrival`;
  let connectionId: string | undefined;
  let categoryId: string | undefined;
  let memberId: string | undefined;
  let month: string | undefined;
  let selectRevoked = false;
  const runIds: string[] = [];
  const recordRun = async () => {
    const [run] = await sql<{ id: string }[]>`select id from public.sync_runs order by started_at desc limit 1`;
    if (run) runIds.push(run.id);
  };
  const existing = await sql<{ done_at: Date }[]>`select done_at from private.one_time_passes where name = ${PASS}`;
  const priorDoneAt = existing[0]?.done_at;
  try {
    await sql`delete from private.one_time_passes where name = ${PASS}`;
    const [d] = await sql<{ month: string; day: string }[]>`
      select to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month')::date, 'YYYY-MM-DD') as month,
        to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month' + interval '2 days')::date, 'YYYY-MM-DD') as day`;
    month = d!.month;
    const [cat] = await sql<{ id: string }[]>`insert into public.categories (name)
      values (${`Invented soft pass ${suffix}`}) returning id`;
    categoryId = cat!.id;
    await sql`insert into public.merchant_categories (merchant_key, category_id, origin)
      values (${merchant}, ${categoryId}, 'user')`;
    const [connection] = await sql<{ id: string }[]>`insert into public.bank_connections
      (institution_name, eb_session_id, consent_valid_until, status)
      values ('Lazur', ${`invented-pass-${suffix}`}, '2035-01-01T00:00:00Z', 'active') returning id`;
    connectionId = connection!.id;
    const [account] = await sql<{ id: string }[]>`insert into public.accounts
      (connection_id, eb_account_uid, name, currency)
      values (${connectionId}, ${`invented-account-${suffix}`}, 'Invented pass account', 'PLN') returning id`;
    const [payload] = await sql<{ id: string }[]>`insert into public.raw_payloads
      (connection_id, endpoint, page_index, payload, http_status)
      values (${connectionId}, '/invented/pass', 0, ${sql.json({ transactions: [] })}, 200) returning id`;
    await sql`insert into public.closed_months (month, closed_by) values (${month}, ${crypto.randomUUID()})`;
    const [open] = await sql<{ day: string }[]>`select to_char(
      (date_trunc('month', now() at time zone 'Europe/Warsaw') + interval '2 days')::date,
      'YYYY-MM-DD') as day`;
    bankRows.push({ entry_reference: arrivalRef, status: "BOOK", booking_date: open!.day,
      transaction_date: open!.day, transaction_amount: { amount: "12.34", currency: "PLN" },
      credit_debit_indicator: "DBIT", remittance_information: [merchant] });
    const [closed] = await sql<{ closed_at: Date }[]>`select closed_at from public.closed_months where month = ${month}`;
    // One pre-close uncategorised row is a control: AC11 speaks of the old sync skip, not it.
    await sql`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
       status, amount_minor, currency, direction, raw_payload_id, merchant_key, merchant_display, merchant_source, inserted_at)
      values (${account!.id}, ${prefix + "before"}, ${d!.day}, ${d!.day}, ${d!.day},
        'BOOK', 1234, 'PLN', 'DBIT', ${payload!.id}, ${merchant}, ${merchant}, 'description',
        ${closed!.closed_at}::timestamptz - interval '1 second')`;
    await sql`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
       status, amount_minor, currency, direction, raw_payload_id, merchant_key, merchant_display, merchant_source, inserted_at)
      select ${account!.id}, ${prefix} || n::text, ${d!.day}::date, ${d!.day}::date, ${d!.day}::date,
        'BOOK', 1234, 'PLN', 'DBIT', ${payload!.id}, ${merchant}, ${merchant}, 'description',
        ${closed!.closed_at}::timestamptz + interval '1 second'
      from generate_series(1, 1001) n`;

    // Fail the pass's closed-month read, not the bank fetch. Restore before retry.
    await sql`revoke select on public.closed_months from service_role`;
    selectRevoked = true;
    const failedPassRun = await sync(connectionId);
    await recordRun();
    expect(failedPassRun).toMatchObject({ status: 200, body: { status: "completed" } });
    expect(await sql`select name from private.one_time_passes where name = ${PASS}`).toHaveLength(0);
    await sql`grant select on public.closed_months to service_role`;
    selectRevoked = false;

    const retry = await sync(connectionId);
    await recordRun();
    expect(retry).toMatchObject({ status: 200, body: { status: "completed" } });
    const [counts] = await sql<{ qualified: number; before: number }[]>`
      select count(*) filter (where entry_reference not in (${prefix + "before"}, ${arrivalRef}) and category_id = ${categoryId})::int as qualified,
        count(*) filter (where entry_reference = ${prefix + "before"} and category_id is null)::int as before
      from public.transactions where account_id = ${account!.id} and entry_reference like ${prefix + "%"}`;
    expect(counts).toEqual({ qualified: 1001, before: 1 });
    const [sample] = await sql<{ id: string; category_source: string }[]>`select id, category_source from public.transactions
      where account_id = ${account!.id} and entry_reference = ${prefix + "1"}`;
    expect(sample?.category_source).toBe("merchant");
    const [log] = await sql<{ actor: string | null; field: string; old_value: unknown; new_value: unknown; source: string }[]>`
      select actor, field, old_value, new_value, source from public.activity_log
      where entity = 'transaction' and entity_id = ${sample!.id} order by id limit 1`;
    expect(log).toEqual({ actor: null, field: "category_id", old_value: null, new_value: categoryId, source: "merchant" });
    const [arrival] = await sql<{ id: string; merchant_key: string | null; category_id: string | null }[]>`select id, merchant_key, category_id from public.transactions
      where account_id = ${account!.id} and entry_reference = ${arrivalRef}`;
    expect(arrival).toMatchObject({ merchant_key: merchant, category_id: categoryId });
    const [arrivalLog] = await sql<{ actor: string | null; field: string; old_value: unknown; new_value: unknown; source: string }[]>`
      select actor, field, old_value, new_value, source from public.activity_log
      where entity = 'transaction' and entity_id = ${arrival!.id} order by id limit 1`;
    expect(log).toEqual(arrivalLog);
    expect(await sql`select name from private.one_time_passes where name = ${PASS}`).toHaveLength(1);
    await sql.begin(async tx => {
      const id = await createUser(tx, "soft-pass-member");
      memberId = id;
      await provision(tx, id);
      await become(tx, "authenticated", id);
      await tx`update public.transactions set category_id = null, category_source = null where id = ${sample!.id}`;
    });
    const beforeLogs = await sql`select id from public.activity_log where entity = 'transaction' and entity_id = ${sample!.id}`;
    const third = await sync(connectionId);
    await recordRun();
    expect(third.status).toBe(200);
    const [after] = await sql<{ category_id: string | null }[]>`select category_id from public.transactions where id = ${sample!.id}`;
    expect(after?.category_id).toBeNull();
    expect(await sql`select id from public.activity_log where entity = 'transaction' and entity_id = ${sample!.id}`).toHaveLength(beforeLogs.length);
  } finally {
    bankRows.length = 0;
    if (selectRevoked) await sql`grant select on public.closed_months to service_role`;
    if (connectionId) {
      await sql`delete from public.activity_log where entity = 'transaction' and entity_id in
        (select t.id::text from public.transactions t join public.accounts a on a.id = t.account_id
          where a.connection_id = ${connectionId})`;
      await sql`delete from public.transactions where account_id in (select id from public.accounts where connection_id = ${connectionId})`;
      await sql`delete from public.raw_payloads where connection_id = ${connectionId}`;
      await sql`delete from public.connection_accesses where connection_id = ${connectionId}`;
      await sql`delete from public.accounts where connection_id = ${connectionId}`;
      await sql`delete from public.bank_connections where id = ${connectionId}`;
    }
    if (month) {
      await sql`delete from public.closed_months where month = ${month}`;
      await sql`delete from public.activity_log where entity = 'month' and entity_id = ${month}`;
    }
    await sql`delete from public.merchant_categories where merchant_key = ${merchant}`;
    await sql`delete from public.activity_log where entity = 'merchant_category'
      and (old_value ->> 'merchant_key' = ${merchant} or new_value ->> 'merchant_key' = ${merchant})`;
    if (categoryId) {
      await sql`delete from public.categories where id = ${categoryId}`;
      await sql`delete from public.activity_log where entity = 'category' and entity_id = ${categoryId}`;
    }
    if (memberId) {
      await sql`delete from public.household_members where user_id = ${memberId}`;
      await sql`delete from auth.users where id = ${memberId}`;
    }
    await sql`delete from private.one_time_passes where name = ${PASS}`;
    if (priorDoneAt) await sql`insert into private.one_time_passes (name, done_at) values (${PASS}, ${priorDoneAt})`;
    for (const runId of runIds) await sql`delete from public.sync_runs where id = ${runId}`;
  }
}, 120_000);
