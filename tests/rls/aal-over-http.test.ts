/**
 * Job 1 AC1/AC3b and the sign-in adversarial cases, over the real local GoTrue and PostgREST (#102: moved
 * from tests/e2e/auth.spec.ts, which needed no browser for them). The SQL-level gate is aal2-gate.test.ts;
 * this file proves the same through the tokens and keys the app's callers actually hold: the publishable
 * and the legacy anon key, a password-only (aal1) token, a signed token with no aal claim, and the
 * factor rules GoTrue enforces. Invented users and rows only; every committed row is put back.
 */
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import {
  API_URL, anonClient, connect, dropUsers, localKeys, realUser, seedBank, snapshotPublic, totp, type RealUser,
} from "../support/real-household.ts";

const TABLES = [
  "bank_connections", "accounts", "balances", "raw_payloads", "transactions", "categories",
  "merchant_categories", "sync_runs", "merchant_settings", "connection_accesses", "backups", "household_members",
] as const;

let sql: Sql;
let restore: () => Promise<void>;
let member: RealUser, outsider: RealUser, enrolling: RealUser;
const marker = `INVENTED_AAL_MARKER_${crypto.randomUUID().slice(0, 8)}`;
const ids: Record<string, string> = {};

beforeAll(async () => {
  sql = connect();
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  outsider = await realUser(sql, { member: false, totp: true });
  enrolling = await realUser(sql, { member: true, totp: false });
  const bank = await seedBank(sql, marker);
  ids.bank_connections = bank.connectionId;
  ids.accounts = bank.accountId;
  ids.raw_payloads = bank.rawPayloadId;
  ids.categories = (await sql`insert into public.categories (name) values (${marker}) returning id`)[0]!.id;
  ids.merchant_categories = (await sql`insert into public.merchant_categories (merchant_key, category_id, origin)
    values (${marker}, ${ids.categories!}, 'import') returning id`)[0]!.id;
  ids.transactions = (await sql`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction,
     description_raw, raw_payload_id)
    values (${bank.accountId}, ${marker}, '2026-02-03', '2026-02-03', 'BOOK', 12345, 'PLN', 'DBIT', ${marker},
      ${bank.rawPayloadId}) returning id`)[0]!.id;
  ids.balances = (await sql`insert into public.balances (account_id, balance_type, amount_minor, currency, reference_date)
    values (${bank.accountId}, 'ITAV', 12345, 'PLN', '2026-02-03') returning id`)[0]!.id;
  ids.sync_runs = (await sql`insert into public.sync_runs (status) values ('completed') returning id`)[0]!.id;
  ids.merchant_settings = (await sql`insert into public.merchant_settings (merchant_key) values (${marker}) returning merchant_key`)[0]!.merchant_key;
  ids.connection_accesses = (await sql`insert into public.connection_accesses (connection_id, accessed_at)
    values (${bank.connectionId}, now()) returning id`)[0]!.id;
  ids.backups = (await sql`insert into public.backups (file_name, encrypted_size_bytes, row_counts)
    values (${marker}, 100, ${sql.json({})}) returning id`)[0]!.id;
}, 60_000);

afterAll(async () => {
  if (!sql) return;
  try { if (restore) await restore(); }
  finally {
    await dropUsers(sql, [member, outsider, enrolling].filter(Boolean).map((u) => u.id));
    await sql.end({ timeout: 5 });
  }
});

async function rest(table: string, token: string | null, method = "GET", body?: object, filter = "", apikey = localKeys().publishable) {
  const response = await fetch(`${API_URL}/rest/v1/${table}?select=*${filter}`, {
    method,
    headers: {
      apikey, ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}), Prefer: "return=representation",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, text: await response.text() };
}

function insertBody(table: (typeof TABLES)[number]) {
  const name = `${marker}_ATTEMPT_${table}`;
  switch (table) {
    case "bank_connections": return { institution_name: name, eb_session_id: name, consent_valid_until: "2030-01-01T00:00:00Z", status: "active" };
    case "accounts": return { connection_id: ids.bank_connections, eb_account_uid: name, name, currency: "PLN" };
    case "balances": return { account_id: ids.accounts, balance_type: "ITBD", amount_minor: 1, currency: "PLN", reference_date: "2026-02-03" };
    case "raw_payloads": return { connection_id: ids.bank_connections, endpoint: name, page_index: 1, payload: {}, http_status: 200 };
    case "transactions": return { account_id: ids.accounts, entry_reference: name, booking_date: "2026-02-03", transaction_date_resolved: "2026-02-03", status: "BOOK", amount_minor: 1, currency: "PLN", direction: "DBIT", raw_payload_id: ids.raw_payloads };
    case "categories": return { name };
    case "merchant_categories": return { merchant_key: name, category_id: ids.categories, origin: "import" };
    case "sync_runs": return { status: "completed" };
    case "merchant_settings": return { merchant_key: name };
    case "connection_accesses": return { connection_id: ids.bank_connections, accessed_at: "2026-02-03T00:00:00Z" };
    case "backups": return { file_name: name, encrypted_size_bytes: 1, row_counts: {} };
    case "household_members": return { user_id: outsider.id };
  }
}
function patchBody(table: (typeof TABLES)[number]) {
  switch (table) {
    case "categories": return { active: false };
    case "merchant_settings": return { always_ask: true };
    case "backups": return { encrypted_size_bytes: 2 };
    case "connection_accesses": return { accessed_at: "2026-02-04T00:00:00Z" };
    case "household_members": return { user_id: outsider.id };
    default: return { id: ids[table] };
  }
}
const keyFilter = (table: (typeof TABLES)[number]) => table === "merchant_settings" ? `&merchant_key=eq.${encodeURIComponent(ids[table]!)}`
  : table === "household_members" ? `&user_id=eq.${member.id}` : `&id=eq.${ids[table]}`;

/** Every household row, as the owner sees it: nothing below may change it. */
async function everyRow() {
  const result: Record<string, unknown[]> = {};
  for (const table of TABLES) result[table] = await sql.unsafe(`select * from public."${table}" order by 1`);
  return result;
}

function noAalToken(userId: string) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const parts = [encode({ alg: "HS256", typ: "JWT" }), encode({
    sub: userId, role: "authenticated", aud: "authenticated", iss: "supabase-demo",
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300,
  })];
  return [...parts, createHmac("sha256", localKeys().jwtSecret).update(parts.join(".")).digest("base64url")].join(".");
}

describe("AC1/AC27 over PostgREST: anon, with either key, reads no household table", () => {
  it("the publishable key alone and the legacy anon key are refused every table, and no reply carries household data", async () => {
    for (const table of TABLES) {
      const result = await rest(table, null);
      expect(result.status, `anon must not read ${table}`).toBeGreaterThanOrEqual(400);
      expect(result.text).not.toContain(marker);
    }
    const legacy = await rest("categories", localKeys().anon, "GET", undefined, "", localKeys().anon);
    expect(legacy.status, "legacy anon key must not read household data").toBeGreaterThanOrEqual(400);
    expect(legacy.text).not.toContain(marker);
  });
});

describe("AC3b over PostgREST: a password-only (aal1) member and a token with no aal claim get nothing", () => {
  it("aal1 reads no row of any household table, household_members included", async () => {
    expect(JSON.parse(Buffer.from(member.aal1.split(".")[1]!, "base64url").toString()).aal).toBe("aal1");
    for (const table of TABLES) {
      const result = await rest(table, member.aal1);
      expect([result.status, result.text], `aal1 read ${table}`).toEqual([200, "[]"]);
    }
  });

  it("aal1 inserts, updates and deletes nothing in any household table", async () => {
    const before = await everyRow();
    for (const table of TABLES) {
      const created = await rest(table, member.aal1, "POST", insertBody(table));
      expect(created.status, `aal1 insert ${table}: ${created.text}`).toBeGreaterThanOrEqual(400);
      const changed = await rest(table, member.aal1, "PATCH", patchBody(table), keyFilter(table));
      expect(changed.status >= 400 || changed.text === "[]", `aal1 update ${table}: ${changed.status} ${changed.text}`).toBe(true);
      const deleted = await rest(table, member.aal1, "DELETE", undefined, keyFilter(table));
      expect(deleted.status >= 400 || deleted.text === "[]", `aal1 delete ${table}: ${deleted.status} ${deleted.text}`).toBe(true);
    }
    expect(await everyRow()).toEqual(before);
  });

  it("an RPC gives aal1 neither membership nor the sync's PSD2 access claim", async () => {
    const call = (name: string, body: object) => fetch(`${API_URL}/rest/v1/rpc/${name}`, {
      method: "POST", body: JSON.stringify(body),
      headers: { apikey: localKeys().publishable, Authorization: `Bearer ${member.aal1}`, "Content-Type": "application/json" },
    });
    const membership = await call("is_household_member", {});
    expect([membership.status, await membership.text()]).toEqual([200, "false"]);
    const before = (await sql`select count(*)::int as n from public.connection_accesses`)[0]!.n;
    const claim = await call("claim_connection_access", { p_connection_id: ids.bank_connections });
    expect(claim.status, "an authenticated RPC must not give aal1 sync privileges").toBeGreaterThanOrEqual(400);
    expect((await sql`select count(*)::int as n from public.connection_accesses`)[0]!.n).toBe(before);
  });

  it("a validly signed token with no aal claim reads nothing (household_members included) and writes nothing; the service role still does both", async () => {
    const token = noAalToken(member.id);
    for (const table of ["categories", "household_members"]) {
      const read = await rest(table, token);
      expect([read.status, read.text], `no aal: ${table}`).toEqual([200, "[]"]);
    }
    const write = await rest("categories", token, "POST", { name: `${marker}_NO_AAL` });
    expect(write.status, "missing aal claim must not write household data").toBeGreaterThanOrEqual(400);
    expect(await sql`select id from public.categories where name = ${`${marker}_NO_AAL`}`).toEqual([]);
    const service = localKeys().secret;
    const serviceRead = await rest("categories", service, "GET", undefined, `&id=eq.${ids.categories!}`, service);
    expect(serviceRead.status).toBe(200);
    expect(serviceRead.text).toContain(marker);
    const serviceWrite = await rest("categories", service, "POST", { name: `${marker}_SERVICE_ROLE` }, "", service);
    expect(serviceWrite.status, "service role sync writes must remain unaffected").toBe(201);
  });

  it("the aal2 session of the same member reads the household (the refusals above are the aal, not the member)", async () => {
    const read = await rest("categories", member.aal2, "GET", undefined, `&id=eq.${ids.categories!}`);
    expect(read.status).toBe(200);
    expect(read.text).toContain(marker);
  });
});

describe("factors: what GoTrue lets a session do with a second factor", () => {
  it("an already enrolled account at aal1 cannot start a second factor", async () => {
    const client = anonClient();
    expect((await client.auth.signInWithPassword({ email: member.email, password: member.password })).error).toBeNull();
    const second = await client.auth.mfa.enroll({ factorType: "totp", issuer: "FinHub test" });
    expect(second.error, "GoTrue must require aal2 to add a second factor").not.toBeNull();
    expect((await sql`select count(*)::int as n from auth.mfa_factors where user_id = ${member.id}`)[0]!.n).toBe(1);
  });

  it("an enrolment cannot be verified with another user's factor id, even with a valid code for its own", async () => {
    const client = anonClient();
    expect((await client.auth.signInWithPassword({ email: enrolling.email, password: enrolling.password })).error).toBeNull();
    const own = await client.auth.mfa.enroll({ factorType: "totp", issuer: "FinHub test" });
    expect(own.error).toBeNull();
    const foreign = await client.auth.mfa.challengeAndVerify({ factorId: outsider.factorId!, code: totp(own.data!.totp.secret) });
    expect(foreign.error, "another user's factor id must be refused").not.toBeNull();
    expect((await client.auth.mfa.getAuthenticatorAssuranceLevel()).data?.currentLevel).toBe("aal1");
    const read = await rest("categories", (await client.auth.getSession()).data.session!.access_token);
    expect(read.text).toBe("[]");
    expect((await sql`select status from auth.mfa_factors where id = ${outsider.factorId}`)[0]!.status).toBe("verified");
  });

  it("a previous-window code and a replayed current code give either a refusal at aal1 with no data, or aal2 — never data short of aal2", async () => {
    const outcomes: string[] = [];
    for (const offset of [-1, 0, 0]) {
      const client = anonClient();
      expect((await client.auth.signInWithPassword({ email: member.email, password: member.password })).error).toBeNull();
      const checked = await client.auth.mfa.challengeAndVerify({ factorId: member.factorId!, code: totp(member.secret!, offset) });
      const level = (await client.auth.mfa.getAuthenticatorAssuranceLevel()).data?.currentLevel;
      const read = await rest("categories", (await client.auth.getSession()).data.session!.access_token, "GET", undefined, `&id=eq.${ids.categories!}`);
      if (checked.error) {
        expect(level).toBe("aal1");
        expect(read.text).toBe("[]");
      } else {
        expect(level).toBe("aal2");
        expect(read.text).toContain(marker);
      }
      outcomes.push(checked.error ? "refused" : "accepted");
    }
    // The current code is valid the first time whatever GoTrue does with a replay (measured on GoTrue v2.197:
    // a replay inside the same window is accepted; the gate above still ties data to aal2).
    expect(outcomes[1]).toBe("accepted");
  });
});
