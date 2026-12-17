/**
 * #212 N1/N2 through the paths a member really has: PostgREST with a real aal2 token, and Powiadomienia's
 * Server Action (`changeSetting` → `performSettingChange`, which inserts the full AC8 row on a first
 * change). Spec AC17c / AC8: a first change that neither turns (e) on nor lowers the threshold keeps the
 * global switch's last-on moment as the member's start.
 *
 * This file commits: every public table is snapshotted and put back (tests/support/real-household.ts),
 * the invented users are dropped, and `private.notify_settings` (not in the snapshot) is read first and
 * written back exactly. `enabled` is never changed — only `enabled_at` is set to an invented past moment,
 * so nothing can send while this runs (AC21).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { API_URL, connect, dropUsers, localKeys, realUser, snapshotPublic, type RealUser } from "../support/real-household.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/cache", () => ({ refresh: () => {}, revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`); } }));
import { changeSetting } from "../../src/app/(app)/wiecej/powiadomienia/actions.ts";

const GLOBAL_ON = "2026-03-01T08:00:00Z"; // invented
const FORGED = "2025-01-01T00:00:00Z";
const sql = connect();
let restore: () => Promise<void>;
let saved: { enabled: boolean; enabled_at: string | null } | undefined;
const users: RealUser[] = [];

async function setGlobalAt(enabledAt: string | null, enabled?: boolean) {
  await sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    if (enabled === undefined) await tx`update private.notify_settings set enabled_at = ${enabledAt}::text::timestamptz`;
    else await tx`update private.notify_settings set enabled = ${enabled}, enabled_at = ${enabledAt}::text::timestamptz`;
  });
}
const ts = async (v: string) => (await sql`select ${v}::text::timestamptz::text as t`)[0]!.t as string;
const dbNow = async () => (await sql`select clock_timestamp() as t`)[0]!.t as Date;
const stamp = async (id: string) =>
  (await sql`select large_spend_since::text as t, large_spend_since as d from public.notification_settings where user_id = ${id}`)[0] as { t: string | null; d: Date | null } | undefined;

beforeAll(async () => {
  restore = await snapshotPublic(sql);
  const [row] = await sql`select enabled, enabled_at::text as enabled_at from private.notify_settings`;
  saved = row as typeof saved;
  await setGlobalAt(GLOBAL_ON);
  for (let i = 0; i < 6; i++) users.push(await realUser(sql, { member: true, totp: true }));
}, 90_000);
afterAll(async () => {
  try {
    if (restore) await restore();
    if (saved) await setGlobalAt(saved.enabled_at, saved.enabled);
  } finally {
    await dropUsers(sql, users.map((u) => u.id));
    await sql.end({ timeout: 5 });
  }
});
beforeEach(async () => { await sql`delete from public.notification_settings where user_id in ${sql(users.map((u) => u.id))}`; });

function post(user: RealUser, body: object) {
  return fetch(`${API_URL}/rest/v1/notification_settings`, {
    method: "POST",
    headers: { apikey: localKeys().publishable, Authorization: `Bearer ${user.aal2}`, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify(body),
  });
}
const fullRow = (user: RealUser, extra: object = {}) => ({
  user_id: user.id, new_rows: true, broken: true, deadline: true, large_spend: true, month_ready: true,
  new_rows_mode: "per_sync", large_spend_threshold_minor: 100_000, currency: "PLN", ...extra,
});
const as = (user: RealUser | SupabaseClient) => { state.client = "client" in user ? user.client : user; };

describe("N1 over PostgREST", () => {
  it("a member's first insert with large_spend_since set to a past date is replaced by the global moment", async () => {
    const [a] = users;
    const response = await post(a!, fullRow(a!, { large_spend_since: FORGED, new_rows: false }));
    expect(response.status, await response.text()).toBe(201);
    expect((await stamp(a!.id))!.t).toBe(await ts(GLOBAL_ON));
  });

  it("two members' first inserts at different moments both get the global start, not their insert time", async () => {
    const [, b, c] = users;
    expect((await post(b!, fullRow(b!))).status).toBe(201);
    await new Promise((r) => setTimeout(r, 50));
    expect((await post(c!, fullRow(c!, { large_spend_threshold_minor: 150_000 }))).status).toBe(201);
    expect([(await stamp(b!.id))!.t, (await stamp(c!.id))!.t]).toEqual([await ts(GLOBAL_ON), await ts(GLOBAL_ON)]);
  });
});

describe("N1/N2 through Powiadomienia's Server Action (manage.ts first write)", () => {
  it("first change of an unrelated setting ((a) off, (a) mode): the start stays the global moment", async () => {
    const [a, b] = users;
    as(a!);
    expect((await changeSetting({ kind: "new_rows", on: false })).ok).toBe(true);
    expect((await stamp(a!.id))!.t).toBe(await ts(GLOBAL_ON));
    as(b!);
    expect((await changeSetting({ newRowsMode: "daily" })).ok).toBe(true);
    expect((await stamp(b!.id))!.t).toBe(await ts(GLOBAL_ON));
  });

  it("first change raising the threshold: the global moment; first change at exactly 1 000 zł: the global moment", async () => {
    const [, , c, d] = users;
    as(c!);
    expect((await changeSetting({ thresholdMinor: 200_000 })).ok).toBe(true);
    expect((await stamp(c!.id))!.t).toBe(await ts(GLOBAL_ON));
    as(d!);
    expect((await changeSetting({ thresholdMinor: 100_000 })).ok).toBe(true);
    expect((await stamp(d!.id))!.t).toBe(await ts(GLOBAL_ON));
  });

  it("first change lowering the threshold (by one złoty, the screen's smallest step): that moment", async () => {
    const [, , , , e] = users;
    as(e!);
    const before = await dbNow();
    expect((await changeSetting({ thresholdMinor: 99_900 })).ok).toBe(true);
    const after = await dbNow();
    const d = (await stamp(e!.id))!.d!;
    expect(d.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(d.getTime()).toBeLessThanOrEqual(after.getTime());
  });

  it("first change turning (e) off: null; turning it back on: that moment (N2)", async () => {
    const [, , , , , f] = users;
    as(f!);
    expect((await changeSetting({ kind: "large_spend", on: false })).ok).toBe(true);
    expect((await stamp(f!.id))!.t).toBeNull();
    const before = await dbNow();
    expect((await changeSetting({ kind: "large_spend", on: true })).ok).toBe(true);
    const after = await dbNow();
    const d = (await stamp(f!.id))!.d!;
    expect(d.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(d.getTime()).toBeLessThanOrEqual(after.getTime());
  });
});
