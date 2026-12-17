/** Real local Auth + PostgREST + app actions. Only the Next cookie adapter is replaced.
 * Invented committed fixture ids are explicitly deleted in finally, including audit rows. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Sql } from "postgres";
import type { SupabaseClient } from "@supabase/supabase-js";
import { connect, insertTransaction } from "../rls/support.ts";
import { cleanup, fixture, type Fixture } from "../split-s1/support.ts";
import { localKeys, login } from "../split-s1/local-client.ts";
import { readChangedAfterClose } from "../../src/lib/month-lock/changes.ts";
const state = vi.hoisted(() => ({ client: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { performBulkPick, performPick, performUndo } from "../../src/lib/transakcje/pick.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end(); });
async function use(body: (f: Fixture, key: string, a: Awaited<ReturnType<typeof login>>, b: Awaited<ReturnType<typeof login>>) => Promise<void>) {
  const old = (await sql`select enabled, window_days from public.pairing_settings`)[0]!;
  const f = await sql.begin(tx => fixture(tx));
  const key = `INVENTED APP RETRO ${crypto.randomUUID()}`;
  try {
    const keys = localKeys();
    const a = await login(sql, f.memberId, keys); f.memberId = a.userId;
    const b = await login(sql, f.b, keys); f.b = b.userId;
    state.client = a.client;
    await sql`update public.pairing_settings set enabled = false`;
    await sql`update public.transactions set category_id = null, category_source = null,
      merchant_key = ${key}, merchant_source = 'description', merchant_display = '  Wymyślony Sklep  ',
      counterparty_number = null where id in (${f.transactionId}, ${f.credit})`;
    await body(f, key, a, b);
  } finally {
    await sql`delete from public.closed_months where closed_by in (${f.memberId}, ${f.b})`;
    await sql`delete from public.merchant_categories where merchant_key like ${key + '%'}`;
    await sql`delete from public.merchant_settings where merchant_key like ${key + '%'}`;
    const ids = (await sql`select id from public.transactions where account_id in (${f.accountId}, ${f.accountB})`).map(r => r.id as string);
    await cleanup(sql, f);
    await sql`delete from public.activity_log where entity_id in ${sql(ids)} or entity_id like ${key + '%'}
      or new_value ->> 'merchant_key' like ${key + '%'} or old_value ->> 'merchant_key' like ${key + '%'}`;
    await sql`update public.pairing_settings set enabled = ${old.enabled}, window_days = ${old.window_days}`;
  }
}
async function extra(f: Fixture, key: string, description = "Invented purchase") {
  return sql.begin(async tx => {
    const id = await insertTransaction(tx, f.accountId, f.rawPayloadId);
    await tx`update public.transactions set merchant_key = ${key}, merchant_display = 'Wymyślony Sklep',
      merchant_source = 'description', description_raw = ${description} where id = ${id}`;
    return id;
  });
}
async function row(id: string) { return (await sql`select category_id, category_source from public.transactions where id = ${id}`)[0]!; }

it("merchant-retro app AC21a/D-5: patches, undo and trimmed drawer display name reach the action result, second member sees changes", async () => use(async (f, key, a, b) => {
  const result = await performPick({ transactionId: f.transactionId, categoryId: f.next, remember: true });
  expect(result).toMatchObject({ ok: true, remembered: true, others: [{ merchant: "Wymyślony Sklep", count: 1 }] });
  if (!result.ok) throw Error("pick refused");
  expect(result.undo?.transactions).toHaveLength(2);
  expect(result.patches?.map(r => r.transactionId).sort()).toEqual([f.transactionId, f.credit].sort());
  const visible = await b.client.from("transactions").select("category_id, category_source").eq("id", f.credit).single();
  expect(visible.error).toBeNull(); expect(visible.data).toEqual({ category_id: f.next, category_source: "merchant" });
  state.client = a.client;
  const undone = await performUndo(result.undo);
  expect(undone).toMatchObject({ ok: true });
  expect(await row(f.credit)).toEqual({ category_id: null, category_source: null });
  expect(await row(f.transactionId)).toEqual({ category_id: null, category_source: null });
}));

it("merchant-retro app D-5: missing merchant_display uses the same description fallback as the drawer", async () => use(async (f) => {
  await sql`update public.transactions set merchant_display = null, merchant_source = null, description_raw = 'Wymyślony opis sprzedawcy' where id = ${f.transactionId}`;
  const result = await performPick({ transactionId: f.transactionId, categoryId: f.next, remember: true });
  expect(await row(f.credit)).toEqual({ category_id: f.next, category_source: "merchant" });
  expect(result).toMatchObject({ ok: true, others: [{ merchant: "Wymyślony opis sprzedawcy", count: 1 }] });
}));

it("merchant-retro app AC21a: bulk remembers several merchants, deduplicates picks and counts other rows only", async () => use(async (f, key) => {
  const secondKey = `${key} SECOND`;
  await sql`update public.transactions set merchant_key = ${secondKey}, merchant_display = 'Wymyślona Kawiarnia' where id = ${f.credit}`;
  const first = await extra(f, key), second = await extra(f, secondKey);
  const result = await performBulkPick({ transactionIds: [f.transactionId, f.credit, f.transactionId], categoryId: f.next, remember: true });
  expect(result).toMatchObject({ ok: true, remembered: true });
  if (!result.ok) throw Error("pick refused");
  expect(result.others).toEqual([{ merchant: "Wymyślony Sklep", count: 1 }, { merchant: "Wymyślona Kawiarnia", count: 1 }]);
  expect(result.undo?.transactions).toHaveLength(4);
  for (const id of [first, second]) expect(await row(id)).toEqual({ category_id: f.next, category_source: "merchant" });
  expect(await performUndo(result.undo)).toMatchObject({ ok: true });
  for (const id of [first, second, f.transactionId, f.credit]) expect((await row(id)).category_id).toBeNull();
}));

for (const remember of [true, false]) it(`merchant-retro app AC49/D-2: becoming mixed, remember=${remember}; old seed pair categorises nothing`, async () => use(async (f, key) => {
  await sql`update public.transactions set merchant_source = 'counterparty', description_raw = 'Invented new purpose 123' where id = ${f.transactionId}`;
  await sql`update public.transactions set merchant_source = 'counterparty', description_raw = 'Invented old purpose 123', category_id = ${f.categoryId}, category_source = 'import' where id = ${f.credit}`;
  await sql`insert into public.merchant_categories (merchant_key, category_id, origin) values (${key}, ${f.categoryId}, 'import')`;
  const oldPurpose = await extra(f, key, "Invented old purpose 987"), newPurpose = await extra(f, key, "Invented new purpose 987");
  const result = await performPick({ transactionId: f.transactionId, categoryId: f.next, remember });
  expect(result).toMatchObject({ ok: true, others: remember ? [{ merchant: "Wymyślony Sklep", count: 1 }] : [] });
  expect(await sql`select title_key, category_id from public.merchant_categories where merchant_key = ${key} and title_key is not null order by title_key`)
    .toEqual([...(remember ? [{ title_key: "INVENTED NEW PURPOSE #", category_id: f.next }] : []), { title_key: "INVENTED OLD PURPOSE #", category_id: f.categoryId }]);
  expect((await sql`select is_mixed from public.merchant_settings where merchant_key = ${key}`)[0]!.is_mixed).toBe(true);
  expect(await row(oldPurpose)).toEqual({ category_id: null, category_source: null });
  expect(await row(newPurpose)).toEqual({ category_id: remember ? f.next : null, category_source: remember ? "merchant" : null });
  expect(await row(f.credit)).toEqual({ category_id: f.categoryId, category_source: "import" });
}));

it("merchant-retro app R24: retro row in closed month is returned by Miesiąc's changed-after-close reader", async () => use(async (f, key, a) => {
  const [dates] = await sql`select (date_trunc('month', now() at time zone 'Europe/Warsaw') - interval '1 month')::date::text as month`;
  const month = dates!.month as string;
  await sql`update public.transactions set transaction_date_resolved = ${month}::date, inserted_at = now() - interval '2 days' where id = ${f.credit}`;
  await sql`delete from public.activity_log where entity_id = ${f.credit}`;
  const [closed] = await sql`insert into public.closed_months(month, closed_by) values (${month}::date, ${f.memberId}) returning closed_at`;
  const closedAt = (closed!.closed_at as Date).toISOString();
  expect((await readChangedAfterClose(a.client, month.slice(0, 7), closedAt)).has(f.credit)).toBe(false);
  const result = await performPick({ transactionId: f.transactionId, categoryId: f.next, remember: true });
  expect(result).toMatchObject({ ok: true });
  expect((await readChangedAfterClose(a.client, month.slice(0, 7), closedAt)).has(f.credit)).toBe(true);
  expect(await row(f.credit)).toEqual({ category_id: f.next, category_source: "merchant" });
}));

it("merchant-retro app cash: same display name is not a merchant key, cash pick never remembers or changes bank rows", async () => use(async (f) => {
  const [cash] = await sql`insert into public.transactions(origin, status, transaction_date_resolved, amount_minor, currency, direction, merchant_display, category_id, category_source, created_by)
    values ('manual', 'BOOK', '2026-02-03', 100, 'PLN', 'DBIT', 'Wymyślony Sklep', ${f.categoryId}, 'manual', ${f.memberId}) returning id`;
  const id = cash!.id as string;
  try {
    const result = await performPick({ transactionId: id, categoryId: f.next, remember: true });
    expect(result).toMatchObject({ ok: true, remembered: false, others: [] });
    expect(await row(f.credit)).toEqual({ category_id: null, category_source: null });
    expect(await row(f.transactionId)).toEqual({ category_id: null, category_source: null });
  } finally {
    await sql`delete from public.transactions where id = ${id}`;
    await sql`delete from public.activity_log where entity_id = ${id}`;
  }
}));

it("merchant-retro app AC21a: more than PostgREST's 1000-row window all receive patches and one complete undo", async () => use(async (f, key) => {
  await sql`insert into public.transactions(account_id, entry_reference, booking_date, transaction_date_resolved, status,
    amount_minor, currency, direction, raw_payload_id, merchant_key, merchant_display, merchant_source)
    select ${f.accountId}::uuid, 'invented-retro-window-' || gen_random_uuid(), '2026-01-02'::date, '2026-01-02'::date,
      'BOOK', 1, 'PLN', 'DBIT', ${f.rawPayloadId}::uuid, ${key}, 'Wymyślony Sklep', 'description' from generate_series(1, 1005)`;
  const result = await performPick({ transactionId: f.transactionId, categoryId: f.next, remember: true });
  expect(result).toMatchObject({ ok: true, others: [{ merchant: "Wymyślony Sklep", count: 1006 }] });
  if (!result.ok) throw Error("pick refused");
  expect(result.undo?.transactions).toHaveLength(1007);
  expect(result.patches).toHaveLength(1007);
  expect((await sql`select count(*)::int as n from public.transactions where merchant_key = ${key} and category_id = ${f.next}`)[0]!.n).toBe(1007);
  expect(await performUndo(result.undo)).toMatchObject({ ok: true, patches: expect.any(Array) });
  expect((await sql`select count(*)::int as n from public.transactions where merchant_key = ${key} and category_id is null and category_source is null`)[0]!.n).toBe(1007);
}), 30_000);
