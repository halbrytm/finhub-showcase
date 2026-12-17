/**
 * Step 1.1 — AC27 over the real caller path, not simulated in a database
 * session.
 *
 *   AC27. The system shall permit a provisioned household user to read and
 *         write every row of household data, and shall permit no access to
 *         any other caller.
 *
 * The rest of this suite exercises RLS by switching role inside a database
 * session. That proves the database enforces the rules; it does not prove a
 * real household user can ever become that caller. This file closes the gap:
 * it provisions an account out of band exactly as D6 prescribes, signs in
 * through the Auth API, and reads household data through PostgREST with the
 * token it got back.
 *
 * All values are invented; addresses use the reserved `.invalid` TLD. Keys
 * are read from `supabase status` at run time and are never logged.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHmac } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { createClient } from "@supabase/supabase-js";

import { API_URL, authConfigMismatch, connect } from "./support.ts";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

const STACK_IS_DOWN =
  "Cannot read the local Supabase stack's keys. Start the stack with " +
  "`npm run db:start` and run `npm test -- rls` again. This test refuses to skip.";

let sql: Sql;
let publishableKey: string;
let secretKey: string;

const memberEmail = `verifier.household.${crypto.randomUUID().slice(0, 8)}@example.invalid`;
const outsiderEmail = `verifier.stranger.${crypto.randomUUID().slice(0, 8)}@example.invalid`;
const password = "wymyslone-haslo-do-testu-9182";

let memberId: string | null = null;
let outsiderId: string | null = null;
let memberToken: string | null = null;
let outsiderToken: string | null = null;
interface SignIn {
  status: number;
  body: string;
  token: string | null;
}

let memberSignIn: SignIn = { status: 0, body: "", token: null };
let outsiderSignIn: SignIn = { status: 0, body: "", token: null };

/** Every category name this test hands to the API, so afterAll can clean up. */
const writtenCategories: string[] = [];

function inventedCategoryName(label: string): string {
  const name = `Kategoria ${label} ${crypto.randomUUID().slice(0, 8)}`;
  writtenCategories.push(name);
  return name;
}

let connectionId: string | null = null;
let accountId: string | null = null;
let rawPayloadId: string | null = null;
let transactionId: string | null = null;

function totp(secret: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes: number[] = [];
  let value = 0;
  let bits = 0;
  for (const char of secret.replace(/=+$/, "").toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((value >>> bits) & 255); }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  const offset = digest.at(-1)! & 15;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

async function completeTotp(email: string): Promise<string> {
  const client = createClient(API_URL, publishableKey, { auth: { persistSession: false } });
  const login = await client.auth.signInWithPassword({ email, password });
  if (login.error) throw login.error;
  const enrolled = await client.auth.mfa.enroll({ factorType: "totp", issuer: "FinHub test" });
  if (enrolled.error || !enrolled.data) throw enrolled.error ?? new Error("No TOTP factor");
  const verified = await client.auth.mfa.challengeAndVerify({
    factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret),
  });
  if (verified.error || !verified.data) throw verified.error ?? new Error("No aal2 session");
  return verified.data.access_token;
}

function keys(): { publishable: string; secret: string } {
  let output: string;
  try {
    output = execFileSync("npx", ["supabase", "status", "-o", "env"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    throw new Error(STACK_IS_DOWN);
  }
  const read = (name: string): string => {
    const match = new RegExp(`^${name}="?([^"\\n]+)"?$`, "m").exec(output);
    if (!match?.[1]) throw new Error(STACK_IS_DOWN);
    return match[1];
  };
  return { publishable: read("PUBLISHABLE_KEY"), secret: read("SECRET_KEY") };
}

/** Creates an account the way the two household accounts are created: out of band. */
async function provisionOutOfBand(email: string): Promise<string | null> {
  const response = await fetch(`${API_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: {
      apikey: secretKey,
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return null;
  const created: unknown = await response.json();
  const id = (created as { id?: unknown }).id;
  return typeof id === "string" ? id : null;
}

async function signIn(email: string): Promise<SignIn> {
  const response = await fetch(`${API_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: publishableKey, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.text();
  let token: string | null = null;
  try {
    const parsed: unknown = JSON.parse(body);
    const value = (parsed as { access_token?: unknown }).access_token;
    if (typeof value === "string") token = value;
  } catch {
    token = null;
  }
  return { status: response.status, body, token };
}

/** AC27 says "read and write", so the write has to go through the same door. */
async function writeCategory(
  token: string | null,
  name: string,
): Promise<{ status: number; body: string }> {
  const headers: Record<string, string> = {
    apikey: publishableKey,
    "Content-Type": "application/json",
    Prefer: "return=representation",
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const response = await fetch(`${API_URL}/rest/v1/categories`, {
    method: "POST",
    headers,
    body: JSON.stringify({ name, active: true, is_own_transfer: false }),
    signal: AbortSignal.timeout(15_000),
  });
  return { status: response.status, body: await response.text() };
}

async function categoryCount(name: string): Promise<number> {
  const rows = await sql<{ n: number }[]>`
    select count(*)::int as n from public.categories where name = ${name}
  `;
  return rows[0]?.n ?? 0;
}

async function readTransactions(token: string | null): Promise<{ status: number; body: string }> {
  const headers: Record<string, string> = { apikey: publishableKey };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const response = await fetch(`${API_URL}/rest/v1/transactions?select=id,entry_reference`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  return { status: response.status, body: await response.text() };
}

beforeAll(async () => {
  sql = await connect();
  const found = keys();
  publishableKey = found.publishable;
  secretKey = found.secret;

  memberId = await provisionOutOfBand(memberEmail);
  outsiderId = await provisionOutOfBand(outsiderEmail);
  if (memberId) {
    await sql`insert into public.household_members (user_id) values (${memberId})`;
  }

  const [connection] = await sql<{ id: string }[]>`
    insert into public.bank_connections (institution_name, eb_session_id, consent_valid_until, status)
    values ('Bank Wymyslony', ${`wymyslona-sesja-e2e-${crypto.randomUUID().slice(0, 8)}`},
            '2030-01-01T00:00:00Z', 'active')
    returning id
  `;
  connectionId = connection?.id ?? null;
  const [account] = await sql<{ id: string }[]>`
    insert into public.accounts (connection_id, eb_account_uid, name, product, currency, kind)
    values (${connectionId}, ${`wymyslone-konto-e2e-${crypto.randomUUID().slice(0, 8)}`},
            'Konto testowe', 'Konto osobiste', 'PLN', 'current')
    returning id
  `;
  accountId = account?.id ?? null;
  const [payload] = await sql<{ id: string }[]>`
    insert into public.raw_payloads
      (connection_id, endpoint, page_index, payload, http_status)
    values (
      ${connectionId}, '/accounts/wymyslone/transactions', 0,
      '{"error": "invented stored refusal"}'::jsonb, 503
    )
    returning id
  `;
  rawPayloadId = payload?.id ?? null;
  const [transaction] = await sql<{ id: string }[]>`
    insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
       status, amount_minor, currency, direction, description_raw, raw_payload_id)
    values (${accountId}, ${`wymyslony-wpis-e2e-${crypto.randomUUID().slice(0, 8)}`},
            '2026-02-03', '2026-02-03', '2026-02-03', 'BOOK', 12345, 'PLN', 'DBIT',
            'ZAKUP SKLEP TESTOWY 12', ${rawPayloadId})
    returning id
  `;
  transactionId = transaction?.id ?? null;

  memberSignIn = await signIn(memberEmail);
  if (memberSignIn.token) memberToken = await completeTotp(memberEmail);
  outsiderSignIn = await signIn(outsiderEmail);
  outsiderToken = outsiderSignIn.token;
}, 90_000);

afterAll(async () => {
  if (!sql) return;
  for (const name of writtenCategories) {
    await sql`delete from public.categories where name = ${name}`;
  }
  if (transactionId) await sql`delete from public.transactions where id = ${transactionId}`;
  if (rawPayloadId) await sql`delete from public.raw_payloads where id = ${rawPayloadId}`;
  if (accountId) await sql`delete from public.accounts where id = ${accountId}`;
  if (connectionId) await sql`delete from public.bank_connections where id = ${connectionId}`;
  for (const email of [memberEmail, outsiderEmail]) {
    await sql`delete from auth.users where email = ${email}`;
  }
  await sql.end({ timeout: 5 });
});

describe("AC27 — over the caller path a household user actually uses", () => {
  it("provisions the two accounts out of band", () => {
    expect(
      memberId,
      authConfigMismatch("the admin path must be able to create a household account"),
    ).not.toBeNull();
    expect(
      outsiderId,
      authConfigMismatch("the admin path must be able to create an account"),
    ).not.toBeNull();
  });

  it("lets a provisioned household user sign in", () => {
    // A household user who cannot obtain a token reads nothing, so this is
    // where AC27 is won or lost before any policy is consulted. The likeliest
    // failure is `email_provider_disabled`, which means [auth.email]
    // enable_signup is false — the whole email provider, sign-IN included —
    // or that a corrected config.toml never reached the container.
    expect(
      { status: memberSignIn.status, gotToken: memberToken !== null },
      authConfigMismatch(
        `sign-in answered ${memberSignIn.status}: ${memberSignIn.body.slice(0, 200)}`,
      ),
    ).toEqual({ status: 200, gotToken: true });
  });

  it("lets that signed-in user read household data through the API", async () => {
    expect(memberToken, "no token: see the sign-in test above").not.toBeNull();
    const response = await readTransactions(memberToken);
    expect(response.status, response.body.slice(0, 200)).toBe(200);
    expect(response.body).toContain("wymyslony-wpis-e2e-");
  }, 30_000);

  it("shows a signed-in but unprovisioned user nothing", async () => {
    expect(outsiderToken, "no token: see the sign-in test above").not.toBeNull();
    const response = await readTransactions(outsiderToken);
    expect(response.status, response.body.slice(0, 200)).toBe(200);
    expect(response.body.trim(), "an unprovisioned caller must see no row").toBe("[]");
  }, 30_000);

  it("refuses a caller with no session at all", async () => {
    const response = await readTransactions(null);
    expect(
      response.status,
      `anon must not be able to read transactions; the API answered ${response.status} ${response.body.slice(0, 200)}`,
    ).toBeGreaterThanOrEqual(400);
  }, 30_000);

  it("lets the provisioned user write household data, not only read it", async () => {
    // AC27 is "read and write". A read-only household user satisfies half a
    // criterion, and the half that is missing is the one the Sprzedawcy screen
    // and every later step need.
    expect(memberToken, "no token: see the sign-in test above").not.toBeNull();
    const name = inventedCategoryName("wlasna");

    const response = await writeCategory(memberToken, name);

    expect(response.status, response.body.slice(0, 200)).toBe(201);
    expect(await categoryCount(name), "the provisioned user's write must reach the table").toBe(1);
  }, 30_000);

  it("lets an unprovisioned user write nothing", async () => {
    expect(outsiderToken, "no token: see the sign-in test above").not.toBeNull();
    const name = inventedCategoryName("obca");

    const response = await writeCategory(outsiderToken, name);

    expect(
      response.status,
      `an unprovisioned caller must be refused the write; the API answered ${response.status} ${response.body.slice(0, 200)}`,
    ).toBeGreaterThanOrEqual(400);
    expect(await categoryCount(name), "an unprovisioned caller wrote a row").toBe(0);
  }, 30_000);

  it("lets a caller with no session write nothing", async () => {
    const name = inventedCategoryName("bez-sesji");

    const response = await writeCategory(null, name);

    expect(
      response.status,
      `anon must be refused the write; the API answered ${response.status} ${response.body.slice(0, 200)}`,
    ).toBeGreaterThanOrEqual(400);
    expect(await categoryCount(name), "anon wrote a row").toBe(0);
  }, 30_000);
});
