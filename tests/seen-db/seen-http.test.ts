/** Real Auth/TOTP -> PostgREST verification of step 1.1. All data is invented and deleted. */
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql } from "postgres";
import { API_URL, connect } from "../rls/support.ts";
import { toUpsertRow } from "../../supabase/functions/_shared/normalise/transaction.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const emails = [0, 1].map(() => `seen.verifier.${crypto.randomUUID()}@example.invalid`);
const password = `Invented-Pass-${crypto.randomUUID()}`;
let sql: Sql;
let publishable = "", secret = "";
const ids: string[] = [];
const tokens: string[] = [];
let aal1 = "";
let connectionId = "", accountId = "", payloadId = "", transactionId = "";

function keys() {
  const output = execFileSync("npx", ["supabase", "status", "-o", "env"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const read = (name: string) => {
    const value = new RegExp(`^${name}="?([^"\\n]+)"?$`, "m").exec(output)?.[1];
    if (!value) throw new Error(`Local test-stack ${name} missing`);
    return value;
  };
  return { publishable: read("PUBLISHABLE_KEY"), secret: read("SECRET_KEY") };
}
function totp(secretValue: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes: number[] = []; let value = 0, bits = 0;
  for (const char of secretValue.replace(/=+$/, "").toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(char); bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((value >>> bits) & 255); }
  }
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  const offset = digest.at(-1)! & 15;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}
async function rest(path: string, token: string | null, method = "GET", body?: unknown) {
  const response = await fetch(`${API_URL}/rest/v1/${path}`, {
    method, headers: { apikey: publishable, ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json", Prefer: "return=representation" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
  });
  const raw = await response.text();
  let data: unknown = null; try { data = JSON.parse(raw); } catch { /* refusal may have no JSON */ }
  return { status: response.status, data };
}

beforeAll(async () => {
  sql = await connect();
  ({ publishable, secret } = keys());
  for (const email of emails) {
    const response = await fetch(`${API_URL}/auth/v1/admin/users`, { method: "POST", headers: {
      apikey: secret, Authorization: `Bearer ${secret}`, "Content-Type": "application/json",
    }, body: JSON.stringify({ email, password, email_confirm: true }) });
    if (!response.ok) throw new Error(`Local admin user creation failed: ${response.status}`);
    const user = await response.json() as { id: string };
    ids.push(user.id);
    await sql`insert into public.household_members (user_id) values (${user.id})`;
  }
  const [connection] = await sql<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status)
    values ('Invented seen bank', ${crypto.randomUUID()}, '2035-01-01', 'active') returning id`;
  connectionId = connection!.id;
  const [account] = await sql<{ id: string }[]>`insert into public.accounts
    (connection_id, eb_account_uid, name, currency) values (${connectionId}, ${crypto.randomUUID()}, 'Invented account', 'PLN') returning id`;
  accountId = account!.id;
  const [payload] = await sql<{ id: string }[]>`insert into public.raw_payloads
    (connection_id, endpoint, page_index, payload, http_status) values (${connectionId}, '/invented', 0, '{}'::jsonb, 200) returning id`;
  payloadId = payload!.id;
  const [transaction] = await sql<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction, raw_payload_id)
    values (${accountId}, ${crypto.randomUUID()}, '2026-09-01', '2026-09-01', 'BOOK', 101, 'PLN', 'DBIT', ${payloadId}) returning id`;
  transactionId = transaction!.id;
  for (const [index, email] of emails.entries()) {
    const client = createClient(API_URL, publishable, { auth: { persistSession: false } });
    const login = await client.auth.signInWithPassword({ email, password });
    if (login.error || !login.data.session) throw login.error ?? new Error("No local test session");
    if (index === 0) aal1 = login.data.session.access_token;
    const enrolled = await client.auth.mfa.enroll({ factorType: "totp", issuer: "FinHub test" });
    if (enrolled.error || !enrolled.data) throw enrolled.error ?? new Error("No TOTP factor");
    const verified = await client.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
    if (verified.error || !verified.data) throw verified.error ?? new Error("No aal2 session");
    tokens.push(verified.data.access_token);
  }
}, 90_000);

afterAll(async () => {
  if (!sql) return;
  // An inserted transaction can create activity rows; remove those before parents.
  if (transactionId) {
    await sql`delete from public.activity_log where entity_id = ${transactionId}`;
    await sql`delete from public.transactions where id = ${transactionId}`;
  }
  if (payloadId) await sql`delete from public.raw_payloads where id = ${payloadId}`;
  if (accountId) await sql`delete from public.accounts where id = ${accountId}`;
  if (connectionId) await sql`delete from public.bank_connections where id = ${connectionId}`;
  for (const id of ids) {
    await sql`delete from public.transaction_cleared where user_id = ${id}`;
    await sql`delete from public.member_seen where user_id = ${id}`;
    await sql`delete from auth.users where id = ${id}`;
  }
  await sql.end({ timeout: 5 });
});

it("§6.2: actual aal2 signed-in members call open_app independently; aal1 and anon get errors", async () => {
  const first = await rest("rpc/open_app", tokens[0]!, "POST", {});
  expect(first.status).toBe(200);
  expect(first.data).toMatchObject({ user_id: ids[0] });
  const other = await rest("rpc/open_app", tokens[1]!, "POST", {});
  expect(other.status).toBe(200);
  expect(other.data).toMatchObject({ user_id: ids[1] });
  const again = await rest("rpc/open_app", tokens[0]!, "POST", {});
  expect(again.status).toBe(200);
  expect(again.data).toMatchObject({ user_id: ids[0] });
  const rows = await sql<{ user_id: string }[]>`select user_id from public.member_seen where user_id in (${ids[0]!}, ${ids[1]!})`;
  expect(rows).toHaveLength(2);
  expect((await rest("rpc/open_app", aal1, "POST", {})).status).toBeGreaterThanOrEqual(400);
  expect((await rest("rpc/open_app", null, "POST", {})).status).toBeGreaterThanOrEqual(400);
}, 30_000);

it("§6.2: member A cannot read or move B's seen and cleared rows; explicit B id is forced to A", async () => {
  const a = ids[0]!, b = ids[1]!;
  const write = await rest("transaction_cleared", tokens[0]!, "POST", { user_id: b, transaction_id: transactionId });
  expect(write.status).toBe(201);
  expect(write.data).toMatchObject([{ user_id: a, transaction_id: transactionId }]);
  await sql`insert into public.transaction_cleared (user_id, transaction_id) values (${b}, ${transactionId})`;
  const aCleared = await rest("transaction_cleared?select=user_id,transaction_id", tokens[0]!);
  expect(aCleared.status).toBe(200);
  expect(aCleared.data).toEqual([{ user_id: a, transaction_id: transactionId }]);
  const bSeen = await rest(`member_seen?user_id=eq.${b}&select=user_id`, tokens[0]!);
  expect(bSeen.data).toEqual([]);
  const move = await rest(`member_seen?user_id=eq.${b}`, tokens[0]!, "PATCH", { baseline: "2035-01-01T00:00:00Z" });
  expect(move.status).toBe(200); expect(move.data).toEqual([]);
  const forge = await rest("member_seen", tokens[0]!, "POST", { user_id: b, seen_at: "2035-01-01T00:00:00Z", baseline: "2035-01-01T00:00:00Z" });
  expect(forge.status).toBeGreaterThanOrEqual(400); // forced to A; A already has its row
  const bCleared = await rest("transaction_cleared?select=user_id,transaction_id", tokens[1]!);
  expect(bCleared.data).toEqual([{ user_id: b, transaction_id: transactionId }]);
  const bRow = await sql<{ baseline: string }[]>`select baseline from public.member_seen where user_id = ${b}`;
  expect(new Date(bRow[0]!.baseline).getTime()).toBeLessThan(new Date("2035-01-01T00:00:00Z").getTime());
}, 30_000);

it("adversarial: PostgREST lets a member move their own baseline to the past or future", async () => {
  for (const baseline of ["2000-01-01T00:00:00Z", "2035-01-01T00:00:00Z"]) {
    const changed = await rest(`member_seen?user_id=eq.${ids[0]}`, tokens[0]!, "PATCH", { baseline });
    expect(changed.status).toBe(200);
    expect(new Date((changed.data as Array<{ baseline: string }>)[0]!.baseline).getTime()).toBe(new Date(baseline).getTime());
  }
});

it("§6.2: service_role may write a cleared row for a different user_id", async () => {
  const [extra] = await sql<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction, raw_payload_id)
    values (${accountId}, ${crypto.randomUUID()}, '2026-09-01', '2026-09-01', 'BOOK', 102, 'PLN', 'DBIT', ${payloadId}) returning id`;
  try {
    const response = await fetch(`${API_URL}/rest/v1/transaction_cleared`, { method: "POST", headers: {
      apikey: secret, Authorization: `Bearer ${secret}`, "Content-Type": "application/json", Prefer: "return=representation",
    }, body: JSON.stringify({ user_id: ids[1], transaction_id: extra!.id }) });
    expect(response.status).toBe(201);
    const rows = await response.json() as Array<{ user_id: string }>;
    expect(rows[0]?.user_id).toBe(ids[1]);
  } finally {
    await sql`delete from public.activity_log where entity_id = ${extra!.id}`;
    await sql`delete from public.transactions where id = ${extra!.id}`;
  }
});


it("§6.1: the sync writer's service_role PostgREST upsert preserves inserted_at on conflict", async () => {
  const [before] = await sql<{ inserted_at: string; entry_reference: string }[]>`select inserted_at, entry_reference from public.transactions where id = ${transactionId}`;
  const shape = toUpsertRow({ accountId, entryReference: before!.entry_reference, bookingDate: "2026-09-01", transactionDate: null, valueDate: null,
    transactionDateResolved: "2026-09-01", status: "BOOK", amountMinor: 202, currency: "PLN", direction: "DBIT",
    descriptionRaw: "Invented sync update", merchantDisplay: null, merchantKey: null, merchantSource: null, operationType: null, counterpartyNumber: null, rawPayloadId: payloadId });
  const response = await fetch(`${API_URL}/rest/v1/transactions?on_conflict=account_id,entry_reference`, { method: "POST", headers: {
    apikey: secret, Authorization: `Bearer ${secret}`, "Content-Type": "application/json",
    Prefer: "resolution=merge-duplicates,return=representation",
  }, body: JSON.stringify([shape]) });
  expect(response.ok).toBe(true);
  const [after] = await sql<{ inserted_at: string; amount_minor: string }[]>`select inserted_at, amount_minor from public.transactions where id = ${transactionId}`;
  expect(after!.inserted_at).toEqual(before!.inserted_at);
  expect(Number(after!.amount_minor)).toBe(202);
});
