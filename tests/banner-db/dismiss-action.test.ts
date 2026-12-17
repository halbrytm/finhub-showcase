/**
 * Job 3 §4.2: a dismissal that fails leaves the banner and says so (#102: moved from the e2e banners spec,
 * which revoked a grant on the shared database to make it fail). The Server Action is called as Home calls
 * it, under a real member session; the failure is made by the database refusing the write, and by the RPC
 * answering with an error. The banner component shows the action's `error` and keeps the banner when
 * `ok` is false (src/components/banner/home-banners.tsx); this checks what it is given.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connect, dropUsers, realUser, type RealUser } from "../support/real-household.ts";

const state = vi.hoisted(() => ({ client: null as unknown, refresh: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/cache", () => ({ refresh: state.refresh, revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`); } }));

import { dismissBanner } from "../../src/components/banner/actions.ts";

const FAILED = "Nie udało się ukryć komunikatu. Spróbuj ponownie.";
const sql = connect();
let member: RealUser;
const stored = (key: string) => sql`select level from public.banner_dismissals where user_id = ${member.id} and banner_key = ${key}`;

beforeAll(async () => { member = await realUser(sql, { member: true, totp: true }); }, 30_000);
beforeEach(() => { state.client = member.client; state.refresh.mockClear(); });
afterAll(async () => {
  if (member) {
    await sql`delete from public.banner_dismissals where user_id = ${member.id}`;
    await dropUsers(sql, [member.id]);
  }
  await sql.end({ timeout: 5 });
});

describe("job 3 §4.2 — a failed dismissal presents an error and leaves the banner", () => {
  it("a dismissal the database accepts is stored at its level and refreshes Home (the control)", async () => {
    const key = `consent:${crypto.randomUUID()}`;
    expect(await dismissBanner({ bannerKey: key, level: "3d" })).toEqual({ ok: true });
    expect(await stored(key)).toEqual([{ level: "3d" }]);
    expect(state.refresh).toHaveBeenCalledTimes(1);
  });

  it("a write the database refuses comes back as the error copy, stores nothing and does not refresh", async () => {
    const key = `stale:${crypto.randomUUID()}`; // not a consent key: the table's check refuses it
    expect(await dismissBanner({ bannerKey: key, level: "3d" })).toEqual({ ok: false, error: FAILED });
    expect(await stored(key)).toEqual([]);
    expect(state.refresh).not.toHaveBeenCalled();
  });

  it("an RPC that answers with an error (the grant gone, an outage) comes back as the same copy, and nothing is stored", async () => {
    const key = `consent:${crypto.randomUUID()}`;
    const real = member.client;
    state.client = new Proxy(real, {
      // Only the dismissal fails; the membership check before it still asks the real database.
      get: (target, property) => property === "rpc"
        ? async (name: string, ...rest: unknown[]) => name === "dismiss_banner"
          ? { data: null, error: { code: "42501", message: "permission denied for function dismiss_banner" } }
          : (target.rpc.bind(target) as (...args: unknown[]) => unknown)(name, ...rest)
        : Reflect.get(target, property, target),
    }) as SupabaseClient;
    expect(await dismissBanner({ bannerKey: key, level: "14d" })).toEqual({ ok: false, error: FAILED });
    expect(await stored(key)).toEqual([]);
    expect(state.refresh).not.toHaveBeenCalled();
  });

  it("a forged level never reaches the database and reads as the same error", async () => {
    const key = `consent:${crypto.randomUUID()}`;
    for (const level of ["1d", "", null, 3]) {
      expect(await dismissBanner({ bannerKey: key, level }), String(level)).toEqual({ ok: false, error: FAILED });
    }
    expect(await stored(key)).toEqual([]);
  });
});
