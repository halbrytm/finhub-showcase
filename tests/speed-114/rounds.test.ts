/** #114 AC2: actual page loaders, real member and local PostgREST/GoTrue, fetch start/end tracing.
 * The probe releases parallel real responses together after a 30ms batching window (not mock
 * responses), so differing local endpoint latencies cannot invent a chain of unrelated calls. The gate is measured separately and excluded from
 * each screen's data rounds. Every committed fixture is restored by snapshotPublic.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { API_URL, bankRow, category, connect, dropUsers, localKeys, realUser, seedBank, snapshotPublic, type Bank, type RealUser } from "../support/real-household.ts";
import { currentMonthKey, shiftMonth, warsawDate } from "../../supabase/functions/_shared/calendar.ts";

interface Call { method: string; url: URL; start: number; end: number; round: number }
const state = vi.hoisted(() => ({ client: null as unknown, afterGate: () => {} }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
// E1 now reads the per-device view cookie. These direct page calls represent an unset preference;
// browser request/cookie behaviour is asserted in miesiac.spec.ts. No call-count assertion changes.
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", async (original) => ({ ...await original<object>(), redirect: (path: string) => { throw new Error(`redirect:${path}`); }, notFound: () => { throw new Error("not-found"); } }));
vi.mock("@/lib/auth/session", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/session")>("@/lib/auth/session");
  return { ...actual, requireMember: async () => { await actual.requireMember(); state.afterGate(); } };
});
import HomePage from "../../src/app/(app)/page.tsx";
import MiesiacPage from "../../src/app/(app)/miesiac/page.tsx";
import MorePage from "../../src/app/(app)/wiecej/page.tsx";
import TransactionsPage from "../../src/app/(app)/transakcje/page.tsx";
import DetailsPage from "../../src/app/(app)/transakcje/[id]/page.tsx";

const sql = connect();
let restore: () => Promise<void>;
let member: RealUser;
let bank: Bank;
let rowId: string;
let previousId: string;
let categoryId: string;
let client: SupabaseClient;
let denseSeeded = false;
let calls: Call[] = [];
let gateCalls: Call[] = [];
const now = new Date();
const today = warsawDate(now);
const month = currentMonthKey(now);
const previousMonth = shiftMonth(month, -1);

const realFetch = globalThis.fetch.bind(globalThis);
interface Pending { response: Promise<Response>; resolve: (response: Response) => void; reject: (error: unknown) => void; call: Call }
let pending: Pending[] = [];
let releaseScheduled = false;
async function tracedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== API_URL) throw new Error("The speed probe permits only the local Supabase API");
  const start = performance.now();
  const call: Call = { method: init?.method ?? (input instanceof Request ? input.method : "GET"), url, start, end: Infinity,
    round: 1 + Math.max(0, ...calls.filter((previous) => previous.end <= start).map((previous) => previous.round)) };
  calls.push(call);
  const response = realFetch(input, init);
  const returned = new Promise<Response>((resolve, reject) => pending.push({ response, resolve, reject, call }));
  if (!releaseScheduled) {
    releaseScheduled = true;
    setTimeout(() => { void releaseBatch(); }, 30);
  }
  return returned;
}
async function releaseBatch() {
  const batch = pending;
  pending = [];
  // Keep the window open while an endpoint responds: no member of a parallel batch is delivered
  // early just because its database query was faster than another independent query.
  const responses = await Promise.allSettled(batch.map((entry) => entry.response));
  releaseScheduled = false;
  const end = performance.now();
  for (const entry of batch) entry.call.end = end;
  for (const [index, entry] of batch.entries()) {
    const response = responses[index]!;
    if (response.status === "fulfilled") entry.resolve(response.value);
    else entry.reject(response.reason);
  }
  if (pending.length > 0 && !releaseScheduled) {
    releaseScheduled = true;
    setTimeout(() => { void releaseBatch(); }, 30);
  }
}

beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  const session = (await member.client.auth.getSession()).data.session!;
  client = createClient(API_URL, localKeys().publishable, { global: { fetch: tracedFetch }, auth: { autoRefreshToken: false, persistSession: false } });
  const initialized = await client.auth.setSession({ access_token: session.access_token, refresh_token: session.refresh_token });
  if (initialized.error) throw new Error("Invented speed-test session failed");
  state.client = client;
  bank = await seedBank(sql, "Invented Speed Bank");
  categoryId = await category(sql, "Invented Speed Category");
  rowId = await bankRow(sql, bank, "Invented speed groceries", { date: today, amount: 2300, categoryId });
  previousId = await bankRow(sql, bank, "Invented previous salary", { date: `${previousMonth}-12`, amount: 300000, direction: "CRDT" });
  await sql`insert into public.member_profiles (user_id, display_name) values (${member.id}, 'Invented Speed Member') on conflict (user_id) do update set display_name = excluded.display_name`;
  await sql`insert into public.transaction_comments (transaction_id, body, updated_by) values (${rowId}, 'Invented speed comment', ${member.id})`;
  const items = await sql<{ id: string }[]>`insert into public.manual_items (name, item_group) values ('Invented speed cash', 'konta'), ('Invented speed empty', 'oszczednosci') returning id`;
  await sql`insert into public.manual_balances (item_id, as_of, amount_minor, entered_by) values (${items[0]!.id}, ${today}, 12000, ${member.id})`;
  await baseline();
}, 60_000);

afterAll(async () => {
  try { if (restore) await restore(); }
  finally { if (member) await dropUsers(sql, [member.id]); await sql.end({ timeout: 5 }); }
});

async function baseline() {
  await sql`insert into public.member_seen (user_id, baseline, seen_at) values (${member.id}, clock_timestamp() - interval '1 minute', clock_timestamp() - interval '1 minute')
    on conflict (user_id) do update set baseline = excluded.baseline, seen_at = excluded.seen_at`;
}
function label(call: Call): string { return `${call.method} ${call.url.pathname.replace(/^\/(rest|auth)\/v1\//, "")}`; }
function duplicateReads(trace: Call[]): string[] {
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const call of trace.filter((c) => c.method === "GET" && c.url.pathname.startsWith("/rest/v1/"))) {
    // Projection is not a filter: the same rows must not be fetched twice with different select lists.
    // Retain order/paging so distinct pages of a paged read are not falsely treated as duplicates.
    const normalized = new URLSearchParams([...call.url.searchParams].filter(([key]) => key !== "select").sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv))).toString();
    const key = `${call.url.pathname}?${normalized}`;
    if (seen.has(key)) duplicates.push(label(call));
    seen.add(key);
  }
  return duplicates;
}
async function measure(name: string, run: () => Promise<unknown>, limit: number) {
  calls = [];
  state.afterGate = () => { gateCalls = calls; calls = []; };
  await run();
  const count = Math.max(0, ...calls.map((call) => call.round));
  process.stdout.write(`${name}: gate ${gateCalls.length} calls; data ${calls.length} calls / ${count} rounds\n${Array.from({ length: count }, (_, i) => `${i + 1}: ${calls.filter((c) => c.round === i + 1).map(label).join(" | ")}`).join("\n")}\n`);
  expect(duplicateReads(calls), `${name}: duplicated reads`).toEqual([]);
  expect(count, `${name}: data-call rounds`).toBeLessThanOrEqual(limit);
  return calls;
}

async function seedDense() {
  if (denseSeeded) return;
    await sql`insert into public.transactions (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction, raw_payload_id, merchant_display)
      select ${bank.accountId}, 'invented-speed-dense-' || n, ${today}::date, ${today}::date, 'BOOK', 1, 'PLN', 'DBIT', ${bank.rawPayloadId}, 'Invented speed dense ' || n from generate_series(1,105) n`;
  denseSeeded = true;
}

describe("speed-114 AC2 — measured real page reads", () => {
  it("the gate starts GoTrue and membership before either finishes", async () => {
    calls = [];
    const actual = await vi.importActual<typeof import("@/lib/auth/session")>("@/lib/auth/session");
    await actual.requireMember();
    const user = calls.find((c) => c.url.pathname === "/auth/v1/user")!;
    const membership = calls.find((c) => c.url.pathname === "/rest/v1/rpc/is_household_member")!;
    expect(user).toBeDefined(); expect(membership).toBeDefined();
    expect(Math.max(user.start, membership.start)).toBeLessThan(Math.min(user.end, membership.end));
  });
  it("Home stays within 3 data rounds, calls open_app once and reads rows only after it returns", async () => {
    await baseline();
    const trace = await measure("Home", () => HomePage(), 3);
    const opens = trace.filter((c) => c.url.pathname.endsWith("/rpc/open_app"));
    expect(opens).toHaveLength(1);
    // SE2 adds bounded health reads, not another serial round or bank_connections read.
    const reads = (table: string) => trace.filter(c => c.url.pathname === `/rest/v1/${table}`);
    expect(reads('bank_connections')).toHaveLength(1);
    for (const table of ['sync_runs','connection_accesses']) {
      expect(reads(table)).toHaveLength(1);
      expect(reads(table)[0]!.round).toBe(1);
    }
    expect(reads('sync_runs')[0]!.url.searchParams.get('limit')).toBe('60');
    const since = reads('connection_accesses')[0]!.url.searchParams.get('accessed_at')!;
    expect(since).toMatch(/^gte\./);
    expect(Math.abs(Date.parse(since.slice(4)) - (Date.now()-48*3_600_000))).toBeLessThan(5_000);
    const accountReads = reads('accounts');
    expect(accountReads).toHaveLength(2);
    expect(new Set(accountReads.map(c=>c.url.searchParams.get('select'))).size).toBe(2);

    for (const read of trace.filter((c) => c.url.pathname.endsWith("/transactions"))) expect(read.start).toBeGreaterThanOrEqual(opens[0]!.end);
  });
  it("Więcej stays within 2 data rounds with nonempty and empty manual history", () => measure("Więcej", () => MorePage(), 2));
  for (const closed of [false, true]) it(`Miesiąc ${closed ? "closed" : "open"} stays within 3 data rounds`, async () => {
    if (closed) await sql`insert into public.closed_months (month, closed_at, closed_by) values (${`${previousMonth}-01`}, clock_timestamp() - interval '1 minute', ${member.id}) on conflict (month) do nothing`;
    else await sql`delete from public.closed_months where month = ${`${previousMonth}-01`}`;
    await measure(`Miesiąc ${closed ? "closed" : "open"}`, () => MiesiacPage({ searchParams: Promise.resolve({ miesiac: previousMonth }) }), 3);
  });
  for (const sort of ["chronologicznie", "kategorie", "kwota-malejaco", "kwota-rosnaco"]) for (const search of [false, true]) {
    it(`Transakcje ${sort}${search ? " search" : ""} stays within 2 data rounds`, async () => {
      await baseline();
      await measure(`Transakcje ${sort}${search ? " search" : ""}`, () => TransactionsPage({ searchParams: Promise.resolve({ miesiac: month, sort, ...(search ? { q: "Invented speed" } : {}) }) }), 2);
    });
  }
  it("Transakcje explicit one-month stays within 2 data rounds", async () => {
    await baseline();
    await measure("Transakcje one-month", () => TransactionsPage({ searchParams: Promise.resolve({ miesiac: month, zakres: "miesiac", konto: bank.accountId, kategoria: categoryId, komentarz: "1" }) }), 2);
  });
  it("details stays within 2 rounds including the clear write, after the visible row", async () => {
    const trace = await measure("details", () => DetailsPage({ params: Promise.resolve({ id: rowId }), searchParams: Promise.resolve({}) }), 2);
    const row = trace.find((c) => c.url.pathname.endsWith("/transactions"))!;
    const clear = trace.find((c) => c.url.pathname.endsWith("/transaction_cleared") && c.method === "POST")!;
    expect(row).toBeDefined(); expect(clear).toBeDefined();
    expect(clear.start).toBeGreaterThanOrEqual(row.end);
  });
  it("changed-after-close: measures the named closure → change ids → filtered stream dependency", async () => {
    await baseline();
    await measure("Transakcje changed-after-close (dependency exception)", () => TransactionsPage({ searchParams: Promise.resolve({ miesiac: previousMonth, zmienione: "1" }) }), 3);
    expect(calls.some((c) => c.url.pathname.endsWith("/closed_months"))).toBe(true);
    expect(calls.some((c) => c.url.pathname.endsWith("/activity_log"))).toBe(true);
  });
  it("gaps-only: measures the named setting/accounts → gap ids → filtered stream dependency", async () => {
    const second = await seedBank(sql, "Invented Speed Second");
    await sql`update public.accounts set own_number = case when id = ${bank.accountId} then 'PL11111111111111111111111111' else 'PL22222222222222222222222222' end where id in (${bank.accountId}, ${second.accountId})`;
    // A real retained gap, not merely enabled scans: the other bank's coverage contains the
    // previous-month salary's day plus the configured window, but has no matching counterpart.
    await bankRow(sql, second, "Invented speed gap coverage", { date: `${previousMonth}-01`, amount: 1 });
    await sql`update public.bank_connections set last_successful_sync_at = clock_timestamp() where id = ${second.connectionId}`;
    await sql`update public.transactions set counterparty_number = 'PL22222222222222222222222222' where id = ${previousId}`;
    await sql`update public.pairing_settings set window_days = 3`;
    await baseline();
    await measure("Transakcje gaps (dependency exception)", () => TransactionsPage({ searchParams: Promise.resolve({ miesiac: previousMonth, 'bez-pary': "1" }) }), 3);
  });
  it("Miesiąc with pairing enabled stays within 3 data rounds", async () => {
    await baseline();
    await measure("Miesiąc pairing enabled", () => MiesiacPage({ searchParams: Promise.resolve({ miesiac: previousMonth }) }), 3);
  });
  it("Home with 105 new rows has no extra serial dependency between independent cleared-id chunks", async () => {
    await seedDense();
    await baseline();
    await measure("Home 105 new", () => HomePage(), 3);
  });
  it("Transakcje 105 new one-month rows has no extra serial dependency between independent cleared-id chunks", async () => {
    await seedDense();
    await baseline();
    await measure("Transakcje 105 new one-month", () => TransactionsPage({ searchParams: Promise.resolve({ miesiac: month, zakres: "miesiac" }) }), 2);
    expect(previousId).toBeTruthy();
  });
});
