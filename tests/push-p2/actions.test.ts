/**
 * #148 P2 — Powiadomienia's Server Actions under real local sessions (spec §4.1, AC3, AC5, AC5b, AC7,
 * AC8): the actions are public POST endpoints, so each is called here as a browser would, with a
 * supabase-js client signed in through the local GoTrue (password + TOTP) in place of the server's.
 * RLS is the real one. Invented users and invented endpoints only (no request ever goes to Apple: a
 * Server Action only stores the endpoint). Every public table is snapshotted and put back afterwards,
 * and the invented users are dropped (their subscriptions and settings go with them).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { anonClient, connect, dropUsers, realUser, snapshotPublic, type RealUser } from "../support/real-household.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/cache", () => ({ refresh: () => {}, revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`); } }));
import { changeSetting, deleteSubscription, hasSubscription, saveSubscription } from "../../src/app/(app)/wiecej/powiadomienia/actions.ts";
import { readMySettings } from "../../src/lib/notifications/manage.ts";

const sql = connect();
let restore: () => Promise<void>;
let a: RealUser, b: RealUser, outsider: RealUser;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  a = await realUser(sql, { member: true, totp: true });
  b = await realUser(sql, { member: true, totp: true });
  outsider = await realUser(sql, { member: false, totp: true });
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { await dropUsers(sql, [a, b, outsider].filter(Boolean).map((u) => u.id)); await sql.end({ timeout: 5 }); }
});
const as = (user: RealUser | SupabaseClient) => { state.client = "client" in user ? user.client : user; };
beforeEach(async () => {
  await sql`delete from public.push_subscriptions where user_id in (${a.id}, ${b.id}, ${outsider.id})`;
  await sql`delete from public.notification_settings where user_id in (${a.id}, ${b.id}, ${outsider.id})`;
});

const KEY = (c: string) => `B${c.repeat(86)}`; // 87 base64url chars, invented
const AUTH = (c: string) => c.repeat(22);
const endpoint = () => `https://web.push.apple.com/QInvented-${crypto.randomUUID()}`;
const subscription = (url: string, c = "A") => ({ endpoint: url, keys: { p256dh: KEY(c), auth: AUTH(c) } });
const rows = (url: string) => sql`select user_id, p256dh, auth from public.push_subscriptions where endpoint = ${url}`;

const AC8 = { enabled: { new_rows: true, broken: true, deadline: true, large_spend: true, month_ready: true }, newRowsMode: "per_sync", largeSpendThresholdMinor: 100_000 };

describe("AC3 / AC5b: a granted permission stores this device's subscription for this member", () => {
  it("stores the member's own row with the endpoint and keys; hasSubscription then says so", async () => {
    as(a);
    const url = endpoint();
    expect(await saveSubscription(subscription(url))).toEqual({ ok: true });
    expect(await rows(url)).toEqual([{ user_id: a.id, p256dh: KEY("A"), auth: AUTH("A") }]);
    expect(await hasSubscription({ endpoint: url })).toEqual({ ok: true, subscribed: true });
  });

  it("only https Apple push endpoints are stored; everything else is refused as invalid and stores nothing", async () => {
    as(a);
    const before = (await sql`select count(*)::int as n from public.push_subscriptions`)[0]!.n;
    for (const url of [
      "http://web.push.apple.com/invented", "https://fcm.googleapis.com/fcm/send/invented",
      "https://updates.push.services.mozilla.com/wpush/v2/invented", "https://web.push.apple.com.evil.example/x",
      "http://127.0.0.1:54321/rest/v1/", "https://user@web.push.apple.com/x", "https://web.push.apple.com:444/x",
    ]) expect(await saveSubscription(subscription(url)), url).toEqual({ ok: false, reason: "invalid" });
    for (const input of [null, "x", { endpoint: endpoint() }, { endpoint: endpoint(), keys: { p256dh: "short", auth: AUTH("A") } }])
      expect(await saveSubscription(input), JSON.stringify(input)).toEqual({ ok: false, reason: "invalid" });
    expect((await sql`select count(*)::int as n from public.push_subscriptions`)[0]!.n).toBe(before);
  });

  it("a forged user_id in the input does not make the row anyone else's", async () => {
    as(a);
    const url = endpoint();
    expect(await saveSubscription({ ...subscription(url), user_id: b.id, userId: b.id })).toEqual({ ok: true });
    expect((await rows(url)).map((r) => r.user_id)).toEqual([a.id]);
  });

  it("re-subscribing the same endpoint (new keys after the sender deleted it, or a second tap) leaves exactly one own row with the new keys", async () => {
    as(a);
    const url = endpoint();
    expect(await saveSubscription(subscription(url, "A"))).toEqual({ ok: true });
    expect(await saveSubscription(subscription(url, "C"))).toEqual({ ok: true });
    expect(await saveSubscription(subscription(url, "C"))).toEqual({ ok: true });
    expect(await rows(url)).toEqual([{ user_id: a.id, p256dh: KEY("C"), auth: AUTH("C") }]);
    // Two taps at once.
    const results = await Promise.all([saveSubscription(subscription(url, "D")), saveSubscription(subscription(url, "D"))]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    expect(await rows(url)).toEqual([{ user_id: a.id, p256dh: KEY("D"), auth: AUTH("D") }]);
  });

  it("another member's endpoint is answered „taken” and their row is left exactly as it was", async () => {
    as(b);
    const url = endpoint();
    expect(await saveSubscription(subscription(url, "B"))).toEqual({ ok: true });
    const [before] = await sql`select id, user_id, p256dh, auth, created_at from public.push_subscriptions where endpoint = ${url}`;
    as(a);
    expect(await saveSubscription(subscription(url, "E"))).toEqual({ ok: false, reason: "taken" });
    expect(await hasSubscription({ endpoint: url })).toEqual({ ok: true, subscribed: false });
    const [after] = await sql`select id, user_id, p256dh, auth, created_at from public.push_subscriptions where endpoint = ${url}`;
    expect(after).toEqual(before);
    expect(after!.user_id).toBe(b.id);
  });

  it("two devices of one member are two rows (§8)", async () => {
    as(a);
    const one = endpoint(), two = endpoint();
    expect(await saveSubscription(subscription(one))).toEqual({ ok: true });
    expect(await saveSubscription(subscription(two))).toEqual({ ok: true });
    expect((await sql`select count(*)::int as n from public.push_subscriptions where user_id = ${a.id}`)[0]!.n).toBe(2);
  });
});

describe("AC5: „Wyłącz na tym telefonie” deletes that device's subscription", () => {
  it("deletes only this device's row; the member's other device and the other member's rows stay", async () => {
    as(a);
    const here = endpoint(), other = endpoint();
    await saveSubscription(subscription(here));
    await saveSubscription(subscription(other));
    as(b);
    const theirs = endpoint();
    await saveSubscription(subscription(theirs));
    as(a);
    expect(await deleteSubscription({ endpoint: here })).toEqual({ ok: true });
    expect(await rows(here)).toEqual([]);
    expect(await hasSubscription({ endpoint: here })).toEqual({ ok: true, subscribed: false });
    expect((await rows(other)).map((r) => r.user_id)).toEqual([a.id]);
    expect((await rows(theirs)).map((r) => r.user_id)).toEqual([b.id]);
  });

  it("deleting the other member's endpoint changes nothing (RLS), and an already deleted one is not an error", async () => {
    as(b);
    const theirs = endpoint();
    await saveSubscription(subscription(theirs));
    as(a);
    await deleteSubscription({ endpoint: theirs });
    expect((await rows(theirs)).map((r) => r.user_id)).toEqual([b.id]);
    const gone = endpoint();
    expect(await deleteSubscription({ endpoint: gone })).toEqual({ ok: true });
    for (const input of [null, {}, { endpoint: "" }, { endpoint: "   " }, { endpoint: 1 }])
      expect(await deleteSubscription(input), JSON.stringify(input)).toEqual({ ok: false, reason: "invalid" });
  });

  it("hasSubscription never reports the other member's endpoint as this member's", async () => {
    as(b);
    const theirs = endpoint();
    await saveSubscription(subscription(theirs));
    as(a);
    expect(await hasSubscription({ endpoint: theirs })).toEqual({ ok: true, subscribed: false });
  });
});

describe("AC8 and the settings writes (switch, mode, threshold > 0 in whole złoty)", () => {
  it("a member who never changed a setting reads AC8's defaults", async () => {
    as(a);
    expect(await readMySettings(a.client)).toEqual(AC8);
  });

  it("each change is stored for the member and answered with the settings as stored; the other member is untouched", async () => {
    as(a);
    expect(await changeSetting({ kind: "deadline", on: false })).toEqual({ ok: true, settings: { ...AC8, enabled: { ...AC8.enabled, deadline: false } } });
    expect(await changeSetting({ newRowsMode: "daily" })).toMatchObject({ ok: true, settings: { newRowsMode: "daily", enabled: { deadline: false } } });
    expect(await changeSetting({ thresholdMinor: 250_000 })).toMatchObject({ ok: true, settings: { largeSpendThresholdMinor: 250_000, newRowsMode: "daily", enabled: { deadline: false } } });
    expect(await changeSetting({ kind: "deadline", on: true })).toMatchObject({ ok: true, settings: { enabled: { deadline: true } } });
    expect(await sql`select new_rows, broken, deadline, large_spend, month_ready, new_rows_mode, large_spend_threshold_minor::int as t
      from public.notification_settings where user_id = ${a.id}`).toEqual([
      { new_rows: true, broken: true, deadline: true, large_spend: true, month_ready: true, new_rows_mode: "daily", t: 250_000 },
    ]);
    expect(await sql`select 1 from public.notification_settings where user_id = ${b.id}`).toEqual([]);
    as(b);
    expect(await readMySettings(b.client)).toEqual(AC8);
  });

  it("every kind has its own switch", async () => {
    as(a);
    for (const kind of ["new_rows", "broken", "deadline", "large_spend", "month_ready"] as const) {
      const result = await changeSetting({ kind, on: false });
      expect(result.ok && result.settings.enabled[kind], kind).toBe(false);
    }
    expect((await readMySettings(a.client)).enabled).toEqual({ new_rows: false, broken: false, deadline: false, large_spend: false, month_ready: false });
  });

  it("two first changes at once (no row yet) are both kept", async () => {
    as(a);
    const results = await Promise.all([changeSetting({ kind: "broken", on: false }), changeSetting({ thresholdMinor: 50_000 })]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await readMySettings(a.client)).toMatchObject({ enabled: { broken: false }, largeSpendThresholdMinor: 50_000 });
  });

  it("refuses a threshold that is not a positive whole złoty, an unknown mode or kind, a non-boolean switch, and extra keys — storing nothing", async () => {
    as(a);
    for (const input of [
      { thresholdMinor: 0 }, { thresholdMinor: -100 }, { thresholdMinor: 150 }, { thresholdMinor: 1.5 }, { thresholdMinor: "100000" },
      { thresholdMinor: Number.NaN }, { thresholdMinor: 2 ** 60 }, { newRowsMode: "weekly" }, { newRowsMode: "" },
      { kind: "budget", on: false }, { kind: "deadline", on: "false" }, { kind: "deadline" }, { kind: "__proto__", on: false },
      { kind: "deadline", on: false, user_id: b.id }, { thresholdMinor: 100_000, newRowsMode: "daily" }, {}, null, [],
    ]) expect(await changeSetting(input), JSON.stringify(input)).toEqual({ ok: false });
    expect(await sql`select 1 from public.notification_settings where user_id = ${a.id}`).toEqual([]);
  });
});

describe("the actions are public endpoints: aal1, a non-member and no session are sent away and change nothing", () => {
  it("every action redirects before touching the database", async () => {
    as(b);
    const theirs = endpoint();
    await saveSubscription(subscription(theirs));
    const aal1 = anonClient();
    expect((await aal1.auth.signInWithPassword({ email: a.email, password: a.password })).error).toBeNull();
    const url = endpoint();
    for (const [who, client, target] of [
      ["member at aal1", aal1, "redirect:/login/kod"],
      ["non-member", outsider.client, "redirect:/brak-dostepu/wyloguj"],
      ["no session", anonClient(), "redirect:/login"],
    ] as const) {
      as(client);
      await expect(saveSubscription(subscription(url)), who).rejects.toThrow(target);
      await expect(deleteSubscription({ endpoint: theirs }), who).rejects.toThrow(target);
      await expect(hasSubscription({ endpoint: theirs }), who).rejects.toThrow(target);
      await expect(changeSetting({ kind: "deadline", on: false }), who).rejects.toThrow(target);
    }
    expect(await rows(url)).toEqual([]);
    expect((await rows(theirs)).map((r) => r.user_id)).toEqual([b.id]);
    expect(await sql`select 1 from public.notification_settings where user_id in (${a.id}, ${outsider.id})`).toEqual([]);
  });
});
