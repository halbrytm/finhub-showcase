/**
 * Job 4 AC13 (b): "a re-run of the seeding command (sync AC65) shall not turn [a member's 'no']
 * back on" — through the real command, `scripts/seed-mixed-merchants/index.ts --apply`, in a
 * separate process, as the sync spec's AC65 tests run it.
 *
 * Target: the LOCAL test stack only (tests/rls/support.ts DB_URL, 127.0.0.1:54322), which holds
 * no real data (AGENTS.md: the local stack is a test environment and stays empty). The command
 * reads the whole database, so its fixtures must be committed; every row this file creates is
 * removed in afterAll, including the activity-log entries written meanwhile.
 *
 * FINHUB_VERIFIER_SEED_SCRIPT lets a mutation run point this file at a broken copy of the
 * command kept outside the repository; unset, it is the command in the repository.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import postgres from "postgres";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, createUser, DB_URL, provision } from "../rls/support.ts";

const exec = promisify(execFile);
const script = process.env.FINHUB_VERIFIER_SEED_SCRIPT
  ?? new URL("../../scripts/seed-mixed-merchants/index.ts", import.meta.url).pathname;
const run = crypto.randomUUID().slice(0, 8);
const KEY = (label: string) => `WYMYSLONY SEED ${run} ${label}`;
let db: Sql;
let logMark = "0";
let memberId = "";
let connectionId = "", accountId = "", rawId = "";
const categoryIds: string[] = [];

async function command(...args: string[]) {
  return exec(process.execPath, [script, ...args], { encoding: "utf8", timeout: 60_000, env: { ...process.env, FINHUB_SEED_MIXED_MERCHANTS_DB_URL: DB_URL } });
}
async function transaction(key: string, title: string, category: string, date: string) {
  await db`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency,
     direction, description_raw, merchant_display, merchant_key, merchant_source, category_id, raw_payload_id)
    values (${accountId}, ${`wymyslony-${crypto.randomUUID()}`}, ${date}, ${date}, 'BOOK', 2222, 'PLN', 'DBIT',
      ${title}, 'Wymyslony odbiorca', ${key}, 'counterparty', ${category}, ${rawId})`;
}
/** Two transfers with two different categories: mixed on the evidence (AC65). */
async function mixedEvidence(key: string) {
  await transaction(key, "Wymyslony czynsz 1", categoryIds[0]!, "2026-01-02");
  await transaction(key, "Wymyslona oplata 2", categoryIds[1]!, "2026-02-02");
}
async function asMember(body: (tx: postgres.TransactionSql) => Promise<unknown>) {
  await db.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: memberId, role: "authenticated", aal: "aal2" })}, true)`;
    await tx.unsafe("set local role authenticated");
    await body(tx);
  });
}
async function settingsOf(key: string) {
  const [row] = await db<{ is_mixed: boolean; mixed_source: string | null; always_ask: boolean }[]>`
    select is_mixed, mixed_source, always_ask from public.merchant_settings where merchant_key = ${key}`;
  return row;
}

beforeAll(async () => {
  db = await connect();
  const [m] = await db<{ id: string }[]>`select coalesce(max(id), 0)::text as id from public.activity_log`;
  logMark = m!.id;
  await db.begin(async (tx) => {
    memberId = await createUser(tx, "seed-verifier");
    await provision(tx, memberId);
  });
  const [c] = await db<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status)
    values ('Bank Wymyslony', ${`seed-${run}`}, '2030-01-01', 'active') returning id`;
  connectionId = c!.id;
  const [a] = await db<{ id: string }[]>`insert into public.accounts (connection_id, eb_account_uid, name, currency)
    values (${connectionId}, ${`seed-${run}`}, 'Wymyslone konto', 'PLN') returning id`;
  accountId = a!.id;
  const [r] = await db<{ id: string }[]>`insert into public.raw_payloads (connection_id, endpoint, page_index, payload, http_status)
    values (${connectionId}, '/wymyslone/transactions', 0, ${db.json({ transactions: [] })}, 200) returning id`;
  rawId = r!.id;
  for (const label of ["A", "B"]) {
    const [cat] = await db<{ id: string }[]>`insert into public.categories (name) values (${`Wymyslona ${run} ${label}`}) returning id`;
    categoryIds.push(cat!.id);
  }
}, 60_000);

afterAll(async () => {
  if (!db) return;
  if (accountId) await db`delete from public.transactions where account_id = ${accountId}`;
  if (connectionId) {
    await db`delete from public.raw_payloads where connection_id = ${connectionId}`;
    await db`delete from public.accounts where connection_id = ${connectionId}`;
    await db`delete from public.bank_connections where id = ${connectionId}`;
  }
  await db`delete from public.merchant_categories where merchant_key like ${`WYMYSLONY SEED ${run}%`}`;
  await db`delete from public.merchant_settings where merchant_key like ${`WYMYSLONY SEED ${run}%`}`;
  for (const id of categoryIds) await db`delete from public.categories where id = ${id}`;
  if (memberId) {
    await db`delete from public.household_members where user_id = ${memberId}`;
    await db`delete from auth.users where id = ${memberId}`;
  }
  await db`delete from public.activity_log where id > ${logMark}::bigint`;
  await db.end({ timeout: 5 });
});

describe("AC13 (b): the seeding command leaves a member's 'no' alone", () => {
  it("a re-run does not turn the 'no' back on, while it does mix an untouched merchant with the same evidence", async () => {
    const no = KEY("NIE");
    const control = KEY("KONTROLA");
    await mixedEvidence(no);
    await mixedEvidence(control);
    // First run: both become mixed on the evidence.
    await command("--apply");
    expect(await settingsOf(no)).toMatchObject({ is_mixed: true, mixed_source: "import" });
    // The member says no, through the step's RPC.
    await asMember((tx) => tx`select public.set_mixed(${no}, false)`);
    expect(await settingsOf(no)).toMatchObject({ is_mixed: false, mixed_source: "user" });
    // Second run (and the control proves a second run still mixes what nobody decided about).
    await db`delete from public.merchant_settings where merchant_key = ${control}`;
    const out = await command("--apply");
    expect(out.stdout).toMatch(/Tryb: zapis/);
    expect(await settingsOf(control)).toMatchObject({ is_mixed: true, mixed_source: "import" });
    expect(await settingsOf(no)).toMatchObject({ is_mixed: false, mixed_source: "user" });
  }, 120_000);

  it("a 'no' said between the command's read and its write is not overwritten (the statement's own guard)", async () => {
    const key = KEY("WYSCIG");
    await mixedEvidence(key);
    // A row nobody has decided about: the command plans to flip it.
    await db`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source, always_ask)
      values (${key}, false, null, false)`;
    const holder = postgres(DB_URL, { max: 1, prepare: false, onnotice: () => {} });
    const watcher = postgres(DB_URL, { max: 1, prepare: false, onnotice: () => {} });
    try {
      const reserved = await holder.reserve();
      await reserved`begin`;
      await reserved`select 1 from public.merchant_settings where merchant_key = ${key} for update`;
      const pending = command("--apply");
      // Wait until the command's guarded UPDATE is queued behind our lock.
      let blocked = false;
      for (let i = 0; i < 150 && !blocked; i++) {
        const rows = await watcher`select 1 from pg_stat_activity
          where wait_event_type = 'Lock' and query ilike '%update public.merchant_settings%'`;
        blocked = rows.length > 0;
        if (!blocked) await new Promise((r) => setTimeout(r, 100));
      }
      expect(blocked, "the command never reached its settings update").toBe(true);
      // The member says no while the command waits.
      await reserved`select set_config('request.jwt.claims', ${JSON.stringify({ sub: memberId, role: "authenticated", aal: "aal2" })}, true)`;
      await reserved.unsafe("set local role authenticated");
      await reserved`select public.set_mixed(${key}, false)`;
      await reserved`commit`;
      reserved.release();
      await pending;
    } finally {
      await holder.end({ timeout: 5 });
      await watcher.end({ timeout: 5 });
    }
    expect(await settingsOf(key)).toMatchObject({ is_mixed: false, mixed_source: "user" });
  }, 120_000);
});
