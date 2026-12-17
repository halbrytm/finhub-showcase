/** Independent UI contracts for #92/#93. Expected values are from split spec §5, not derived from helpers. */
import { describe, expect, it, vi } from "vitest";
import { evaluateSplit, remainderText } from "../../supabase/functions/_shared/transactions/split-edit.ts";
import { badgesOf, orderPartsForDisplay } from "../../supabase/functions/_shared/transactions/split-badges.ts";
import { splitSkippedMessage, withSplitSkipped } from "../../supabase/functions/_shared/categorise/bulk.ts";
import { buildCategoryState } from "../../src/lib/transakcje/view.ts";
import type { MonthData } from "../../src/lib/transakcje/data.ts";
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
// CZĘŚCI 3.4 deleted Podziel and `performSaveSplit` (spec 2026-11-09 §4.8, §7 "BREAKING (internal)"); the split is
// saved by the details' editor through `performSaveCzesci`. What „AC11 untrusted save endpoint” protects still holds
// for it (CZĘŚCI AC33: one write; §7 Errors: mapped by code), so the contract below moved onto it.
import { performSaveCzesci } from "../../src/lib/transakcje/czesci.ts";

it("AC9 maximum leaves exactly one grosz and independently accounts for each other part", () => {
  const result = evaluateSplit({ amountMinor: 24850, remainderCategoryId: "food", parts: [{ categoryId: "gift", text: "60" }, { categoryId: "health", text: "200" }] }, { remainderCategoryId: "food", parts: [] });
  expect(result).toMatchObject({ remainderMinor: -1150, maxMinor: [4849, 18849], canSave: false });
  expect(remainderText(-1150, "PLN")).toBe("−11,50 zł");
});
it.each(["", "0", "0,00", "-1", "bad", "1,001"])("AC10 empty/zero/malformed %s is never saveable", text => {
  expect(evaluateSplit({ amountMinor: 100, remainderCategoryId: "food", parts: [{ categoryId: "gift", text }] }, { remainderCategoryId: "food", parts: [] }).canSave).toBe(false);
});
it("AC10 no remainder category and unchanged amounts disable save; removing all saved parts is a change", () => {
  const saved = { remainderCategoryId: "food", parts: [{ categoryId: "gift", amountMinor: 60 }] };
  expect(evaluateSplit({ amountMinor: 100, remainderCategoryId: "food", parts: [{ categoryId: "gift", text: "0,60" }] }, saved).canSave).toBe(false);
  expect(evaluateSplit({ amountMinor: 100, remainderCategoryId: null, parts: [{ categoryId: "gift", text: "0,50" }] }, saved).canSave).toBe(false);
  expect(evaluateSplit({ amountMinor: 100, remainderCategoryId: "food", parts: [] }, saved).canSave).toBe(true);
});
it("AC16 two largest badges, tie by Polish category name, extra +n; AC19 category first", () => {
  const ordered = orderPartsForDisplay([
    { categoryId: "z", name: "Żywność", amountMinor: 3000 },
    { categoryId: "b", name: "Prezenty", amountMinor: 6000 },
    { categoryId: "a", name: "Apteka", amountMinor: 6000 },
    { categoryId: "big", name: "Dom", amountMinor: 10000 },
  ]);
  expect(ordered.map(p => p.categoryId)).toEqual(["big", "a", "b", "z"]);
  expect(badgesOf(ordered, null)).toEqual({ shown: [ordered[0], ordered[1]], more: 2 });
  expect(badgesOf(ordered, "z")).toEqual({ shown: [ordered[3]], more: 3 });
});
it("AC32 server state carries new split, then explicitly clears it when saved plain", () => {
  const data: MonthData = { rows: [{ id: "invented", accountId: null, amountMinor: 24850, currency: "PLN", direction: "DBIT", resolvedDate: "2026-10-04", merchantDisplay: "Invented basket", descriptionRaw: null, categoryId: "food", categoryIsOwnTransfer: false, excludedFromTotals: false, extraParts: [{ categoryId: "gift", amountMinor: 6000 }, { categoryId: "health", amountMinor: 3000 }] }], pendingIds: [], newIds: [], accounts: [], categories: [
    { id: "food", name: "Invented food", active: true, isOwnTransfer: false, colorGroup: "neutral" },
    { id: "gift", name: "Invented gift", active: true, isOwnTransfer: false, colorGroup: "neutral" },
    { id: "health", name: "Invented health", active: true, isOwnTransfer: false, colorGroup: "neutral" },
  ] };
  // #176: the split also carries each part's minor units, the direction and the currency (for a multi-category sum).
  expect(buildCategoryState(data).invented!.split).toEqual({ whole: "−248,50 zł", wholeUnsigned: "248,50 zł", direction: "DBIT", currency: "PLN", parts: [
    { categoryId: "food", categoryName: "Invented food", colorGroup: "neutral", amount: "−158,50 zł", amountMinor: 15850 },
    { categoryId: "gift", categoryName: "Invented gift", colorGroup: "neutral", amount: "−60,00 zł", amountMinor: 6000 },
    { categoryId: "health", categoryName: "Invented health", colorGroup: "neutral", amount: "−30,00 zł", amountMinor: 3000 },
  ] });
  data.rows[0]!.extraParts = [];
  expect(buildCategoryState(data).invented!.split).toBeNull();
});
it.each([[1,"1 podzielona transakcja pominięta"], [2,"2 podzielone transakcje pominięte"], [4,"4 podzielone transakcje pominięte"], [5,"5 podzielonych transakcji pominiętych"], [12,"12 podzielonych transakcji pominiętych"], [22,"22 podzielone transakcje pominięte"]])("AC26 plural boundary %i", (n, message) => {
  expect(splitSkippedMessage(Number(n))).toBe(message);
  expect(withSplitSkipped("Zapisano: Invented", 0, Number(n))).toBe(message);
});
describe("AC11 untrusted save endpoint (since CZĘŚCI 3.4: the editor's save_czesci action)", () => {
  const transactionId = "11111111-1111-4111-8111-111111111111", categoryId = "22222222-2222-4222-8222-222222222222";
  const valid = { structure: { expectedAmountMinor: 24850, remainderCategoryId: categoryId, parts: [{ categoryId, from: null, amountMinor: 6000 }] }, comments: [], budget: [], removed: [] };
  it.each([null, {}, { transactionId: "not-a-uuid", save: valid }, { transactionId, save: null }, { transactionId, save: [valid] }, { transactionId, save: "x" }, { save: valid }])("bad wire shape never reaches RPC: %j", async input => {
    rpc.mockClear(); expect(await performSaveCzesci(input)).toEqual({ ok: false, error: "Nie udało się zapisać — spróbuj ponownie" }); expect(rpc).not.toHaveBeenCalled();
  });
  it("all parts in one RPC, code-only failure mapping", async () => {
    const logger = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      rpc.mockReset(); rpc.mockResolvedValue({ error: { code: "SP008", message: "Invented arbitrary text" } });
      expect(await performSaveCzesci({ transactionId, save: valid })).toEqual({ ok: false, error: "Kwota transakcji się zmieniła — otwórz podział jeszcze raz" });
      expect(rpc).toHaveBeenCalledTimes(1); expect(rpc).toHaveBeenCalledWith("save_czesci", { p_transaction_id: transactionId, p_save: valid });
      expect(JSON.stringify(logger.mock.calls)).not.toContain("Invented arbitrary text");
      rpc.mockResolvedValue({ error: { code: "SP005", message: "Kwota transakcji się zmieniła" } });
      expect(await performSaveCzesci({ transactionId, save: { ...valid, structure: { ...valid.structure, parts: [] } } })).toEqual({ ok: false, error: "Nie udało się zapisać — spróbuj ponownie" });
    } finally { logger.mockRestore(); }
  });
});

it("AC9 maximum is amount minus other parts minus one grosz, clamped at zero when another row is overfull (amended 2026-10-09)", () => {
  const result = evaluateSplit({ amountMinor: 24850, remainderCategoryId: "food", parts: [{ categoryId: "gift", text: "60" }, { categoryId: "health", text: "300" }] }, { remainderCategoryId: "food", parts: [] });
  // 24850 - 30000 - 1 = -5151, clamped at 0 by AC9 as amended by /pm-cpo 2026-10-09 (/cto rewrote this assertion).
  expect(result.maxMinor[0]).toBe(0);
});
