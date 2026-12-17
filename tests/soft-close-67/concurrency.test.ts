/** Local-only race test. Invented committed fixture, explicitly cleaned. */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql } from "postgres";
import { connect } from "../rls/support.ts";

let writer: Sql;
let closer: Sql;
beforeAll(async () => { writer = await connect(); closer = await connect(); }, 30_000);
afterAll(async () => {
  if (writer) await writer.end({ timeout: 5 });
  if (closer) await closer.end({ timeout: 5 });
});

it("a month can close while an uncommitted transaction update is in flight, and that write persists", async () => {
  const [d] = await writer<{ month: string; day: string }[]>`
    select to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month')::date,
      'YYYY-MM-DD') as month,
      to_char((date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month'
        + interval '2 days')::date, 'YYYY-MM-DD') as day`;
  let connectionId: string | undefined;
  let accountId: string | undefined;
  let payloadId: string | undefined;
  let categoryId: string | undefined;
  let rowId: string | undefined;
  let release!: () => void;
  let ready!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { ready = resolve; });
  let pending: Promise<unknown> | undefined;
  try {
    const [connection] = await writer<{ id: string }[]>`insert into public.bank_connections
      (institution_name, eb_session_id, consent_valid_until, status)
      values ('Lazur', ${`invented-race-${crypto.randomUUID()}`}, '2035-01-01', 'active') returning id`;
    connectionId = connection!.id;
    const [account] = await writer<{ id: string }[]>`insert into public.accounts
      (connection_id, eb_account_uid, name, currency)
      values (${connectionId}, ${`invented-race-${crypto.randomUUID()}`}, 'Invented race', 'PLN') returning id`;
    accountId = account!.id;
    const [payload] = await writer<{ id: string }[]>`insert into public.raw_payloads
      (connection_id, endpoint, page_index, payload, http_status)
      values (${connectionId}, '/invented/race', 0, '{}'::jsonb, 200) returning id`;
    payloadId = payload!.id;
    const [category] = await writer<{ id: string }[]>`insert into public.categories (name)
      values (${`Invented race ${crypto.randomUUID()}`}) returning id`;
    categoryId = category!.id;
    const [row] = await writer<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
       status, amount_minor, currency, direction, raw_payload_id)
      values (${accountId}, ${`invented-race-${crypto.randomUUID()}`}, ${d!.day}, ${d!.day}, ${d!.day},
        'BOOK', 1234, 'PLN', 'DBIT', ${payloadId}) returning id`;
    rowId = row!.id;
    const categoryForRace = category!.id;
    const rowForRace = row!.id;

    pending = writer.begin(async tx => {
      await tx`update public.transactions set category_id = ${categoryForRace}, category_source = 'manual'
        where id = ${rowForRace}`;
      ready();
      await gate;
    });
    await entered;
    await closer.begin(async tx => {
      await tx`set local statement_timeout = '2000ms'`;
      await tx`insert into public.closed_months (month, closed_by)
        values (${d!.month}, ${crypto.randomUUID()})`;
    });
    release();
    await pending;
    const [saved] = await writer<{ category_id: string }[]>`select category_id from public.transactions where id = ${rowId}`;
    expect(saved?.category_id).toBe(categoryId);
  } finally {
    release();
    if (pending) await pending.catch(() => {});
    if (rowId) {
      await writer`delete from public.activity_log where entity = 'transaction' and entity_id = ${rowId}`;
      await writer`delete from public.transactions where id = ${rowId}`;
    }
    await writer`delete from public.closed_months where month = ${d!.month}`;
    await writer`delete from public.activity_log where entity = 'month' and entity_id = ${d!.month}`;
    if (payloadId) await writer`delete from public.raw_payloads where id = ${payloadId}`;
    if (accountId) await writer`delete from public.accounts where id = ${accountId}`;
    if (connectionId) await writer`delete from public.bank_connections where id = ${connectionId}`;
    if (categoryId) {
      await writer`delete from public.categories where id = ${categoryId}`;
      await writer`delete from public.activity_log where entity = 'category' and entity_id = ${categoryId}`;
    }
  }
}, 15_000);
