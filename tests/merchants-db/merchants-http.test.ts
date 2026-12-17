/**
 * Job 4 step 2.1 through real local Auth (password + TOTP) and PostgREST: §7 (a member at aal2
 * may call the five RPCs; the same member at aal1, an authenticated non-member and anon change
 * nothing), AC15 through the real API, and that FH007–FH010 reach a client.
 *
 * Invented fixtures only, committed (a separate HTTP session cannot see an open transaction);
 * every row this file creates — users, categories, pairs, settings, transactions, log entries —
 * is removed in afterAll.
 */
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { API_URL, connect } from "../rls/support.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const run = crypto.randomUUID().slice(0, 8);
const emails = [0, 1].map((i) => `merchants.verifier.${i}.${crypto.randomUUID()}@example.invalid`);
const password = `Invented-Pass-${crypto.randomUUID()}`;
const ids: string[] = []; // [member, outsider]
let memberAal2 = "", memberAal1 = "", outsiderAal2 = "";
let publishable = "";
let sql: Sql;
let logMark = "0";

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
async function rpc(token: string | null, fn: string, args: Record<string, unknown>) {
  const response = await fetch(`${API_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: publishable, ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    body: JSON.stringify(args), signal: AbortSignal.timeout(15_000),
  });
  const raw = await response.text();
  let data: unknown = null; try { data = JSON.parse(raw); } catch { /* not JSON */ }
  return { status: response.status, code: (data as { code?: string } | null)?.code ?? null };
}
const K = (label: string) => `WYMYSLONY HTTP ${run} ${label}`;

async function cat(label: string, active = true): Promise<string> {
  const [row] = await sql<{ id: string }[]>`insert into public.categories (name, active)
    values (${`Wymyslona ${run} ${label}`}, ${active}) returning id`;
  return row!.id;
}
async function pair(key: string, categoryId: string, title: string | null = null): Promise<string> {
  const [row] = await sql<{ id: string }[]>`insert into public.merchant_categories (merchant_key, title_key, category_id, origin)
    values (${key}, ${title}, ${categoryId}, 'import') returning id`;
  return row!.id;
}
async function snapshot() {
  const [row] = await sql<{ p: unknown; s: unknown }[]>`select
    (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]') from public.merchant_categories p) as p,
    (select coalesce(jsonb_agg(to_jsonb(s) order by s.merchant_key), '[]') from public.merchant_settings s) as s`;
  return row!;
}

beforeAll(async () => {
  sql = await connect();
  const [m] = await sql<{ id: string }[]>`select coalesce(max(id), 0)::text as id from public.activity_log`;
  logMark = m!.id;
  const k = keys(); publishable = k.publishable;
  for (const [index, email] of emails.entries()) {
    const response = await fetch(`${API_URL}/auth/v1/admin/users`, { method: "POST", headers: {
      apikey: k.secret, Authorization: `Bearer ${k.secret}`, "Content-Type": "application/json",
    }, body: JSON.stringify({ email, password, email_confirm: true }) });
    if (!response.ok) throw new Error(`Local admin user creation failed: ${response.status}`);
    const user = await response.json() as { id: string };
    ids.push(user.id);
    if (index === 0) await sql`insert into public.household_members (user_id) values (${user.id})`;
    const client = createClient(API_URL, publishable, { auth: { persistSession: false } });
    const login = await client.auth.signInWithPassword({ email, password });
    if (login.error || !login.data.session) throw login.error ?? new Error("No local test session");
    if (index === 0) memberAal1 = login.data.session.access_token;
    const enrolled = await client.auth.mfa.enroll({ factorType: "totp", issuer: "FinHub test" });
    if (enrolled.error || !enrolled.data) throw enrolled.error ?? new Error("No TOTP factor");
    const verified = await client.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
    if (verified.error || !verified.data) throw verified.error ?? new Error("No aal2 session");
    if (index === 0) memberAal2 = verified.data.access_token; else outsiderAal2 = verified.data.access_token;
  }
}, 90_000);

afterAll(async () => {
  if (!sql) return;
  await sql`delete from public.merchant_categories where merchant_key like ${`WYMYSLONY HTTP ${run}%`}`;
  await sql`delete from public.merchant_settings where merchant_key like ${`WYMYSLONY HTTP ${run}%`}`;
  await sql`delete from public.categories where name like ${`Wymyslona ${run}%`}`;
  for (const id of ids) {
    await sql`delete from public.household_members where user_id = ${id}`;
    await sql`delete from auth.users where id = ${id}`;
  }
  await sql`delete from public.activity_log where id > ${logMark}::bigint`;
  await sql.end({ timeout: 5 });
});

describe("§7 over PostgREST", () => {
  it("anon, an aal1 member and an aal2 non-member change nothing through any of the five RPCs", async () => {
    const a = await cat("a"); const b = await cat("b");
    const key = K("obcy");
    const p = await pair(key, a);
    await sql`insert into public.merchant_settings (merchant_key, is_mixed, mixed_source, always_ask) values (${key}, true, 'import', true)`;
    const before = await snapshot();
    for (const [who, token] of [["anon", null], ["member aal1", memberAal1], ["outsider aal2", outsiderAal2]] as const) {
      const results = [
        await rpc(token, "set_pair_category", { p_pair_id: p, p_category_id: b }),
        await rpc(token, "delete_pair", { p_pair_id: p }),
        await rpc(token, "set_always_ask", { p_merchant_key: K("nowy"), p_on: true }),
        await rpc(token, "set_always_ask", { p_merchant_key: key, p_on: false }),
        await rpc(token, "set_mixed", { p_merchant_key: K("nowy2"), p_on: true }),
        await rpc(token, "set_mixed", { p_merchant_key: key, p_on: false }),
        await rpc(token, "forget_merchant_settings", { p_merchant_key: key }),
      ];
      if (who === "anon") for (const r of results) expect(r.status, who).toBeGreaterThanOrEqual(400);
      expect(await snapshot(), who).toEqual(before);
    }
  });

  it("a member at aal2 can make each call, and FH007–FH010 reach the client", async () => {
    const a = await cat("c"); const b = await cat("d"); const off = await cat("e", false);
    const key = K("czlonek");
    const p = await pair(key, a);
    const p2 = await pair(K("czlonek2"), a);
    const ok = [
      await rpc(memberAal2, "set_pair_category", { p_pair_id: p, p_category_id: b }),
      await rpc(memberAal2, "set_always_ask", { p_merchant_key: key, p_on: true }),
      await rpc(memberAal2, "set_always_ask", { p_merchant_key: key, p_on: false }),
      await rpc(memberAal2, "set_mixed", { p_merchant_key: key, p_on: true, p_seed_title_key: "WYMYSLONY HTTP TYTUL #", p_seed_category_id: b }),
      await rpc(memberAal2, "set_mixed", { p_merchant_key: key, p_on: false }),
      await rpc(memberAal2, "set_mixed", { p_merchant_key: K("bezziarna"), p_on: true }),
      await rpc(memberAal2, "forget_merchant_settings", { p_merchant_key: K("bezziarna") }),
      await rpc(memberAal2, "delete_pair", { p_pair_id: p2 }),
    ];
    for (const r of ok) expect(r.status, JSON.stringify(r)).toBeLessThan(300);
    const [stored] = await sql<{ category_id: string; origin: string; updated_by: string }[]>`
      select category_id, origin, updated_by from public.merchant_categories where id = ${p}`;
    expect(stored).toEqual({ category_id: b, origin: "user", updated_by: ids[0] });
    const [s] = await sql<{ is_mixed: boolean; mixed_source: string }[]>`select is_mixed, mixed_source
      from public.merchant_settings where merchant_key = ${key}`;
    expect(s).toEqual({ is_mixed: false, mixed_source: "user" });
    expect(await sql`select 1 from public.merchant_categories where id = ${p2}`).toHaveLength(0);

    const codes = [
      await rpc(memberAal2, "set_pair_category", { p_pair_id: crypto.randomUUID(), p_category_id: b }),
      await rpc(memberAal2, "set_pair_category", { p_pair_id: p, p_category_id: off }),
      await rpc(memberAal2, "set_mixed", { p_merchant_key: key, p_on: true, p_seed_title_key: "WYMYSLONY X #" }),
      await rpc(memberAal2, "set_always_ask", { p_merchant_key: "  ", p_on: true }),
    ].map((r) => r.code);
    expect(codes).toEqual(["FH007", "FH008", "FH009", "FH010"]);

    // AC15 over the real API: every log entry from this file's member calls is the member's, manual.
    const logs = await sql<{ actor: string | null; source: string; entity: string }[]>`
      select actor, source, entity from public.activity_log
      where id > ${logMark}::bigint and actor is not distinct from ${ids[0]!}::uuid`;
    expect(logs.length).toBeGreaterThan(0);
    for (const l of logs) expect(l.source).toBe("manual");
    // Fixture rows inserted as postgres log with no actor; every non-insert entry since is the member's.
    const others = await sql<{ n: number }[]>`select count(*)::int as n from public.activity_log
      where id > ${logMark}::bigint and entity in ('merchant_category', 'merchant_setting')
        and action <> 'insert' and actor is distinct from ${ids[0]!}::uuid`;
    expect(others[0]!.n).toBe(0);
  });

  it("round 2: malformed keys and seeds are refused over HTTP; forgetting a 'no' removes its row", async () => {
    const active = await cat("round2-active");
    const inactive = await cat("round2-inactive", false);
    const key = K("round2-no");
    const before = await snapshot();
    for (const whitespace of ["\t", "\n", "\u00a0"]) {
      for (const [fn, args] of [
        ["set_always_ask", { p_merchant_key: whitespace, p_on: true }],
        ["set_mixed", { p_merchant_key: whitespace, p_on: true }],
        ["forget_merchant_settings", { p_merchant_key: whitespace }],
      ] as const) {
        expect((await rpc(memberAal2, fn, args)).code, `${fn}: ${JSON.stringify(whitespace)}`).toBe("FH010");
      }
      expect((await rpc(memberAal2, "set_mixed", {
        p_merchant_key: key, p_on: true, p_seed_title_key: whitespace, p_seed_category_id: active,
      })).code, `seed: ${JSON.stringify(whitespace)}`).toBe("FH009");
    }
    for (const category of [inactive, crypto.randomUUID()]) {
      expect((await rpc(memberAal2, "set_mixed", {
        p_merchant_key: key, p_on: true, p_seed_title_key: "WYMYSLONY HTTP TYTUL #", p_seed_category_id: category,
      })).code, category === inactive ? "inactive" : "missing").toBe("FH008");
    }
    expect(await snapshot()).toEqual(before);

    expect((await rpc(memberAal2, "set_mixed", { p_merchant_key: key, p_on: false })).status).toBeLessThan(300);
    expect((await rpc(memberAal2, "set_always_ask", { p_merchant_key: key, p_on: true })).status).toBeLessThan(300);
    expect((await rpc(memberAal2, "forget_merchant_settings", { p_merchant_key: key })).status).toBeLessThan(300);
    expect(await sql`select 1 from public.merchant_settings where merchant_key = ${key}`).toHaveLength(0);
  });
});
