/**
 * Job 4 Sprzedawcy (#102: moved from tests/e2e/sprzedawcy.spec.ts), through the screen's own reader and
 * Server Actions under real sessions:
 *   - fix #49: more than 1000 pairs and more than 1000 settings-only merchants are all listed, and
 *     Więcej's count is the same number;
 *   - the actions are public endpoints: a missing pair is refused in words, other shapes are refused,
 *     a Karta merchant never gets a title pair from a forged "Rozróżniaj", and a member at aal1, a
 *     signed-in non-member and a caller with no session change nothing.
 * Invented data only; the database is put back as it was.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  anonClient, bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, type RealUser,
} from "../support/real-household.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/cache", () => ({ refresh: () => {}, revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`); } }));
import { countSprzedawcy, loadSprzedawcy } from "../../src/lib/sprzedawcy/data.ts";
import { setAlwaysAsk, setMixed, setPairCategory } from "../../src/app/(app)/wiecej/sprzedawcy/actions.ts";

const sql = connect();
let restore: () => Promise<void>;
let member: RealUser, outsider: RealUser;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  outsider = await realUser(sql, { member: false, totp: true });
  state.client = member.client;
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { await dropUsers(sql, [member, outsider].filter(Boolean).map((u) => u.id)); await sql.end({ timeout: 5 }); }
});
const as = (client: SupabaseClient) => { state.client = client; };

describe("fix #49 — more than 1000 of each", () => {
  it("lists 1001 pairs and 1001 settings-only merchants, the last of each included, and Więcej counts the same", async () => {
    as(member.client);
    const c = await category(sql, "Invented paged category");
    const before = (await loadSprzedawcy()).rows.length;
    await sql`insert into public.merchant_categories (merchant_key, category_id, origin)
      select 'Invented paged pair ' || lpad(g::text, 4, '0'), ${c}::uuid, 'import' from generate_series(1, 1001) g`;
    await sql`insert into public.merchant_settings (merchant_key, always_ask)
      select 'Invented paged setting ' || lpad(g::text, 4, '0'), true from generate_series(1, 1001) g`;
    const rows = (await loadSprzedawcy()).rows;
    expect(rows).toHaveLength(before + 2002);
    const keys = new Set(rows.map((row) => row.merchantKey));
    expect(keys.has("Invented paged pair 1001")).toBe(true);
    expect(keys.has("Invented paged setting 1001")).toBe(true);
    expect(await countSprzedawcy()).toBe(rows.length);
  }, 60_000);
});

describe("the Sprzedawcy Server Actions are public endpoints", () => {
  it("refuses a missing pair in words and other shapes plainly, a member changes what is asked (the control), and a Karta merchant never gets a title pair", async () => {
    as(member.client);
    const bank = await seedBank(sql, "Invented Forge Bank");
    const c = await category(sql, "Invented forge");
    const n = await category(sql, "Invented forge new");
    const pair = async (key: string) => (await sql<{ id: string }[]>`insert into public.merchant_categories (merchant_key, category_id, origin)
      values (${key}, ${c}, 'import') returning id`)[0]!.id;
    const transferPair = await pair("Invented forge transfer");
    await bankRow(sql, bank, "Invented Forge Transfer", { merchantKey: "Invented forge transfer", merchantSource: "counterparty", description: "Invented Forge Title", categoryId: c });
    const cardPair = await pair("Invented forge card");
    await bankRow(sql, bank, "Invented Forge Card", { merchantKey: "Invented forge card", merchantSource: "description", description: "Invented card purchase", categoryId: c });

    expect(await setPairCategory({ pairId: crypto.randomUUID(), categoryId: c })).toMatchObject({ ok: false, error: expect.stringContaining("Tego wpisu już nie ma") });
    for (const input of [{ pair_id: cardPair, category_id: n }, { pairId: 42, categoryId: n }, [cardPair, n], null]) {
      expect(await setPairCategory(input), JSON.stringify(input)).toMatchObject({ ok: false, error: expect.stringContaining("Nie udało się zapisać") });
    }
    for (const input of [{ merchantKey: "   ", on: true }, { merchantKey: "Invented forge card", on: "yes" }, { merchant_key: "Invented forge card", on: true }]) {
      expect(await setAlwaysAsk(input), JSON.stringify(input)).toMatchObject({ ok: false, error: expect.stringContaining("Nie udało się zapisać") });
    }
    expect(await sql`select category_id from public.merchant_categories where id = ${cardPair}`).toEqual([{ category_id: c }]);
    expect(await sql`select 1 from public.merchant_settings where merchant_key = 'Invented forge card' or btrim(merchant_key) = ''`).toEqual([]);
    expect(await setPairCategory({ pairId: transferPair, categoryId: n })).toEqual({ ok: true });
    expect(await sql`select category_id from public.merchant_categories where id = ${transferPair}`).toEqual([{ category_id: n }]);
    // "Rozróżniaj po tytule" on a card merchant: whatever the database answers, no title pair from a card payment.
    await setMixed({ merchantKey: "Invented forge card", on: true });
    expect(await sql`select 1 from public.merchant_categories where merchant_key = 'Invented forge card' and title_key is not null`).toEqual([]);
  });

  it("a member at aal1, a signed-in non-member and a caller with no session are sent away and change nothing", async () => {
    as(member.client);
    const c = await category(sql, "Invented access start");
    const other = await category(sql, "Invented access other");
    const id = (await sql<{ id: string }[]>`insert into public.merchant_categories (merchant_key, category_id, origin)
      values ('Invented access pair', ${c}, 'import') returning id`)[0]!.id;
    const aal1 = anonClient();
    expect((await aal1.auth.signInWithPassword({ email: member.email, password: member.password })).error).toBeNull();
    for (const [who, client, target] of [
      ["member at aal1", aal1, "redirect:/login/kod"],
      ["non-member", outsider.client, "redirect:/brak-dostepu/wyloguj"],
      ["no session", anonClient(), "redirect:/login"],
    ] as const) {
      as(client);
      await expect(setPairCategory({ pairId: id, categoryId: other }), who).rejects.toThrow(target);
      await expect(setAlwaysAsk({ merchantKey: "Invented access pair", on: true }), who).rejects.toThrow(target);
    }
    expect(await sql`select category_id from public.merchant_categories where id = ${id}`).toEqual([{ category_id: c }]);
    expect(await sql`select 1 from public.merchant_settings where merchant_key = 'Invented access pair'`).toEqual([]);
    // The same calls by the member at aal2 do write (the control).
    as(member.client);
    expect(await setAlwaysAsk({ merchantKey: "Invented access pair", on: true })).toEqual({ ok: true });
    expect(await sql`select always_ask from public.merchant_settings where merchant_key = 'Invented access pair'`).toEqual([{ always_ask: true }]);
  });
});
