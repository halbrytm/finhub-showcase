/** Only the local stack. No credential values are ever logged. */
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import type { Sql } from "postgres";
import { API_URL } from "../rls/support.ts";

export function localKeys() {
  const output = execFileSync("npx", ["supabase", "status", "-o", "env"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const read = (name: string) => { const value = new RegExp(`^${name}="?([^"\\n]+)"?$`, "m").exec(output)?.[1]; if (!value) throw Error(`Local key missing: ${name}`); return value; };
  return { publishable: read("PUBLISHABLE_KEY"), secret: read("SECRET_KEY") };
}
function totp(secret: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", bytes: number[] = []; let bits = 0, value = 0;
  for (const char of secret.replace(/=+$/, "").toUpperCase()) { value = (value << 5) | alphabet.indexOf(char); bits += 5; if (bits >= 8) { bits -= 8; bytes.push((value >>> bits) & 255); } }
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac("sha1", Buffer.from(bytes)).update(counter).digest(), offset = digest.at(-1)! & 15;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}
export async function login(sql: Sql, userId: string, keys: ReturnType<typeof localKeys>) {
  const admin = createClient(API_URL, keys.secret, { auth: { persistSession: false } });
  const password = `Invented-Split-${crypto.randomUUID()}`;
  const [user] = await sql`select email, exists(select 1 from household_members where user_id = ${userId}) as member from auth.users where id = ${userId}`;
  const created = await admin.auth.admin.createUser({ email: `split.http.${crypto.randomUUID()}@example.invalid`, password, email_confirm: true });
  if (created.error || !created.data.user) throw Error("Local invented-user creation failed");
  const newId = created.data.user.id;
  try {
  await sql.begin(async tx => {
    await tx`delete from public.household_members where user_id = ${userId}`;
    await tx`delete from auth.users where id = ${userId}`;
    if (user!.member) await tx`insert into public.household_members(user_id) values (${newId})`;
  });
  const client = createClient(API_URL, keys.publishable, { auth: { persistSession: false } });
  const signed = await client.auth.signInWithPassword({ email: created.data.user.email!, password });
  if (signed.error || !signed.data.session) throw Error("Local invented-user login failed");
  const aal1 = signed.data.session.access_token;
  const enrolled = await client.auth.mfa.enroll({ factorType: "totp", issuer: "Split verifier" });
  if (enrolled.error || !enrolled.data) throw Error("Local invented-user TOTP enrollment failed");
  const verified = await client.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
  if (verified.error || !verified.data) throw Error("Local invented-user TOTP failed");
  return { userId: newId, client, aal1, aal2: verified.data.access_token };
  } catch (error) {
    await sql`delete from public.household_members where user_id = ${newId}`;
    await sql`delete from auth.users where id = ${newId}`;
    throw error;
  }
}
