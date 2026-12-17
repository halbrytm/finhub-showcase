import { loadPickerItems } from "@/lib/budget/pin-picker";
import { createClient } from "@/lib/supabase/server";
import { readCategoryChoices } from "./category-choices";
import type { CategoryChoice, Supabase } from "./data";
import { AMOUNT_CHANGED, HOLD_BOOKED, type CzesciEditorData, type SplitOutcome } from "./czesci-view";
import { SAVE_FAILED } from "./outcome";

// The two sides of the CZĘŚCI editor (CZĘŚCI spec 2026-11-09 §4.2, §7): what it opens on, and its save. The save is one
// call to `save_czesci` (migration 20261109200400) under the signed-in member's own session: amounts, categories and
// rows together, all or none (AC33). Whether the transaction may be split, the parts add up, a category is still
// active, the amount is still the one the editor opened on — all of it is the database's, and what comes back is mapped
// by its error code, never by its message. Nothing here repeats a rule.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the editor needs beside the row's own read: every category, the whole ranking of Najczęstsze, and what each
 * piece needs to be offered a place in the budget (the year's plan, its sides, the items a pin can go to). Read only
 * when the address asks for edit mode. `transaction` is what the details already know of the row. */
export async function loadCzesciEditor(
  supabase: Supabase,
  categories: readonly CategoryChoice[],
  now: Date,
  transaction: { year: number; outsideTotals: boolean },
): Promise<CzesciEditorData> {
  const [choices, plan, items] = await Promise.all([
    readCategoryChoices(supabase, now, Number.POSITIVE_INFINITY),
    readPlanSides(supabase, transaction.year),
    loadPickerItems(supabase, [transaction.year], now, { categories: [...categories] }),
  ]);
  return {
    categories: categories.map((category) => ({
      id: category.id,
      name: category.name,
      colorGroup: category.colorGroup,
      active: category.active,
      isOwnTransfer: category.isOwnTransfer,
      countsInTotals: category.countsInTotals !== false,
    })),
    frequent: choices.frequent,
    budget: {
      year: transaction.year,
      hasPlan: plan !== null,
      outsideTotals: transaction.outsideTotals,
      sides: plan ?? {},
      items,
    },
  };
}

/** The side of every category in the plan of `year`, or `null` when that year has no plan. One plan per year (B1), a
 * few dozen categories: far below PostgREST's 1000 rows. Only a code is kept of a failure. */
async function readPlanSides(supabase: Supabase, year: number): Promise<Record<string, string> | null> {
  const { data: plan, error } = await supabase.from("budget_plans").select("id").eq("year", year).maybeSingle();
  if (error) throw Object.assign(new Error("czesci: plan read failed"), { code: error.code });
  if (plan === null) return null;
  const { data, error: sidesError } = await supabase
    .from("budget_category_sides")
    .select("category_id, side")
    .eq("plan_id", (plan as { id: string }).id)
    .order("category_id");
  if (sidesError) throw Object.assign(new Error("czesci: sides read failed"), { code: sidesError.code });
  return Object.fromEntries((data as { category_id: string; side: string }[]).map((row) => [row.category_id, row.side]));
}

function field(value: unknown, key: string): unknown {
  return (value as Record<string, unknown> | null)?.[key];
}

/**
 * The save of „Zapisz”: `{transactionId, save}`, `save` being `public.save_czesci`'s `p_save`. An action is a public POST
 * endpoint, so the shape is read as untrusted; what `save` holds beyond being an object is the database's to refuse
 * (a malformed one is SP006, and comes back as the save-failed text).
 */
export async function performSaveCzesci(input: unknown): Promise<SplitOutcome> {
  const transactionId = field(input, "transactionId");
  const save = field(input, "save");
  if (
    typeof transactionId !== "string" || !UUID.test(transactionId) ||
    typeof save !== "object" || save === null || Array.isArray(save)
  ) {
    return { ok: false, error: SAVE_FAILED };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("save_czesci", { p_transaction_id: transactionId, p_save: save });
  if (error) {
    // Only a code is logged: an error's message can quote the row or a comment.
    console.error("save_czesci failed", error.code ?? "no code");
    // SP008: the amount changed under an open editor (or the parts leave no remainder).
    if (error.code === "SP008") return { ok: false, error: AMOUNT_CHANGED };
    // SP002: not a booked row or a pending hold. When the row is a hold the sync has just booked, the editor offers
    // the booked row instead: told apart from every other SP002 by reading the hold's state after the refusal.
    if (error.code === "SP002") {
      const bookedId = await bookedRowOf(supabase, transactionId);
      if (bookedId !== null) return { ok: false, error: HOLD_BOOKED, bookedId };
    }
    return { ok: false, error: SAVE_FAILED };
  }
  return { ok: true };
}

/** The booked row a hold is paired with, or `null` when the row is not a paired hold, cannot be read, or names
 * nothing the member can see. A paired hold is hidden from every list, but RLS lets a member read it. */
async function bookedRowOf(supabase: Awaited<ReturnType<typeof createClient>>, transactionId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("transactions")
    .select("status, hold_state, paired_with")
    .eq("id", transactionId)
    .maybeSingle();
  if (error || data === null) return null;
  const row = data as { status: string; hold_state: string | null; paired_with: string | null };
  if (row.status !== "HOLD" || row.hold_state !== "paired") return null;
  return typeof row.paired_with === "string" && UUID.test(row.paired_with) ? row.paired_with : null;
}
