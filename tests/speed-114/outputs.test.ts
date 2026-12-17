/** #114 AC1/AC4: fixed outputs from invented committed fixtures through real member PostgREST.
 * Every public table is restored from snapshot between tests and at the end; invented auth users
 * are explicitly removed. Network hooks change only timing, not the data returned by Supabase.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  API_URL, bankRow, category, connect, dropUsers, localKeys, realUser, seedBank, snapshotPublic,
  type RealUser,
} from "../support/real-household.ts";
import { shiftMonth, warsawDate } from "../../supabase/functions/_shared/calendar.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
const { loadHome }: typeof import("../../src/lib/home/data.ts") = await import(process.env.FINHUB_114_HOME_COPY ?? "../../src/lib/home/data.ts");
import { buildLists } from "../../src/lib/home/view.ts";
import { loadMiesiac } from "../../src/lib/miesiac/data.ts";
import { buildMiesiac } from "../../src/lib/miesiac/view.ts";
import { loadManualItems } from "../../src/lib/manual/data.ts";
const { loadMonth }: typeof import("../../src/lib/transakcje/data.ts") = await import(process.env.FINHUB_114_DATA_COPY ?? "../../src/lib/transakcje/data.ts");
import { loadOpeningScreen, loadPage } from "../../src/lib/transakcje/stream.ts";
import { loadUploadedAccounts } from "../../src/lib/sosna/accounts.ts";

const sql = connect();
let restore: () => Promise<void>;
let member: RealUser;
const today = warsawDate(new Date());
const month = today.slice(0, 7);
const previous = shiftMonth(month, -1);
const dayAgo = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
const words = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");

beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
}, 60_000);
beforeEach(async () => {
  await restore();
  state.client = member.client;
});
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { if (member) await dropUsers(sql, [member.id]); await sql.end({ timeout: 5 }); }
});

async function seenBeforeRows() {
  await sql`insert into public.member_seen (user_id, seen_at, baseline)
    values (${member.id}, clock_timestamp() - interval '1 minute', clock_timestamp() - interval '1 minute')`;
}

async function observedClient(hook: (path: string, phase: "start" | "end", url: URL) => Promise<void>): Promise<SupabaseClient> {
  const client = createClient(API_URL, localKeys().publishable, {
    auth: { persistSession: false },
    global: { fetch: async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const path = url.pathname;
      await hook(path, "start", url);
      const response = await fetch(input, init);
      // Fully receive the real response before a hook commits a concurrent row.
      await response.clone().text();
      await hook(path, "end", url);
      return response;
    } },
  });
  const session = (await member.client.auth.getSession()).data.session!;
  const result = await client.auth.setSession({ access_token: session.access_token, refresh_token: session.refresh_token });
  if (result.error) throw new Error("Invented local session setup failed");
  return client;
}

describe("#114 AC4 — Home's open_app dependency and preserved new rule", () => {
  it("first opening calls open_app exactly once and does not mark existing rows new", async () => {
    const bank = await seedBank(sql);
    const id = await bankRow(sql, bank, "Invented existing", { date: today, amount: 1234 });
    const calls: string[] = [];
    state.client = await observedClient(async (path, phase) => { if (phase === "start") calls.push(path); });
    const home = await loadHome();
    expect(home.recent.map((row) => row.id)).toEqual([id]);
    expect(home.data.newIds).toEqual([]);
    expect(calls.filter((path) => path.endsWith("/rpc/open_app"))).toHaveLength(1);
    expect((await sql`select user_id from public.member_seen where user_id = ${member.id}`)).toHaveLength(1);
  });

  it("uses the returned opening baseline: fresh rows appear once, then clear at the next later successful sync", async () => {
    const bank = await seedBank(sql);
    await seenBeforeRows();
    const old = await bankRow(sql, bank, "Invented old", { date: today, insertedAt: new Date(Date.now() - 120_000) });
    const fresh = await bankRow(sql, bank, "Invented fresh", { date: today });
    await sql`update public.bank_connections set last_successful_sync_at = clock_timestamp() where id = ${bank.connectionId}`;
    const first = await loadHome();
    expect(first.data.newIds).toEqual([fresh]);
    expect(first.recent.map((row) => row.id).sort()).toEqual([old, fresh].sort());
    await sql`update public.bank_connections set last_successful_sync_at = clock_timestamp() where id = ${bank.connectionId}`;
    const second = await loadHome();
    expect(second.data.newIds).toEqual([]);
    expect(second.recent.map((row) => row.id).sort()).toEqual([old, fresh].sort());
  });

  it("starts no transaction request before open_app finishes; a row arriving during that wait is not lost or duplicated", async () => {
    const bank = await seedBank(sql);
    await seenBeforeRows();
    let inserted = "";
    let openingEnded = false;
    const earlyReads: string[] = [];
    let openings = 0;
    state.client = await observedClient(async (path, phase) => {
      if (path.endsWith("/rpc/open_app") && phase === "start") {
        openings++;
        inserted = await bankRow(sql, bank, "Invented arriving during gate", { date: dayAgo(10), amount: 4321 });
      }
      if (path.endsWith("/rpc/open_app") && phase === "end") openingEnded = true;
      if (path.endsWith("/transactions") && phase === "start" && !openingEnded) earlyReads.push(path);
    });
    const home = await loadHome();
    expect(earlyReads).toEqual([]);
    expect(openings).toBe(1);
    expect(home.data.newIds).toEqual([inserted]);
    expect(home.earlierNew.map((row) => row.id)).toEqual([inserted]);
    const lists = buildLists(home);
    expect(lists.earlierCount).toBe(1);
    expect(lists.earlier.flatMap((day) => day.rows.map((row) => row.id))).toEqual([inserted]);
  });

  it("a row committed after both Home transaction snapshots is new on the next opening", async () => {
    const bank = await seedBank(sql);
    await seenBeforeRows();
    let completed = 0;
    let late = "";
    state.client = await observedClient(async (path, phase) => {
      if (path.endsWith("/transactions") && phase === "end" && ++completed === 2) {
        late = await bankRow(sql, bank, "Invented committed after read", { date: dayAgo(11), amount: 555 });
      }
    });
    const first = await loadHome();
    expect(completed).toBe(2);
    expect(first.data.rows).toEqual([]);
    state.client = member.client;
    const second = await loadHome();
    expect(second.data.newIds).toEqual([late]);
    expect(second.earlierNew.map((row) => row.id)).toEqual([late]);
  });
});

describe("#114 AC1 — manual histories and independent expected figures", () => {
  it("Home and standalone manual reads keep empty items, exclude archived ones, cap histories at 12 and preserve authors/date order", async () => {
    await sql`update public.manual_items set archived_at = clock_timestamp() where archived_at is null`;
    const [full] = await sql<{ id: string }[]>`insert into public.manual_items (name, item_group) values ('Invented with history', 'konta') returning id`;
    const [empty] = await sql<{ id: string }[]>`insert into public.manual_items (name, item_group) values ('Invented without history', 'oszczednosci') returning id`;
    const [archived] = await sql<{ id: string }[]>`insert into public.manual_items (name, item_group, archived_at)
      values ('Invented archived', 'zobowiazania', clock_timestamp()) returning id`;
    const unknownAuthor = crypto.randomUUID();
    for (let n = 1; n <= 14; n++) {
      await sql`insert into public.manual_balances (item_id, as_of, amount_minor, note, entered_by)
        values (${full!.id}, ${dayAgo(n)}, ${n * 100}, ${`Invented note ${n}`}, ${n % 2 ? member.id : unknownAuthor})`;
    }
    const expected = [
      { id: full!.id, name: "Invented with history", item_group: "konta", entries: Array.from({ length: 12 }, (_, i) => ({
        as_of: dayAgo(i + 1), amount_minor: (i + 1) * 100, note: `Invented note ${i + 1}`, author: (i + 1) % 2 ? "Ty" : "Druga osoba",
      })) },
      { id: empty!.id, name: "Invented without history", item_group: "oszczednosci", entries: [] },
    ];
    expect(await loadManualItems(member.client)).toEqual(expected);
    const home = await loadHome();
    expect(home.manualItems).toEqual(expected);
    expect(home.manualItems.map((item) => item.id)).not.toContain(archived!.id);
  });

  it("Miesiąc keeps fixed income/expense/refund arithmetic in both an open and closed month, and the previous month stays separate", async () => {
    const selected = previous;
    const prior = shiftMonth(selected, -1);
    const bank = await seedBank(sql);
    const expense = await category(sql, "Invented groceries");
    const salary = await category(sql, "Invented salary");
    const own = await category(sql, "Invented own transfer", { own: true });
    await bankRow(sql, bank, "Invented income", { date: `${selected}-02`, amount: 100000, direction: "CRDT", categoryId: salary });
    await bankRow(sql, bank, "Invented debit", { date: `${selected}-03`, amount: 12000, categoryId: expense });
    await bankRow(sql, bank, "Invented refund", { date: `${selected}-04`, amount: 2000, direction: "CRDT", categoryId: expense });
    await bankRow(sql, bank, "Invented uncategorised", { date: `${selected}-05`, amount: 3000 });
    await bankRow(sql, bank, "Invented excluded", { date: `${selected}-06`, amount: 9000, excluded: true, categoryId: expense });
    await bankRow(sql, bank, "Invented own", { date: `${selected}-07`, amount: 5000, categoryId: own });
    await bankRow(sql, bank, "Invented prior income", { date: `${prior}-02`, amount: 80000, direction: "CRDT", categoryId: salary });
    await bankRow(sql, bank, "Invented prior debit", { date: `${prior}-03`, amount: 10000, categoryId: expense });
    const open = await loadMiesiac(selected);
    const openView = buildMiesiac(open, selected, new Date());
    expect(open.closed).toBe(false);
    expect(open.changedCount).toBe(0);
    expect(open.month.rows).toHaveLength(6);
    expect(open.previous.rows).toHaveLength(2);
    expect(openView.uncategorised.count).toBe(1);
    expect(openView.figures.available).toBe(true);
    if (!openView.figures.available) throw new Error("Single-currency fixture must have figures");
    expect(Object.fromEntries(Object.entries(openView.figures.balance).map(([key, value]) => [key, typeof value === "string" ? words(value) : value])))
      .toMatchObject({ income: "+1 000,00 zł", expenses: "−130,00 zł", remainder: "+870,00 zł", remainderNegative: false });
    expect(words(openView.figures.expenses.total)).toBe("130,00 zł");
    await sql`insert into public.closed_months (month, closed_by) values (${`${selected}-01`}, ${member.id})`;
    const closed = await loadMiesiac(selected);
    const closedView = buildMiesiac(closed, selected, new Date());
    expect(closed.closed).toBe(true);
    expect(closed.changedCount).toBe(0);
    expect(closed.month.rows).toEqual(open.month.rows);
    expect(closed.previous.rows).toEqual(open.previous.rows);
    expect(closedView.figures).toEqual(openView.figures);
    expect(closedView.unlockLabel).toMatch(/^Odblokuj /);
    expect(closedView.closeLabel).toBeNull();
    expect(closedView.closedLine).toMatch(/ · Ty$/);
  });

  it("changed/gap filters cannot leak new ids from broader cleared lookups or share clears across members", async () => {
    const bank = await seedBank(sql);
    await seenBeforeRows();
    const outside = await bankRow(sql, bank, "Invented outside filter", { date: `${previous}-02` });
    await sql`insert into public.closed_months (month, closed_by) values (${`${previous}-01`}, ${member.id})`;
    await sql`select pg_sleep(0.005)`;
    const kept = await bankRow(sql, bank, "Invented after close", { date: `${previous}-03` });
    const cleared = await bankRow(sql, bank, "Invented cleared after close", { date: `${previous}-04` });
    await sql`insert into public.transaction_cleared (user_id, transaction_id) values (${member.id}, ${cleared})`;
    // The seen tables deliberately have no user FK: an invented other id suffices to test the
    // caller's own-row policy; that other member's clear must not clear this caller's row.
    await sql`insert into public.transaction_cleared (user_id, transaction_id) values (${crypto.randomUUID()}, ${kept})`;
    const filtered = await loadMonth(previous, { changedAfterClose: true });
    expect(filtered.rows.map((row) => row.id)).toEqual([cleared, kept]);
    expect(filtered.newIds).toEqual([kept]);
    expect(filtered.newIds).not.toContain(outside);
    const gaps = await loadMonth(previous, { gapsOnly: true });
    expect(gaps.rows).toEqual([]); // Pairing is not configured in the empty local stack.
    expect(gaps.newIds).toEqual([]);
    const whole = await loadMonth(previous);
    expect(whole.newIds.sort()).toEqual([outside, kept].sort());
  });

  it("Home's merged accounts keep expired bank choices but expose only uploaded savings accounts with history in the uploaded list", async () => {
    const bank = await seedBank(sql, "Invented expired bank");
    await sql`update public.bank_connections set status = 'expired' where id = ${bank.connectionId}`;
    const [uploaded] = await sql<{ id: string }[]>`insert into public.accounts (name, display_name, kind, currency, own_number)
      values ('Invented uploaded', 'Invented uploaded', 'savings', 'PLN', ${"PL" + "8".repeat(26)}) returning id`;
    const [empty] = await sql<{ id: string }[]>`insert into public.accounts (name, display_name, kind, currency, own_number)
      values ('Invented no uploads', 'Invented no uploads', 'savings', 'PLN', ${"PL" + "7".repeat(26)}) returning id`;
    const uploadedAt = `${dayAgo(3)}T10:00:00.000Z`;
    await sql`insert into public.account_uploads
      (account_id, uploaded_by, uploaded_at, rows_added, rows_present, newest_booking_date, oldest_resolved_date, balance_minor, balance_as_of, file)
      values (${uploaded!.id}, ${member.id}, ${uploadedAt}, 0, 0, ${dayAgo(1)}, ${dayAgo(2)}, 67890, ${dayAgo(1)}, ${Buffer.from("invented")})`;
    const uploadFilters: string[] = [];
    state.client = await observedClient(async (path, phase, url) => {
      if (path.endsWith("/account_uploads") && phase === "start") uploadFilters.push(url.searchParams.get("account_id") ?? "");
    });
    const home = await loadHome();
    expect(home.data.accounts).toEqual([
      { id: bank.accountId, name: "Invented expired bank", colour: "unknown" },
      { id: empty!.id, name: "Invented no uploads", colour: "sosna" },
      { id: uploaded!.id, name: "Invented uploaded", colour: "sosna" },
    ]);
    const expected = [{ accountId: uploaded!.id, name: "Invented uploaded", balanceMinor: 67890,
      balanceAsOf: dayAgo(1), dataThrough: dayAgo(1), lastUploadedAt: uploadedAt.replace(".000Z", "+00:00"),
      lastUploadedBy: member.id, numberLastFour: "8888" }];
    expect(home.uploadedAccounts).toEqual(expected);
    expect(await loadUploadedAccounts(member.client)).toEqual(expected);
    expect(uploadFilters).toHaveLength(1);
    expect(uploadFilters[0]).not.toContain(bank.accountId);
    expect(uploadFilters[0]).toContain(uploaded!.id);
    expect(uploadFilters[0]).toContain(empty!.id);
  });

  it("Transakcje all sorts, one-month mode and search retain fixed rows/amounts/new marks", async () => {
    const bank = await seedBank(sql, "Invented List Bank");
    await seenBeforeRows();
    const debit = await bankRow(sql, bank, "Invented needle debit", { date: `${month}-01`, amount: 2345 });
    const credit = await bankRow(sql, bank, "Invented needle credit", { date: `${month}-02`, amount: 900, direction: "CRDT" });
    const oldMonth = await bankRow(sql, bank, "Invented needle older", { date: `${previous}-02`, amount: 500 });
    await sql`insert into public.transaction_cleared (user_id, transaction_id) values (${member.id}, ${credit})`;
    for (const sort of ["chronologicznie", "kategorie", "kwota-malejaco", "kwota-rosnaco"]) {
      const page = await loadPage({ miesiac: month, zakres: "miesiac", sort }, { kind: "opening" }, new Date());
      const expectedIds = sort === "kwota-malejaco" ? [debit, credit] : [credit, debit];
      expect(page.rows.map((row) => row.id), sort).toEqual(expectedIds);
      expect(page.rows.map((row) => [row.id, words(row.amount), row.isNew]), sort).toEqual(expectedIds.map((id) => [
        id, id === debit ? "−23,45 zł" : "+9,00 zł", id === debit,
      ]));
      expect(page.rows.map((row) => row.id)).not.toContain(oldMonth);
    }
    const searched = await loadOpeningScreen({ miesiac: month, zakres: "miesiac", q: "needle" }, new Date());
    expect(searched.stream!.rows.map((row) => [row.id, row.isNew])).toEqual([[credit, false], [debit, true]]);
    expect(searched.summary!.total.count).toBe(2);
    expect(words(searched.summary!.total.text)).toBe("−14,45 zł");
    const allMonths = await loadOpeningScreen({ miesiac: month, q: "needle" }, new Date());
    expect(allMonths.summary!.total.count).toBe(3);
    expect(words(allMonths.summary!.total.text)).toBe("−19,45 zł");
    expect(allMonths.stream!.rows.filter((row) => row.isNew).map((row) => row.id).sort()).toEqual([debit, oldMonth].sort());
  });
});
