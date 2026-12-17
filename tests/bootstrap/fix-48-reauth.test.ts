/** Fix #48: invented local sessions only; every committed fixture is deleted. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import type { Sql } from "postgres";
import { mapSessionCreateResponse } from "../../supabase/functions/_shared/eb/session.ts";
import { AUTH_RESPONSE, connect, REDIRECT_URL, runBootstrap, sessionsGetBody } from "./support.ts";
import { readLocalEdgeCredentials } from "../sync/local-edge-credentials.ts";

const PREFIX = "test-sesja-fix48-";
const UNTIL = "2099-01-01T00:00:00Z";
type Account = { uid: string; name: string; product?: string | null; currency: string; identification_hash?: unknown };
let sql: Sql;
let serial = 0;
const syncRunIds = new Set<string>();
const session = () => `${PREFIX}${++serial}`;

async function clean() {
  await sql`delete from public.transactions where account_id in
    (select a.id from public.accounts a join public.bank_connections c on c.id = a.connection_id
     where c.eb_session_id like ${PREFIX + "%"})`;
  await sql`delete from public.balances where account_id in
    (select a.id from public.accounts a join public.bank_connections c on c.id = a.connection_id
     where c.eb_session_id like ${PREFIX + "%"})`;
  await sql`delete from public.raw_payloads where connection_id in
    (select id from public.bank_connections where eb_session_id like ${PREFIX + "%"})`;
  await sql`delete from public.connection_accesses where connection_id in
    (select id from public.bank_connections where eb_session_id like ${PREFIX + "%"})`;
  for (const id of syncRunIds) await sql`delete from public.sync_runs where id = ${id}`;
  syncRunIds.clear();
  await sql`delete from public.accounts where connection_id in
    (select id from public.bank_connections where eb_session_id like ${PREFIX + "%"})`;
  await sql`delete from public.bank_connections where eb_session_id like ${PREFIX + "%"}`;
}

beforeAll(async () => { sql = await connect(); await clean(); });
afterEach(clean);
afterAll(async () => { await clean(); await sql.end({ timeout: 5 }); });

async function seed(institution: string, account: Omit<Account, "uid"> & { uid: string; hash?: string | null },
  opts: { watermark?: string; status?: string; resume?: boolean; kind?: string } = {}) {
  const sid = session();
  const [c] = await sql<{id: string}[]>`
    insert into public.bank_connections (institution_name, eb_session_id, consent_valid_until, status, last_successful_sync_at)
    values (${institution}, ${sid}, ${UNTIL}, ${opts.status ?? "active"}, ${opts.watermark ?? null}) returning id`;
  const [a] = await sql<{id: string}[]>`
    insert into public.accounts (connection_id, eb_account_uid, name, product, currency, identification_hash, kind,
      resume_continuation_key, resume_date_from)
    values (${c!.id}, ${account.uid}, ${account.name}, ${account.product ?? null}, ${account.currency},
      ${account.hash ?? null}, ${opts.kind ?? "current"}, ${opts.resume ? "test-page" : null},
      ${opts.resume ? "2026-07-01" : null}) returning id`;
  return { connectionId: c!.id, accountId: a!.id };
}

async function run(institution: string, accounts: Account[], options: {
  confirm?: string | null; status?: string; beforeConfirm?: () => Promise<void>; sid?: string;
} = {}) {
  const sid = options.sid ?? session();
  const result = await runBootstrap({
    bank: institution,
    scenario: {
      auth: AUTH_RESPONSE,
      sessionsPost: { body: { session_id: sid, accounts } },
      sessionsGet: { body: sessionsGetBody(options.status ?? "AUTHORIZED", UNTIL) },
    },
    paste: `${REDIRECT_URL}?code=test-code&state={state}`,
    confirm: options.confirm,
    beforeConfirm: options.beforeConfirm,
  });
  return { sid, result };
}

async function rows() {
  return sql<{id: string; connection_id: string; eb_account_uid: string; identification_hash: string | null;
    name: string; product: string | null; currency: string; kind: string;
    resume_continuation_key: string | null; resume_date_from: string | null}[]>`
    select a.id, a.connection_id, a.eb_account_uid, a.identification_hash, a.name, a.product, a.currency,
      a.kind, a.resume_continuation_key, a.resume_date_from::text
    from public.accounts a join public.bank_connections c on c.id = a.connection_id
    where c.eb_session_id like ${PREFIX + "%"} order by a.id`;
}

async function connections() {
  return sql<{id: string; eb_session_id: string; status: string; last_successful_sync_at: Date | null}[]>`
    select id, eb_session_id, status, last_successful_sync_at from public.bank_connections
    where eb_session_id like ${PREFIX + "%"} order by eb_session_id`;
}

const base = (uid = "test-new-uid", hash: unknown = "test-hash-48"): Account =>
  ({ uid, name: "Invented household account", product: "Invented product", currency: "PLN", identification_hash: hash });

describe("fix #48 migration and mapper", () => {
  it("has a nullable hash; refuses two identical non-null hashes but allows two nulls", async () => {
    const column = await sql<{is_nullable: string; data_type: string}[]>`
      select is_nullable, data_type from information_schema.columns
      where table_schema = 'public' and table_name = 'accounts' and column_name = 'identification_hash'`;
    expect(column).toEqual([{ is_nullable: "YES", data_type: "text" }]);
    const c = await seed("Lazur", { ...base("old", null), hash: null });
    await sql`insert into public.accounts (connection_id, eb_account_uid, name, currency)
      values (${c.connectionId}, 'test-null-two', 'Other invented account', 'PLN')`;
    expect((await rows()).filter(r => r.identification_hash === null)).toHaveLength(2);
    await sql`update public.accounts set identification_hash = 'test-unique-48' where id = ${c.accountId}`;
    await expect(sql`update public.accounts set identification_hash = 'test-unique-48'
      where eb_account_uid = 'test-null-two' and connection_id = ${c.connectionId}`).rejects.toThrow();
  });

  it.each([undefined, "", null, 42, {}, ["hash"]])("maps absent, empty or non-string %s to null", (hash) => {
    const a = base();
    if (hash === undefined) delete a.identification_hash;
    else a.identification_hash = hash;
    expect(mapSessionCreateResponse({ session_id: "test-session", accounts: [a] }).accounts[0]?.identificationHash).toBeNull();
  });
  it("maps a present non-empty hash", () => {
    expect(mapSessionCreateResponse({ session_id: "test-session", accounts: [base()] }).accounts[0]?.identificationHash)
      .toBe("test-hash-48");
  });
});

describe("fix #48 re-authorisation", () => {
  it.each(["hash", "legacy"] as const)("expired-session X7: reuses %s accounts from a rejected row and carries its watermark", async mode => {
    const hash = mode === "hash" ? "test-expired-session-hash" : null;
    const old = await seed("Lazur", { ...base("test-expired-old-uid", hash), hash },
      { status: "rejected", watermark: "2026-09-20T12:00:00Z", resume: true });
    const { sid, result } = await run("Lazur", [base("test-expired-renewed-uid", hash)]);
    expect(result.exitCode, result.stderr).toBe(0);
    const renewed = (await connections()).find(c => c.eb_session_id === sid)!;
    expect(renewed.status).toBe("active");
    expect(renewed.last_successful_sync_at?.toISOString()).toBe("2026-09-20T12:00:00.000Z");
    expect(await rows()).toEqual([expect.objectContaining({ id: old.accountId, connection_id: renewed.id,
      eb_account_uid: "test-expired-renewed-uid", resume_continuation_key: null, resume_date_from: null })]);
    expect((await connections()).find(c => c.id === old.connectionId)?.status).toBe("rejected");
  });

  it("reuses by hash, carries the maximum prior watermark, clears both resume fields and preserves attached balance", async () => {
    const old = await seed("Lazur", { ...base("old-uid"), hash: "test-hash-48" },
      { watermark: "2026-09-20T12:00:00Z", resume: true, kind: "card" });
    const second = await seed("Lazur", { ...base("unrelated"), name: "Other", hash: "test-other-hash" },
      { watermark: "2026-09-25T12:00:00Z", status: "expired" });
    await sql`insert into public.balances (account_id, balance_type, amount_minor, currency, reference_date)
      values (${old.accountId}, 'ITBD', 1234, 'PLN', '2026-09-20')`;
    const [payload] = await sql<{id: string}[]>`insert into public.raw_payloads
      (connection_id, endpoint, page_index, payload, http_status)
      values (${old.connectionId}, '/accounts/old-uid/transactions', 0, ${sql.json({ transactions: [] })}, 200)
      returning id`;
    await sql`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
       status, amount_minor, currency, direction, raw_payload_id)
      values (${old.accountId}, 'test-ref-48', '2026-09-20', '2026-09-20', '2026-09-20',
        'BOOK', 2345, 'PLN', 'DBIT', ${payload!.id})`;
    const before = await rows();
    const { sid, result } = await run("Lazur", [base("new-uid")]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/dopasowanie: po identification_hash/);
    const after = await rows();
    expect(after).toHaveLength(before.length);
    const reused = after.find(r => r.id === old.accountId)!;
    expect(reused).toMatchObject({ connection_id: (await connections()).find(c => c.eb_session_id === sid)!.id,
      eb_account_uid: "new-uid", identification_hash: "test-hash-48", name: "Invented household account",
      product: "Invented product", currency: "PLN", kind: "card", resume_continuation_key: null, resume_date_from: null });
    expect(reused.id).toBe(old.accountId);
    const [balance] = await sql<{account_id: string}[]>`select account_id from public.balances where account_id = ${old.accountId}`;
    expect(balance?.account_id).toBe(old.accountId);
    const [transaction] = await sql<{account_id: string}[]>`select account_id from public.transactions
      where entry_reference = 'test-ref-48' and account_id = ${old.accountId}`;
    expect(transaction?.account_id).toBe(old.accountId);
    expect((await connections()).find(c => c.eb_session_id === sid)?.last_successful_sync_at?.toISOString())
      .toBe("2026-09-25T12:00:00.000Z");
    expect(after.find(r => r.id === second.accountId)?.connection_id).toBe(second.connectionId);
  });

  it("reuses a null-hash legacy row by name, currency and product, including null product", async () => {
    const old = await seed("Orbita", { uid: "old", name: "Null product account", product: null, currency: "EUR", hash: null }, { resume: true });
    const before = await rows();
    const { result } = await run("Orbita", [{ uid: "new", name: "Null product account", product: null,
      currency: "EUR", identification_hash: "test-orbita-hash" }]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/dopasowanie: po nazwie, walucie i produkcie/);
    const after = await rows();
    expect(after).toHaveLength(before.length);
    expect(after.find(r => r.id === old.accountId)).toMatchObject({ eb_account_uid: "new",
      identification_hash: "test-orbita-hash", name: "Null product account", product: null,
      currency: "EUR", kind: "current", resume_continuation_key: null, resume_date_from: null });
  });

  it("does not match an identical account belonging to another institution; new connection has null watermark", async () => {
    const old = await seed("Orbita", { ...base("old", null), hash: null });
    const before = await rows();
    const { sid, result } = await run("Lazur", [base("new")]);
    expect(result.exitCode, result.stderr).toBe(0);
    const after = await rows();
    expect(after).toHaveLength(before.length + 1);
    expect(after.find(r => r.id === old.accountId)?.connection_id).toBe(old.connectionId);
    expect((await connections()).find(c => c.eb_session_id === sid)?.last_successful_sync_at).toBeNull();
  });

  it("refuses two equal legacy rows and writes no new connection", async () => {
    await seed("Lazur", { ...base("old-a", null), hash: null });
    await seed("Lazur", { ...base("old-b", null), hash: null });
    const before = await rows(); const cs = await connections();
    const { result } = await run("Lazur", [base("new")]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/Niejednoznaczne konto/);
    expect(await rows()).toEqual(before);
    expect(await connections()).toEqual(cs);
  });

  it.each(["nie", "", null])("prints the plan before confirmation and writes nothing for %s", async confirm => {
    const before = await rows(); const cs = await connections();
    let checked = false;
    const { result } = await run("Lazur", [base("new")], { confirm, beforeConfirm: async () => {
      expect(await rows()).toEqual(before); expect(await connections()).toEqual(cs); checked = true;
    } });
    expect(checked).toBe(true);
    expect(result.stdout).toMatch(/Plan zapisu:[\s\S]*nowe konto[\s\S]*Zapisać\? \(tak\/nie\)/);
    expect(await rows()).toEqual(before); expect(await connections()).toEqual(cs);
  });

  it.each(["TAK", " tak "])("requires the literal tak, not %s", async confirm => {
    const before = await rows(); const cs = await connections();
    const { result } = await run("Lazur", [base("new")], { confirm });
    expect(result.exitCode).toBe(1);
    expect(await rows()).toEqual(before);
    expect(await connections()).toEqual(cs);
  });

  it("writes on tak", async () => {
    const { result } = await run("Lazur", [base("new")], { confirm: "tak" });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(await rows()).toHaveLength(1);
    expect(await connections()).toHaveLength(1);
  });

  it("rejected re-authorisation moves nothing, inserts no accounts, keeps the old connection active", async () => {
    const old = await seed("Lazur", { ...base("old"), hash: "test-hash-48" });
    const before = await rows();
    const { sid, result } = await run("Lazur", [base("new")], { status: "REJECTED" });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/nie dodaję żadnych kont i nie przenoszę istniejących/);
    expect(await rows()).toEqual(before);
    const cs = await connections();
    expect(cs.find(c => c.id === old.connectionId)?.status).toBe("active");
    expect(cs.find(c => c.eb_session_id === sid)?.status).toBe("rejected");
  });

  it("refuses two new accounts with one hash and writes nothing", async () => {
    const old = await seed("Lazur", { ...base("old"), hash: "test-hash-48" });
    const before = await rows(); const cs = await connections();
    const { result } = await run("Lazur", [base("new-a"), base("new-b")]);
    expect(result.exitCode).toBe(1);
    expect(await rows()).toEqual(before); expect(await connections()).toEqual(cs);
    expect((await rows())[0]?.id).toBe(old.accountId);
  });

  it("refuses two new name-matches of one legacy row", async () => {
    await seed("Lazur", { ...base("old", null), hash: null });
    const before = await rows(); const cs = await connections();
    const { result } = await run("Lazur", [base("new-a", null), base("new-b", null)]);
    expect(result.exitCode).toBe(1);
    expect(await rows()).toEqual(before); expect(await connections()).toEqual(cs);
  });

  it("refuses a legacy-row change after the displayed plan and before tak", async () => {
    const old = await seed("Lazur", { ...base("old", null), hash: null });
    const cs = await connections();
    const { result } = await run("Lazur", [base("new")], { beforeConfirm: async () => {
      await sql`update public.accounts set name = 'Changed while waiting' where id = ${old.accountId}`;
    } });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/Nic nie zapisano/);
    expect(await connections()).toEqual(cs);
    expect((await rows())[0]).toMatchObject({ id: old.accountId, connection_id: old.connectionId,
      eb_account_uid: "old", name: "Changed while waiting" });
  });

  it("refuses a hash-matched row whose product changes after the displayed plan", async () => {
    const old = await seed("Lazur", { ...base("old"), hash: "test-hash-48" });
    const cs = await connections();
    const { result } = await run("Lazur", [base("new")], { beforeConfirm: async () => {
      await sql`update public.accounts set product = 'Changed while waiting' where id = ${old.accountId}`;
    } });
    expect(result.exitCode).toBe(1);
    expect(await connections()).toEqual(cs);
    expect((await rows())[0]).toMatchObject({ id: old.accountId, connection_id: old.connectionId,
      eb_account_uid: "old", product: "Changed while waiting" });
  });

  it("refuses a hash-matched row whose currency changes after the displayed plan", async () => {
    const old = await seed("Lazur", { ...base("old"), hash: "test-hash-48" });
    const cs = await connections();
    const { result } = await run("Lazur", [base("new")], { beforeConfirm: async () => {
      await sql`update public.accounts set currency = 'EUR' where id = ${old.accountId}`;
    } });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/Nic nie zapisano/);
    expect(await connections()).toEqual(cs);
    expect((await rows())[0]).toMatchObject({ id: old.accountId, connection_id: old.connectionId,
      eb_account_uid: "old", currency: "EUR" });
  });

  it("warns when a carried watermark meets a genuinely new account", async () => {
    await seed("Lazur", { ...base("old"), hash: "test-hash-48" }, { watermark: "2026-09-20T00:00:00Z" });
    const { result } = await run("Lazur", [base("new"), { ...base("extra", "test-extra-hash"), name: "New" }]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/Uwaga: nowe konta.*historię tylko od tej daty/);
    expect(await rows()).toHaveLength(2);
  });

  it("the next real Edge sync sends carried date minus seven days, not the first-run window", async () => {
    const old = await seed("Lazur", { ...base("old"), hash: "test-hash-48" },
      { watermark: "2026-09-20T12:00:00Z" });
    const { sid, result } = await run("Lazur", [base("new")]);
    expect(result.exitCode, result.stderr).toBe(0);
    const newConnection = (await connections()).find(c => c.eb_session_id === sid)!;
    expect(newConnection.last_successful_sync_at?.toISOString()).toBe("2026-09-20T12:00:00.000Z");
    expect((await rows())[0]?.id).toBe(old.accountId);

    const dates: string[] = [];
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://localhost:54390");
      if (url.pathname === "/accounts/new/transactions" && !url.searchParams.has("transaction_status")) {
        dates.push(url.searchParams.get("date_from") ?? "");
      }
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(url.pathname.endsWith("/balances") ? { balances: [] } : { transactions: [] }));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(54390, "0.0.0.0", resolve);
    });
    try {
      const credentials = readLocalEdgeCredentials();
      const response = await fetch(`${credentials.functionsUrl}/sync`, {
        method: "POST",
        headers: { apikey: credentials.publishableKey,
          "x-finhub-sync-trigger": credentials.syncTriggerSecret,
          "content-type": "application/json" },
        body: JSON.stringify({ connection_id: newConnection.id }),
      });
      expect(response.status, await response.text()).toBe(200);
      const runs = await sql<{id: string}[]>`select id from public.sync_runs
        where connection_outcomes::text like ${"%" + newConnection.id + "%"}`;
      for (const run of runs) syncRunIds.add(run.id);
      expect(dates).toEqual(["2026-09-13"]);
      expect(dates[0]).not.toBe(new Date(Date.now() - 730 * 86_400_000).toISOString().slice(0, 10));
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }, 40_000);

  it("repeating the re-authorisation twice does not duplicate rows", async () => {
    const old = await seed("Lazur", { ...base("old"), hash: "test-hash-48" });
    const first = await run("Lazur", [base("next")]);
    expect(first.result.exitCode, first.result.stderr).toBe(0);
    const second = await run("Lazur", [base("last")]);
    expect(second.result.exitCode, second.result.stderr).toBe(0);
    expect(await rows()).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({ id: old.accountId, eb_account_uid: "last" });
  });
});
