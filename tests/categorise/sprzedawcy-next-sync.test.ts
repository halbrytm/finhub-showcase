/**
 * Job 4 step 2.2 verifier: the "next sync" halves of AC11, AC12, AC13 and AC14, and AC16's sync
 * half, through the REAL local Edge Function (`/sync`) against an in-process invented bank stub
 * (as tests/categorise-sync.test.ts does). Never a real bank.
 *
 * The memory is written the way the Sprzedawcy screen writes it: the step-2.1 RPCs, called by a
 * household member at aal2 (`set_always_ask`, `set_mixed` with the seed the screen sends,
 * `delete_pair`, `forget_merchant_settings`). That the screen sends exactly these calls is
 * proven by tests/e2e/sprzedawcy.spec.ts, which reads the database after each screen action.
 *
 * Fixtures are committed (the Edge Function is another session) and invented; every row this
 * file creates is removed in afterAll: connections, accounts, payloads, accesses, transactions,
 * pairs, settings, categories, sync runs, the member, and the activity-log entries written since
 * the file started.
 */
import { createServer, type Server } from "node:http";
import type { Sql, TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, createUser, provision } from "../rls/support.ts";
import { readLocalEdgeCredentials, type LocalEdgeCredentials } from "../sync/local-edge-credentials.ts";

const port = 54390;
const run = crypto.randomUUID().slice(0, 8);
let db: Sql;
let server: Server;
let credentials: LocalEdgeCredentials;
let memberId = "";
let logMark = "0";
let baselineRuns: string[] = [];
const connections: string[] = [];
const categoryIds: string[] = [];
const replies = new Map<string, unknown>();
/** activity_log.entity_id of every row a member changed through an RPC above. */
const touched: string[] = [];
const memberEntries: { entity_id: string; actor: string | null; source: string }[] = [];

/** An invented counterparty name; the sync derives the merchant key from it. */
const NAME = (label: string) => `Wymyslony Odbiorca ${run} ${label}`;
/** deriveMerchantKey of NAME: upper case, digit runs to '#'. Written out, not imported. */
const KEY = (label: string) => NAME(label).toUpperCase().replace(/\d+/g, "#");

function transfer(ref: string, name: string, title: string) {
  return {
    entry_reference: `${run}-${ref}`, booking_date: "2026-10-01", transaction_date: "2026-10-01",
    status: "BOOK", credit_debit_indicator: "DBIT", transaction_amount: { amount: "12.34", currency: "PLN" },
    creditor: { name }, remittance_information: [title],
  };
}
function card(ref: string, shop: string) {
  return {
    entry_reference: `${run}-${ref}`, booking_date: "2026-10-01", transaction_date: "2026-10-01",
    status: "BOOK", credit_debit_indicator: "DBIT", transaction_amount: { amount: "5.00", currency: "PLN" },
    remittance_information: [shop],
  };
}

async function category(label: string) {
  const [c] = await db<{ id: string }[]>`insert into public.categories (name)
    values (${`Wymyslona ${run} ${label}`}) returning id`;
  categoryIds.push(c!.id);
  return c!.id;
}
async function importPair(key: string, categoryId: string, title: string | null = null) {
  const [p] = await db<{ id: string }[]>`insert into public.merchant_categories (merchant_key, title_key, category_id, origin)
    values (${key}, ${title}, ${categoryId}, 'import') returning id`;
  return p!.id;
}
/** A household member at aal2, as the screen's Server Actions call the RPCs; committed. */
async function asMember(body: (tx: TransactionSql) => Promise<unknown>) {
  const [before] = await db<{ id: string }[]>`select coalesce(max(id), 0)::text as id from public.activity_log`;
  await db.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: memberId, role: "authenticated", aal: "aal2" })}, true)`;
    await tx.unsafe("set local role authenticated");
    await body(tx);
  });
  // Every log entry this member call wrote (files run one at a time, so nothing else writes).
  memberEntries.push(...await db<{ entity_id: string; actor: string | null; source: string }[]>`
    select entity_id, actor, source from public.activity_log where id > ${before!.id}::bigint`);
}

/**
 * One sync run with a fresh Lazur connection whose bank answers `entries`. The connection is
 * retired after the run so later runs neither re-sync it nor spend its access budget.
 * Returns category_id by entry reference suffix.
 */
async function nextSync(entries: Record<string, unknown>[]): Promise<Record<string, string | null>> {
  const uid = `wymyslony-${crypto.randomUUID()}`;
  const [c] = await db<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status)
    values ('Lazur', ${uid}, '2035-01-01', 'active') returning id`;
  connections.push(c!.id);
  const [a] = await db<{ id: string }[]>`insert into public.accounts (connection_id, eb_account_uid, name, currency)
    values (${c!.id}, ${uid}, 'Wymyslone konto', 'PLN') returning id`;
  replies.set(`/accounts/${uid}/transactions`, { transactions: entries });
  try {
    const response = await fetch(`${credentials.functionsUrl}/sync`, {
      method: "POST",
      headers: { apikey: credentials.publishableKey, "x-finhub-sync-trigger": credentials.syncTriggerSecret },
    });
    expect(response.status).toBe(200);
    expect((await response.json()) as Record<string, unknown>).toMatchObject({ status: "completed" });
  } finally {
    await db`update public.bank_connections set status = 'expired' where id = ${c!.id}`;
  }
  const rows = await db<{ entry_reference: string; category_id: string | null; merchant_key: string | null }[]>`
    select entry_reference, category_id, merchant_key from public.transactions where account_id = ${a!.id}`;
  expect(rows).toHaveLength(entries.length);
  return Object.fromEntries(rows.map((r) => [r.entry_reference.slice(run.length + 1), r.category_id]));
}

beforeAll(async () => {
  db = await connect();
  const [m] = await db<{ id: string }[]>`select coalesce(max(id), 0)::text as id from public.activity_log`;
  logMark = m!.id;
  baselineRuns = (await db<{ id: string }[]>`select id from public.sync_runs`).map((r) => r.id);
  await db.begin(async (tx) => {
    memberId = await createUser(tx, "sprzedawcy-sync-verifier");
    await provision(tx, memberId);
  });
  credentials = readLocalEdgeCredentials();
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", `http://127.0.0.1:${port}`).pathname;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(path.endsWith("/balances") ? { balances: [] } : replies.get(path) ?? { transactions: [] }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", resolve);
  });
}, 60_000);

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!db) return;
  for (const id of connections) {
    await db`delete from public.transactions where account_id in (select id from public.accounts where connection_id = ${id})`;
    await db`delete from public.raw_payloads where connection_id = ${id}`;
    await db`delete from public.connection_accesses where connection_id = ${id}`;
    await db`delete from public.accounts where connection_id = ${id}`;
    await db`delete from public.bank_connections where id = ${id}`;
  }
  await db`delete from public.merchant_categories where merchant_key like ${`${KEY("")}%`}`;
  await db`delete from public.merchant_settings where merchant_key like ${`${KEY("")}%`}`;
  for (const id of categoryIds) await db`delete from public.categories where id = ${id}`;
  for (const r of await db<{ id: string }[]>`select id from public.sync_runs`) {
    if (!baselineRuns.includes(r.id)) await db`delete from public.sync_runs where id = ${r.id}`;
  }
  if (memberId) {
    await db`delete from public.household_members where user_id = ${memberId}`;
    await db`delete from auth.users where id = ${memberId}`;
  }
  await db`delete from public.activity_log where id > ${logMark}::bigint`;
  await db.end({ timeout: 5 });
});

describe("Sprzedawcy changes, then the next sync", () => {
  it("control: an untouched pair does categorise on the next sync (the harness can see a category)", async () => {
    const a = await category("kontrola");
    await importPair(KEY("kontrola"), a);
    const got = await nextSync([transfer("k1", NAME("kontrola"), "Wymyslony tytul")]);
    expect(got["k1"]).toBe(a);
  }, 60_000);

  it("AC11: after 'Zawsze pytaj' on, the merchant's new transactions stay uncategorised, its pair still stored", async () => {
    const a = await category("pytaj");
    const control = await category("pytaj-kontrola");
    await importPair(KEY("pytaj"), a);
    await importPair(KEY("pytaj kontrola"), control);
    await asMember((tx) => tx`select public.set_always_ask(${KEY("pytaj")}, true)`);
    touched.push(KEY("pytaj"));
    const got = await nextSync([
      transfer("p1", NAME("pytaj"), "Wymyslony przelew"),
      transfer("p2", NAME("pytaj kontrola"), "Wymyslony przelew"),
    ]);
    expect(got["p1"]).toBeNull();
    expect(got["p2"]).toBe(control);
    expect(await db`select 1 from public.merchant_categories where merchant_key = ${KEY("pytaj")}`).toHaveLength(1);
  }, 60_000);

  it("AC12: after 'Rozróżniaj po tytule' on with the seed, the next sync keeps categorising that title and asks about another", async () => {
    const a = await category("czynsz");
    await importPair(KEY("czynsz"), a);
    // The seed the screen derives from the latest transfer carrying the plain pair's category.
    await asMember((tx) => tx`select public.set_mixed(${KEY("czynsz")}, true, ${"WYMYSLONY CZYNSZ #/#"}, ${a})`);
    expect(await db`select is_mixed, mixed_source from public.merchant_settings where merchant_key = ${KEY("czynsz")}`)
      .toEqual([{ is_mixed: true, mixed_source: "user" }]);
    const [seed] = await db<{ id: string }[]>`select id from public.merchant_categories
      where merchant_key = ${KEY("czynsz")} and title_key = 'WYMYSLONY CZYNSZ #/#'`;
    touched.push(KEY("czynsz"), seed!.id);
    const got = await nextSync([
      transfer("c1", NAME("czynsz"), "Wymyslony czynsz 11/2026"),
      transfer("c2", NAME("czynsz"), "Wymyslona kaucja"),
    ]);
    expect(got["c1"]).toBe(a);
    expect(got["c2"]).toBeNull();
  }, 60_000);

  it("AC13: after 'Rozróżniaj po tytule' off, the merchant is not mixed: the plain pair applies again, title pairs stay", async () => {
    const plain = await category("wylacz-plain");
    const titled = await category("wylacz-tytul");
    await importPair(KEY("wylacz"), plain);
    await importPair(KEY("wylacz"), titled, "WYMYSLONA RATA #");
    // Mixed by the app, not by the member: the "off" must win whatever set it.
    await db`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source) values (${KEY("wylacz")}, true, 'automatic')`;
    await asMember((tx) => tx`select public.set_mixed(${KEY("wylacz")}, false)`);
    touched.push(KEY("wylacz"));
    expect(await db`select is_mixed, mixed_source from public.merchant_settings where merchant_key = ${KEY("wylacz")}`)
      .toEqual([{ is_mixed: false, mixed_source: "user" }]);
    expect(await db`select 1 from public.merchant_categories where merchant_key = ${KEY("wylacz")} and title_key is not null`).toHaveLength(1);
    const got = await nextSync([transfer("w1", NAME("wylacz"), "Wymyslona inna oplata")]);
    expect(got["w1"]).toBe(plain);
  }, 60_000);

  it("AC14: after 'Usuń z pamięci' on a pair, the next sync does not categorise from it (plain and title pair)", async () => {
    const a = await category("usun");
    const t = await category("usun-tytul");
    const plainId = await importPair(KEY("usun"), a);
    const mixedTitle = await importPair(KEY("usun mix"), t, "WYMYSLONA SKLADKA");
    await db`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source) values (${KEY("usun mix")}, true, 'user')`;
    await asMember(async (tx) => {
      await tx`select public.delete_pair(${plainId})`;
      await tx`select public.delete_pair(${mixedTitle})`;
    });
    touched.push(plainId, mixedTitle);
    const got = await nextSync([
      transfer("u1", NAME("usun"), "Wymyslony tytul"),
      card("u2", NAME("usun")),
      transfer("u3", NAME("usun mix"), "Wymyslona skladka"),
    ]);
    expect(got).toEqual({ u1: null, u2: null, u3: null });
  }, 60_000);

  it("AC16: after 'Usuń z pamięci' on a settings-only row, no setting is left and the next sync treats the merchant as untouched", async () => {
    const a = await category("zapomnij");
    await db`insert into public.merchant_settings (merchant_key, always_ask, is_mixed, mixed_source)
      values (${KEY("zapomnij")}, true, false, 'user')`;
    await asMember((tx) => tx`select public.forget_merchant_settings(${KEY("zapomnij")})`);
    touched.push(KEY("zapomnij"));
    expect(await db`select * from public.merchant_settings where merchant_key = ${KEY("zapomnij")}`).toHaveLength(0);
    // A pair taught afterwards now applies: nothing about always-ask or the old "no" survives.
    await importPair(KEY("zapomnij"), a);
    const got = await nextSync([transfer("z1", NAME("zapomnij"), "Wymyslony tytul")]);
    expect(got["z1"]).toBe(a);
  }, 60_000);

  it("AC15: every member change above is logged with the member as actor and source manual", async () => {
    expect(touched).toHaveLength(7);
    for (const id of touched) {
      expect(memberEntries.filter((e) => e.entity_id === id).length, `no log entry for ${id}`).toBeGreaterThan(0);
    }
    for (const entry of memberEntries) expect(entry).toMatchObject({ actor: memberId, source: "manual" });
  });
});
