/** Real local Auth + PostgREST checks. All identities and balances are invented; afterAll cleans up. */
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { API_URL, attempt, become, connect } from "../rls/support.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const run = crypto.randomUUID().slice(0, 8);
const ids: string[] = [];
const itemIds = new Set<string>();
let sql: Sql;
let publishable = "", secret = "", member2 = "", member1 = "", outsider2 = "", itemId = "", balanceId = "";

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
    method,
    headers: { apikey: publishable, ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json", Prefer: "return=representation" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
  });
  const raw = await response.text();
  let data: unknown = null; try { data = JSON.parse(raw); } catch { /* not JSON */ }
  return { status: response.status, data: data as Record<string, unknown> | unknown[] | string | null };
}
const rpc = (token: string | null, fn: string, args: Record<string, unknown>) => rest(`rpc/${fn}`, token, "POST", args);
const codeOf = (r: { data: unknown }) => (r.data as { code?: string } | null)?.code ?? null;

beforeAll(async () => {
  sql = await connect();
  ({ publishable, secret } = keys());
  for (let i = 0; i < 2; i++) {
    const email = `manual.verifier.${run}.${i}@example.invalid`;
    const password = `Invented-Pass-${crypto.randomUUID()}`;
    const response = await fetch(`${API_URL}/auth/v1/admin/users`, { method: "POST", headers: {
      apikey: secret, Authorization: `Bearer ${secret}`, "Content-Type": "application/json",
    }, body: JSON.stringify({ email, password, email_confirm: true }) });
    if (!response.ok) throw new Error(`Local admin user creation failed: ${response.status}`);
    const user = await response.json() as { id: string }; ids.push(user.id);
    if (i === 0) await sql`insert into public.household_members (user_id) values (${user.id})`;
    const client = createClient(API_URL, publishable, { auth: { persistSession: false } });
    const login = await client.auth.signInWithPassword({ email, password });
    if (login.error || !login.data.session) throw login.error ?? new Error("No local test session");
    if (i === 0) member1 = login.data.session.access_token;
    const enrolled = await client.auth.mfa.enroll({ factorType: "totp", issuer: "FinHub test" });
    if (enrolled.error || !enrolled.data) throw enrolled.error ?? new Error("No TOTP factor");
    const verified = await client.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
    if (verified.error || !verified.data) throw verified.error ?? new Error("No aal2 session");
    if (i === 0) member2 = verified.data.access_token; else outsider2 = verified.data.access_token;
  }
  const made = await rpc(member2, "add_manual_item", {
    p_name: `Wymyślone saldo ${run}`, p_group: "konta", p_amount_minor: 12345,
    p_as_of: "2026-01-31", p_note: "pierwsza",
  });
  if (made.status !== 200 || typeof made.data !== "string") throw new Error(`Fixture creation failed: HTTP ${made.status}`);
  itemId = made.data; itemIds.add(itemId);
  const [balance] = await sql<{ id: string }[]>`select id from public.manual_balances where item_id = ${itemId}`;
  balanceId = balance!.id;
}, 90_000);

afterAll(async () => {
  if (!sql) return;
  // Recover IDs even if a failed assertion interrupted a test after a successful HTTP insert.
  for (const row of await sql<{ id: string }[]>`select id from public.manual_items where name like ${`%${run}%`}`) itemIds.add(row.id);
  const items = [...itemIds];
  if (items.length) {
    const balances = await sql<{ id: string }[]>`select id::text from public.manual_balances where item_id in ${sql(items)}
      union select entity_id as id from public.activity_log where entity = 'manual_balance'
      and (old_value->>'item_id' in ${sql(items)} or new_value->>'item_id' in ${sql(items)})`;
    const balanceIds = balances.map(r => r.id);
    if (balanceIds.length) {
      await sql`delete from public.manual_balances where id in ${sql(balanceIds)}`;
      await sql`delete from public.activity_log where entity = 'manual_balance' and entity_id in ${sql(balanceIds)}`;
    }
    await sql`delete from public.activity_log where entity = 'manual_item' and entity_id in ${sql(items)}`;
    await sql`delete from public.manual_items where id in ${sql(items)}`;
  }
  for (const id of ids) {
    await sql`delete from public.household_members where user_id = ${id}`;
    await sql`delete from auth.users where id = ${id}`;
  }
  await sql.end({ timeout: 5 });
});

describe("AC22 — real PostgREST access", () => {
  it("anon, an aal2 outsider and an aal1 member cannot read or change either table, through direct routes or RPCs", async () => {
    for (const [label, token] of [["anon", null], ["outsider", outsider2], ["aal1", member1]] as const) {
      for (const table of ["manual_items", "manual_balances"]) {
        const get = await rest(`${table}?select=*`, token);
        expect(get.status >= 400 || (Array.isArray(get.data) && get.data.length === 0), `${label} GET ${table}`).toBe(true);
        const body = table === "manual_items" ? { name: `Odcięte ${run}`, item_group: "konta" } : { item_id: itemId, as_of: "2026-02-01", amount_minor: 1 };
        const post = await rest(table, token, "POST", body);
        expect(post.status, `${label} POST ${table}`).toBeGreaterThanOrEqual(400);
        const patch = await rest(`${table}?id=eq.${table === "manual_items" ? itemId : balanceId}`, token, "PATCH", table === "manual_items" ? { name: `Zmienione ${run}` } : { amount_minor: 1 });
        expect(patch.status >= 400 || (Array.isArray(patch.data) && patch.data.length === 0), `${label} PATCH ${table}`).toBe(true);
        const del = await rest(`${table}?id=eq.${table === "manual_items" ? itemId : balanceId}`, token, "DELETE");
        expect(del.status >= 400 || (Array.isArray(del.data) && del.data.length === 0), `${label} DELETE ${table}`).toBe(true);
      }
      for (const [fn, args] of [
        ["add_manual_item", { p_name: `Odcięte ${run}`, p_group: "konta", p_amount_minor: 1, p_as_of: "2026-01-31", p_note: null }],
        ["rename_manual_item", { p_id: itemId, p_name: `Odcięte ${run}` }],
        ["archive_manual_item", { p_id: itemId }],
        ["save_manual_balance", { p_item_id: itemId, p_as_of: "2026-02-01", p_amount_minor: 1, p_note: null }],
        ["edit_manual_balance", { p_item_id: itemId, p_from_as_of: "2026-01-31", p_to_as_of: "2026-02-01", p_amount_minor: 1, p_note: null, p_expected_target: null }],
        ["delete_manual_balance", { p_item_id: itemId, p_as_of: "2026-01-31" }],
        ["restore_manual_balances", { p_item_id: itemId, p_changes: [] }],
      ] as const) {
        expect((await rpc(token, fn, args)).status, `${label} RPC ${fn}`).toBeGreaterThanOrEqual(400);
      }
    }
  });
});

describe("AC3/AC9 and direct-write bypasses over PostgREST", () => {
  it("exposes distinct validation codes to the client", async () => {
    const cases = [
      [{ p_name: "  " }, "MB001"], [{ p_name: "Ł".repeat(41) }, "MB002"],
      [{ p_name: `WYMYŚLONE SALDO ${run}` }, "MB003"], [{ p_amount_minor: -1 }, "MB004"],
      [{ p_as_of: "2999-01-01" }, "MB005"], [{ p_note: "ą".repeat(81) }, "MB006"],
    ] as const;
    for (const [change, code] of cases) {
      const result = await rpc(member2, "add_manual_item", {
        p_name: `Nowe ${run}`, p_group: "konta", p_amount_minor: 1, p_as_of: "2026-01-31", p_note: null, ...change,
      });
      expect(codeOf(result), `${code}: HTTP ${result.status}`).toBe(code);
    }
  });

  it("direct invalid item and balance inserts are refused", async () => {
    for (const body of [
      { name: "Ż".repeat(41), item_group: "konta" },
      { name: `WYMYŚLONE SALDO ${run}`, item_group: "konta" },
    ]) expect((await rest("manual_items", member2, "POST", body)).status).toBeGreaterThanOrEqual(400);
    for (const body of [
      { item_id: itemId, as_of: "2026-02-01", amount_minor: -1 },
      { item_id: itemId, as_of: "2999-01-01", amount_minor: 1 },
      { item_id: itemId, as_of: "2026-02-01", amount_minor: 1, note: "Ż".repeat(81) },
    ]) expect((await rest("manual_balances", member2, "POST", body)).status).toBeGreaterThanOrEqual(400);
  });

  it("direct forgery of entered_by is refused, not silently accepted", async () => {
    const forged = crypto.randomUUID();
    const result = await rest("manual_balances", member2, "POST", {
      item_id: itemId, as_of: "2026-02-02", amount_minor: 1, entered_by: forged,
    });
    const [stored] = await sql<{ entered_by: string }[]>`select entered_by from public.manual_balances
      where item_id = ${itemId} and as_of = '2026-02-02'`;
    if (stored) expect(stored.entered_by).not.toBe(forged);
    expect(result.status, `forged entered_by: HTTP ${result.status}`).toBeGreaterThanOrEqual(400);
  });

  it("an archived item refuses balances and a direct un-archive attempt", async () => {
    const made = await rpc(member2, "add_manual_item", {
      p_name: `Archiwum ${run}`, p_group: "konta", p_amount_minor: 1, p_as_of: "2026-01-31", p_note: null,
    });
    expect(made.status).toBe(200);
    const archivedId = made.data as string; itemIds.add(archivedId);
    expect((await rpc(member2, "archive_manual_item", { p_id: archivedId })).status).toBe(204);
    expect((await rest("manual_balances", member2, "POST", { item_id: archivedId, as_of: "2026-02-01", amount_minor: 1 })).status).toBeGreaterThanOrEqual(400);
    expect(codeOf(await rest(`manual_balances?item_id=eq.${archivedId}`, member2, "DELETE"))).toBe("MB008");
    expect(codeOf(await rpc(member2, "delete_manual_balance", { p_item_id: archivedId, p_as_of: "2026-01-31" }))).toBe("MB008");
    expect(await sql`select id from public.manual_balances where item_id = ${archivedId}`).toHaveLength(1);
    const unarchive = await rest(`manual_items?id=eq.${archivedId}`, member2, "PATCH", { archived_at: null });
    const [stored] = await sql<{ archived_at: Date | null }[]>`select archived_at from public.manual_items where id = ${archivedId}`;
    expect(stored!.archived_at).not.toBeNull();
    expect(unarchive.status, `un-archive: HTTP ${unarchive.status}`).toBeGreaterThanOrEqual(400);
  });

  it("ED8–11: member direct entry delete succeeds and is logged whole, outsider delete removes nothing, item is retained", async () => {
    const [old] = await sql`select to_jsonb(b) as value from public.manual_balances b where id = ${balanceId}`;
    expect(await rest(`manual_balances?id=eq.${balanceId}`, outsider2, "DELETE")).toEqual({ status: 200, data: [] });
    expect(codeOf(await rpc(outsider2, "delete_manual_balance", { p_item_id: itemId, p_as_of: "2026-01-31" }))).toBe("42501");
    expect(await sql`select id from public.manual_balances where id = ${balanceId}`).toHaveLength(1);
    expect(await rest(`manual_balances?id=eq.${balanceId}`, member2, "DELETE")).toEqual({ status: 200, data: [old!.value] });
    expect(await sql`select id from public.manual_balances where id = ${balanceId}`).toEqual([]);
    const deleted = await sql`select old_value, new_value, actor from public.activity_log
      where entity = 'manual_balance' and entity_id = ${balanceId} and action = 'delete'`;
    expect(deleted).toEqual([{ old_value: old!.value, new_value: null, actor: ids[0] }]);
    expect(await rest(`manual_items?id=eq.${itemId}&select=id,archived_at`, member2)).toEqual({ status: 200, data: [{ id: itemId, archived_at: null }] });
    expect((await rest(`manual_items?id=eq.${itemId}`, member2, "DELETE")).status).toBeGreaterThanOrEqual(400);
  });
});

describe("AC11 — two connections save the same item and date", () => {
  it("leaves exactly one entry, with the later save's amount and note", async () => {
    let firstSaved!: () => void, releaseFirst!: () => void, secondStarted!: () => void;
    const saved = new Promise<void>(resolve => { firstSaved = resolve; });
    const release = new Promise<void>(resolve => { releaseFirst = resolve; });
    const started = new Promise<void>(resolve => { secondStarted = resolve; });
    const memberId = ids[0]!;
    const date = "2026-02-03";
    const first = sql.begin(async tx => {
      await become(tx, "authenticated", memberId);
      const [written] = await tx`select public.save_manual_balance(${itemId}, ${date}, 111, 'pierwszy') as changes`;
      expect(written!.changes).toEqual([{ as_of: date, before: null, after: { amount_minor: 111, note: 'pierwszy' } }]);
      firstSaved();
      await release;
    });
    await saved;
    const second = sql.begin(async tx => {
      await become(tx, "authenticated", memberId);
      const [backend] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
      secondStarted();
      const [written] = await tx`select public.save_manual_balance(${itemId}, ${date}, 222, 'drugi') as changes`;
      expect(written!.changes).toEqual([{ as_of: date, before: { amount_minor: 111, note: 'pierwszy' }, after: { amount_minor: 222, note: 'drugi' } }]);
      return backend!.pid;
    });
    await started;
    try {
      // The second connection must actually reach a lock wait before the first commits.
      let waiting = false;
      for (let i = 0; i < 60; i++) {
        const [row] = await sql<{ count: number }[]>`select count(*)::int as count from pg_stat_activity
          where wait_event_type = 'Lock' and query like '%save_manual_balance%'`;
        if (row!.count > 0) { waiting = true; break; }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      expect(waiting, "the second connection must overlap the first, not merely follow it").toBe(true);
    } finally {
      releaseFirst();
    }
    await first;
    await second;
    const rows = await sql<{ amount_minor: string; note: string }[]>`select amount_minor::text, note
      from public.manual_balances where item_id = ${itemId} and as_of = ${date}`;
    expect(rows).toEqual([{ amount_minor: "222", note: "drugi" }]);
  });
});

it("ED4/17: PostgREST JSON null target and the returned changes round-trip through restore", async () => {
  const from = "2026-03-10", to = "2026-03-11";
  const args = { p_item_id: itemId, p_as_of: from, p_amount_minor: 321, p_note: null };
  expect((await rpc(member2, "save_manual_balance", args)).status).toBe(200);
  const moved = await rpc(member2, "edit_manual_balance", {
    p_item_id: itemId, p_from_as_of: from, p_to_as_of: to, p_amount_minor: 654, p_note: " HTTP ", p_expected_target: null,
  });
  expect(moved).toEqual({ status: 200, data: [
    { as_of: from, before: { amount_minor: 321, note: null }, after: null },
    { as_of: to, before: null, after: { amount_minor: 654, note: "HTTP" } },
  ] });
  expect((await rpc(member2, "restore_manual_balances", { p_item_id: itemId, p_changes: moved.data })).status).toBe(204);
  expect(await rest(`manual_balances?item_id=eq.${itemId}&as_of=in.(${from},${to})&select=as_of,amount_minor,note`, member2))
    .toEqual({ status: 200, data: [{ as_of: from, amount_minor: 321, note: null }] });
  expect(codeOf(await rpc(member2, "restore_manual_balances", { p_item_id: itemId, p_changes: moved.data }))).toBe("MB010");
});

it("opposite moving edits overlap: one wins, the other refuses without deadlock, loss or duplication", async () => {
  const x = "2026-04-10", y = "2026-04-11";
  for (const [date, amount] of [[x, 10], [y, 20]] as const) {
    expect((await rpc(member2, "save_manual_balance", { p_item_id: itemId, p_as_of: date, p_amount_minor: amount, p_note: null })).status).toBe(200);
  }
  let releaseFirst!: () => void, firstSaved!: () => void, secondPid!: (pid: number) => void;
  const release = new Promise<void>(resolve => { releaseFirst = resolve; });
  const saved = new Promise<void>(resolve => { firstSaved = resolve; });
  const pidReady = new Promise<number>(resolve => { secondPid = resolve; });
  const first = sql.begin(async tx => {
    await become(tx, "authenticated", ids[0]!);
    const [r] = await tx`select public.edit_manual_balance(${itemId}, ${x}, ${y}, 30, 'winner', '{"amount_minor":20,"note":null}'::jsonb) as changes`;
    firstSaved(); await release;
    return r!.changes;
  });
  await saved;
  const second = sql.begin(async tx => {
    await become(tx, "authenticated", ids[0]!);
    const [backend] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
    await tx`set local statement_timeout = '4s'`;
    secondPid(backend!.pid);
    return attempt(tx, sp => sp`select public.edit_manual_balance(${itemId}, ${y}, ${x}, 40, 'loser', '{"amount_minor":10,"note":null}'::jsonb)`);
  });
  const pid = await pidReady;
  try {
    let waiting = false;
    for (let i = 0; i < 60; i++) {
      const [r] = await sql`select wait_event_type from pg_stat_activity where pid = ${pid}`;
      if (r?.wait_event_type === "Lock") { waiting = true; break; }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    expect(waiting, "the opposite edit must actually overlap").toBe(true);
  } finally { releaseFirst(); }
  expect(await first).toEqual([
    { as_of: x, before: { amount_minor: 10, note: null }, after: null },
    { as_of: y, before: { amount_minor: 20, note: null }, after: { amount_minor: 30, note: "winner" } },
  ]);
  expect((await second).code).toBe("MB011");
  expect(await sql`select as_of::text, amount_minor::int, note from public.manual_balances where item_id = ${itemId} and as_of in (${x},${y})`)
    .toEqual([{ as_of: y, amount_minor: 30, note: "winner" }]);
}, 15_000);
