/**
 * #186 — the Budżet page now reads `closed_months` (brief: „a justified count change is OK, list it”). No
 * existing test measures the Budżet *page* (budget-b5b2/b7/audit-f7 measure `loadBudgetMonth`; speed-114 has no
 * Budżet), so this measures it with speed-114's method: the real page, a real member, the local PostgREST and
 * GoTrue, fetch start/end traced, parallel responses released together. The reference is what the page read
 * before #186, measured in the same run: `readPlanSummaries` beside `loadBudgetMonth` of the same month.
 * Invented data only; every public table is restored by snapshotPublic, the member dropped.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { API_URL, connect, dropUsers, localKeys, realUser, snapshotPublic, type RealUser } from "../support/real-household.ts";
import { currentMonthKey, shiftMonth } from "../../supabase/functions/_shared/calendar.ts";

interface Call { method: string; url: URL; start: number; end: number; round: number }
const state = vi.hoisted(() => ({ client: null as unknown, afterGate: () => {} }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", async (original) => ({ ...await original<object>(), redirect: (path: string) => { throw new Error(`redirect:${path}`); }, notFound: () => { throw new Error("not-found"); } }));
vi.mock("@/lib/auth/session", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/session")>("@/lib/auth/session");
  return { ...actual, requireMember: async () => { await actual.requireMember(); state.afterGate(); } };
});
import BudgetPage from "../../src/app/(app)/miesiac/budzet/page.tsx";
import { loadBudgetMonth } from "../../src/lib/budget/month.ts";
import { readPlanSummaries } from "../../src/lib/budget/plans.ts";

const sql = connect();
let restore: () => Promise<void>;
let member: RealUser;
let calls: Call[] = [];
const month = currentMonthKey(new Date());
const past = shiftMonth(month, -1);

const realFetch = globalThis.fetch.bind(globalThis);
interface Pending { response: Promise<Response>; resolve: (response: Response) => void; reject: (error: unknown) => void; call: Call }
let pending: Pending[] = [];
let releaseScheduled = false;
async function tracedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== API_URL) throw new Error("The probe permits only the local Supabase API");
  const start = performance.now();
  const call: Call = { method: init?.method ?? (input instanceof Request ? input.method : "GET"), url, start, end: Infinity,
    round: 1 + Math.max(0, ...calls.filter((previous) => previous.end <= start).map((previous) => previous.round)) };
  calls.push(call);
  const response = realFetch(input, init);
  const returned = new Promise<Response>((resolve, reject) => pending.push({ response, resolve, reject, call }));
  if (!releaseScheduled) { releaseScheduled = true; setTimeout(() => { void releaseBatch(); }, 30); }
  return returned;
}
async function releaseBatch() {
  const batch = pending;
  pending = [];
  const responses = await Promise.allSettled(batch.map((entry) => entry.response));
  releaseScheduled = false;
  const end = performance.now();
  for (const entry of batch) entry.call.end = end;
  for (const [index, entry] of batch.entries()) {
    const response = responses[index]!;
    if (response.status === "fulfilled") entry.resolve(response.value); else entry.reject(response.reason);
  }
  if (pending.length > 0 && !releaseScheduled) { releaseScheduled = true; setTimeout(() => { void releaseBatch(); }, 30); }
}

beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  const session = (await member.client.auth.getSession()).data.session!;
  const client: SupabaseClient = createClient(API_URL, localKeys().publishable, { global: { fetch: tracedFetch }, auth: { autoRefreshToken: false, persistSession: false } });
  const initialized = await client.auth.setSession({ access_token: session.access_token, refresh_token: session.refresh_token });
  if (initialized.error) throw new Error("Invented session failed");
  state.client = client;
  await sql`insert into public.member_profiles (user_id, display_name) values (${member.id}, 'Invented F4 Member') on conflict (user_id) do update set display_name = excluded.display_name`;
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { if (member) await dropUsers(sql, [member.id]); await sql.end({ timeout: 5 }); }
});

const label = (call: Call) => `${call.method} ${call.url.pathname.replace(/^\/(rest|auth)\/v1\//, "")}`;
const rounds = (trace: Call[]) => Math.max(0, ...trace.map((call) => call.round));
async function measure(name: string, run: () => Promise<unknown>) {
  calls = [];
  state.afterGate = () => { calls = []; };
  await run();
  const trace = calls;
  process.stdout.write(`${name}: ${trace.length} calls / ${rounds(trace)} rounds\n${Array.from({ length: rounds(trace) }, (_, i) => `  ${i + 1}: ${trace.filter((c) => c.round === i + 1).map(label).join(" | ")}`).join("\n")}\n`);
  return trace;
}
const tally = (trace: Call[]) => trace.map(label).sort();

async function seedPlan(year: number) {
  await sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    const [plan] = await tx<{ id: string }[]>`insert into public.budget_plans (year, status, approved_at, approved_by) values (${year}, 'approved', now(), ${member.id}) returning id`;
    const [cat] = await tx<{ id: string }[]>`insert into public.categories (name, color_group) values ('Invented F4 category', 'neutral') returning id`;
    await tx`insert into public.budget_category_sides (plan_id, category_id, side) values (${plan!.id}, ${cat!.id}, 'wydatki')`;
    const [line] = await tx<{ id: string }[]>`insert into public.budget_lines (plan_id, kind, category_id) values (${plan!.id}, 'category', ${cat!.id}) returning id`;
    await tx`insert into public.budget_line_months (line_id, month, amount_minor) select ${line!.id}, n, 10000 from generate_series(1, 12) g(n)`;
  });
}

describe("audit-f4-f5 — Budżet page requests with closed_months", () => {
  for (const withPlan of [false, true]) for (const closed of [false, true]) it(`Budżet ${withPlan ? "with a plan" : "with no plan"}, ${closed ? "a closed month" : "no month closed"}: the closures read runs beside the budget reads; the extra calls are exactly the closures read`, async () => {
    await sql`delete from public.closed_months`;
    if (withPlan && (await sql`select 1 from public.budget_plans where year = ${Number(past.slice(0, 4))}`).length === 0) await seedPlan(Number(past.slice(0, 4)));
    if (closed) await sql`insert into public.closed_months (month, closed_at, closed_by) values (${`${past}-01`}, clock_timestamp() - interval '1 minute', ${member.id})`;
    const before = await measure(`before #186 (plans ∥ loader) ${past}${withPlan ? " plan" : ""}`, () => Promise.all([readPlanSummaries(state.client as never), loadBudgetMonth(past)]));
    const page = await measure(`Budżet page ${past}${withPlan ? " plan" : ""} ${closed ? "closed" : "open"}`, () => BudgetPage({ searchParams: Promise.resolve({ miesiac: past }) }));
    // The closures chain is closed_months, then (only when a month is closed) the closers' names: 1 or 2 rounds
    // deep, started at once beside the budget reads, so the page takes the longer of the two chains, no more.
    expect(rounds(page), "rounds").toBe(Math.max(rounds(before), closed ? 2 : 1));
    // The change in count, listed: one GET closed_months, and — only when a month is closed — the closers'
    // names (member_profiles) and the signed-in user (auth/user, for „Ty”), in the round after it.
    const extra = closed ? ["GET closed_months", "GET member_profiles", "GET user"] : ["GET closed_months"];
    expect(tally(page)).toEqual([...tally(before), ...extra].sort());
    const closures = page.filter((c) => c.url.pathname.endsWith("/closed_months"));
    expect(closures).toHaveLength(1);
    expect(closures[0]!.round).toBe(1);
    for (const name of page.filter((c) => c.url.pathname.endsWith("/member_profiles") || c.url.pathname.endsWith("/auth/v1/user"))) expect(name.round).toBe(2);
  });
});
