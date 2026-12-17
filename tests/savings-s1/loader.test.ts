/**
 * #152 Savings S1 verifier: the loader `src/lib/savings/data.ts` against the local stack, through a real
 * PostgREST session (invented users, TOTP), and the numbers `buildSavings` makes of what it read.
 *
 * Every row is invented and committed (PostgREST cannot see an open transaction); `snapshotPublic`
 * restores every public table afterwards and the invented users are deleted, so the local database is
 * left as it was found. Seeding runs with `session_replication_role = replica` (no triggers) to write
 * pairs and split parts directly: this file tests the reader, not the write paths.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Sql } from "postgres";
import { API_URL, connect, dropUsers, localKeys, realUser, snapshotPublic, type RealUser } from "../support/real-household.ts";
import { readSavingsInput, loadSavings } from "../../src/lib/savings/data.ts";
import { buildSavings, type PositionSeries } from "../../supabase/functions/_shared/savings/series.ts";
import { warsawDate } from "../../supabase/functions/_shared/calendar.ts";
import type { SavingsInput } from "../../supabase/functions/_shared/savings/types.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));

const TODAY = "2026-10-25";
const PAGE_ROWS = 1100;

let sql: Sql;
let restore: () => Promise<void>;
let member: RealUser, outsider: RealUser, noFactor: RealUser;
const ids = {
  interest: crypto.randomUUID(), other: crypto.randomUUID(),
  m1: crypto.randomUUID(), m2: crypto.randomUUID(), konta: crypto.randomUUID(),
  t1: crypto.randomUUID(), t2: crypto.randomUUID(), bank: crypto.randomUUID(), conn: crypto.randomUUID(), payload: crypto.randomUUID(),
  u1: crypto.randomUUID(), u1tie: crypto.randomUUID(), u2: crypto.randomUUID(),
  oldest: crypto.randomUUID(), excluded: crypto.randomUUID(), paired: crypto.randomUUID(), partner: crypto.randomUUID(),
  split: crypto.randomUUID(), early: crypto.randomUUID(), interestRow: crypto.randomUUID(), pair: crypto.randomUUID(),
};

async function seed(tx: Sql | import("postgres").TransactionSql) {
  const by = member.id;
  await tx`set local session_replication_role = replica`;
  await tx`insert into public.categories (id, name) values (${ids.interest}, 'OSZCZĘDNOŚCI - Odsetki'), (${ids.other}, 'Invented other S1')`;
  // Manual: M1 active with 1001 daily entries (amount = day index), M2 archived 2026-06-30 22:30 UTC
  // (= July in Warsaw), and a `konta` item that is no position.
  await tx`insert into public.manual_items (id, name, item_group, created_at) values
    (${ids.m1}, 'Invented bonds S1', 'oszczednosci', '2025-01-02T10:00:00Z'),
    (${ids.m2}, 'Invented deposit S1', 'oszczednosci', '2025-01-03T10:00:00Z'),
    (${ids.konta}, 'Invented wallet S1', 'konta', '2025-01-04T10:00:00Z')`;
  await tx`update public.manual_items set archived_at = '2026-06-30 22:30:00+00' where id = ${ids.m2}`;
  await tx`insert into public.manual_balances (item_id, as_of, amount_minor, entered_by)
    select ${ids.m1}::uuid, date '2023-10-01' + i, i, ${by}::uuid from generate_series(0, 1000) as i`;
  await tx`insert into public.manual_balances (item_id, as_of, amount_minor, entered_by) values
    (${ids.m2}, '2026-03-10', 50000, ${by}), (${ids.m2}, '2026-07-02', 1, ${by}), (${ids.konta}, '2026-03-10', 9, ${by})`;
  // A connected bank account (no position) for the pair's other side.
  await tx`insert into public.bank_connections (id, institution_name, eb_session_id, consent_valid_until, status)
    values (${ids.conn}, 'Invented Bank S1', ${`invented-${ids.conn}`}, '2030-01-01T00:00:00Z', 'active')`;
  await tx`insert into public.accounts (id, connection_id, eb_account_uid, name, currency, kind)
    values (${ids.bank}, ${ids.conn}, ${`invented-${ids.bank}`}, 'Invented current', 'PLN', 'current')`;
  await tx`insert into public.raw_payloads (id, connection_id, endpoint, page_index, payload, http_status)
    values (${ids.payload}, ${ids.conn}, 'invented', 0, '{"invented":true}'::jsonb, 200)`;
  // Two uploaded accounts.
  await tx`insert into public.accounts (id, name, currency, kind, own_number, display_name) values
    (${ids.t1}, 'Invented T1', 'PLN', 'savings', 'PL61109010140000071219812874', 'Invented Sosna A'),
    (${ids.t2}, 'Invented T2', 'PLN', 'savings', 'PL61109010140000071219812875', 'Invented Sosna B')`;
  const up = (id: string, account: string, at: string, balance: number, asOf: string) =>
    tx`insert into public.account_uploads (id, account_id, uploaded_by, uploaded_at, rows_added, rows_present,
      newest_booking_date, oldest_resolved_date, balance_minor, balance_as_of, file)
      values (${id}, ${account}, ${by}, ${at}, 0, 0, ${asOf}, ${asOf}, ${balance}, ${asOf}, '\\x01'::bytea)`;
  // T1: two uploads with the same balance_as_of; the later uploaded_at (u1) counts.
  await up(ids.u1, ids.t1, "2026-10-01T08:00:00Z", 120300, "2026-09-30");
  await up(ids.u1tie, ids.t1, "2026-09-30T20:00:00Z", 1, "2026-09-30");
  await up(ids.u2, ids.t2, "2026-09-01T08:00:00Z", 0, "2026-08-31");
  const tr = (o: { id?: string; date: string; dir: "CRDT" | "DBIT"; amount: number; category?: string | null; excluded?: boolean }) =>
    tx`insert into public.transactions (id, account_id, entry_reference, booking_date, transaction_date_resolved, status,
      amount_minor, currency, direction, origin, upload_id, category_id, category_source, excluded_from_totals)
      values (${o.id ?? crypto.randomUUID()}, ${ids.t1}, ${crypto.randomUUID()}, ${o.date}, ${o.date}, 'BOOK',
      ${o.amount}, 'PLN', ${o.dir}, 'upload', ${ids.u1}, ${o.category ?? null}, ${o.category ? "manual" : null}, ${o.excluded ?? false})`;
  // T1's rows. Running balance from 2024-06-01:
  //   2024-06-01 +100000 (oldest row, before the rows window)   → 100000
  //   2025-03-15 +100 interest (in the window, before the chart) → 100100
  //   2026-05-05 +700 excluded from totals                      → 100800
  //   2026-06-10 −2000 paired                                   →  98800
  //   2026-07-15 +10000 split: 7000 other, 3000 interest        → 108800
  //   2026-08-31 +500 interest                                  → 109300
  //   2026-09-01..30: 1100 rows of +10                          → 120300 = u1
  await tr({ id: ids.oldest, date: "2024-06-01", dir: "CRDT", amount: 100000 });
  await tr({ id: ids.early, date: "2025-03-15", dir: "CRDT", amount: 100, category: ids.interest });
  await tr({ id: ids.excluded, date: "2026-05-05", dir: "CRDT", amount: 700, excluded: true });
  await tr({ id: ids.paired, date: "2026-06-10", dir: "DBIT", amount: 2000 });
  await tr({ id: ids.split, date: "2026-07-15", dir: "CRDT", amount: 10000, category: ids.other });
  await tr({ id: ids.interestRow, date: "2026-08-31", dir: "CRDT", amount: 500, category: ids.interest });
  await tx`insert into public.transactions (account_id, entry_reference, booking_date, transaction_date_resolved, status,
      amount_minor, currency, direction, origin, upload_id)
    select ${ids.t1}::uuid, 'invented-bulk-' || i, date '2026-09-01' + (i % 30), date '2026-09-01' + (i % 30), 'BOOK',
      10, 'PLN', 'CRDT', 'upload', ${ids.u1}::uuid from generate_series(1, ${PAGE_ROWS}) as i`;
  await tx`insert into public.transaction_split_parts (transaction_id, category_id, amount_minor, currency)
    values (${ids.split}, ${ids.interest}, 3000, 'PLN')`;
  await tx`insert into public.transactions (id, account_id, entry_reference, booking_date, transaction_date_resolved, status,
      amount_minor, currency, direction, raw_payload_id)
    values (${ids.partner}, ${ids.bank}, ${crypto.randomUUID()}, '2026-06-10', '2026-06-10', 'BOOK', 2000, 'PLN', 'CRDT', ${ids.payload})`;
  await tx`insert into public.transaction_pairs (id, debit_id, credit_id, evidence) values (${ids.pair}, ${ids.paired}, ${ids.partner}, 'number')`;
  await tx`insert into public.transaction_pair_members (transaction_id, pair_id) values (${ids.paired}, ${ids.pair}), (${ids.partner}, ${ids.pair})`;
}

function clientWith(token: string, onRequest?: (url: string) => void): SupabaseClient {
  return createClient(API_URL, localKeys().publishable, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: { Authorization: `Bearer ${token}` },
      fetch: (input, init) => {
        onRequest?.(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        return fetch(input, init);
      },
    },
  });
}

beforeAll(async () => {
  sql = connect();
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  outsider = await realUser(sql, { member: false, totp: true });
  noFactor = await realUser(sql, { member: true, totp: false });
  await sql.begin((tx) => seed(tx));
}, 60_000);

afterAll(async () => {
  await restore();
  await dropUsers(sql, [member.id, outsider.id, noFactor.id].filter(Boolean));
  await sql.end({ timeout: 5 });
}, 60_000);

describe("readSavingsInput as a TOTP member", () => {
  let input: SavingsInput;
  const urls: string[] = [];
  beforeAll(async () => {
    input = await readSavingsInput(clientWith(member.aal2!, (url) => urls.push(url)), TODAY);
  }, 30_000);

  it("reads archived manual items with their archive time, only group oszczednosci, and every entry past 1000", () => {
    const byId = new Map(input.manualItems.map((m) => [m.id, m]));
    expect(byId.has(ids.konta)).toBe(false);
    expect(byId.get(ids.m2)?.archivedAt).not.toBeNull();
    expect(byId.get(ids.m2)?.entries.map((e) => [e.asOf, e.amountMinor]).sort()).toEqual([["2026-03-10", 50000], ["2026-07-02", 1]]);
    const m1 = byId.get(ids.m1)!;
    expect(m1.entries).toHaveLength(1001);
    expect(new Set(m1.entries.map((e) => e.asOf)).size).toBe(1001);
    expect(m1.createdAt).toMatch(/^2025-01-02/);
  });

  it("reads every uploaded account (not the bank account) with all uploads, rows past 1000 without duplicates, and the oldest booking day", () => {
    const t1 = input.statementAccounts.find((a) => a.id === ids.t1)!;
    expect(input.statementAccounts.map((a) => a.id).sort()).toEqual([ids.t1, ids.t2].sort());
    expect(t1.name).toBe("Invented Sosna A");
    expect(t1.uploads.map((u) => u.id).sort()).toEqual([ids.u1, ids.u1tie].sort());
    // S4 §7: whole history, including the 2024 row, not only the default chart window.
    expect(t1.rows).toHaveLength(PAGE_ROWS + 6);
    expect(new Set(t1.rows.map((r) => r.id)).size).toBe(PAGE_ROWS + 6);
    expect(t1.rows.some((r) => r.id === ids.early)).toBe(true);
    expect(t1.oldestBookingDate).toBe("2024-06-01");
    expect(input.rowsFrom).toBe("2023-01-01");
    expect(input.months).toHaveLength(37);
    expect(input.months[0]).toBe("2023-10");
    expect(t1.rows.filter((r) => r.id === ids.oldest)).toHaveLength(1);
    expect(t1.earlierRows).toEqual([]);
  });

  it("returns the pair flag, the split parts, the excluded row and the interest category (folded name)", () => {
    const rows = new Map(input.statementAccounts.find((a) => a.id === ids.t1)!.rows.map((r) => [r.id, r]));
    expect(rows.get(ids.paired)?.paired).toBe(true);
    expect(rows.get(ids.interestRow)?.paired).toBe(false);
    expect(rows.get(ids.split)?.extraParts).toEqual([{ categoryId: ids.interest, amountMinor: 3000 }]);
    expect(rows.get(ids.excluded)).toMatchObject({ amountMinor: 700, direction: "CRDT" });
    expect([...input.interestCategoryIds]).toEqual([ids.interest]);
  });

  it("orders every paged read and stays within 6 + A requests plus one per extra page", () => {
    const reads = urls.filter((u) => u.includes("/rest/v1/"));
    for (const url of reads) expect(new URL(url).searchParams.get("order"), url).toBeTruthy();
    // Known trap 5: a paged read needs a TOTAL order, or a page boundary can repeat or skip a row.
    // Per table, the order must end in a key that is unique within the read.
    const unique: Record<string, RegExp> = {
      manual_items: /(^|,)(id|position)\.asc$/,
      accounts: /(^|,)id\.asc$/,
      categories: /(^|,)id\.asc$/,
      manual_balances: /^item_id\.asc,as_of\.asc$|(^|,)id\.asc$/,
      account_uploads: /(^|,)id\.asc$/,
    };
    for (const url of reads) {
      const parsed = new URL(url);
      const table = parsed.pathname.split("/").pop()!;
      const order = parsed.searchParams.get("order")!;
      if (table === "transactions") {
        if (parsed.searchParams.get("limit") === "1") continue; // the oldest-day read: one row
        expect(order, url).toMatch(/(^|,)id\.asc$/);
      } else {
        expect(order, url).toMatch(unique[table]!);
      }
    }
    // 1 items + 1 accounts + 1 categories + 2 balances pages + 1 uploads + 2 rows pages + 2 oldest (A = 2).
    expect(reads).toHaveLength(10);
  });

  it("the numbers made of it (hand-derived): T1, the tie, excluded rows counted, interest, parts; M1; M2 archived in July", () => {
    const view = buildSavings(input);
    const s = (id: string) => view.positions.find((p) => p.position.id === id) as PositionSeries;
    const value = (p: PositionSeries) => p.months.slice(-12).map((m) => (m.balance?.state === "value" ? m.balance.balanceMinor : m.balance?.state));
    // T1, months 2025-11..2026-10: 100100 to April; May +700 (excluded, still a balance move); June −2000;
    // July +10000; August +500; September +11000; October carries u1 (do wyciągu z 2026-09-30).
    expect(value(s(ids.t1))).toEqual([100100, 100100, 100100, 100100, 100100, 100100, 100800, 98800, 108800, 109300, 120300, 120300]);
    expect(s(ids.t1).months.slice(-12)[11]!.balance).toMatchObject({ carriedFrom: "2026-09-30" });
    expect(s(ids.t1).mismatch).toBeNull();
    expect(s(ids.t1).months.slice(-12).map((m) => m.interest!.monthMinor)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 3000, 500, 0, 0]);
    // January to the month: November and December 2025 include March 2025's 100.
    expect(s(ids.t1).months.slice(-12).map((m) => m.interest!.yearToDateMinor)).toEqual([100, 100, 0, 0, 0, 0, 0, 0, 3000, 3500, 3500, 3500]);
    expect(s(ids.t1).months.slice(-12)[6]!.parts).toMatchObject({ otherMinor: 700 });
    expect(s(ids.t1).months.slice(-12)[7]!.parts).toMatchObject({ withdrawalsMinor: -2000, otherMinor: 0 });
    expect(s(ids.t1).months.slice(-12)[8]!.parts).toMatchObject({ depositsMinor: 0, interestMinor: 3000, otherMinor: 7000 });
    expect(s(ids.t1).months.slice(-12)[10]!.parts).toMatchObject({ otherMinor: 11000 });
    // T2: an upload but no rows: no data anywhere.
    expect(value(s(ids.t2)).every((v) => v === "no-data")).toBe(true);
    // M1: entry i on 2023-10-01 + i days; 2025-11-30 is day 791, the last entry (2026-06-27) is 1000.
    expect(value(s(ids.m1))[0]).toBe(791);
    expect(value(s(ids.m1))[11]).toBe(1000);
    // M2: 50000 from March until June, omitted from July (Warsaw), its 2026-07-02 entry ignored; drop in July.
    // (Its months before March have no balance; whether they read "no data" or "omitted" is AC7's
    // question, asserted in pure.test.ts.)
    expect(value(s(ids.m2)).slice(0, 4).some((v) => typeof v === "number")).toBe(false);
    expect(value(s(ids.m2)).slice(4)).toEqual([50000, 50000, 50000, 50000, "omitted", "omitted", "omitted", "omitted"]);
    expect(view.totals.slice(-12)[8]!.archiveDrops.map((d) => d.dropMinor)).toEqual([-50000]);
  });
});

describe("RLS: who gets nothing", () => {
  async function readAs(client: SupabaseClient): Promise<SavingsInput | Error> {
    try {
      return await readSavingsInput(client, TODAY);
    } catch (error) {
      return error as Error;
    }
  }
  function expectNothing(result: SavingsInput | Error) {
    // An authenticated caller is filtered by RLS (empty), not refused: an error here would hide the
    // difference between "RLS hid the rows" and "the read is broken".
    expect(result).not.toBeInstanceOf(Error);
    if (result instanceof Error) return;
    expect(result.manualItems).toEqual([]);
    expect(result.statementAccounts).toEqual([]);
    expect(result.interestCategoryIds.size).toBe(0);
  }

  it("a signed-in non-member with TOTP gets nothing", async () => {
    expectNothing(await readAs(clientWith(outsider.aal2!)));
  });

  it("a member at aal1 (no factor) gets nothing", async () => {
    expectNothing(await readAs(noFactor.client));
  });

  it("a member with a factor but an aal1 token gets nothing", async () => {
    expectNothing(await readAs(clientWith(member.aal1)));
  });

  it("the same member at aal2 does get the data (the RLS cases above are not empty for another reason)", async () => {
    const result = await readAs(clientWith(member.aal2!));
    expect(result).not.toBeInstanceOf(Error);
    expect((result as SavingsInput).statementAccounts.length).toBe(2);
  });
});

describe("loadSavings", () => {
  it("builds the view for today in Warsaw through the request's client", async () => {
    state.client = clientWith(member.aal2!);
    const data = await loadSavings();
    expect(data.today).toBe(warsawDate(data.now));
    const current = data.today.slice(0, 7);
    const count = (Number(current.slice(0, 4)) - 2023) * 12 + Number(current.slice(5, 7)) - 10 + 1;
    expect(data.view.months).toHaveLength(Math.max(12, count));
    expect(data.view.months[0]).toBe("2023-10");
    expect(data.view.positions.map((p) => p.position.id)).toEqual(expect.arrayContaining([ids.m1, ids.t1, ids.t2]));
    expect(data.view.hasStatementAccounts).toBe(true);
  });
});
