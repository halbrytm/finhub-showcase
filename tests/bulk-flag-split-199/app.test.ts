/** #199 F1 at the app boundary, verifier (Claude). Two invented members over real local HTTP; public data
 * snapshot-restored after each test, invented users deleted after all. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, type Bank, type RealUser } from "../support/real-household.ts";
import { performFlagBulk } from "../../src/lib/budget/pins.ts";
import { loadBulkBudget } from "../../src/lib/budget/pin-picker.ts";
import { bulkToast, previewBulk, type BulkPreview } from "../../src/lib/budget/bulk-preview.ts";
import { PIN_SAVE_FAILED } from "../../src/lib/budget/pin-outcome.ts";
import { saveSplitViaClient } from "../czesci-ui/split-seed.ts";

const sql = connect(), now = new Date();
const year = Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric" }).format(now));
const day = `${year}-02-10`;
let restore: () => Promise<void>, one: RealUser, other: RealUser, bank: Bank;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  one = await realUser(sql, { member: true, totp: true });
  other = await realUser(sql, { member: true, totp: true });
}, 60_000);
beforeEach(async () => { bank = await seedBank(sql, "Invented 199 bank"); });
afterEach(async () => { await restore(); });
afterAll(async () => { try { await restore?.(); } finally { await dropUsers(sql, [one, other].filter(Boolean).map(u => u.id)); await sql.end({ timeout: 5 }); } });

async function world() {
  const cat = await category(sql, "Invented 199 category"), part = await category(sql, "Invented 199 part");
  const [plan] = await sql<{ id: string }[]>`insert into public.budget_plans(year) values (${year}) returning id`;
  await sql`insert into public.budget_category_sides(plan_id,category_id,side) values (${plan!.id},${cat},'wydatki'),(${plan!.id},${part},'wydatki')
    on conflict (plan_id, category_id) do update set side = excluded.side`;
  const [item] = await sql.begin(async tx => {
    const rows = await tx<{ id: string }[]>`insert into public.budget_items(plan_id,name,kind,category_id)
      values (${plan!.id},'Invented 199 item','wydatek',${cat}) returning id`;
    await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${rows[0]!.id},2,5000)`;
    return rows;
  });
  const fine = await bankRow(sql, bank, "Invented 199 fine", { date: day, categoryId: cat, amount: 1000 });
  const later = await bankRow(sql, bank, "Invented 199 split later", { date: day, categoryId: cat, amount: 2000 });
  const pinned = await bankRow(sql, bank, "Invented 199 pinned", { date: day, categoryId: cat, amount: 300 });
  const bare = await bankRow(sql, bank, "Invented 199 uncategorised", { date: day, amount: 400 });
  const excluded = await bankRow(sql, bank, "Invented 199 excluded", { date: day, categoryId: cat, amount: 500, excluded: true });
  await sql`insert into public.budget_pins(transaction_id,part,item_id) values (${pinned},null,${item!.id})`;
  return { cat, part, item: item!.id, fine, later, pinned, bare, excluded, ids: [fine, later, pinned, bare, excluded] };
}

describe("#199 F1: the drawer's bulk flag reports what the database did at the moment of the write", () => {
  it("a row unsplit at preview and split by the other member before the write: skipped „podzielona”, no flag on its remainder, toast reasons from the write", async () => {
    const w = await world();
    const data = await loadBulkBudget(one.client, w.ids, now);
    const preview = previewBulk(data!, "flag", null);
    // The preview, taken before the split, believes two rows are writable.
    expect(preview).toMatchObject({ writable: 2, skippedTotal: 3, skipped: { przypieta: 1, bez_kategorii: 1, poza_sumami: 1 } });

    // The other member splits the row, through the app's own write path — since CZĘŚCI 3.4 (migration 20261109200600)
    // `save_czesci`; the old direct request insert is refused.
    const direct = await other.client.from("split_save_requests").insert({ transaction_id: w.later, remainder_category_id: w.cat,
      parts: [{ categoryId: w.part, amountMinor: 700 }] });
    expect(direct.error?.code).toBe("42501");
    const saved = await saveSplitViaClient(other.client, w.later, w.cat, [{ categoryId: w.part, amountMinor: 700 }]);
    expect(saved.error).toBeNull();
    expect(await sql`select 1 from public.transaction_split_parts where transaction_id = ${w.later}`).toHaveLength(1);

    const outcome = await performFlagBulk(one.client, { transactionIds: w.ids });
    expect(outcome).toEqual({ ok: true, written: 1, skipped: 4,
      skippedReasons: { przypieta: 1, bez_kategorii: 1, poza_sumami: 1, podzielona: 1 } });
    expect(await sql`select transaction_id, part from public.budget_one_offs order by transaction_id`)
      .toEqual([{ transaction_id: w.fine, part: null }]);
    if (!outcome.ok) throw new Error("unreachable");
    // The stale preview disagrees with the write (2 vs 1 written); the toast still names every reason, from the write.
    expect(bulkToast({ mode: "flag", itemName: null, written: outcome.written, skipped: outcome.skipped, skippedReasons: outcome.skippedReasons, preview }))
      .toBe("Oznaczono 1 jako jednorazową. Pominięto 4 (1 przypięta, 1 podzielona, 1 bez kategorii, 1 poza sumami).");
  });

  it("a row deleted between preview and write is counted as skipped; the toast then states the count alone", async () => {
    const w = await world();
    const preview = previewBulk((await loadBulkBudget(one.client, w.ids, now))!, "flag", null);
    await sql`delete from public.transactions where id = ${w.later}`;
    const outcome = await performFlagBulk(one.client, { transactionIds: w.ids });
    expect(outcome).toEqual({ ok: true, written: 1, skipped: 4, skippedReasons: { przypieta: 1, bez_kategorii: 1, poza_sumami: 1 } });
    if (!outcome.ok) throw new Error("unreachable");
    expect(bulkToast({ mode: "flag", itemName: null, written: 1, skipped: 4, skippedReasons: outcome.skippedReasons, preview }))
      .toBe("Oznaczono 1 jako jednorazową. Pominięto 4.");
  });

  it("a member's session below aal2 gets the save-failed message and writes nothing", async () => {
    const w = await world();
    const { createClient } = await import("@supabase/supabase-js");
    const { API_URL, localKeys } = await import("../support/real-household.ts");
    const aal1 = createClient(API_URL, localKeys().publishable, { auth: { persistSession: false },
      global: { headers: { Authorization: `Bearer ${one.aal1}` } } });
    expect(await performFlagBulk(aal1 as never, { transactionIds: w.ids })).toEqual({ ok: false, error: PIN_SAVE_FAILED });
    expect(await sql`select 1 from public.budget_one_offs`).toHaveLength(0);
  });
});

describe("#199 F1: performFlagBulk is one database call, with no app-side pre-read deciding what may be flagged", () => {
  const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222";
  function stub(answer: { data?: unknown; error?: { code: string } | null }) {
    const calls: { fn: string; args: unknown }[] = [];
    const supabase = new Proxy({}, { get: (_t, key) => {
      if (key === "rpc") return async (fn: string, args: unknown) => { calls.push({ fn, args }); return { data: answer.data ?? null, error: answer.error ?? null }; };
      if (key === "then") return undefined;
      throw new Error(`unexpected client use: ${String(key)}`);
    } });
    return { supabase: supabase as never, calls };
  }
  it("passes the selection to budget_flag_bulk once and returns its counts and reasons", async () => {
    const { supabase, calls } = stub({ data: { flagged: 1, skipped: 1, skipped_reasons: { podzielona: 1 } } });
    expect(await performFlagBulk(supabase, { transactionIds: [A, B] })).toEqual({ ok: true, written: 1, skipped: 1, skippedReasons: { podzielona: 1 } });
    expect(calls).toEqual([{ fn: "budget_flag_bulk", args: { p_transaction_ids: [A, B] } }]);
  });
  it("a database error is the save-failed message; malformed input never reaches the database", async () => {
    const failing = stub({ error: { code: "40P01" } });
    expect(await performFlagBulk(failing.supabase, { transactionIds: [A] })).toEqual({ ok: false, error: PIN_SAVE_FAILED });
    const idle = stub({ data: null });
    expect(await performFlagBulk(idle.supabase, { transactionIds: ["not-a-uuid"] })).toEqual({ ok: false, error: PIN_SAVE_FAILED });
    expect(await performFlagBulk(idle.supabase, {})).toEqual({ ok: false, error: PIN_SAVE_FAILED });
    expect(idle.calls).toEqual([]);
  });
});

describe("#199 F3: the toast for everything else is unchanged", () => {
  const agreeing: BulkPreview = { writable: 2, skipped: { przypieta: 1, podzielona: 1 }, skippedTotal: 2, moved: 1 };
  it("pin mode (no write reasons) keeps the preview's reasons and moves while counts agree, the count alone otherwise", () => {
    expect(bulkToast({ mode: "pin", itemName: "Invented", written: 2, skipped: 2, preview: agreeing }))
      .toBe("Przypięto 2 do „Invented”. Pominięto 2 (1 przypięta, 1 podzielona). Przeniesiono 1 z innych pozycji.");
    expect(bulkToast({ mode: "pin", itemName: "Invented", written: 1, skipped: 3, preview: agreeing })).toBe("Przypięto 1 do „Invented”. Pominięto 3.");
  });
  it("flag mode with one reason says its word alone; nothing skipped says nothing about skipping", () => {
    const none: BulkPreview = { writable: 3, skipped: {}, skippedTotal: 0, moved: 0 };
    expect(bulkToast({ mode: "flag", itemName: null, written: 2, skipped: 1, skippedReasons: { podzielona: 1 }, preview: none }))
      .toBe("Oznaczono 2 jako jednorazowe. Pominięto 1 (podzielona).");
    expect(bulkToast({ mode: "flag", itemName: null, written: 3, skipped: 0, skippedReasons: {}, preview: none })).toBe("Oznaczono 3 jako jednorazowe.");
  });
});
