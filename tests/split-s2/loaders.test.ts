/** #91 real PostgREST loaders, two aal2 members. Invented fixtures explicitly deleted in afterAll. */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Sql } from "postgres";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { API_URL, connect } from "../rls/support.ts";
import { cleanup, fixture, type Fixture } from "../split-s1/support.ts";
import { localKeys, login } from "../split-s1/local-client.ts";
import { NO_FILTERS, applyFilters } from "../../supabase/functions/_shared/transactions/filter.ts";
const state = vi.hoisted(() => ({ client: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadMonth, readTransactions, toListRow } from "../../src/lib/transakcje/data.ts";
import { loadCategories } from "../../src/lib/categories/data.ts";
import { buildSummary } from "../../src/lib/transakcje/view.ts";
import { loadMiesiac } from "../../src/lib/miesiac/data.ts";
import { buildMiesiac } from "../../src/lib/miesiac/view.ts";
// CZĘŚCI 3.4 (migration 20261109200600) revoked save_split from members: the member's split goes through save_czesci
// (tests/czesci-ui/split-seed.ts); the split here is a fixture, not the subject.
import { saveSplitViaClient } from "../czesci-ui/split-seed.ts";

let sql: Sql, f: Fixture, keys: ReturnType<typeof localKeys>;
let a: Awaited<ReturnType<typeof login>>, b: Awaited<ReturnType<typeof login>>;
let settings: { enabled: boolean; window_days: number | null };
let boundaryId: string;
let bulkIds: string[] = [];
const NOW = new Date("2026-09-15T12:00:00Z");
beforeAll(async () => {
  sql = await connect(); keys = localKeys();
  settings = (await sql`select enabled, window_days from public.pairing_settings`)[0] as typeof settings;
  f = await sql.begin(tx => fixture(tx));
  a = await login(sql, f.memberId, keys); f.memberId = a.userId;
  b = await login(sql, f.b, keys); f.b = b.userId;
  await sql`update public.transactions set transaction_date_resolved = '2026-09-15', amount_minor = 24850 where id = ${f.transactionId}`;
  await sql`update public.transactions set transaction_date_resolved = '2026-08-31', amount_minor = 20000 where id = ${f.credit}`;
  // The part-only category has 1001 transactions, with the last page essential to both loaders.
  await sql`insert into public.transactions(account_id, raw_payload_id, entry_reference, status, booking_date,
    transaction_date_resolved, amount_minor, currency, direction, category_id)
    select ${f.accountId}, ${f.rawPayloadId}, 'invented-s2-' || g, 'BOOK', '2026-09-15', '2026-09-15', 3, 'PLN', 'DBIT', ${f.categoryId}
    from generate_series(1,1001) g`;
  const rows = await sql<{ id: string }[]>`select id from public.transactions where account_id = ${f.accountId} and entry_reference like 'invented-s2-%' order by id`;
  bulkIds = rows.map(r => r.id);
  boundaryId = rows[1000]!.id;
  for (const r of rows) {
    const saved = await saveSplitViaClient(a.client, r.id, f.categoryId, [{ categoryId: f.part, amountMinor: 1 }, { categoryId: f.next, amountMinor: 1 }], { amountMinor: 3, unsplit: true });
    if (saved.error) throw Error(`Invented split failed: ${saved.error.code}`);
  }
  for (const [client, id, parts] of [[a.client, f.transactionId, [
    { categoryId: f.next, amountMinor: 3000 }, { categoryId: f.part, amountMinor: 6000 }]],
    [b.client, f.credit, [{ categoryId: f.part, amountMinor: 5000 }, { categoryId: f.next, amountMinor: 1000 }]]] as const) {
    const saved = await saveSplitViaClient(client, id, f.categoryId, parts);
    if (saved.error) throw Error(`Invented split failed: ${saved.error.code}`);
  }
  state.client = a.client;
}, 60_000);
afterAll(async () => {
  if (sql && f) {
    await cleanup(sql, f);
    // Bulk insert/delete audit entries have no member actor; remove them by fixture id too.
    if (bulkIds.length) await sql`delete from public.activity_log where entity_id = any(${bulkIds}::text[])`;
    await sql`update public.pairing_settings set enabled = ${settings.enabled}, window_days = ${settings.window_days}`;
  }
  if (sql) await sql.end({ timeout: 5 });
});

it("AC18/19/22 actual member loaders retain parts after row 1000, both members see identical figures", async () => {
  for (const client of [a.client, b.client]) {
    state.client = client;
    const month = await loadMonth("2026-09");
    expect(month.rows).toHaveLength(1002);
    expect(month.rows.find(r => r.id === boundaryId)?.extraParts).toHaveLength(2);
    expect(month.rows.find(r => r.id === f.transactionId)?.extraParts).toEqual(expect.arrayContaining([
      { categoryId: f.part, amountMinor: 6000 }, { categoryId: f.next, amountMinor: 3000 }]));
    expect(applyFilters(month.rows, { ...NO_FILTERS, categoryId: f.part })).toHaveLength(1002);
    expect(buildSummary(month, { ...NO_FILTERS, categoryId: f.part })).toMatchObject({ expenses: "−70,01 zł", monthRowCount: 1002, listedRowCount: 1002 });
    expect(buildSummary(month, NO_FILTERS)).toMatchObject({ expenses: "−278,53 zł", monthRowCount: 1002 });
  }
});

it("AC18 actual Miesiąc loader expands current and previous month, including the credit split", async () => {
  state.client = a.client;
  const d = await loadMiesiac("2026-09");
  expect(d.previous.rows).toHaveLength(1);
  const view = buildMiesiac(d, "2026-09", new Date("2026-10-09T10:00:00Z"));
  if (!view.figures.available) throw Error("Missing month figures");
  expect(view.figures.expenses.lines.map(l => [l.key, l.amount])).toEqual([
    [f.categoryId, "−168,51 zł"], [f.part, "−70,01 zł"], [f.next, "−40,01 zł"]]);
  expect(view.figures.income.caption).toContain("−200,00 zł");
  expect(view.uncategorised.count).toBe(0);
  expect(view.checklist?.find(i => i.key === "uncategorised")?.complete).toBe(true);
});

it("AC31 month/year counts each transaction once under every category including parts-only and remainder; pages beyond 1000", async () => {
  for (const client of [a.client, b.client]) {
    state.client = client;
    const d = await loadCategories(NOW);
    for (const id of [f.categoryId, f.part, f.next]) {
      expect(d.entries.find(e => e.id === id), `category ${id}`).toMatchObject({ monthCount: 1002, yearCount: 1003 });
    }
  }
});

it("read access: aal1 and unprovisioned user receive neither transactions nor embedded parts", async () => {
  const outsider = await login(sql, f.outsiderId, keys); f.outsiderId = outsider.userId;
  const aal1 = createClient(API_URL, keys.publishable, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${a.aal1}` } } });
  for (const client of [aal1, outsider.client]) {
    const records = await readTransactions(client, q => q.gte("transaction_date_resolved", "2026-09-01").lt("transaction_date_resolved", "2026-10-01"));
    expect(records.map(r => toListRow(r, new Map()))).toEqual([]);
  }
});

it("AC27 adversarial reload after amount drops split: readers follow plain row and remove part category use", async () => {
  await sql`update public.transactions set amount_minor = 2 where id = ${boundaryId}`;
  try {
    state.client = b.client;
    const d = await loadMonth("2026-09");
    expect(d.rows.find(r => r.id === boundaryId)).toMatchObject({ amountMinor: 2, categoryId: f.categoryId, extraParts: [] });
    expect(applyFilters(d.rows, { ...NO_FILTERS, categoryId: f.part }).some(r => r.id === boundaryId)).toBe(false);
    expect(buildSummary(d, { ...NO_FILTERS, categoryId: f.part }).expenses).toBe("−70,00 zł");
    const counts = await loadCategories(NOW);
    expect(counts.entries.find(e => e.id === f.part)).toMatchObject({ monthCount: 1001, yearCount: 1002 });
    expect(counts.entries.find(e => e.id === f.categoryId)).toMatchObject({ monthCount: 1002, yearCount: 1003 });
  } finally {
    await sql`update public.transactions set amount_minor = 3 where id = ${boundaryId}`;
    const saved = await saveSplitViaClient(a.client, boundaryId, f.categoryId, [{ categoryId: f.part, amountMinor: 1 }, { categoryId: f.next, amountMinor: 1 }]);
    if (saved.error) throw Error(`Restore invented split failed: ${saved.error.code}`);
  }
});

it("AC31 adversarial month/year date boundaries: future-month split is not counted in this month's categories", async () => {
  // This future month is in the same year; the old row is in neither the month nor the year.
  await sql`update public.transactions set transaction_date_resolved = '2026-10-01' where id = ${f.transactionId}`;
  await sql`update public.transactions set transaction_date_resolved = '2025-12-31' where id = ${f.credit}`;
  try {
    state.client = a.client;
    const d = await loadCategories(NOW);
    for (const id of [f.categoryId, f.part, f.next]) expect(d.entries.find(e => e.id === id)).toMatchObject({ monthCount: 1001, yearCount: 1002 });
  } finally {
    await sql`update public.transactions set transaction_date_resolved = '2026-09-15' where id = ${f.transactionId}`;
    await sql`update public.transactions set transaction_date_resolved = '2026-08-31' where id = ${f.credit}`;
  }
});
