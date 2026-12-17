/** AC26 through the real local PostgREST endpoint with an invented aal2 member. */
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { expect, it } from "vitest";
import postgres from "postgres";

const DB = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const API = "http://127.0.0.1:54321";
const root = fileURLToPath(new URL("../../", import.meta.url));

function keys() {
  const output = execFileSync("npx", ["supabase", "status", "-o", "env"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const read = (key: string) => {
    const value = new RegExp(`^${key}="?([^"\\n]+)"?$`, "m").exec(output)?.[1];
    if (!value) throw new Error(`Local ${key} unavailable`);
    return value;
  };
  return { publishable: read("PUBLISHABLE_KEY"), secret: read("SECRET_KEY") };
}

function totp(secret: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes: number[] = []; let value = 0, bits = 0;
  for (const char of secret.replace(/=+$/, "").toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(char); bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((value >>> bits) & 255); }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  const offset = digest.at(-1)! & 15;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

it("soft close AC1: an aal2 member's direct PostgREST PATCH and RPC can change a closed month", async () => {
  const sql = postgres(DB, { prepare: false });
  const { publishable, secret } = keys();
  const admin = createClient(API, secret, { auth: { persistSession: false } });
  const email = `excluded.verifier.${crypto.randomUUID()}@example.invalid`;
  const password = `Invented-${crypto.randomUUID()}!`;
  let userId = "", connectionId = "", accountId = "", payloadId = "", transactionId = "";
  try {
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user) throw created.error ?? new Error("Local user creation failed");
    userId = created.data.user.id;
    await sql`insert into public.household_members (user_id) values (${userId})`;
    const [connection] = await sql<{ id: string }[]>`insert into public.bank_connections
      (institution_name, eb_session_id, consent_valid_until, status)
      values ('Invented exclusion bank', ${crypto.randomUUID()}, '2035-01-01', 'active') returning id`;
    connectionId = connection!.id;
    const [account] = await sql<{ id: string }[]>`insert into public.accounts
      (connection_id, eb_account_uid, name, currency) values (${connectionId}, ${crypto.randomUUID()}, 'Invented account', 'PLN') returning id`;
    accountId = account!.id;
    const [payload] = await sql<{ id: string }[]>`insert into public.raw_payloads
      (connection_id, endpoint, page_index, payload, http_status)
      values (${connectionId}, '/invented', 0, '{}'::jsonb, 200) returning id`;
    payloadId = payload!.id;
    const [transaction] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction, raw_payload_id)
      values (${accountId}, ${crypto.randomUUID()}, '2026-04-12', '2026-04-12', 'BOOK', 321, 'PLN', 'DBIT', ${payloadId}) returning id`;
    transactionId = transaction!.id;
    await sql`insert into public.closed_months (month, closed_by) values ('2026-04-01', ${userId})`;

    const client = createClient(API, publishable, { auth: { persistSession: false } });
    const login = await client.auth.signInWithPassword({ email, password });
    if (login.error) throw login.error;
    const enrolled = await client.auth.mfa.enroll({ factorType: "totp", issuer: "FinHub verifier" });
    if (enrolled.error || !enrolled.data) throw enrolled.error ?? new Error("Local MFA enrolment failed");
    const verified = await client.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
    if (verified.error) throw verified.error;
    const direct = await client.from("transactions").update({ excluded_from_totals: true }).eq("id", transactionId).select("id");
    expect(direct.error).toBeNull();
    expect(direct.data).toHaveLength(1);
    const rpc = await client.rpc("set_excluded", { transaction_id: transactionId, excluded: false });
    expect(rpc.error).toBeNull();
    expect(rpc.data).toBe(false);
    expect((await sql<{ excluded_from_totals: boolean }[]>`select excluded_from_totals from public.transactions where id = ${transactionId}`)[0]?.excluded_from_totals).toBe(false);
    const log = await sql<{ old_value: boolean; new_value: boolean; actor: string }[]>`
      select old_value, new_value, actor from public.activity_log where entity_id = ${transactionId}
        and field = 'excluded_from_totals' order by id`;
    expect(log).toEqual([
      { old_value: false, new_value: true, actor: userId },
      { old_value: true, new_value: false, actor: userId },
    ]);
  } finally {
    await sql`delete from public.closed_months where month = '2026-04-01' and closed_by = ${userId}`.catch(() => {});
    if (transactionId) {
      await sql`delete from public.activity_log where entity_id = ${transactionId}`;
      await sql`delete from public.transactions where id = ${transactionId}`;
    }
    if (payloadId) await sql`delete from public.raw_payloads where id = ${payloadId}`;
    if (accountId) await sql`delete from public.accounts where id = ${accountId}`;
    if (connectionId) await sql`delete from public.bank_connections where id = ${connectionId}`;
    if (userId) {
      await sql`delete from public.household_members where user_id = ${userId}`;
      await admin.auth.admin.deleteUser(userId);
    }
    await sql.end();
  }
}, 90_000);
