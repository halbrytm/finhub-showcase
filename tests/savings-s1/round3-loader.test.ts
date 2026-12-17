/**
 * #152 Savings S1, round-3 verifier: the loader's whole-history read (`src/lib/savings/data.ts`, read 7)
 * against the local stack, through a real PostgREST session (invented TOTP member). AC4b says every
 * upload is checked; this asserts that rows booked BEFORE the window reach the check through the real
 * loader, page past 1000, are counted exactly once next to the window's rows, and give the oldest
 * booking day — and that the seeded manual items, which share one `created_at`, take colours in
 * `position` order (/cto 2026-10-25).
 *
 * Every row is invented and committed (PostgREST cannot see an open transaction); `snapshotPublic`
 * restores every public table afterwards and the invented user is deleted.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Sql, TransactionSql } from "postgres";
import { API_URL, connect, dropUsers, localKeys, realUser, snapshotPublic, type RealUser } from "../support/real-household.ts";
import { readSavingsInput } from "../../src/lib/savings/data.ts";
import { buildSavings, type PositionSeries, type SavingsView } from "../../supabase/functions/_shared/savings/series.ts";
import type { SavingsInput } from "../../supabase/functions/_shared/savings/types.ts";

const TODAY = "2026-10-25";
const BULK = 1001;

let sql: Sql;
let restore: () => Promise<void>;
let member: RealUser;
const ids = {
  qa: crypto.randomUUID(), qb: crypto.randomUUID(), qc: crypto.randomUUID(),
  a1: crypto.randomUUID(), a2: crypto.randomUUID(), a3: crypto.randomUUID(), a4: crypto.randomUUID(),
  b1: crypto.randomUUID(), b2: crypto.randomUUID(), c1: crypto.randomUUID(),
  onRowsFrom: crypto.randomUUID(),
};

async function seed(tx: TransactionSql) {
  const by = member.id;
  await tx`set local session_replication_role = replica`;
  await tx`insert into public.accounts (id, name, currency, kind, own_number, display_name) values
    (${ids.qa}, 'Invented QA', 'PLN', 'savings', 'PL61109010140000071219812876', 'Invented Saver QA'),
    (${ids.qb}, 'Invented QB', 'PLN', 'savings', 'PL61109010140000071219812877', 'Invented Saver QB'),
    (${ids.qc}, 'Invented QC', 'PLN', 'savings', 'PL61109010140000071219812878', 'Invented Saver QC')`;
  const up = (id: string, account: string, balance: number, asOf: string) =>
    tx`insert into public.account_uploads (id, account_id, uploaded_by, uploaded_at, rows_added, rows_present,
      newest_booking_date, oldest_resolved_date, balance_minor, balance_as_of, file)
      values (${id}, ${account}, ${by}, ${`${asOf}T18:00:00Z`}, 0, 0, ${asOf}, ${asOf}, ${balance}, ${asOf}, '\\x01'::bytea)`;
  const tr = (account: string, upload: string, date: string, dir: "CRDT" | "DBIT", amount: number, id: string = crypto.randomUUID()) =>
    tx`insert into public.transactions (id, account_id, entry_reference, booking_date, transaction_date_resolved, status,
      amount_minor, currency, direction, origin, upload_id)
      values (${id}, ${account}, ${crypto.randomUUID()}, ${date}, ${date}, 'BOOK', ${amount}, 'PLN', ${dir}, 'upload', ${upload})`;

  // QA, consistent over its whole history. Running balance:
  //   1001 rows of +1 booked 2022-01-01 .. 2023-11-29        →  1001   (earlier, two pages)
  //   2024-03-01 +5000                                       →  6001   (earlier)
  //   2025-01-01 +300 (exactly on rowsFrom)                  →  6301   (window)
  //   2026-02-10 +100                                        →  6401   (window)
  // Uploads: A1 2023-12-31 = 1001, A2 2024-06-30 = 6001, A3 2025-03-31 = 6301, A4 2026-09-30 = 6401.
  await up(ids.a1, ids.qa, 1001, "2023-12-31");
  await up(ids.a2, ids.qa, 6001, "2024-06-30");
  await up(ids.a3, ids.qa, 6301, "2025-03-31");
  await up(ids.a4, ids.qa, 6401, "2026-09-30");
  await tx`insert into public.transactions (account_id, entry_reference, booking_date, transaction_date_resolved, status,
      amount_minor, currency, direction, origin, upload_id)
    select ${ids.qa}::uuid, 'invented-r3-' || i, date '2022-01-01' + (i % 698), date '2022-01-01' + (i % 698), 'BOOK',
      1, 'PLN', 'CRDT', 'upload', ${ids.a1}::uuid from generate_series(1, ${BULK}) as i`;
  await tr(ids.qa, ids.a2, "2024-03-01", "CRDT", 5000);
  await tr(ids.qa, ids.a3, "2025-01-01", "CRDT", 300, ids.onRowsFrom);
  await tr(ids.qa, ids.a4, "2026-02-10", "CRDT", 100);

  // QB: the old upload B1 disagrees, and only the EARLIER row shows it.
  //   2024-08-01 +700 (earlier), 2025-01-01 +300 (window). B2 2025-03-31 = 5300.
  //   B1 2024-06-30 says 5000; rebuilt from B2: 5300 − (700 + 300) = 4300.
  await up(ids.b1, ids.qb, 5000, "2024-06-30");
  await up(ids.b2, ids.qb, 5300, "2025-03-31");
  await tr(ids.qb, ids.b1, "2024-08-01", "CRDT", 700);
  await tr(ids.qb, ids.b2, "2025-01-01", "CRDT", 300);

  // QC: rows only inside the window; its oldest booking day is its first window row.
  await up(ids.c1, ids.qc, 800, "2025-04-30");
  await tr(ids.qc, ids.c1, "2025-04-02", "CRDT", 800);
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
  await sql.begin((tx) => seed(tx));
}, 60_000);

afterAll(async () => {
  await restore();
  await dropUsers(sql, [member?.id].filter(Boolean) as string[]);
  await sql.end({ timeout: 5 });
}, 60_000);

describe("readSavingsInput: the whole history of the statement accounts (AC4b)", () => {
  let input: SavingsInput;
  let view: SavingsView;
  const urls: string[] = [];
  beforeAll(async () => {
    input = await readSavingsInput(clientWith(member.aal2!, (url) => urls.push(url)), TODAY);
    view = buildSavings(input);
  }, 30_000);

  const account = (id: string) => input.statementAccounts.find((a) => a.id === id)!;
  const position = (id: string) => view.positions.find((p) => p.position.id === id) as PositionSeries;
  const value = (p: PositionSeries) => p.months.map((m) => (m.balance?.state === "value" ? m.balance.balanceMinor : m.balance?.state));

  it("S4 §7: reads the whole history past 1000 exactly once across the old read boundary", () => {
    const qa = account(ids.qa);
    expect(input.rowsFrom).toBe("2022-01-01");
    expect(input.months[0]).toBe("2022-01");
    expect(input.months).toHaveLength(58);
    expect(qa.earlierRows).toEqual([]);
    expect(qa.rows).toHaveLength(BULK + 3);
    expect(new Set(qa.rows.map((r) => r.id)).size).toBe(BULK + 3);
    expect(qa.rows.filter((r) => r.id === ids.onRowsFrom)).toHaveLength(1);
    expect(qa.rows.filter((r) => r.bookingDate < "2025-01-01")).toHaveLength(BULK + 1);
  });

  it("the oldest booking day: from the earlier rows when there are any, else the first window row", () => {
    expect(account(ids.qa).oldestBookingDate).toBe("2022-01-01");
    expect(account(ids.qb).oldestBookingDate).toBe("2024-08-01");
    expect(account(ids.qc).oldestBookingDate).toBe("2025-04-02");
  });

  it("a consistent whole history gives no mismatch; its figures stand on the window", () => {
    const qa = position(ids.qa);
    expect(qa.mismatch).toBeNull();
    // Nov 2025 .. Jan 2026 → A4 6401 − 100 = 6301; Feb .. Sep 6401; Oct carries A4.
    expect(value(qa).slice(-12)).toEqual([6301, 6301, 6301, 6401, 6401, 6401, 6401, 6401, 6401, 6401, 6401, 6401]);
  });

  it("an upload older than the window that only an earlier row contradicts is named", () => {
    expect(position(ids.qb).mismatch).toMatchObject({ balanceAsOf: "2024-06-30", statedMinor: 5000, rebuiltMinor: 4300 });
    expect(position(ids.qc).mismatch).toBeNull();
  });

  it("stays within 6 + A requests plus one per extra page, each paged read in a total order", () => {
    const reads = urls.filter((u) => u.includes("/rest/v1/"));
    for (const url of reads) {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("/transactions")) expect(parsed.searchParams.get("order"), url).toMatch(/(^|,)id\.asc$/);
    }
    // 1 items + 1 accounts + 1 categories + 1 balances + 1 uploads + 1 window rows + earlier rows: QA 2
    // pages, QB 1, QC 1 (A = 3).
    expect(reads).toHaveLength(10);
  });

  it("the seeded manual items share one created_at and take colours in position order", async () => {
    const seeded = await sql<{ id: string; position: string; created_at: Date }[]>`
      select id, position, created_at from public.manual_items where item_group = 'oszczednosci' and archived_at is null order by position`;
    // After `db:reset` the two seeded savings items exist (migration 20261004120000, one insert).
    expect(seeded.length).toBeGreaterThanOrEqual(2);
    const [first, second] = seeded;
    expect(first!.created_at.getTime()).toBe(second!.created_at.getTime());
    const colour = (id: string) => view.positions.find((p) => p.position.id === id)?.position.colourIndex;
    expect(colour(first!.id)).toBeDefined();
    expect(colour(first!.id)! < colour(second!.id)!).toBe(true);
  });
});
