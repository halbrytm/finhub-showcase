/** Job 3 step 1.2 verification through real local Auth/TOTP and PostgREST. Invented fixtures only. */
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql } from "postgres";
import { API_URL, connect } from "../rls/support.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const emails = [0, 1, 2].map(() => `banner.verifier.${crypto.randomUUID()}@example.invalid`);
const password = `Invented-Pass-${crypto.randomUUID()}`;
const ids: string[] = [];
const tokens: string[] = [];
const key = `consent:${crypto.randomUUID()}`;
const secondKey = `consent:${crypto.randomUUID()}`;
let sql: Sql;
let publishable = "", secret = "", aal1 = "";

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
async function rest(path: string, token: string | null, method = "GET", body?: unknown, prefer = "return=representation") {
  const response = await fetch(`${API_URL}/rest/v1/${path}`, {
    method, headers: { apikey: publishable, ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json", Prefer: prefer },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
  });
  const raw = await response.text();
  let data: unknown = null; try { data = JSON.parse(raw); } catch { /* an error may not be JSON */ }
  return { status: response.status, data };
}
async function rows(token: string | null, bannerKey = key) {
  return rest(`banner_dismissals?banner_key=eq.${encodeURIComponent(bannerKey)}&select=user_id,banner_key,level,dismissed_at`, token);
}
async function rpc(token: string | null, bannerKey: string, level: unknown) {
  return rest("rpc/dismiss_banner", token, "POST", { p_banner_key: bannerKey, p_level: level });
}

beforeAll(async () => {
  sql = await connect();
  ({ publishable, secret } = keys());
  for (const [index, email] of emails.entries()) {
    const response = await fetch(`${API_URL}/auth/v1/admin/users`, { method: "POST", headers: {
      apikey: secret, Authorization: `Bearer ${secret}`, "Content-Type": "application/json",
    }, body: JSON.stringify({ email, password, email_confirm: true }) });
    if (!response.ok) throw new Error(`Local admin user creation failed: ${response.status}`);
    const user = await response.json() as { id: string };
    ids.push(user.id);
    if (index < 2) await sql`insert into public.household_members (user_id) values (${user.id})`;
  }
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
  for (const id of ids) {
    await sql`delete from public.banner_dismissals where user_id = ${id}`;
    await sql`delete from public.household_members where user_id = ${id}`;
    await sql`delete from auth.users where id = ${id}`;
  }
  await sql.end({ timeout: 5 });
});

it("AC7: A's dismissal is invisible to B; B's RPC and own dismissal cannot alter A's row", async () => {
  expect((await rpc(tokens[0]!, key, "14d")).status).toBe(204);
  const aBefore = await sql<{ level: string; dismissed_at: string }[]>`select level, dismissed_at from public.banner_dismissals where user_id = ${ids[0]!} and banner_key = ${key}`;
  expect(aBefore).toHaveLength(1);
  const bBefore = await rows(tokens[1]!);
  expect(bBefore.status).toBe(200); expect(bBefore.data).toEqual([]);
  expect((await rpc(tokens[1]!, key, "expired")).status).toBe(204);
  const stored = await sql<{ user_id: string; level: string; dismissed_at: string }[]>`select user_id, level, dismissed_at from public.banner_dismissals where banner_key = ${key} order by user_id`;
  expect(stored.map(r => [r.user_id, r.level]).sort()).toEqual([[ids[0]!, "14d"], [ids[1]!, "expired"]].sort());
  expect(stored.find(r => r.user_id === ids[0]!)?.dismissed_at).toEqual(aBefore[0]!.dismissed_at);
  expect((await rows(tokens[0]!)).data).toMatchObject([{ user_id: ids[0]!, level: "14d" }]);
  expect((await rows(tokens[1]!)).data).toMatchObject([{ user_id: ids[1]!, level: "expired" }]);
});

it("AC7/§6: B cannot PATCH A's row or update its user_id; A remains unchanged", async () => {
  const [bBefore] = await sql<{ level: string }[]>`select level from public.banner_dismissals where user_id = ${ids[1]!} and banner_key = ${key}`;
  const patched = await rest(`banner_dismissals?user_id=eq.${ids[0]!}&banner_key=eq.${encodeURIComponent(key)}`, tokens[1]!, "PATCH", { level: "3d" });
  expect(patched.status).toBe(200); expect(patched.data).toEqual([]);
  const forge = await rest(`banner_dismissals?user_id=eq.${ids[1]!}&banner_key=eq.${encodeURIComponent(key)}`, tokens[1]!, "PATCH", { user_id: ids[0]!, level: "3d" });
  expect(forge.status === 200 || forge.status >= 400).toBe(true); // forced to B or refused
  const stored = await sql<{ user_id: string; level: string }[]>`select user_id, level from public.banner_dismissals where banner_key = ${key}`;
  expect(stored.map(r => [r.user_id, r.level]).sort()).toEqual([[ids[0]!, "14d"], [ids[1]!, forge.status === 200 ? "3d" : bBefore!.level]].sort());
});

it("§6: explicit other or nonexistent user_id on INSERT and upsert never creates that identity", async () => {
  const omittedKey = `consent:${crypto.randomUUID()}`;
  const omitted = await rest("banner_dismissals", tokens[0]!, "POST", { banner_key: omittedKey, level: "14d" });
  expect(omitted.status).toBe(201);
  expect(omitted.data).toMatchObject([{ user_id: ids[0]!, banner_key: omittedKey }]);
  for (const claimed of [ids[1]!, crypto.randomUUID()]) {
    const unique = `consent:${crypto.randomUUID()}`;
    const inserted = await rest("banner_dismissals", tokens[0]!, "POST", { user_id: claimed, banner_key: unique, level: "14d" });
    expect(inserted.status === 201 || inserted.status >= 400).toBe(true);
    const stored = await sql<{ user_id: string }[]>`select user_id from public.banner_dismissals where banner_key = ${unique}`;
    expect(stored.map(r => r.user_id)).toEqual(inserted.status === 201 ? [ids[0]!] : []);
  }
  const [bBefore] = await sql<{ level: string }[]>`select level from public.banner_dismissals where user_id = ${ids[1]!} and banner_key = ${key}`;
  const upsert = await rest("banner_dismissals?on_conflict=user_id,banner_key", tokens[0]!, "POST",
    { user_id: ids[1]!, banner_key: key, level: "expired" }, "resolution=merge-duplicates,return=representation");
  expect([200, 201].includes(upsert.status) || upsert.status >= 400).toBe(true);
  if (upsert.status < 400) expect(upsert.data).toMatchObject([{ user_id: ids[0]!, level: "expired" }]);
  const b = await sql<{ level: string }[]>`select level from public.banner_dismissals where user_id = ${ids[1]!} and banner_key = ${key}`;
  expect(b[0]?.level).toBe(bBefore!.level);
  // Restore A's level for the later checks; this is still an authenticated RPC.
  expect((await rpc(tokens[0]!, key, "14d")).status).toBe(204);
});

it("AC7: B cannot DELETE A's dismissal; member DELETE availability is not asserted by the spec", async () => {
  const denied = await rest(`banner_dismissals?user_id=eq.${ids[0]!}&banner_key=eq.${encodeURIComponent(key)}`, tokens[1]!, "DELETE");
  expect(denied.status >= 400 || (denied.status === 200 && JSON.stringify(denied.data) === "[]")).toBe(true);
  const a = await sql<{ level: string }[]>`select level from public.banner_dismissals where user_id = ${ids[0]!} and banner_key = ${key}`;
  expect(a).toHaveLength(1);
});

it("§6/AC6: RPC re-dismissal keeps one caller row and stores the new, worse level", async () => {
  expect((await rpc(tokens[0]!, secondKey, "14d")).status).toBe(204);
  const [before] = await sql<{ dismissed_at: string }[]>`select dismissed_at from public.banner_dismissals where user_id = ${ids[0]!} and banner_key = ${secondKey}`;
  expect(before).toBeDefined();
  expect((await rpc(tokens[0]!, secondKey, "3d")).status).toBe(204);
  const stored = await sql<{ level: string; dismissed_at: string }[]>`select level, dismissed_at from public.banner_dismissals where user_id = ${ids[0]!} and banner_key = ${secondKey}`;
  expect(stored).toHaveLength(1); expect(stored[0]?.level).toBe("3d");
  expect(new Date(stored[0]!.dismissed_at).getTime()).toBeGreaterThanOrEqual(new Date(before!.dismissed_at).getTime());
});

it("§6: table and RPC reject invalid levels, including null", async () => {
  for (const level of [null, "14D", "1d", "", "other"]) {
    const unique = `consent:${crypto.randomUUID()}`;
    expect((await rest("banner_dismissals", tokens[0]!, "POST", { banner_key: unique, level })).status).toBeGreaterThanOrEqual(400);
    expect((await rpc(tokens[0]!, unique, level)).status).toBeGreaterThanOrEqual(400);
    const rows = await sql`select 1 from public.banner_dismissals where banner_key = ${unique}`;
    expect(rows).toHaveLength(0);
  }
});

it("§6 consent key: malformed, uppercase, missing prefix and whitespace keys are refused", async () => {
  const id = crypto.randomUUID();
  for (const malformed of [`consent:${id.toUpperCase()}`, id, "", `other:${id}`, `consent:${id} `]) {
    expect((await rpc(tokens[0]!, malformed, "14d")).status).toBeGreaterThanOrEqual(400);
    expect((await rest("banner_dismissals", tokens[0]!, "POST", { banner_key: malformed, level: "14d" })).status).toBeGreaterThanOrEqual(400);
  }
});

it("§6 access: nonmember, aal1 member and anon read nothing and write nothing via table and RPC", async () => {
  const cases = [["nonmember", tokens[2]!], ["aal1", aal1], ["anon", null]] as const;
  for (const [name, token] of cases) {
    const read = await rows(token);
    expect(read.status, `${name} read`).toBe(name === "anon" ? 401 : 200);
    if (name !== "anon") expect(read.data, `${name} rows`).toEqual([]);
    const unique = `consent:${crypto.randomUUID()}`;
    expect((await rest("banner_dismissals", token, "POST", { user_id: ids[0]!, banner_key: unique, level: "14d" })).status, `${name} table insert`).toBeGreaterThanOrEqual(400);
    expect((await rpc(token, unique, "14d")).status, `${name} RPC`).toBeGreaterThanOrEqual(400);
    const changed = await rest(`banner_dismissals?user_id=eq.${ids[0]!}&banner_key=eq.${encodeURIComponent(key)}`, token, "PATCH", { level: "expired" });
    expect(name === "anon" ? changed.status >= 400 : changed.data === null || JSON.stringify(changed.data) === "[]", `${name} update`).toBe(true);
    expect(await sql`select 1 from public.banner_dismissals where banner_key = ${unique}`).toHaveLength(0);
  }
  const a = await sql<{ level: string }[]>`select level from public.banner_dismissals where user_id = ${ids[0]!} and banner_key = ${key}`;
  expect(a[0]?.level).toBe("14d");
});

it("§6 access: removal from household_members immediately removes read and write access", async () => {
  const [before] = await sql<{ level: string }[]>`select level from public.banner_dismissals where user_id = ${ids[1]!} and banner_key = ${key}`;
  await sql`delete from public.household_members where user_id = ${ids[1]!}`;
  expect((await rows(tokens[1]!)).data).toEqual([]);
  expect((await rpc(tokens[1]!, `consent:${crypto.randomUUID()}`, "14d")).status).toBeGreaterThanOrEqual(400);
  const changed = await rest(`banner_dismissals?user_id=eq.${ids[1]!}&banner_key=eq.${encodeURIComponent(key)}`, tokens[1]!, "PATCH", { level: "expired" });
  expect(changed.data).toEqual([]);
  const b = await sql<{ level: string }[]>`select level from public.banner_dismissals where user_id = ${ids[1]!} and banner_key = ${key}`;
  expect(b[0]?.level).toBe(before!.level);
});

it("§6 view preference: a dismissal creates no activity_log row", async () => {
  const unique = `consent:${crypto.randomUUID()}`;
  const [before] = await sql<{ n: number }[]>`select count(*)::int as n from public.activity_log
    where actor = ${ids[0]!} or entity_id = ${unique}`;
  expect((await rpc(tokens[0]!, unique, "expired")).status).toBe(204);
  const [after] = await sql<{ n: number }[]>`select count(*)::int as n from public.activity_log
    where actor = ${ids[0]!} or entity_id = ${unique}`;
  expect(after?.n).toBe(before?.n);
});
