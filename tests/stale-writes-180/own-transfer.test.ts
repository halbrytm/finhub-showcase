/**
 * #180 S2 (T8), verifier: „Oznacz jako przelew własny” survives a rename of „Przelew własny”.
 * The rule, in the criterion's words: the single active `is_own_transfer` category is chosen; the name
 * decides only among several; none, or several with no name match → null.
 *
 * The unit part runs the pure rule. The action part renames a real category with the member's own
 * `rename_category` and runs `performMarkOwnTransfer` under a real aal2 session. Invented data only;
 * snapshotPublic restores every public table, dropUsers removes the user.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, type RealUser } from "../support/real-household.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
// Mutation runs only: FINHUB_180_OWN_COPY points at a broken copy outside the repository.
vi.mock("@shared/categorise/own-transfer.ts", async (original) =>
  process.env.FINHUB_180_OWN_COPY ? await import(/* @vite-ignore */ process.env.FINHUB_180_OWN_COPY) : await original());
import { chooseOwnTransferCategory } from "@shared/categorise/own-transfer.ts";
import { performMarkOwnTransfer } from "../../src/lib/transakcje/pick.ts";

type C = { id: string; name: string; active: boolean; isOwnTransfer: boolean };
const own = (id: string, name: string, active = true): C => ({ id, name, active, isOwnTransfer: true });
const plain = (id: string, name: string): C => ({ id, name, active: true, isOwnTransfer: false });

describe("S2 the rule", () => {
  it("a renamed single active own-transfer category is chosen", () => {
    expect(chooseOwnTransferCategory([own("renamed", "Przelewy między kontami"), plain("p", "Jedzenie")])).toBe("renamed");
  });
  it("two flagged, one named „Przelew własny” → that one (case and edge spacing ignored)", () => {
    expect(chooseOwnTransferCategory([own("card", "Spłata karty kredytowej"), own("own", "Przelew własny")])).toBe("own");
    expect(chooseOwnTransferCategory([own("own", "  przelew WŁASNY "), own("card", "Spłata karty kredytowej")])).toBe("own");
  });
  it("two flagged, none named → null", () => {
    expect(chooseOwnTransferCategory([own("card", "Spłata karty kredytowej"), own("save", "Regularne oszczędzanie")])).toBeNull();
  });
  it("two flagged and both named „Przelew własny” → null (still ambiguous)", () => {
    expect(chooseOwnTransferCategory([own("one", "Przelew własny"), own("two", "przelew własny")])).toBeNull();
  });
  it("an inactive flagged category is ignored: it neither counts as a candidate nor wins by name", () => {
    expect(chooseOwnTransferCategory([own("old", "Przelew własny", false), own("renamed", "Moje przelewy")])).toBe("renamed");
    expect(chooseOwnTransferCategory([own("old", "Przelew własny", false)])).toBeNull();
    expect(chooseOwnTransferCategory([own("old", "Przelew własny", false), own("a", "A"), own("b", "B")])).toBeNull();
  });
  it("an unflagged category named „Przelew własny” is not a candidate", () => {
    expect(chooseOwnTransferCategory([plain("fake", "Przelew własny"), own("renamed", "Inna nazwa")])).toBe("renamed");
    expect(chooseOwnTransferCategory([plain("fake", "Przelew własny")])).toBeNull();
  });
  it("none → null", () => {
    expect(chooseOwnTransferCategory([])).toBeNull();
    expect(chooseOwnTransferCategory([plain("p", "Jedzenie")])).toBeNull();
  });
});

const sql = connect();
let restore: () => Promise<void>;
let member: RealUser;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  state.client = member.client;
  // The rule reads every flagged category: start from none (snapshotPublic puts any back).
  await sql`update public.categories set active = false where is_own_transfer`;
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { if (member) await dropUsers(sql, [member.id]); await sql.end({ timeout: 5 }); }
});

describe("S2 the action, after a real rename", () => {
  it("rename „Przelew własny” → the button still sets that category; a second flagged one with the old name breaks the tie; ambiguity refuses", async () => {
    const bank = await seedBank(sql, "Invented 180 Own Bank");
    const przelew = await category(sql, "Przelew własny", { own: true });
    const row = await bankRow(sql, bank, "Invented own transfer 1", { date: "2026-10-05" });
    // The member renames it through the app's RPC.
    const renamed = await member.client.rpc("rename_category", { p_id: przelew, p_name: "Przelewy własne" });
    expect(renamed.error).toBeNull();
    expect(await performMarkOwnTransfer({ transactionIds: [row] })).toMatchObject({ ok: true });
    const [after] = await sql<{ category_id: string }[]>`select category_id from public.transactions where id = ${row}`;
    expect(after!.category_id).toBe(przelew);

    // A second flagged category with no matching name: the choice is ambiguous → refused, row untouched.
    const card = await category(sql, "Spłata karty kredytowej", { own: true });
    const row2 = await bankRow(sql, bank, "Invented own transfer 2", { date: "2026-10-05" });
    expect((await performMarkOwnTransfer({ transactionIds: [row2] })).ok).toBe(false);
    const [untouched] = await sql<{ category_id: string | null }[]>`select category_id from public.transactions where id = ${row2}`;
    expect(untouched!.category_id).toBeNull();

    // Renamed back: among the two, the name decides.
    expect((await member.client.rpc("rename_category", { p_id: przelew, p_name: "Przelew własny" })).error).toBeNull();
    expect(await performMarkOwnTransfer({ transactionIds: [row2] })).toMatchObject({ ok: true });
    const [chosen] = await sql<{ category_id: string }[]>`select category_id from public.transactions where id = ${row2}`;
    expect(chosen!.category_id).toBe(przelew);
    expect(card).not.toBe(przelew);
  });

  // KNOWN GAP, reported to /cto, not an implementation defect: the history import refuses to run without
  // all four own-transfer categories (scripts/import-history/categories.ts, OWN_TRANSFER_CATEGORY_NAMES),
  // and AC8 forbids deactivating or unflagging any of them. So the household always has four active
  // flagged categories, and after a rename S2's own rule ("several with no name match → null") brings back
  // T8's failure scenario word for word. `it.fails` records that it fails today; it turns red when the gap
  // is closed, so that this line is then changed on purpose.
  it.fails("T8's scenario on the household's shape (four flagged, all active): after renaming to „Przelewy własne” the button works", async () => {
    // AC8 forbids deactivating flagged categories even here, so the previous test's two are renamed away
    // (they remain extra flagged candidates — the same "several, none named" shape).
    await sql`update public.categories set name = 'Invented earlier ' || id::text where is_own_transfer`;
    const bank = await seedBank(sql, "Invented 180 Four Bank");
    const przelew = await category(sql, "Przelew własny", { own: true });
    for (const name of ["Spłata karty kredytowej", "Regularne oszczędzanie", "Lokaty i konto oszcz."]) await category(sql, name, { own: true });
    expect((await member.client.rpc("rename_category", { p_id: przelew, p_name: "Przelewy własne" })).error).toBeNull();
    const row = await bankRow(sql, bank, "Invented own transfer four", { date: "2026-10-06" });
    expect(await performMarkOwnTransfer({ transactionIds: [row] })).toMatchObject({ ok: true });
  });
});
