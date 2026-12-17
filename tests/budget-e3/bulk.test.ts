import { describe, expect, it } from "vitest";
import { bulkToast, skipWarning, type BulkPreview } from "../../src/lib/budget/bulk-preview.ts";
import { performPinBulk } from "../../src/lib/budget/pins.ts";
import { PIN_SAVE_FAILED } from "../../src/lib/budget/pin-outcome.ts";

// Budżet E3 (#134), light tier (/cto). AC31: „WHEN a member pins a bulk selection to an item, the system shall pin
// every selected unsplit transaction that is pinnable and state how many it skipped.” The database side (which rows
// are skipped) is B3a's `budget_pin_bulk`, verified; here: the app passes the selection through, reports the counts the
// database returns, and the toast states the skipped count with its reasons (§4.10 „names every skip reason”).

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const ITEM = "33333333-3333-4333-8333-333333333333";

function stub(answer: { data?: unknown; error?: { code: string } | null }) {
  const calls: { fn: string; args: unknown }[] = [];
  const supabase = {
    rpc: async (fn: string, args: unknown) => { calls.push({ fn, args }); return { data: answer.data ?? null, error: answer.error ?? null }; },
  };
  return { supabase: supabase as never, calls };
}

describe("AC31 bulk pin", () => {
  it("passes every selected id to budget_pin_bulk and reports pinned and skipped as the database counts them", async () => {
    const { supabase, calls } = stub({ data: { pinned: 2, skipped: 1 } });
    const outcome = await performPinBulk(supabase, { transactionIds: [A, B], itemId: ITEM });
    expect(calls).toEqual([{ fn: "budget_pin_bulk", args: { p_transaction_ids: [A, B], p_item_id: ITEM } }]);
    expect(outcome).toEqual({ ok: true, written: 2, skipped: 1 });
  });

  it("refuses malformed input without calling the database", async () => {
    const { supabase, calls } = stub({ data: { pinned: 0, skipped: 0 } });
    expect(await performPinBulk(supabase, { transactionIds: ["not-a-uuid"], itemId: ITEM })).toEqual({ ok: false, error: PIN_SAVE_FAILED });
    expect(await performPinBulk(supabase, { transactionIds: [A], itemId: "x" })).toEqual({ ok: false, error: PIN_SAVE_FAILED });
    expect(calls).toEqual([]);
  });

  it("a database failure is the save-failed message, not a count", async () => {
    const { supabase } = stub({ error: { code: "XX000" } });
    expect(await performPinBulk(supabase, { transactionIds: [A], itemId: ITEM })).toEqual({ ok: false, error: PIN_SAVE_FAILED });
  });

  it("the toast states how many were pinned and how many skipped, with the reasons when the preview agrees", () => {
    const preview: BulkPreview = { writable: 2, skipped: { podzielona: 1 }, skippedTotal: 1, moved: 0 };
    const text = bulkToast({ mode: "pin", itemName: "Invented item", written: 2, skipped: 1, preview });
    expect(text).toContain("Przypięto 2 do „Invented item”.");
    // One reason: its word alone (frame B8b, /pm-cpo 2026-10-28).
    expect(text).toContain("Pominięto 1 (podzielona).");
  });

  it("two or more reasons carry their counts", () => {
    const preview: BulkPreview = { writable: 2, skipped: { przypieta: 1, podzielona: 1 }, skippedTotal: 2, moved: 0 };
    expect(bulkToast({ mode: "flag", itemName: null, written: 2, skipped: 2, preview })).toContain("Pominięto 2 (1 przypięta, 1 podzielona).");
  });

  it("with nothing skipped the toast says nothing about skipping", () => {
    const preview: BulkPreview = { writable: 3, skipped: {}, skippedTotal: 0, moved: 0 };
    expect(bulkToast({ mode: "pin", itemName: "Invented item", written: 3, skipped: 0, preview })).not.toContain("Pominięto");
  });

  it("a count that differs from the preview is still stated, without reasons that might be wrong", () => {
    const preview: BulkPreview = { writable: 3, skipped: {}, skippedTotal: 0, moved: 0 };
    expect(bulkToast({ mode: "pin", itemName: "Invented item", written: 2, skipped: 1, preview })).toContain("Pominięto 1.");
  });

  it("before saving, a split row in the selection is named as skipped (§4.10)", () => {
    const preview: BulkPreview = { writable: 3, skipped: { podzielona: 1 }, skippedTotal: 1, moved: 0 };
    expect(skipWarning(preview, 4, "pin")).not.toBeNull();
    expect(skipWarning({ writable: 4, skipped: {}, skippedTotal: 0, moved: 0 }, 4, "pin")).toBeNull();
  });
});
