/**
 * Job 4 step 1.1 through real local Auth (password + TOTP) and PostgREST, plus a two-connection
 * race. Invented fixtures only; every committed row is removed in afterAll.
 *
 * AC2 "by any route", AC8 "whatever the route" (PostgREST PATCH), §7 (aal1, non-member, anon over
 * HTTP), and that the FH00x codes reach a client so the screen "shall say which".
 */
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { API_URL, DB_URL, connect } from "../rls/support.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const run = crypto.randomUUID().slice(0, 8);
const emails = [0, 1].map((i) => `categories.verifier.${i}.${crypto.randomUUID()}@example.invalid`);
const password = `Invented-Pass-${crypto.randomUUID()}`;
const ids: string[] = []; // [member, outsider]
let memberAal2 = "", memberAal1 = "", outsiderAal2 = "";
let publishable = "";
let serviceKey = ""; // the local stack's secret key; never printed
let sql: Sql;
const categoryIds = new Set<string>();
const pairIds = new Set<string>();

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
    method,
    headers: { apikey: publishable, ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json", Prefer: prefer },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
  });
  const raw = await response.text();
  let data: unknown = null; try { data = JSON.parse(raw); } catch { /* not JSON */ }
  return { status: response.status, data: data as Record<string, unknown> | unknown[] | null };
}
const rpc = (token: string | null, fn: string, args: Record<string, unknown>) => rest(`rpc/${fn}`, token, "POST", args);
const codeOf = (r: { data: unknown }) => (r.data as { code?: string } | null)?.code ?? null;

async function cat(name: string, opts: { active?: boolean; own?: boolean } = {}): Promise<string> {
  const [row] = await sql<{ id: string }[]>`insert into public.categories (name, active, is_own_transfer)
    values (${name}, ${opts.active ?? true}, ${opts.own ?? false}) returning id`;
  categoryIds.add(row!.id);
  return row!.id;
}
async function pair(categoryId: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`insert into public.merchant_categories (merchant_key, category_id, origin)
    values (${`WYMYSLONY HTTP ${run} ${crypto.randomUUID().slice(0, 6)}`}, ${categoryId}, 'import') returning id`;
  pairIds.add(row!.id);
  return row!.id;
}
async function snapshot() {
  const [row] = await sql<{ c: unknown; p: unknown }[]>`select
    (select coalesce(jsonb_agg(to_jsonb(c) order by c.id), '[]') from public.categories c) as c,
    (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]') from public.merchant_categories p) as p`;
  return row!;
}

beforeAll(async () => {
  sql = await connect();
  const k = keys(); publishable = k.publishable; serviceKey = k.secret;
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
  // Categories created through the API are found by this run's tag.
  for (const r of await sql<{ id: string }[]>`select id from public.categories where name like ${`%${run}%`}`) categoryIds.add(r.id);
  for (const r of await sql<{ id: string }[]>`select id from public.merchant_categories where merchant_key like ${`%${run}%`}`) pairIds.add(r.id);
  const pids = [...pairIds], cids = [...categoryIds];
  if (pids.length) {
    await sql`delete from public.merchant_categories where id in ${sql(pids)}`;
    await sql`delete from public.activity_log where entity = 'merchant_category' and entity_id in ${sql(pids)}`;
  }
  if (cids.length) {
    // An own-transfer row must be deleted, not deactivated; delete does not go through the check.
    await sql`delete from public.categories where id in ${sql(cids)}`;
    await sql`delete from public.activity_log where entity = 'category' and entity_id in ${sql(cids)}`;
  }
  for (const id of ids) {
    await sql`delete from public.household_members where user_id = ${id}`;
    await sql`delete from auth.users where id = ${id}`;
  }
  await sql.end({ timeout: 5 });
});

describe("AC2 over PostgREST", () => {
  it("the RPC's refusals reach the client as distinct codes FH001–FH004", async () => {
    await cat(`Aktywna ${run}`);
    await cat(`Nieaktywna ${run}`, { active: false });
    const empty = await rpc(memberAal2, "add_category", { p_name: "   ", p_color_group: "dom" });
    const long = await rpc(memberAal2, "add_category", { p_name: "Ż".repeat(41), p_color_group: "dom" });
    const dupActive = await rpc(memberAal2, "add_category", { p_name: `  aktywna ${run.toUpperCase()} `, p_color_group: "dom" });
    const dupInactive = await rpc(memberAal2, "add_category", { p_name: `NIEAKTYWNA ${run}`, p_color_group: "dom" });
    expect([codeOf(empty), codeOf(long), codeOf(dupActive), codeOf(dupInactive)]).toEqual(["FH001", "FH002", "FH003", "FH004"]);
    for (const r of [empty, long, dupActive, dupInactive]) expect(r.status).toBeGreaterThanOrEqual(400);
    const ok = await rpc(memberAal2, "add_category", { p_name: `  Dodana ${run}  `, p_color_group: "dom" });
    expect(ok.status, JSON.stringify(ok.data)).toBe(200);
    const [stored] = await sql<{ name: string }[]>`select name from public.categories where id = ${ok.data as unknown as string}`;
    expect(stored!.name).toBe(`Dodana ${run}`);
  });

  it("a direct POST or PATCH of a folded duplicate (active or inactive twin) is refused", async () => {
    await cat(`Paliwo ${run}`);
    await cat(`Kino ${run}`, { active: false });
    const victim = await cat(`Ofiara ${run}`);
    const before = await snapshot();
    for (const name of [` PALIWO ${run} `, `kino ${run}`]) {
      const post = await rest("categories", memberAal2, "POST", { name, active: false });
      expect(post.status, `POST ${name}: ${JSON.stringify(post.data)}`).toBeGreaterThanOrEqual(400);
      const patch = await rest(`categories?id=eq.${victim}`, memberAal2, "PATCH", { name });
      expect(patch.status, `PATCH ${name}: ${JSON.stringify(patch.data)}`).toBeGreaterThanOrEqual(400);
    }
    expect(await snapshot()).toEqual(before);
  });
});

describe("AC8 over PostgREST", () => {
  it("PATCH active=false on an own-transfer category is refused", async () => {
    const own = await cat(`Przelew własny ${run}`, { own: true });
    const r = await rest(`categories?id=eq.${own}`, memberAal2, "PATCH", { active: false });
    expect(r.status, JSON.stringify(r.data)).toBeGreaterThanOrEqual(400);
    const [row] = await sql<{ active: boolean }[]>`select active from public.categories where id = ${own}`;
    expect(row!.active).toBe(true);
  });

  it("PATCH {active:false, is_own_transfer:false} on an own-transfer category is refused", async () => {
    const own = await cat(`Lokaty ${run}`, { own: true });
    const r = await rest(`categories?id=eq.${own}`, memberAal2, "PATCH", { active: false, is_own_transfer: false });
    const [row] = await sql<{ active: boolean; is_own_transfer: boolean }[]>`select active, is_own_transfer from public.categories where id = ${own}`;
    expect(r.status, `HTTP ${r.status}; row now ${JSON.stringify(row)}`).toBeGreaterThanOrEqual(400);
    expect(row).toEqual({ active: true, is_own_transfer: true });
  });

  it("the RPC refuses it too, and its pairs stay", async () => {
    const own = await cat(`Oszczędzanie ${run}`, { own: true });
    const x = await cat(`Cel ${run}`);
    await pair(own);
    const before = await snapshot();
    // #180 S1 re-expression: with the count the sheet showed (1), so what refuses is the own-transfer rule.
    const forget = await rpc(memberAal2, "deactivate_category", { p_id: own, p_move_to_id: null, p_forget: true, p_expected_pair_count: 1 });
    const move = await rpc(memberAal2, "deactivate_category", { p_id: own, p_move_to_id: x, p_forget: false });
    expect(forget.status).toBeGreaterThanOrEqual(400);
    expect(codeOf(forget)).toBe("23514");
    expect(move.status).toBeGreaterThanOrEqual(400);
    expect(await snapshot()).toEqual(before);
  });
});

describe("AC8 round 2 over PostgREST — no request shape unflags, deactivates or deletes an own-transfer category", () => {
  async function row(id: string) {
    const [r] = await sql<{ active: boolean; is_own_transfer: boolean }[]>`select active, is_own_transfer from public.categories where id = ${id}`;
    return r;
  }

  it("PATCH {is_own_transfer:false} alone is refused and the row is unchanged", async () => {
    const own = await cat(`R2 flaga ${run}`, { own: true });
    const r = await rest(`categories?id=eq.${own}`, memberAal2, "PATCH", { is_own_transfer: false });
    const now = await row(own);
    expect(r.status, `HTTP ${r.status}; row now ${JSON.stringify(now)}`).toBeGreaterThanOrEqual(400);
    expect(now).toEqual({ active: true, is_own_transfer: true });
  });

  it("PATCH {is_own_transfer:false, active:false} (other key order) is refused", async () => {
    const own = await cat(`R2 obie ${run}`, { own: true });
    const r = await rest(`categories?id=eq.${own}`, memberAal2, "PATCH", { is_own_transfer: false, active: false });
    const now = await row(own);
    expect(r.status, `HTTP ${r.status}; row now ${JSON.stringify(now)}`).toBeGreaterThanOrEqual(400);
    expect(now).toEqual({ active: true, is_own_transfer: true });
  });

  it("an upsert POST (resolution=merge-duplicates) carrying active:false, is_own_transfer:false is refused", async () => {
    const name = `R2 upsert ${run}`;
    const own = await cat(name, { own: true });
    const r = await rest("categories?on_conflict=id", memberAal2, "POST",
      [{ id: own, name, active: false, is_own_transfer: false, color_group: "neutral" }],
      "return=representation,resolution=merge-duplicates");
    const now = await row(own);
    expect(r.status, `HTTP ${r.status}; row now ${JSON.stringify(now)}`).toBeGreaterThanOrEqual(400);
    expect(now).toEqual({ active: true, is_own_transfer: true });
  });

  it("a bulk PATCH matching an own-transfer and an ordinary category changes neither", async () => {
    const own = await cat(`R2 bulk own ${run}`, { own: true });
    const plain = await cat(`R2 bulk plain ${run}`);
    const r = await rest(`categories?id=in.(${own},${plain})`, memberAal2, "PATCH", { active: false });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(await row(own)).toEqual({ active: true, is_own_transfer: true });
    expect(await row(plain)).toEqual({ active: true, is_own_transfer: false });
  });

  it("PATCH {is_own_transfer:true} on an ordinary category is refused (the flag never changes after insert)", async () => {
    const plain = await cat(`R2 nie własna ${run}`);
    const r = await rest(`categories?id=eq.${plain}`, memberAal2, "PATCH", { is_own_transfer: true });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(await row(plain)).toEqual({ active: true, is_own_transfer: false });
  });

  for (const [label, own] of [["an own-transfer", true], ["an ordinary", false]] as const) {
    it(`DELETE of ${label} category by a member at aal2 is refused and the row survives (D13)`, async () => {
      const id = await cat(`R2 usuń ${label} ${run}`, { own });
      const r = await rest(`categories?id=eq.${id}`, memberAal2, "DELETE");
      expect(r.status, `HTTP ${r.status} ${JSON.stringify(r.data)}`).toBeGreaterThanOrEqual(400);
      expect(await row(id)).toEqual({ active: true, is_own_transfer: own });
    });
  }

  it("renaming an own-transfer category through the RPC still works (§4.1: it offers Zmień nazwę)", async () => {
    const own = await cat(`R2 nazwa ${run}`, { own: true });
    const r = await rpc(memberAal2, "rename_category", { p_id: own, p_name: `R2 nowa nazwa ${run}` });
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    const [now] = await sql<{ name: string; active: boolean; is_own_transfer: boolean }[]>`select name, active, is_own_transfer from public.categories where id = ${own}`;
    expect(now).toEqual({ name: `R2 nowa nazwa ${run}`, active: true, is_own_transfer: true });
  });
});

describe("AC2 round 2 over PostgREST — whitespace forms reach the screen as the same codes", () => {
  it("tab / NBSP / mixed padding: FH001 for whitespace only, FH003 and FH004 for padded twins, trimmed on store", async () => {
    await cat(`R2 Aktywna ${run}`);
    await cat(`R2 Nieaktywna ${run}`, { active: false });
    const NBSP = " ";
    const attempts = [
      await rpc(memberAal2, "add_category", { p_name: `\t${NBSP} `, p_color_group: "dom" }),
      await rpc(memberAal2, "add_category", { p_name: `${NBSP}${"Ż".repeat(41)}\t`, p_color_group: "dom" }),
      await rpc(memberAal2, "add_category", { p_name: `\tr2 aktywna ${run}${NBSP}`, p_color_group: "dom" }),
      await rpc(memberAal2, "add_category", { p_name: `${NBSP}R2 NIEAKTYWNA ${run}\t`, p_color_group: "dom" }),
    ];
    // A wrongly accepted name may not carry this run's tag; record its id so afterAll removes it.
    for (const a of attempts) if (a.status === 200 && typeof a.data === "string") categoryIds.add(a.data);
    expect(attempts.map(codeOf)).toEqual(["FH001", "FH002", "FH003", "FH004"]);
    const ok = await rpc(memberAal2, "add_category", { p_name: `${NBSP}\tR2 Dodana ${run} ${NBSP}`, p_color_group: "dom" });
    expect(ok.status, JSON.stringify(ok.data)).toBe(200);
    const [stored] = await sql<{ name: string }[]>`select name from public.categories where id = ${ok.data as unknown as string}`;
    expect(stored!.name).toBe(`R2 Dodana ${run}`);
  });
});

describe("§7 over PostgREST — aal1, a non-member, anon can do nothing", () => {
  for (const who of ["member at aal1", "non-member at aal2", "anon"] as const) {
    it(`${who}`, async () => {
      const a = await cat(`Cudza ${who} ${run}`);
      const x = await cat(`Cel cudzy ${who} ${run}`);
      const inactive = await cat(`Nieaktywna cudza ${who} ${run}`, { active: false });
      await pair(a);
      const token = who === "member at aal1" ? memberAal1 : who === "non-member at aal2" ? outsiderAal2 : null;
      const before = await snapshot();
      const outcomes = [
        await rpc(token, "add_category", { p_name: `Obca ${who} ${run}`, p_color_group: "dom" }),
        await rpc(token, "rename_category", { p_id: a, p_name: `Zmieniona ${run}` }),
        await rpc(token, "deactivate_category", { p_id: a, p_move_to_id: x, p_forget: false }),
        // #180 S1 re-expression: the correct shown count (1), so only access control can refuse it.
        await rpc(token, "deactivate_category", { p_id: a, p_move_to_id: null, p_forget: true, p_expected_pair_count: 1 }),
        await rpc(token, "restore_category", { p_id: inactive }),
      ];
      expect(await snapshot(), JSON.stringify(outcomes.map((o) => o.status))).toEqual(before);
      for (const o of outcomes) expect(o.status, JSON.stringify(o.data)).toBeGreaterThanOrEqual(400);
    });
  }

  it("the helper validate_category_name is not callable by anon", async () => {
    const r = await rpc(null, "validate_category_name", { p_name: "x", p_except_id: null });
    expect(r.status).toBeGreaterThanOrEqual(400);
  });
});

describe("two concurrent add_category with the same name", () => {
  it("one wins, the other is refused, and exactly one row exists", async () => {
    const name = `Wyścig ${run}`;
    const a = postgres(DB_URL, { max: 1, prepare: false, onnotice: () => {} });
    const b = postgres(DB_URL, { max: 1, prepare: false, onnotice: () => {} });
    const claims = JSON.stringify({ sub: ids[0], role: "authenticated", aal: "aal2" });
    try {
      const ra = await a.reserve(); const rb = await b.reserve();
      for (const r of [ra, rb]) {
        await r`begin`;
        await r`select set_config('request.jwt.claims', ${claims}, true)`;
        await r.unsafe("set local role authenticated");
      }
      await ra`select public.add_category(${name}, 'dom')`;
      // B passes validation (A's row is not yet visible), then waits on the unique index.
      const pending = rb`select public.add_category(${` ${name.toLowerCase()} `}, 'dom')`
        .then(() => ({ ok: true as const, code: null as string | null }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code ?? null }));
      await new Promise((resolve) => setTimeout(resolve, 300));
      await ra`commit`;
      const outcome = await pending;
      await rb`rollback`;
      ra.release(); rb.release();
      expect(outcome.ok, "the second adder must be refused").toBe(false);
      // Reported in the verdict: which code a racing loser gets.
      expect(["23505", "FH003"]).toContain(outcome.code);
      const rows = await sql`select id from public.categories where lower(btrim(name)) = lower(${name})`;
      expect(rows).toHaveLength(1);
      console.info(`race loser SQLSTATE: ${outcome.code}`);
    } finally {
      await a.end({ timeout: 2 }); await b.end({ timeout: 2 });
    }
  });
});

// ---------------------------------------------------------------------------
// Round 3 (G1–G3), over the real local PostgREST
// ---------------------------------------------------------------------------

/** A PostgREST call made with the local secret key (role service_role). The key is never logged. */
async function restService(path: string, method = "GET", body?: unknown) {
  const response = await fetch(`${API_URL}/rest/v1/${path}`, {
    method,
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json",
      Prefer: "return=representation" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
  });
  const raw = await response.text();
  let data: unknown = null; try { data = JSON.parse(raw); } catch { /* not JSON */ }
  return { status: response.status, data: data as Record<string, unknown> | unknown[] | null };
}

describe("round 3 over PostgREST — G1 service_role DELETE, G2 padded names, G3 member own-transfer POST", () => {
  async function exists(id: string) {
    const [r] = await sql<{ n: number }[]>`select count(*)::int as n from public.categories where id = ${id}`;
    return r!.n === 1;
  }

  for (const [label, own] of [["an ordinary", false], ["an own-transfer", true]] as const) {
    it(`G1: DELETE of ${label} unreferenced category with the secret key (service_role) is refused; the row survives`, async () => {
      const id = await cat(`R3 SR usuń ${label} ${run}`, { own });
      const seen = await restService(`categories?id=eq.${id}&select=id`);
      expect(seen.status, "the secret key must reach PostgREST as service_role").toBe(200);
      expect(seen.data).toEqual([{ id }]);
      const r = await restService(`categories?id=eq.${id}`, "DELETE");
      expect(r.status, `HTTP ${r.status} ${JSON.stringify(r.data)}`).toBeGreaterThanOrEqual(400);
      expect(codeOf(r)).toBe("42501");
      expect(await exists(id)).toBe(true);
    });
  }

  it("G2: a member's POST or PATCH carrying a padded name is refused (23514), every padding; nothing stored or changed", async () => {
    const NBSP = "\u00a0";
    const id = await cat(`R3 czysta ${run}`);
    const pads = [(s: string) => ` ${s}`, (s: string) => `${s}\t`, (s: string) => `${s}${NBSP}`, (s: string) => `${NBSP}\t${s}\n`];
    for (const [index, pad] of pads.entries()) {
      const post = await rest("categories", memberAal2, "POST", { name: pad(`R3 nowa ${index} ${run}`) });
      expect(post.status, `POST pad ${index}: ${JSON.stringify(post.data)}`).toBeGreaterThanOrEqual(400);
      expect(codeOf(post)).toBe("23514");
      const patch = await rest(`categories?id=eq.${id}`, memberAal2, "PATCH", { name: pad(`R3 czysta ${run}`) });
      expect(patch.status, `PATCH pad ${index}: ${JSON.stringify(patch.data)}`).toBeGreaterThanOrEqual(400);
      expect(codeOf(patch)).toBe("23514");
    }
    const stored = await sql<{ name: string }[]>`select name from public.categories where name like ${`%R3 nowa%${run}%`}`;
    expect(stored).toEqual([]);
    const [now] = await sql<{ name: string }[]>`select name from public.categories where id = ${id}`;
    expect(now!.name).toBe(`R3 czysta ${run}`);
  });

  it("G2: the secret key (service_role) cannot POST a padded name either", async () => {
    const r = await restService("categories", "POST", { name: `R3 SR wyściełana ${run}\u00a0` });
    expect(r.status, JSON.stringify(r.data)).toBeGreaterThanOrEqual(400);
    expect(codeOf(r)).toBe("23514");
  });

  it("G3: a member's POST with is_own_transfer:true is refused and no row appears; is_own_transfer:false is accepted", async () => {
    const name = `R3 piąty przelew ${run}`;
    const refused = await rest("categories", memberAal2, "POST", { name, is_own_transfer: true });
    expect(refused.status, JSON.stringify(refused.data)).toBeGreaterThanOrEqual(400);
    expect(codeOf(refused)).toBe("23514");
    expect(await sql`select id from public.categories where name = ${name}`).toEqual([]);
    const bulk = await rest("categories", memberAal2, "POST", [
      { name: `R3 bulk zwykła ${run}`, is_own_transfer: false },
      { name: `R3 bulk własna ${run}`, is_own_transfer: true },
    ]);
    expect(bulk.status).toBeGreaterThanOrEqual(400);
    expect(await sql`select id from public.categories where name like ${`R3 bulk%${run}`}`).toEqual([]);
    const ok = await rest("categories", memberAal2, "POST", { name: `R3 zwykła ${run}`, is_own_transfer: false });
    expect(ok.status, JSON.stringify(ok.data)).toBe(201);
  });

  it("G3: a member's upsert POST (merge-duplicates) that would create an own-transfer row is refused", async () => {
    const r = await rest("categories?on_conflict=id", memberAal2, "POST",
      [{ id: crypto.randomUUID(), name: `R3 upsert własna ${run}`, is_own_transfer: true }],
      "return=representation,resolution=merge-duplicates");
    expect(r.status, JSON.stringify(r.data)).toBeGreaterThanOrEqual(400);
    expect(await sql`select id from public.categories where name = ${`R3 upsert własna ${run}`}`).toEqual([]);
  });
});
