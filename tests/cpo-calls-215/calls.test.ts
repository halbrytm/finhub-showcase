import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { planSetMixed, type SeedCandidate } from "../../supabase/functions/_shared/categorise/set-mixed.ts";
import { isOwnTransferActionCategory } from "../../supabase/functions/_shared/categorise/own-transfer.ts";
import { OWN_TRANSFER_NAME_LOCKED } from "../../supabase/functions/_shared/categories/kategorie.ts";
import { deriveTitleKey } from "../../supabase/functions/_shared/normalise/transaction.ts";

// #215 (/pm-cpo 2026-10-30, product log „#180 stale-write calls”), light tier: /cto's tests for K1–K3. Invented values.

const h = vi.hoisted(() => ({ category: null as null | { name: string; active: boolean; is_own_transfer: boolean }, rpc: [] as string[] }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq"]) chain[m] = () => chain;
    chain.maybeSingle = async () => ({ data: h.category, error: null });
    return { from: () => chain, rpc: async (fn: string) => { h.rpc.push(fn); return { error: null }; } };
  },
}));
const manage = await import("../../src/lib/categories/manage.ts");
const ID = "11111111-1111-4111-8111-111111111111";

describe("K1 (T8): „Przelew własny” cannot be renamed", () => {
  beforeEach(() => { h.rpc = []; });
  it("the predicate names only the active own-transfer category called „Przelew własny”", () => {
    expect(isOwnTransferActionCategory({ name: "Przelew własny", active: true, isOwnTransfer: true })).toBe(true);
    expect(isOwnTransferActionCategory({ name: "Oszczędności - wpłaty", active: true, isOwnTransfer: true })).toBe(false);
    expect(isOwnTransferActionCategory({ name: "Przelew własny", active: true, isOwnTransfer: false })).toBe(false);
    expect(isOwnTransferActionCategory({ name: "Przelew własny", active: false, isOwnTransfer: true })).toBe(false);
  });
  it("the action refuses it with the note's words and never calls rename_category", async () => {
    h.category = { name: "Przelew własny", active: true, is_own_transfer: true };
    const out = await manage.performRename({ id: ID, name: "Przelewy własne" } as never);
    expect(out).toEqual({ ok: false, error: OWN_TRANSFER_NAME_LOCKED });
    expect(OWN_TRANSFER_NAME_LOCKED).toBe("Tej nazwy nie można zmienić — korzysta z niej „Oznacz jako przelew własny”.");
    expect(h.rpc).toEqual([]);
  });
  it("another own-transfer category renames as before", async () => {
    h.category = { name: "Oszczędności - wpłaty", active: true, is_own_transfer: true };
    expect(await manage.performRename({ id: ID, name: "Oszczędności" } as never)).toEqual({ ok: true });
    expect(h.rpc).toEqual(["rename_category"]);
  });
});

describe("K2 (T7): re-enabling „Rozróżniaj po tytule” keeps the other member's title pair", () => {
  const shop = "INVENTED UTILITY CO";
  const t: SeedCandidate = { id: "00000000-0000-4000-8000-000000000001", merchantKey: shop, merchantSource: "counterparty",
    categoryId: "cat-bills", descriptionRaw: "Electricity invoice 101", resolvedDate: "2026-05-10" };
  const titleKey = deriveTitleKey("Electricity invoice 101");
  const base = { merchantKey: shop, on: true, settings: null, transactions: [t] };
  it("no title pair under the seed's key: seeds as before", () => {
    const plan = planSetMixed({ ...base, pairs: [{ merchantKey: shop, titleKey: null, categoryId: "cat-bills", origin: "import" }] });
    expect(plan.seed).toMatchObject({ merchantKey: shop, categoryId: "cat-bills" });
  });
  it("a title pair already there (the other member's): no seed, the toggle still turns on", () => {
    const pairs = [
      { merchantKey: shop, titleKey: null, categoryId: "cat-bills", origin: "import" as const },
      { merchantKey: shop, titleKey: planSetMixed({ ...base, pairs: [{ merchantKey: shop, titleKey: null, categoryId: "cat-bills", origin: "import" }] }).seed!.titleKey, categoryId: "cat-rent", origin: "user" as const },
    ];
    const plan = planSetMixed({ ...base, pairs });
    expect(plan.seed).toBeNull();
    expect(plan.settings).toMatchObject({ isMixed: true });
    expect(titleKey).toBeTruthy();
  });
});

describe("K3 (T13): the „Połącz” picker no longer claims the choice does not change sums", () => {
  it("the sentence is gone", () => {
    expect(readFileSync("src/app/(app)/transakcje/[id]/polacz/pair-picker.tsx", "utf8")).not.toContain("nie zmienia sum");
  });
});
