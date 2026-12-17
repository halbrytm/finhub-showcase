/** #90 real Auth (including TOTP), PostgREST and app/src-lib readers. Every committed fixture deleted. */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Sql } from "postgres";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { API_URL, connect } from "../rls/support.ts";
import { cleanup, fixture, logs, plan, split, transaction, type Fixture } from "./support.ts";
import { localKeys, login } from "./local-client.ts";
import { runOwnTransferPairing } from "../../supabase/functions/_shared/pairs/run.ts";
import { readGapIds } from "../../src/lib/pairs/gaps.ts";
import { newAmong } from "../../src/lib/seen/state.ts";
import { readChangedAfterClose } from "../../src/lib/month-lock/changes.ts";

const state = vi.hoisted(() => ({ client: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { performBulkPick, performMarkOwnTransfer, performPick } from "../../src/lib/transakcje/pick.ts";
import { loadPicker } from "../../src/lib/pairs/picker.ts";
import { pairSectionOf } from "../../src/lib/pairs/details.ts";
import { saveSplitViaClient } from "../czesci-ui/split-seed.ts";

let sql: Sql, f: Fixture, keys: ReturnType<typeof localKeys>;
let a: Awaited<ReturnType<typeof login>>, b: Awaited<ReturnType<typeof login>>, outsider: Awaited<ReturnType<typeof login>>;
let service: SupabaseClient;
let settings: { enabled: boolean; window_days: number | null };
beforeAll(async () => {
  sql = await connect(); keys = localKeys();
  settings = (await sql`select enabled, window_days from public.pairing_settings`)[0] as typeof settings;
  f = await sql.begin(tx => fixture(tx));
  a = await login(sql, f.memberId, keys); f.memberId = a.userId;
  b = await login(sql, f.b, keys); f.b = b.userId;
  outsider = await login(sql, f.outsiderId, keys); f.outsiderId = outsider.userId;
  service = createClient(API_URL, keys.secret, { auth: { persistSession: false } });
  state.client = a.client;
  await sql`update public.categories set name = 'Przelew własny' where id = ${f.own}`;
}, 30_000);
afterAll(async () => {
  if (sql && f) {
    await sql`delete from public.closed_months where month = '2026-02-01'`;
    await cleanup(sql, f);
    await sql`update public.pairing_settings set enabled = ${settings.enabled}, window_days = ${settings.window_days}`;
  }
  if (sql) await sql.end({ timeout: 5 });
});
// CZĘŚCI 3.4 (migration 20261109200600): save_split is revoked from members; a member's split goes through save_czesci
// (tests/czesci-ui/split-seed.ts), which keeps save_split's arguments and its validator.
async function save(parts = [{ categoryId: f.part, amountMinor: 40 }]) {
  const result = await saveSplitViaClient(a.client, f.transactionId, f.categoryId, parts); expect(result.error).toBeNull();
}
async function rest(token: string | null, path: string, method = "GET", body?: unknown, extra: Record<string, string> = {}) {
  const result = await fetch(`${API_URL}/rest/v1/${path}`, { method, headers: { apikey: keys.publishable, ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json", Prefer: "return=representation", ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const raw = await result.text(); let data: unknown = null; try { data = JSON.parse(raw); } catch { /* void */ }
  return { status: result.status, data, code: (data as { code?: string } | null)?.code };
}

it("split-s1 HTTP matrix: valid member save; service has no save path; outsiders/aal1 42501", async () => {
  await sql`delete from public.transaction_cleared where transaction_id = ${f.transactionId}`;
  const row = await transaction(sql, f.transactionId);
  const candidate = { id: f.transactionId, origin: "bank" as const, insertedAt: (row!.inserted_at as Date).toISOString(), createdBy: null };
  const member = (id: string) => ({ userId: id, state: { seenAt: "2000-01-01T00:00:00Z", baseline: "2000-01-01T00:00:00Z" } });
  expect(await newAmong(a.client, member(f.memberId), [candidate])).toHaveLength(1);
  expect(await newAmong(b.client, member(f.b), [candidate])).toHaveLength(1);
  await save(); expect(await split(sql, f.transactionId)).toHaveLength(1);
  expect(await newAmong(a.client, member(f.memberId), [candidate])).toEqual([]);
  expect(await newAmong(b.client, member(f.b), [candidate])).toHaveLength(1);
  const body = { p_transaction_id: f.transactionId, p_remainder_category_id: f.categoryId, p_parts: [{ categoryId: f.next, amountMinor: 20 }] };
  // Since CZĘŚCI 3.4 the member's own aal2 session is refused save_split too; the member's path is save_czesci, which
  // aal1, an outsider and service_role are refused as save_split was.
  for (const token of [a.aal2, a.aal1, outsider.aal2]) expect((await rest(token, "rpc/save_split", "POST", body)).code).toBe("42501");
  expect((await service.rpc("save_split", body)).error?.code).toBe("42501");
  const czesci = { p_transaction_id: f.transactionId, p_save: { structure: { expectedAmountMinor: 100, remainderCategoryId: f.categoryId, parts: [{ categoryId: f.next, from: null, amountMinor: 20 }] }, comments: [], budget: [], removed: [] } };
  for (const token of [a.aal1, outsider.aal2]) expect((await rest(token, "rpc/save_czesci", "POST", czesci)).code).toBe("42501");
  expect((await service.rpc("save_czesci", czesci)).error?.code).toBe("42501");
  expect(await split(sql, f.transactionId)).toMatchObject([{ category_id: f.part }]);
});
it("split-s1 HTTP matrix: member/service SELECT parts; nonmember/aal1 no rows", async () => {
  await save(); const path = `transaction_split_parts?transaction_id=eq.${f.transactionId}`;
  expect((await rest(a.aal2, path)).data).toMatchObject([{ category_id: f.part }]);
  expect((await service.from("transaction_split_parts").select().eq("transaction_id", f.transactionId)).data).toHaveLength(1);
  for (const token of [a.aal1, outsider.aal2]) expect((await rest(token, path)).data).toEqual([]);
});
it("split-s1 HTTP matrix: all direct INSERT/UPDATE/DELETE parts writers blocked or RLS no-op", async () => {
  await save(); const before = await split(sql, f.transactionId);
  const clients = [a.client, service, outsider.client, createClient(API_URL, keys.publishable, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${a.aal1}` } } })];
  for (const [i, client] of clients.entries()) {
    const ins = await client.from("transaction_split_parts").insert({ transaction_id: f.transactionId, category_id: f.next, amount_minor: 100, currency: "PLN" }).select();
    expect(ins.error, `insert role ${i}`).not.toBeNull();
    const upd = await client.from("transaction_split_parts").update({ amount_minor: 100 }).eq("transaction_id", f.transactionId).select(); expect(upd.error, `update role ${i}`).not.toBeNull();
    const del = await client.from("transaction_split_parts").delete().eq("transaction_id", f.transactionId).select();
    if (i < 2) expect(del.error, `delete role ${i}`).not.toBeNull(); else expect(del.data).toEqual([]);
    expect(await split(sql, f.transactionId)).toEqual(before);
  }
});
it("split-s1 HTTP marker attack: exposed settings RPCs and headers cannot bypass guards", async () => {
  await save(); const before = await split(sql, f.transactionId);
  for (const fn of ["set_config", "guard_transaction_split_part", "guard_split_transaction_category", "drop_split_on_amount_change", "log_split_save"]) {
    const result = await rest(a.aal2, `rpc/${fn}`, "POST", { setting_name: "finhub.split_save", new_value: f.transactionId, is_local: true }); expect(result.status).toBeGreaterThanOrEqual(400);
  }
  for (const headers of [{ "finhub.split_save": f.transactionId }, { "request.finhub.split_save": f.transactionId }, { "request.jwt.claims": JSON.stringify({ role: "postgres", sub: f.memberId, aal: "aal2", "finhub.split_save": f.transactionId }) }] as Record<string, string>[]) {
    const result = await rest(a.aal2, "transaction_split_parts", "POST", { transaction_id: f.transactionId, category_id: f.next, amount_minor: 100, currency: "PLN" }, headers);
    expect(result.code).toBe("SP015");
  }
  expect(await split(sql, f.transactionId)).toEqual(before);
});
it("split-s1 HTTP category matrix: member/service distinct refused SP013; same category allowed; inaccessible rows untouched", async () => {
  await save();
  for (const client of [a.client, service]) {
    expect((await client.from("transactions").update({ category_id: f.next }).eq("id", f.transactionId)).error?.code).toBe("SP013");
    expect((await client.from("transactions").update({ category_id: f.categoryId }).eq("id", f.transactionId)).error).toBeNull();
  }
  for (const token of [a.aal1, outsider.aal2]) expect((await rest(token, `transactions?id=eq.${f.transactionId}`, "PATCH", { category_id: f.next })).data).toEqual([]);
  expect(await transaction(sql, f.transactionId)).toMatchObject({ category_id: f.categoryId });
});
it("split-s1 HTTP pick/undo inaccessible callers refused", async () => {
  for (const token of [a.aal1, outsider.aal2]) {
    expect((await rest(token, "rpc/pick_category", "POST", { p_plan: plan([f.transactionId], f.next) })).status).toBeGreaterThanOrEqual(400);
    expect((await rest(token, "rpc/undo_pick", "POST", { p_prior: { transactions: [{ transactionId: f.transactionId, categoryId: f.next, categorySource: "manual" }], pairs: [], settings: [] } })).status).toBeGreaterThanOrEqual(400);
  }
});
it("split-s1 AC26 src/lib: single, own mark and all-skipped bulk return no undo; mixed bulk writes ordinary only", async () => {
  await save(); state.client = a.client;
  const before = await transaction(sql, f.transactionId), parts = await split(sql, f.transactionId);
  for (const result of [await performPick({ transactionId: f.transactionId, categoryId: f.next, remember: true }), await performMarkOwnTransfer({ transactionIds: [f.transactionId] }), await performBulkPick({ transactionIds: [f.transactionId, f.transactionId], categoryId: f.next, remember: true })]) expect(result).toEqual({ ok: true, remembered: false, others: [], undo: null, skipped: 1, patches: [] });
  const bulk = await performBulkPick({ transactionIds: [f.transactionId, f.credit], categoryId: f.next, remember: false });
  expect(bulk).toMatchObject({ ok: true, skipped: 1, undo: { transactions: [{ transactionId: f.credit }] }, patches: [{ transactionId: f.credit, categoryId: f.next }] });
  expect(await transaction(sql, f.transactionId)).toEqual(before); expect(await split(sql, f.transactionId)).toEqual(parts);
});
it("split-s1 AC26 src/lib: row split after app read/plan is counted by database, no undo or remembered", async () => {
  await save([]);
  // Keep all real PostgREST reads. Interpose only at RPC dispatch to introduce the other member's save.
  const original = a.client.rpc.bind(a.client);
  const spy = vi.spyOn(a.client, "rpc").mockImplementation((fn, args, options) => {
    if (fn !== "pick_category") return original(fn, args, options);
    return (async () => {
      const result = await saveSplitViaClient(b.client, f.transactionId, f.categoryId, [{ categoryId: f.part, amountMinor: 40 }]); if (result.error) throw Error("invented late split failed");
      return await original(fn, args, options);
    })() as unknown as ReturnType<typeof a.client.rpc>;
  });
  try { expect(await performBulkPick({ transactionIds: [f.transactionId], categoryId: f.next, remember: true })).toEqual({ ok: true, remembered: false, others: [], undo: null, skipped: 1, patches: [] }); }
  finally { spy.mockRestore(); }
});
it("split-s1 AC3 automatic number/category pairing, gaps, manual list and details exclude split", async () => {
  await save(); state.client = a.client;
  await sql`update public.transactions set category_id = ${f.categoryId} where id = ${f.credit}`;
  // Number evidence would otherwise pair these equal/opposite rows on two household accounts.
  // No RPC may be proposed: formed=0 alone could merely mean the DB guard caught a bad reader.
  const rpcSpy = vi.spyOn(service, "rpc");
  expect(await runOwnTransferPairing(service)).toEqual({ ran: true, formed: 0 });
  expect(rpcSpy).not.toHaveBeenCalled();
  // Category evidence fixture: SQL owner sets own-transfer remainder with save marker. This is not
  // reachable through save_split, but tests the reader's exclusion independently of eligibility.
  await sql.begin(async tx => { await tx`select set_config('finhub.split_save', ${f.transactionId}, true)`; await tx`update public.transactions set category_id = ${f.own} where id = ${f.transactionId}`; });
  await sql`update public.transactions set category_id = ${f.own} where id = ${f.credit}`;
  expect(await runOwnTransferPairing(service)).toEqual({ ran: true, formed: 0 });
  expect(rpcSpy).not.toHaveBeenCalled();
  rpcSpy.mockRestore();
  await sql.begin(async tx => { await tx`select set_config('finhub.split_save', ${f.transactionId}, true)`; await tx`update public.transactions set category_id = ${f.categoryId} where id = ${f.transactionId}`; });
  await sql`update public.bank_connections set last_successful_sync_at = '2026-03-01' where id = ${f.connectionId}`;
  // Iskra AC9 needs the whole ±4-day window covered. Seed unrelated older history on BOTH
  // accounts: the credit is genuinely a gap, and the split debit is excluded for its split,
  // not merely because its counterpart's history starts on the transfer's own day.
  await sql`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
     status, amount_minor, currency, direction, raw_payload_id)
    select account_id, 'invented-coverage-' || gen_random_uuid(), '2026-01-29', '2026-01-29', '2026-01-29',
      'BOOK', 1, 'PLN', 'DBIT', raw_payload_id
    from public.transactions where id in (${f.transactionId}, ${f.credit})`;
  const gaps = await readGapIds(a.client);
  expect(gaps.has(f.transactionId)).toBe(false); expect(gaps.has(f.credit)).toBe(true);
  expect(await loadPicker(f.transactionId)).toBeNull();
  const picker = await loadPicker(f.credit); expect(picker).not.toBeNull(); expect(picker!.candidates.map(c => c.id)).not.toContain(f.transactionId);
  const row = await transaction(sql, f.transactionId);
  expect(await pairSectionOf({ supabase: a.client, record: row as unknown as Parameters<typeof pairSectionOf>[0]["record"], accountNames: new Map(), ownTransferCategoryIds: new Set([f.own]) })).toEqual({ kind: "none" });
  // Positive control: without its split, the same row pair really is an automatic candidate.
  await save([]); expect(await runOwnTransferPairing(service)).toEqual({ ran: true, formed: 1 });
  await sql`delete from public.transaction_pairs where debit_id = ${f.transactionId}`;
  await save();
});
it("split-s1 AC24 closed-month reader counts split-only log", async () => {
  // Deliberately remove earlier logs, to prove it is field=split that counts (not prior category changes).
  await sql`delete from public.activity_log where entity_id = ${f.transactionId}`;
  await sql`update public.transactions set inserted_at = now() - interval '2 minutes' where id = ${f.transactionId}`;
  await sql`insert into public.closed_months (month, closed_at, closed_by) values ('2026-02-01', now() - interval '1 minute', ${f.memberId})`;
  const close = (await sql`select closed_at from public.closed_months where month = '2026-02-01'`)[0]!.closed_at as Date;
  await save([{ categoryId: f.part, amountMinor: 41 }]);
  expect((await logs(sql, f.transactionId)).map(l => l.field)).toEqual(["split"]);
  expect((await readChangedAfterClose(a.client, "2026-02", close.toISOString())).has(f.transactionId)).toBe(true);
});
