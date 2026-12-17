/** #159: real local member reads and notify-checks. All fixtures invented; snapshots restored. */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Sql } from "postgres";
import { bankRow, category, connect, dropUsers, localKeys, realUser, seedBank, snapshotPublic, API_URL } from "../support/real-household.ts";
import { readLocalEdgeCredentials } from "../sync/local-edge-credentials.ts";
import { shiftMonth, warsawDate } from "../../supabase/functions/_shared/calendar.ts";
import { bankDataFreshnessThreshold } from "../../supabase/functions/_shared/month/checklist.ts";
import { runOwnTransferPairing } from "../../supabase/functions/_shared/pairs/run.ts";
import { NO_FILTERS } from "../../supabase/functions/_shared/transactions/filter.ts";
import { readGapIds } from "../../src/lib/pairs/gaps.ts";
const state = vi.hoisted(() => ({ client: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadMonth } from "../../src/lib/transakcje/data.ts";
import { buildSummary } from "../../src/lib/transakcje/view.ts";
import { loadMiesiac } from "../../src/lib/miesiac/data.ts";
import { buildMiesiac } from "../../src/lib/miesiac/view.ts";

let sql: Sql, user: Awaited<ReturnType<typeof realUser>>, service: SupabaseClient;
let restore: (() => Promise<void>) | undefined, restoreSuite: (() => Promise<void>) | undefined;
let notifyEnabled: boolean;
let creds: ReturnType<typeof readLocalEdgeCredentials>;
const A = "PL" + "1".repeat(26), B = "PL" + "2".repeat(26);
const now = new Date(), month = shiftMonth(warsawDate(now).slice(0, 7), -1);
const day = (n: number) => `${month}-${String(n).padStart(2, "0")}`;
const following = shiftMonth(month, 1) + "-05";
/** „Miesiąc gotowy” needs bank data synced after the month's booking lag (the 3rd): every sync stamp here is `now`,
 * so on the 1st–2nd a ✓ month cannot exist and the tests that expect one are skipped, as upload-time-200 does. */
const bankDataReady = now.getTime() > bankDataFreshnessThreshold(month).getTime();

beforeAll(async () => {
  sql = connect(); restoreSuite = await snapshotPublic(sql);
  notifyEnabled = (await sql`select enabled from private.notify_settings`)[0]!.enabled;
  user = await realUser(sql, { member: true, totp: true }); state.client = user.client;
  service = createClient(API_URL, localKeys().secret, { auth: { persistSession: false } });
  creds = readLocalEdgeCredentials();
}, 30_000);
beforeEach(async () => { restore = await snapshotPublic(sql); });
afterEach(async () => { await restore?.(); await sql`update private.notify_settings set enabled = ${notifyEnabled}`; });
afterAll(async () => {
  if (!sql) return;
  try { if (user) await dropUsers(sql, [user.id]); await restoreSuite?.(); }
  finally { await sql.end({ timeout: 5 }); }
});

async function fixture(kind: "current" | "card" | "upload", from: string, to: string) {
  const lazur = await seedBank(sql, "Lazur"), opposite = await seedBank(sql, "Iskra Bank");
  const cat = await category(sql, "Invented counted category");
  // The empty stack contains migration-seeded manual-item definitions, not balances.
  // Give those definitions invented zero balances so a stale manual item cannot mask (f).
  await sql`insert into public.manual_balances (item_id, as_of, amount_minor, entered_by)
    select id, ${warsawDate(now)}, 0, ${user.id} from public.manual_items where archived_at is null`;
  await sql`update public.bank_connections set last_successful_sync_at = ${now.toISOString()}`;
  await sql`update public.accounts set own_number = ${A} where id = ${lazur.accountId}`;
  await sql`update public.accounts set own_number = ${B} where id = ${opposite.accountId}`;
  let upload: string | null = null;
  if (kind === "upload") {
    await sql`update public.accounts set connection_id = null, eb_account_uid = null, kind = 'savings', display_name = 'Invented Sosna' where id = ${opposite.accountId}`;
    const [u] = await sql`insert into public.account_uploads
      (account_id, uploaded_by, rows_added, rows_present, newest_booking_date, oldest_resolved_date, balance_minor, balance_as_of, file)
      values (${opposite.accountId}, ${user.id}, 2, 0, ${to}, ${from}, 0, ${to}, decode('78', 'hex')) returning id`;
    upload = u!.id;
  } else {
    await sql`update public.accounts set kind = ${kind} where id = ${opposite.accountId}`;
    await sql`update public.bank_connections set last_successful_sync_at = ${to + "T12:00:00Z"} where id = ${opposite.connectionId}`;
  }
  const add = async (date: string, amount = 1) => {
    if (!upload) return bankRow(sql, opposite, "Invented coverage anchor", { date, amount, categoryId: cat });
    const [r] = await sql`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction, origin, upload_id, category_id, category_source)
      values (${opposite.accountId}, ${crypto.randomUUID()}, ${date}, ${date}, 'BOOK', ${amount}, 'PLN', 'DBIT', 'upload', ${upload}, ${cat}, 'manual') returning id`;
    return r!.id as string;
  };
  const oldest = await add(from);
  // For synced accounts the newest booked row is deliberately NOT the coverage endpoint.
  const newest = await add(kind === "upload" ? to : from);
  await bankRow(sql, lazur, "Invented Lazur history", { date: day(1), amount: 1, categoryId: cat });
  const transfer = await bankRow(sql, lazur, "Invented transfer to Iskra", { date: day(15), amount: 12345, categoryId: cat });
  await sql`update public.transactions set counterparty_number = ${B} where id = ${transfer}`;
  await sql`update public.pairing_settings set enabled = true, window_days = 4`;
  await sql`insert into public.notification_settings (user_id,new_rows,broken,deadline,large_spend,month_ready,new_rows_mode,large_spend_threshold_minor)
    values (${user.id},false,false,false,false,true,'per_sync',100000)`;
  return { lazur, opposite, cat, transfer, oldest, newest, add };
}
async function assertApp(transfer: string, expected: boolean) {
  expect([...await readGapIds(user.client)]).toEqual(expected ? [transfer] : []);
  const data = await loadMiesiac(month);
  expect(data.gapCount).toBe(expected ? 1 : 0);
  const view = buildMiesiac(data, month, now);
  const line = view.checklist!.find(item => item.key === "gaps")!;
  expect(line.title).toBe(`Przelewy własne bez drugiej strony: ${expected ? 1 : 0}`);
  expect(line.complete).toBe(!expected);
  if (expected) {
    const url = new URL(line.href!, "http://localhost");
    expect(url.searchParams.get("bez-pary")).toBe("1");
    expect(url.searchParams.get("miesiac")).toBe(month);
  } else expect(line.href).toBeNull();
  const list = await loadMonth(month, { gapsOnly: true });
  expect(list.rows.map(row => row.id)).toEqual(expected ? [transfer] : []);
}
async function assertNotify(ready: boolean) {
  if (ready) {
    const view = buildMiesiac(await loadMiesiac(month), month, now);
    expect(view.checklist!.filter(item => !item.complete)).toEqual([]);
  }
  await sql`delete from public.notification_sent where user_id = ${user.id}`;
  await sql`update private.notify_settings set enabled = true`;
  // No subscription exists: the real function claims (f), but cannot contact any push service.
  expect(await sql`select id from public.push_subscriptions`).toHaveLength(0);
  const response = await fetch(`${creds.functionsUrl}/notify-checks`, {
    method: "POST", headers: { apikey: creds.publishableKey, "X-Finhub-Sync-Trigger": creds.syncTriggerSecret, "Content-Type": "application/json" },
    body: JSON.stringify({ evening: true }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ outcome: "delivered", tally: { errors: 0 } });
  const occurrences = await sql`select kind, occurrence_key from public.notification_sent where user_id = ${user.id}`;
  expect(occurrences).toEqual(ready ? [{ kind: "month_ready", occurrence_key: month }] : []);
}

describe.each(["current", "card", "upload"] as const)("Iskra-4 AC9 real %s coverage", kind => {
  it.skipIf(!bankDataReady)("lower equality is a gap; one day later waits — checklist, linked list and notify (f) agree", async () => {
    const f = await fixture(kind, day(11), kind === "upload" ? following : warsawDate(now));
    await assertApp(f.transfer, true); await assertNotify(false);
    // Move every oldest-day anchor so the lower edge alone changes. All other checklist items stay ✓.
    await sql`update public.transactions set booking_date = ${day(12)}, transaction_date = ${day(12)}, transaction_date_resolved = ${day(12)}
      where id in (${f.oldest}, ${f.newest})`;
    if (kind === "upload") {
      // Keep its newest BOOK row intact; only the oldest anchor moves.
      await sql`update public.transactions set booking_date = ${following}, transaction_date_resolved = ${following} where id = ${f.newest}`;
    }
    await assertApp(f.transfer, false); await assertNotify(true);
  });
  it("upper equality is a gap; one day short waits; newest BOOK vs last successful sync", async () => {
    const f = await fixture(kind, day(1), day(19));
    await assertApp(f.transfer, true);
    if (kind === "upload") await sql`update public.transactions set booking_date = ${day(18)}, transaction_date_resolved = ${day(18)} where id = ${f.newest}`;
    else await sql`update public.bank_connections set last_successful_sync_at = ${day(18) + "T12:00:00Z"} where id = ${f.opposite.connectionId}`;
    await assertApp(f.transfer, false);
  });
});

it.skipIf(!bankDataReady)("Iskra-4 #145: outside-totals category never gaps, with counted positive control through all callers", async () => {
  const f = await fixture("current", day(11), warsawDate(now));
  await assertApp(f.transfer, true); await assertNotify(false);
  await sql`update public.categories set counts_in_totals = false where id = ${f.cat}`;
  await assertApp(f.transfer, false); await assertNotify(true);
});

it.skipIf(!bankDataReady)("Iskra-4 AC4: actual Lazur→Iskra pairing at history start, no gap, neither side in totals", async () => {
  const f = await fixture("current", day(15), warsawDate(now));
  // Actual inflow supplies the number evidence even when Lazur's side has none.
  await sql`update public.transactions set counterparty_number = null where id = ${f.transfer}`;
  const inflowCategory = await category(sql, "Invented income category");
  const inflow = await bankRow(sql, f.opposite, "Invented Iskra inflow", { date: day(15), amount: 12345, direction: "CRDT", categoryId: inflowCategory });
  await sql`update public.transactions set counterparty_number = ${A} where id = ${inflow}`;
  const before = buildSummary(await loadMonth(month), NO_FILTERS);
  expect(before.income).not.toBe("0,00 zł");
  expect(await runOwnTransferPairing(service)).toEqual({ ran: true, formed: 1 });
  expect(await sql`select debit_id, credit_id from public.transaction_pairs`).toEqual([{ debit_id: f.transfer, credit_id: inflow }]);
  const paired = (await loadMonth(month)).rows.filter(row => [f.transfer, inflow].includes(row.id));
  expect(paired.map(row => [row.paired, row.excludedFromTotals])).toEqual([[true, false], [true, false]]);
  const after = buildSummary(await loadMonth(month), NO_FILTERS);
  expect(after).toMatchObject({ income: "0,00 zł", expenses: "−0,03 zł" }); // only the three 1-grosz anchors
  const miesiac = buildMiesiac(await loadMiesiac(month), month, now);
  expect(miesiac.figures).toMatchObject({ balance: { income: "0,00 zł", expenses: "−0,03 zł" } });
  await assertApp(f.transfer, false); await assertNotify(true);
});
