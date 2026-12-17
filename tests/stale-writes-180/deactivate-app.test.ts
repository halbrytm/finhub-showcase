/**
 * #180 S1 (T6), verifier: „Zapomnij” through the Kategorie screen's own reader and write
 * (`loadCategories`, `performDeactivate`) under a real aal2 member session (GoTrue, PostgREST).
 * The count sent is the one the screen read; when it no longer matches, nothing changes and the member
 * reads „Lista sprzedawców się zmieniła — otwórz to okno ponownie”.
 *
 * Invented data only; snapshotPublic restores every public table, dropUsers removes the users.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { category, connect, dropUsers, realUser, snapshotPublic, type RealUser } from "../support/real-household.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadCategories } from "../../src/lib/categories/data.ts";
// Mutation runs only: FINHUB_180_MANAGE_COPY points at a broken copy outside the repository.
const { performDeactivate } = (await import(/* @vite-ignore */ process.env.FINHUB_180_MANAGE_COPY ?? "../../src/lib/categories/manage.ts")) as
  typeof import("../../src/lib/categories/manage.ts");
import { categoryErrorMessage } from "../../supabase/functions/_shared/categories/kategorie.ts";

const CHANGED = "Lista sprzedawców się zmieniła — otwórz to okno ponownie";
const sql = connect();
let restore: () => Promise<void>;
let a: RealUser, b: RealUser;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  a = await realUser(sql, { member: true, totp: true });
  b = await realUser(sql, { member: true, totp: true });
  state.client = a.client;
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { await dropUsers(sql, [a, b].filter(Boolean).map((u) => u.id)); await sql.end({ timeout: 5 }); }
});

async function teach(categoryId: string, n: number) {
  for (let i = 0; i < n; i++) {
    await sql`insert into public.merchant_categories (merchant_key, category_id, origin)
      values (${`INVENTED 180 APP ${crypto.randomUUID()}`}, ${categoryId}, 'import')`;
  }
}
async function state_(categoryId: string) {
  const [row] = await sql<{ active: boolean; pairs: number }[]>`select c.active,
    (select count(*)::int from public.merchant_categories m where m.category_id = c.id) as pairs
    from public.categories c where c.id = ${categoryId}`;
  return row!;
}
/** What the sheet shows when it opens: the screen's own count. */
async function shown(categoryId: string) {
  return (await loadCategories(new Date())).entries.find((e) => e.id === categoryId)!.pairCount;
}

describe("S1 through the screen's write", () => {
  it("the sheet shows 3; the other member teaches 2 more; Zapomnij → the Polish FH012 message, nothing changes", async () => {
    const x = await category(sql, `Invented 180 app ${crypto.randomUUID()}`);
    await teach(x, 3);
    const count = await shown(x);
    expect(count).toBe(3);
    await teach(x, 2);
    expect(await performDeactivate({ id: x, moveTo: null, forget: true, expectedPairCount: count })).toEqual({ ok: false, error: CHANGED });
    expect(await state_(x)).toEqual({ active: true, pairs: 5 });
  });

  it("the sheet's count matches → deactivated, its pairs deleted", async () => {
    const x = await category(sql, `Invented 180 app ${crypto.randomUUID()}`);
    await teach(x, 3);
    expect(await performDeactivate({ id: x, moveTo: null, forget: true, expectedPairCount: await shown(x) })).toEqual({ ok: true });
    expect(await state_(x)).toEqual({ active: false, pairs: 0 });
  });

  it("a request with no count, a negative, fractional, string or huge count writes nothing", async () => {
    const x = await category(sql, `Invented 180 app ${crypto.randomUUID()}`);
    await teach(x, 2);
    for (const expectedPairCount of [undefined, null, -1, 1.5, "2", Number.MAX_SAFE_INTEGER + 2, Number.NaN]) {
      const input = { id: x, moveTo: null, forget: true, ...(expectedPairCount === undefined ? {} : { expectedPairCount }) };
      expect((await performDeactivate(input)).ok, String(expectedPairCount)).toBe(false);
      expect(await state_(x), String(expectedPairCount)).toEqual({ active: true, pairs: 2 });
    }
  });

  it("the raw RPC as an old client calls it (no p_expected_pair_count) → FH012 over PostgREST, nothing deleted", async () => {
    const x = await category(sql, `Invented 180 app ${crypto.randomUUID()}`);
    await teach(x, 2);
    const { error } = await b.client.rpc("deactivate_category", { p_id: x, p_move_to_id: null, p_forget: true });
    expect(error?.code).toBe("FH012");
    expect(await state_(x)).toEqual({ active: true, pairs: 2 });
  });

  it("forget=false with pairs still answers FH011's message (unchanged)", async () => {
    const x = await category(sql, `Invented 180 app ${crypto.randomUUID()}`);
    await teach(x, 1);
    // The screen with a stale 0: offers no Zapomnij, sends forget=false.
    expect(await performDeactivate({ id: x, moveTo: null, forget: false, expectedPairCount: 0 }))
      .toEqual({ ok: false, error: categoryErrorMessage("FH011", "deactivate") });
    expect(categoryErrorMessage("FH011", "deactivate")).toBe("Ta kategoria ma teraz zapamiętanych sprzedawców. Otwórz ją jeszcze raz.");
    expect(await state_(x)).toEqual({ active: true, pairs: 1 });
  });

  it("FH012's wording is the criterion's", () => {
    expect(categoryErrorMessage("FH012", "deactivate")).toBe(CHANGED);
  });
});
